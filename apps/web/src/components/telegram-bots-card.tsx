"use client";

import { useCallback, useEffect, useState, type FormEvent } from "react";
import {
  connectTelegramBotRequestSchema,
  type AgentDto,
  type TelegramBotDto,
  type UpdateTelegramBotRequest,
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
import { listAgents } from "@/lib/agents-api";
import { formatDateTime } from "@/lib/datetime";
import { describeError, zodFieldErrors, type FieldErrors } from "@/lib/form";
import {
  connectTelegramBot,
  disconnectTelegramBot,
  listTelegramBots,
  updateTelegramBot,
} from "@/lib/telegram-bots-api";
import { FormField } from "@/components/form-field";
import { SelectField } from "@/components/select-field";
import { TextareaField } from "@/components/textarea-field";

function TelegramIcon() {
  return (
    <svg viewBox="0 0 24 24" width="20" height="20" fill="currentColor" aria-hidden>
      <path d="M21.9 4.6 18.7 19.7c-.2 1-.9 1.3-1.8.8l-4.9-3.6-2.4 2.3c-.3.3-.5.5-1 .5l.3-5 9.2-8.3c.4-.4-.1-.6-.6-.2L6.2 13.4l-4.9-1.5c-1-.3-1.1-1 .2-1.5L20.6 3c.9-.3 1.6.2 1.3 1.6Z" />
    </svg>
  );
}

function ConnectBotForm({ agents, onConnected }: { agents: AgentDto[]; onConnected: () => void }) {
  const [token, setToken] = useState("");
  const [agentId, setAgentId] = useState("");
  const [greeting, setGreeting] = useState("");
  const [voiceReplies, setVoiceReplies] = useState(false);
  const [fieldErrors, setFieldErrors] = useState<FieldErrors>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    if (!agentId && agents[0]) setAgentId(agents[0].id);
  }, [agents, agentId]);

  const onSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setFormError(null);
    setFieldErrors({});
    const parsed = connectTelegramBotRequestSchema.safeParse({
      token,
      agentId,
      voiceReplies,
      ...(greeting.trim() ? { greeting: greeting.trim() } : {}),
    });
    if (!parsed.success) {
      setFieldErrors(zodFieldErrors(parsed.error));
      return;
    }
    setSubmitting(true);
    try {
      await connectTelegramBot(parsed.data);
      setToken("");
      setGreeting("");
      setVoiceReplies(false);
      onConnected();
    } catch (error) {
      const described = describeError(error);
      setFormError(described.message);
      setFieldErrors(described.fieldErrors);
    } finally {
      setSubmitting(false);
    }
  };

  if (agents.length === 0) {
    return (
      <p className="text-sm text-muted-foreground">
        Create an agent first — the bot needs an agent to answer customers.
      </p>
    );
  }

  return (
    <form className="flex flex-col gap-4 sm:max-w-md" onSubmit={onSubmit} noValidate>
      <ol className="list-decimal space-y-1 pl-5 text-sm text-white/70">
        <li>
          In Telegram, open <b>@BotFather</b>, send{" "}
          <code className="font-mono text-xs">/newbot</code> and follow the steps.
        </li>
        <li>Copy the token it gives you and paste it below.</li>
      </ol>
      <FormField
        label="Bot token"
        name="token"
        type="password"
        value={token}
        onChange={(e) => setToken(e.target.value)}
        error={fieldErrors.token}
        placeholder="123456789:AA…"
        autoComplete="off"
        required
      />
      <SelectField
        label="Agent that answers"
        name="agentId"
        value={agentId}
        onChange={(e) => setAgentId(e.target.value)}
        error={fieldErrors.agentId}
      >
        {agents.map((agent) => (
          <option key={agent.id} value={agent.id}>
            {agent.name}
          </option>
        ))}
      </SelectField>
      <TextareaField
        label="Greeting on /start (optional)"
        name="greeting"
        rows={2}
        value={greeting}
        onChange={(e) => setGreeting(e.target.value)}
        error={fieldErrors.greeting}
        placeholder="Defaults to the agent's greeting"
      />
      <label className="flex cursor-pointer items-start gap-3">
        <input
          type="checkbox"
          className="mt-0.5 h-4 w-4 accent-sky-500"
          checked={voiceReplies}
          onChange={(e) => setVoiceReplies(e.target.checked)}
        />
        <span className="flex flex-col">
          <span className="text-sm">Reply with voice to voice messages</span>
          <span className="text-xs text-muted-foreground">
            Text replies are always sent; this adds a spoken reply (uses TTS credits).
          </span>
        </span>
      </label>
      <div>
        <Button type="submit" disabled={submitting}>
          {submitting ? "Connecting…" : "Connect bot"}
        </Button>
      </div>
      {formError ? <Alert variant="destructive">{formError}</Alert> : null}
    </form>
  );
}

function BotRow({
  bot,
  agents,
  onChanged,
  onError,
}: {
  bot: TelegramBotDto;
  agents: AgentDto[];
  onChanged: () => void;
  onError: (message: string) => void;
}) {
  const [busy, setBusy] = useState(false);
  const [editingGreeting, setEditingGreeting] = useState(false);
  const [greeting, setGreeting] = useState(bot.greeting ?? "");

  const patch = async (input: UpdateTelegramBotRequest) => {
    setBusy(true);
    try {
      await updateTelegramBot(bot.id, input);
      onChanged();
    } catch (err) {
      onError(describeError(err).message);
    } finally {
      setBusy(false);
    }
  };

  const onDisconnect = async () => {
    if (
      !window.confirm(`Disconnect @${bot.username}? Customers will no longer get answers there.`)
    ) {
      return;
    }
    setBusy(true);
    try {
      await disconnectTelegramBot(bot.id);
      onChanged();
    } catch (err) {
      onError(describeError(err).message);
      setBusy(false);
    }
  };

  return (
    <li className="flex flex-col gap-3 rounded-xl border border-border bg-white/[0.015] px-4 py-3">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex min-w-0 flex-col">
          <a
            href={`https://t.me/${bot.username}`}
            target="_blank"
            rel="noreferrer"
            className="truncate text-sm font-medium text-sky-300 hover:underline"
          >
            @{bot.username}
          </a>
          <span className="text-xs text-muted-foreground">
            {bot.displayName ? `${bot.displayName} · ` : ""}
            {bot.lastMessageAt
              ? `last message ${formatDateTime(bot.lastMessageAt)}`
              : "no messages yet"}
          </span>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Badge variant={bot.lastError ? "destructive" : bot.enabled ? "success" : "outline"}>
            {bot.lastError ? "Error" : bot.enabled ? "Active" : "Paused"}
          </Badge>
          <Badge variant="outline" title="How Telegram delivers messages to SpeechAI">
            {bot.mode === "WEBHOOK" ? "Webhook" : "Polling"}
          </Badge>
        </div>
      </div>

      {bot.lastError ? <Alert variant="destructive">{bot.lastError}</Alert> : null}

      <div className="grid gap-3 sm:grid-cols-[minmax(0,240px)_1fr] sm:items-end">
        <SelectField
          label="Agent"
          name={`agent-${bot.id}`}
          value={bot.agentId ?? ""}
          disabled={busy}
          onChange={(e) => void patch({ agentId: e.target.value })}
        >
          {bot.agentId ? null : <option value="">— choose an agent —</option>}
          {agents.map((agent) => (
            <option key={agent.id} value={agent.id}>
              {agent.name}
            </option>
          ))}
        </SelectField>
        <div className="flex flex-wrap items-center gap-x-5 gap-y-2 pb-1.5">
          <label className="flex cursor-pointer items-center gap-2 text-sm">
            <input
              type="checkbox"
              className="h-4 w-4 accent-sky-500"
              checked={bot.enabled}
              disabled={busy}
              onChange={(e) => void patch({ enabled: e.target.checked })}
            />
            Enabled
          </label>
          <label className="flex cursor-pointer items-center gap-2 text-sm">
            <input
              type="checkbox"
              className="h-4 w-4 accent-sky-500"
              checked={bot.voiceReplies}
              disabled={busy}
              onChange={(e) => void patch({ voiceReplies: e.target.checked })}
            />
            Voice replies
          </label>
        </div>
      </div>

      {editingGreeting ? (
        <div className="flex flex-col gap-2">
          <TextareaField
            label="Greeting on /start"
            name={`greeting-${bot.id}`}
            rows={2}
            value={greeting}
            onChange={(e) => setGreeting(e.target.value)}
            placeholder="Empty = the agent's greeting"
          />
          <div className="flex gap-2">
            <Button
              size="sm"
              disabled={busy}
              onClick={() => {
                setEditingGreeting(false);
                void patch({ greeting: greeting.trim() || null });
              }}
            >
              Save greeting
            </Button>
            <Button size="sm" variant="ghost" onClick={() => setEditingGreeting(false)}>
              Cancel
            </Button>
          </div>
        </div>
      ) : (
        <p className="text-xs text-muted-foreground">
          Greeting: {bot.greeting ? `“${bot.greeting}”` : "agent default"}
        </p>
      )}

      <div className="flex flex-wrap gap-2">
        {!editingGreeting ? (
          <Button
            size="sm"
            variant="outline"
            disabled={busy}
            onClick={() => setEditingGreeting(true)}
          >
            Edit greeting
          </Button>
        ) : null}
        <Button
          size="sm"
          variant="ghost"
          className="text-red-400 hover:text-red-300"
          disabled={busy}
          onClick={() => void onDisconnect()}
        >
          Disconnect
        </Button>
      </div>
    </li>
  );
}

/**
 * Telegram AI receptionist: connect the business's OWN bot (BotFather token) so
 * the agent answers customers there 24/7 — text and voice — and books
 * appointments with the same rules as phone calls.
 */
export function TelegramBotsCard() {
  const [bots, setBots] = useState<TelegramBotDto[] | null>(null);
  const [agents, setAgents] = useState<AgentDto[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [showForm, setShowForm] = useState(false);

  const load = useCallback(async () => {
    setError(null);
    try {
      const [botList, agentPage] = await Promise.all([
        listTelegramBots(),
        listAgents({ limit: 100 }),
      ]);
      setBots(botList);
      setAgents(agentPage.data);
    } catch (err) {
      setError(describeError(err).message);
      setBots((prev) => prev ?? []);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const formOpen = showForm || (bots !== null && bots.length === 0);

  return (
    <Card>
      <CardHeader>
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="flex items-start gap-3">
            <span className="grid h-11 w-11 shrink-0 place-items-center rounded-xl bg-sky-500/15 text-sky-300">
              <TelegramIcon />
            </span>
            <div>
              <CardTitle>Telegram bot — AI receptionist</CardTitle>
              <CardDescription>
                Connect your business&apos;s own Telegram bot. The agent answers customers there
                24/7 — text and voice messages — from your knowledge base, and books, reschedules or
                cancels appointments. Chats appear in Calls with a Telegram badge.
              </CardDescription>
            </div>
          </div>
          {bots && bots.length > 0 && !showForm ? (
            <Button variant="outline" size="sm" onClick={() => setShowForm(true)}>
              Add another bot
            </Button>
          ) : null}
        </div>
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        {error ? <Alert variant="destructive">{error}</Alert> : null}
        {bots === null ? (
          <div className="skeleton h-10 w-full" role="status" aria-label="Loading" />
        ) : (
          <>
            {bots.length > 0 ? (
              <ul className="flex flex-col gap-2">
                {bots.map((bot) => (
                  <BotRow
                    key={bot.id}
                    bot={bot}
                    agents={agents}
                    onChanged={() => void load()}
                    onError={setError}
                  />
                ))}
              </ul>
            ) : null}
            {formOpen ? (
              <ConnectBotForm
                agents={agents}
                onConnected={() => {
                  setShowForm(false);
                  void load();
                }}
              />
            ) : null}
          </>
        )}
      </CardContent>
    </Card>
  );
}
