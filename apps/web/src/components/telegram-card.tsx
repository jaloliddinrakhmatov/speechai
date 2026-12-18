"use client";

import { useCallback, useEffect, useState } from "react";
import {
  roleSatisfies,
  type TelegramLinkResponse,
  type TelegramSettings,
  type TelegramStatusDto,
} from "@ovozai/contracts";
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
import { useAuth } from "@/lib/auth-context";
import { describeError } from "@/lib/form";
import { formatDateTime } from "@/lib/datetime";
import {
  createTelegramLink,
  disconnectTelegram,
  getTelegramStatus,
  sendTelegramTest,
  updateTelegramSettings,
  verifyTelegramLink,
} from "@/lib/notifications-api";

const TOGGLES: Array<{ key: keyof TelegramSettings; label: string; hint: string }> = [
  {
    key: "notifyAppointments",
    label: "Appointments",
    hint: "Booked, rescheduled or cancelled — by the AI agent or the dashboard.",
  },
  { key: "notifyTransfers", label: "Transfers", hint: "A call was handed off to a human." },
  {
    key: "notifyCallAlerts",
    label: "Call alerts",
    hint: "AI analysis found a negative caller, low quality (< 50) or a needed follow-up.",
  },
];

function TelegramIcon() {
  return (
    <svg viewBox="0 0 24 24" width="18" height="18" fill="currentColor" aria-hidden>
      <path d="M21.9 4.6 18.7 19.7c-.2 1-.9 1.3-1.8.8l-4.9-3.6-2.4 2.3c-.3.3-.5.5-1 .5l.3-5 9.2-8.3c.4-.4-.1-.6-.6-.2L6.2 13.4l-4.9-1.5c-1-.3-1.1-1 .2-1.5L20.6 3c.9-.3 1.6.2 1.3 1.6Z" />
    </svg>
  );
}

/** Telegram notifications: connect a chat via deep link, event toggles, test, disconnect. */
export function TelegramCard() {
  const { activeRole } = useAuth();
  const canManage = activeRole ? roleSatisfies(activeRole, "ADMIN") : false;

  const [status, setStatus] = useState<TelegramStatusDto | null>(null);
  const [link, setLink] = useState<TelegramLinkResponse | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [info, setInfo] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      setStatus(await getTelegramStatus());
    } catch (err) {
      setError(describeError(err).message);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const run = async (label: string, fn: () => Promise<void>) => {
    setError(null);
    setInfo(null);
    setBusy(label);
    try {
      await fn();
    } catch (err) {
      setError(describeError(err).message);
    } finally {
      setBusy(null);
    }
  };

  const onConnect = () =>
    run("link", async () => {
      setLink(await createTelegramLink());
    });

  const onVerify = () =>
    run("verify", async () => {
      const res = await verifyTelegramLink();
      setStatus(res.status);
      if (res.connected) {
        setLink(null);
        setInfo("Connected. A confirmation message was sent to the chat.");
      } else if (res.reason === "expired") {
        setLink(null);
        setError("That link expired. Generate a new one.");
      } else if (res.reason === "no_pending_link") {
        setLink(null);
        setError("No pending link. Click “Connect Telegram” first.");
      } else {
        setInfo("Not seen yet — open the link, press Start in Telegram, then verify again.");
      }
    });

  const onToggle = (key: keyof TelegramSettings, value: boolean) =>
    run(`toggle-${key}`, async () => {
      setStatus(await updateTelegramSettings({ [key]: value }));
    });

  const onTest = () =>
    run("test", async () => {
      const res = await sendTelegramTest();
      if (res.delivered) setInfo("Test message sent.");
      else setError("Telegram did not accept the message (was the bot removed from the chat?).");
    });

  const onDisconnect = () =>
    run("disconnect", async () => {
      await disconnectTelegram();
      setLink(null);
      await load();
    });

  const connected = status?.connected ?? false;

  return (
    <Card>
      <CardHeader>
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="flex items-start gap-3">
            <span className="grid h-9 w-9 shrink-0 place-items-center rounded-xl bg-sky-500/15 text-sky-300">
              <TelegramIcon />
            </span>
            <div>
              <CardTitle>Telegram</CardTitle>
              <CardDescription>
                Get bookings, transfers and call alerts in a Telegram chat or group (messages are in
                Uzbek).
              </CardDescription>
            </div>
          </div>
          {status ? (
            <Badge variant={connected ? "success" : "outline"}>
              {connected ? "Connected" : status.configured ? "Not connected" : "Unavailable"}
            </Badge>
          ) : null}
        </div>
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        {error ? <Alert variant="destructive">{error}</Alert> : null}
        {info ? <Alert variant="success">{info}</Alert> : null}

        {!status ? (
          <div className="skeleton h-10 w-full" role="status" aria-label="Loading" />
        ) : !status.configured ? (
          <p className="text-sm text-muted-foreground">
            Telegram isn’t configured on this server. An operator must set{" "}
            <code className="font-mono text-xs">TELEGRAM_BOT_TOKEN</code> and{" "}
            <code className="font-mono text-xs">TELEGRAM_BOT_USERNAME</code>.
          </p>
        ) : (
          <>
            {connected && status.chat ? (
              <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border bg-white/[0.02] px-4 py-3">
                <div className="flex flex-col">
                  <span className="text-sm font-medium">
                    {status.chat.title ?? "Telegram chat"}
                    {status.chat.username ? (
                      <span className="ml-1 text-muted-foreground">@{status.chat.username}</span>
                    ) : null}
                  </span>
                  <span className="text-xs text-muted-foreground">
                    {status.chat.type === "private" ? "Private chat" : "Group"} · connected{" "}
                    {formatDateTime(status.chat.connectedAt)} · via @{status.botUsername}
                  </span>
                </div>
                {canManage ? (
                  <div className="flex flex-wrap gap-2">
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={busy !== null}
                      onClick={() => void onTest()}
                    >
                      {busy === "test" ? "Sending…" : "Send test"}
                    </Button>
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={busy !== null}
                      onClick={() => void onConnect()}
                    >
                      Change chat
                    </Button>
                    <Button
                      size="sm"
                      variant="ghost"
                      className="text-red-400 hover:text-red-300"
                      disabled={busy !== null}
                      onClick={() => void onDisconnect()}
                    >
                      Disconnect
                    </Button>
                  </div>
                ) : null}
              </div>
            ) : canManage && !link ? (
              <div>
                <Button disabled={busy !== null} onClick={() => void onConnect()}>
                  {busy === "link" ? "Generating…" : "Connect Telegram"}
                </Button>
              </div>
            ) : !canManage ? (
              <p className="text-sm text-muted-foreground">
                An admin can connect a Telegram chat for this organization.
              </p>
            ) : null}

            {link ? (
              <div className="flex flex-col gap-3 rounded-xl border border-sky-400/25 bg-sky-400/[0.05] px-4 py-4">
                <ol className="list-decimal space-y-1 pl-5 text-sm text-white/80">
                  <li>
                    Open the link in Telegram and press <b>Start</b> — or add the bot to a group to
                    notify your whole team.
                  </li>
                  <li>Come back here and click “I pressed Start — verify”.</li>
                </ol>
                <div className="flex flex-wrap gap-2">
                  <a
                    href={link.deepLink}
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex h-9 items-center justify-center rounded-md bg-sky-500 px-3 text-sm font-medium text-white transition-colors hover:bg-sky-400"
                  >
                    Open in Telegram
                  </a>
                  <a
                    href={link.groupDeepLink}
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex h-9 items-center justify-center rounded-md border border-input px-3 text-sm font-medium transition-colors hover:bg-accent"
                  >
                    Add to a group
                  </a>
                  <Button disabled={busy !== null} onClick={() => void onVerify()}>
                    {busy === "verify" ? "Checking…" : "I pressed Start — verify"}
                  </Button>
                </div>
                <p className="break-all font-mono text-xs text-muted-foreground">
                  {link.deepLink} · expires {formatDateTime(link.expiresAt)}
                </p>
              </div>
            ) : null}

            <fieldset className="flex flex-col gap-2" disabled={!canManage || busy !== null}>
              <legend className="mb-1 text-xs uppercase tracking-wide text-muted-foreground">
                Send me
              </legend>
              {TOGGLES.map((toggle) => (
                <label
                  key={toggle.key}
                  className="flex cursor-pointer items-start gap-3 rounded-lg px-1 py-1.5"
                >
                  <input
                    type="checkbox"
                    className="mt-0.5 h-4 w-4 accent-sky-500"
                    checked={status.settings[toggle.key]}
                    onChange={(e) => void onToggle(toggle.key, e.target.checked)}
                  />
                  <span className="flex flex-col">
                    <span className="text-sm">{toggle.label}</span>
                    <span className="text-xs text-muted-foreground">{toggle.hint}</span>
                  </span>
                </label>
              ))}
            </fieldset>
          </>
        )}
      </CardContent>
    </Card>
  );
}
