"use client";

import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import Link from "next/link";
import { useParams } from "next/navigation";
import type { VoiceServerMessage } from "@ovozai/contracts";
import {
  Alert,
  Badge,
  Button,
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@ovozai/ui";
import { createTestSession } from "@/lib/voice-test-api";
import { describeError } from "@/lib/form";

type Status = "idle" | "connecting" | "in_call" | "ended" | "error";
interface Caption {
  role: "AGENT" | "CALLER";
  text: string;
  language?: string;
}

// Minimal typing for the browser's free Web Speech API (Chrome).
interface SpeechRecognitionResultLike extends ArrayLike<{ transcript: string }> {
  isFinal: boolean;
}
interface SpeechRecognitionEventLike {
  resultIndex: number;
  results: ArrayLike<SpeechRecognitionResultLike>;
}
interface SpeechRecognitionLike {
  lang: string;
  interimResults: boolean;
  continuous: boolean;
  onresult: ((event: SpeechRecognitionEventLike) => void) | null;
  onend: (() => void) | null;
  onerror: (() => void) | null;
  start(): void;
  stop(): void;
}
type SpeechRecognitionCtor = new () => SpeechRecognitionLike;

function bcp47(language: string): string {
  return language === "uz" ? "uz-UZ" : language === "ru" ? "ru-RU" : "en-US";
}

/** Speak text aloud with the browser's free TTS (Web Speech API). */
function speakText(text: string, language: string): void {
  try {
    const synth = typeof window !== "undefined" ? window.speechSynthesis : undefined;
    if (!synth || !text) return;
    const utterance = new SpeechSynthesisUtterance(text);
    utterance.lang = bcp47(language);
    synth.speak(utterance);
  } catch {
    /* speech synthesis unavailable */
  }
}

const STATUS_LABEL: Record<Status, string> = {
  idle: "Not connected",
  connecting: "Connecting…",
  in_call: "Live",
  ended: "Call ended",
  error: "Error",
};
const STATUS_VARIANT = {
  idle: "secondary",
  connecting: "outline",
  in_call: "success",
  ended: "secondary",
  error: "destructive",
} as const;

export default function TestAgentPage() {
  const agentId = useParams<{ id: string }>().id;
  const [status, setStatus] = useState<Status>("idle");
  const [captions, setCaptions] = useState<Caption[]>([]);
  const [callId, setCallId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [input, setInput] = useState("");
  const [language, setLanguage] = useState("uz");
  const [speakResponses, setSpeakResponses] = useState(true);
  const [listening, setListening] = useState(false);
  const [serverAudio, setServerAudio] = useState(false);
  const [sttServer, setSttServer] = useState(false);
  const wsRef = useRef<WebSocket | null>(null);
  const transcriptRef = useRef<HTMLDivElement | null>(null);
  const recognitionRef = useRef<SpeechRecognitionLike | null>(null);
  const speechBufferRef = useRef("");
  const manualStopRef = useRef(false);
  const optsRef = useRef({ speak: true, language: "uz" });
  const serverAudioRef = useRef(false);
  const sttServerRef = useRef(false);
  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const mediaChunksRef = useRef<Blob[]>([]);
  const mediaStreamRef = useRef<MediaStream | null>(null);
  const audioQueueRef = useRef<string[]>([]);
  const audioPlayingRef = useRef(false);
  const audioElRef = useRef<HTMLAudioElement | null>(null);
  const currentAudioUrlRef = useRef<string | null>(null);

  useEffect(() => {
    optsRef.current = { speak: speakResponses, language };
  }, [speakResponses, language]);

  /**
   * Release the microphone: stop speech recognition (and block its auto-restart
   * in `onend`), the MediaRecorder and every captured track. Called on hangup,
   * when the socket closes or the server ends the call, and on unmount — so the
   * browser's mic indicator never stays on after the call.
   */
  const stopListening = useCallback(() => {
    manualStopRef.current = true;
    const recognition = recognitionRef.current;
    recognitionRef.current = null;
    try {
      recognition?.stop();
    } catch {
      /* ignore */
    }
    const recorder = mediaRecorderRef.current;
    mediaRecorderRef.current = null;
    if (recorder) {
      recorder.onstop = null; // the call is over: don't send the partial utterance
      try {
        if (recorder.state !== "inactive") recorder.stop();
      } catch {
        /* ignore */
      }
    }
    mediaStreamRef.current?.getTracks().forEach((track) => {
      try {
        track.stop();
      } catch {
        /* ignore */
      }
    });
    mediaStreamRef.current = null;
    speechBufferRef.current = "";
    setListening(false);
  }, []);

  const closeWs = useCallback(() => {
    stopListening();
    const ws = wsRef.current;
    wsRef.current = null;
    if (ws && (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING)) {
      try {
        ws.close();
      } catch {
        /* ignore */
      }
    }
    try {
      audioElRef.current?.pause();
    } catch {
      /* ignore */
    }
    if (currentAudioUrlRef.current) URL.revokeObjectURL(currentAudioUrlRef.current);
    currentAudioUrlRef.current = null;
    audioElRef.current = null;
    audioPlayingRef.current = false;
    audioQueueRef.current.forEach((url) => URL.revokeObjectURL(url));
    audioQueueRef.current = [];
  }, [stopListening]);

  useEffect(
    () => () => {
      closeWs(); // also releases the mic via stopListening
      if (typeof window !== "undefined") window.speechSynthesis?.cancel();
    },
    [closeWs],
  );

  useEffect(() => {
    transcriptRef.current?.scrollTo({ top: transcriptRef.current.scrollHeight });
  }, [captions]);

  const playNext = useCallback(() => {
    if (audioPlayingRef.current) return;
    const url = audioQueueRef.current.shift();
    if (!url) return;
    audioPlayingRef.current = true;
    currentAudioUrlRef.current = url;
    const el = new Audio(url);
    audioElRef.current = el;
    const done = () => {
      if (audioElRef.current !== el) return; // superseded by closeWs()
      URL.revokeObjectURL(url);
      currentAudioUrlRef.current = null;
      audioPlayingRef.current = false;
      audioElRef.current = null;
      playNext();
    };
    el.onended = done;
    el.onerror = done;
    void el.play().catch(done);
  }, []);

  const enqueueAudio = useCallback(
    (mime: string, base64: string) => {
      try {
        const binary = atob(base64);
        const bytes = new Uint8Array(binary.length);
        for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
        audioQueueRef.current.push(URL.createObjectURL(new Blob([bytes], { type: mime })));
        playNext();
      } catch {
        /* ignore bad audio frame */
      }
    },
    [playNext],
  );

  const handleMessage = useCallback(
    (message: VoiceServerMessage) => {
      switch (message.type) {
        case "config":
          serverAudioRef.current = message.serverAudio;
          setServerAudio(message.serverAudio);
          sttServerRef.current = message.sttServer ?? false;
          setSttServer(message.sttServer ?? false);
          break;
        case "state":
          if (message.state === "in_call") setStatus("in_call");
          if (message.state === "ended") {
            stopListening();
            setStatus((s) => (s === "error" ? s : "ended"));
          }
          break;
        case "call":
          setCallId(message.callId);
          break;
        case "caption":
          setCaptions((prev) => [
            ...prev,
            { role: message.role, text: message.text, language: message.language },
          ]);
          break;
        case "agent_audio":
          enqueueAudio(message.mime, message.dataBase64);
          break;
        case "agent_audio_text":
          // Browser-spoken: the dev-bridge path, or a fallback when server TTS fails.
          if (serverAudioRef.current || optsRef.current.speak) {
            speakText(message.text, optsRef.current.language);
          }
          break;
        case "error":
          setError(message.message);
          setStatus("error");
          break;
        default:
          break;
      }
    },
    [enqueueAudio, stopListening],
  );

  const start = useCallback(async () => {
    closeWs();
    setStatus("connecting");
    setCaptions([]);
    setCallId(null);
    setError(null);
    try {
      const session = await createTestSession(agentId);
      const ws = new WebSocket(`${session.wsUrl}?ticket=${encodeURIComponent(session.ticket)}`);
      wsRef.current = ws;
      // Handlers of a superseded socket (after a restart) must not touch state.
      ws.onmessage = (event) => {
        if (wsRef.current !== ws) return;
        try {
          handleMessage(JSON.parse(String(event.data)) as VoiceServerMessage);
        } catch {
          /* ignore malformed frame */
        }
      };
      ws.onerror = () => {
        if (wsRef.current !== ws) return;
        setError("WebSocket connection error. Is the voice-worker gateway running?");
        setStatus("error");
      };
      ws.onclose = () => {
        if (wsRef.current !== ws) return;
        stopListening();
        setStatus((s) => (s === "error" ? s : "ended"));
      };
    } catch (err) {
      setError(describeError(err).message);
      setStatus("error");
    }
  }, [agentId, closeWs, handleMessage, stopListening]);

  const sendTurn = (event: FormEvent) => {
    event.preventDefault();
    const ws = wsRef.current;
    const text = input.trim();
    if (!ws || ws.readyState !== WebSocket.OPEN || !text) return;
    ws.send(JSON.stringify({ type: "caller_text", text, language }));
    setInput("");
  };

  const sendControl = (type: "barge_in" | "hangup") => {
    const ws = wsRef.current;
    if (ws && ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ type }));
    if (type === "hangup") {
      closeWs();
      // The socket's own onclose is ignored once it is detached, so end here.
      setStatus((s) => (s === "error" ? s : "ended"));
    }
  };

  const sendCallerText = (raw: string) => {
    const text = raw.trim();
    const ws = wsRef.current;
    if (text && ws && ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify({ type: "caller_text", text, language }));
    }
  };

  const sendCallerAudio = async (blob: Blob, mime: string) => {
    const ws = wsRef.current;
    if (!ws || ws.readyState !== WebSocket.OPEN || blob.size === 0) return;
    const bytes = new Uint8Array(await blob.arrayBuffer());
    let binary = "";
    for (let i = 0; i < bytes.length; i += 1) binary += String.fromCharCode(bytes[i]!);
    ws.send(JSON.stringify({ type: "caller_audio", dataBase64: btoa(binary), mime, language }));
  };

  const stopRecording = () => {
    setListening(false);
    try {
      mediaRecorderRef.current?.stop();
    } catch {
      /* ignore */
    }
    mediaRecorderRef.current = null;
  };

  const startRecording = async () => {
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      mediaStreamRef.current = stream;
      const mime = MediaRecorder.isTypeSupported("audio/webm;codecs=opus")
        ? "audio/webm;codecs=opus"
        : "audio/webm";
      const recorder = new MediaRecorder(stream, { mimeType: mime });
      mediaChunksRef.current = [];
      recorder.ondataavailable = (event) => {
        if (event.data.size > 0) mediaChunksRef.current.push(event.data);
      };
      recorder.onstop = () => {
        const blob = new Blob(mediaChunksRef.current, { type: mime });
        void sendCallerAudio(blob, mime);
        mediaStreamRef.current?.getTracks().forEach((track) => track.stop());
        mediaStreamRef.current = null;
      };
      mediaRecorderRef.current = recorder;
      recorder.start();
      setListening(true);
    } catch {
      setError("Microphone access was denied or is unavailable.");
      setListening(false);
    }
  };

  const toggleListening = () => {
    // With server-side STT, record the mic and send the audio to be transcribed.
    if (sttServerRef.current) {
      if (listening) stopRecording();
      else void startRecording();
      return;
    }
    if (listening) {
      // Stop → send the WHOLE accumulated utterance as one turn.
      manualStopRef.current = true;
      try {
        recognitionRef.current?.stop();
      } catch {
        /* ignore */
      }
      sendCallerText(speechBufferRef.current);
      speechBufferRef.current = "";
      setInput("");
      setListening(false);
      return;
    }
    const w = window as unknown as {
      SpeechRecognition?: SpeechRecognitionCtor;
      webkitSpeechRecognition?: SpeechRecognitionCtor;
    };
    const Recognition = w.SpeechRecognition ?? w.webkitSpeechRecognition;
    if (!Recognition) {
      setError("This browser has no speech recognition — use Chrome, or type below.");
      return;
    }
    const recognition = new Recognition();
    recognition.lang = bcp47(language);
    recognition.interimResults = true;
    recognition.continuous = true;
    speechBufferRef.current = "";
    manualStopRef.current = false;
    recognition.onresult = (event) => {
      // Rebuild the full transcript from all results (finals + current interim),
      // so nothing is sent until the user taps Stop.
      let full = "";
      for (let i = 0; i < event.results.length; i += 1) {
        const piece = event.results[i]?.[0]?.transcript;
        if (piece) full += (full ? " " : "") + piece.trim();
      }
      speechBufferRef.current = full;
      setInput(full); // live preview while speaking
    };
    recognition.onend = () => {
      // Chrome often stops on a short pause — keep listening until the user stops.
      if (!manualStopRef.current) {
        try {
          recognition.start();
        } catch {
          /* ignore */
        }
      }
    };
    recognition.onerror = () => {
      if (!manualStopRef.current) setListening(false);
    };
    recognitionRef.current = recognition;
    setListening(true);
    recognition.start();
  };

  const connected = status === "in_call";

  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="font-display text-[28px] font-semibold leading-tight tracking-tight text-white">
            Test agent
          </h1>
          <p className="text-sm text-muted-foreground">
            A real voice session with a live LLM. Speak (🎤 — free browser speech recognition) or
            type; the agent answers and talks back aloud. Server-side STT/TTS providers plug in for
            higher Uzbek quality (see docs/MULTILINGUAL_EVALUATION.md).
          </p>
        </div>
        <div className="flex items-center gap-2">
          <Badge variant={STATUS_VARIANT[status]}>{STATUS_LABEL[status]}</Badge>
          <Link
            href={`/dashboard/agents/${agentId}`}
            className="inline-flex h-9 items-center justify-center rounded-md border border-input bg-background px-3 text-sm font-medium transition-colors hover:bg-accent hover:text-accent-foreground"
          >
            Back to agent
          </Link>
        </div>
      </div>

      {error ? <Alert variant="destructive">{error}</Alert> : null}

      <Card>
        <CardHeader>
          <CardTitle>Session</CardTitle>
          <CardDescription>
            Start a session, then speak with the agent.{" "}
            {callId ? (
              <>
                Call{" "}
                <Link href={`/dashboard/calls/${callId}`} className="underline">
                  {callId.slice(0, 8)}…
                </Link>{" "}
                is being recorded in your call history.
              </>
            ) : (
              "A call record appears in Calls once connected."
            )}
          </CardDescription>
        </CardHeader>
        <CardContent className="flex flex-col gap-4">
          <div className="flex flex-wrap items-center gap-2">
            {connected ? (
              <>
                <Button variant="outline" onClick={() => sendControl("barge_in")}>
                  Interrupt (barge-in)
                </Button>
                <Button variant="outline" onClick={() => sendControl("hangup")}>
                  Hang up
                </Button>
              </>
            ) : (
              <Button onClick={() => void start()} disabled={status === "connecting"}>
                {status === "connecting" ? "Connecting…" : "Start test call"}
              </Button>
            )}
            <Button variant="outline" onClick={toggleListening} disabled={!connected}>
              {listening ? "⏹ Stop & send" : sttServer ? "🎙️ Record" : "🎤 Speak"}
            </Button>
            <span className="text-xs text-muted-foreground">
              {sttServer ? "server STT" : "browser STT"}
            </span>
            {serverAudio ? (
              <span className="text-sm text-muted-foreground">🔊 Native voice (server TTS)</span>
            ) : (
              <label className="flex items-center gap-2 text-sm text-muted-foreground">
                <input
                  type="checkbox"
                  checked={speakResponses}
                  onChange={(event) => setSpeakResponses(event.target.checked)}
                />
                Speak responses
              </label>
            )}
          </div>

          {listening ? (
            <Alert>
              🎙️ Listening in {language.toUpperCase()} — say your whole sentence, then tap{" "}
              <strong>Stop &amp; send</strong>. Your words appear live in the box below.
            </Alert>
          ) : null}

          <div
            ref={transcriptRef}
            className="h-72 overflow-y-auto rounded-xl border border-border p-3 text-sm"
            aria-live="polite"
          >
            {captions.length === 0 ? (
              <p className="text-muted-foreground">
                The conversation transcript will appear here, newest at the bottom.
              </p>
            ) : (
              <ul className="flex flex-col gap-2">
                {captions.map((caption, index) => (
                  <li key={index} className="flex flex-col">
                    <span className="text-xs font-medium text-muted-foreground">
                      {caption.role === "AGENT" ? "Agent" : "You"}
                      {caption.language ? ` · ${caption.language.toUpperCase()}` : ""}
                    </span>
                    <span>{caption.text}</span>
                  </li>
                ))}
              </ul>
            )}
          </div>

          <form onSubmit={sendTurn} className="flex flex-wrap items-end gap-2">
            <label className="flex flex-col gap-1 text-sm">
              <span className="font-medium">Language</span>
              <select
                value={language}
                onChange={(event) => setLanguage(event.target.value)}
                className="h-9 rounded-md border border-input bg-background px-2 text-sm"
              >
                <option value="uz">Uzbek</option>
                <option value="ru">Russian</option>
                <option value="en">English</option>
              </select>
            </label>
            <input
              value={input}
              onChange={(event) => setInput(event.target.value)}
              placeholder={connected ? "Type what the caller says…" : "Start a call to talk"}
              disabled={!connected}
              className="h-9 min-w-[16rem] flex-1 rounded-md border border-input bg-background px-3 text-sm disabled:opacity-50"
            />
            <Button type="submit" disabled={!connected || !input.trim()}>
              Send
            </Button>
          </form>
        </CardContent>
      </Card>
    </div>
  );
}
