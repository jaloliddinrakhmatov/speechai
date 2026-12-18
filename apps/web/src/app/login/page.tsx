"use client";

import { useEffect, useState, type FormEvent } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { loginRequestSchema } from "@ovozai/contracts";
import { Alert, Button } from "@ovozai/ui";
import { useAuth } from "@/lib/auth-context";
import { describeError, zodFieldErrors, type FieldErrors } from "@/lib/form";
import { livenessUrl } from "@/lib/api";
import { safeNextPath } from "@/lib/safe-redirect";
import { FormField } from "@/components/form-field";
import { AuthShell } from "@/components/landing/auth-shell";

/**
 * Public demo tenant (seeded with SEED_DEMO=true): shown on the sign-in page so
 * visitors can explore without registering. Hide it with
 * NEXT_PUBLIC_HIDE_DEMO_LOGIN=true (e.g. a real production deployment).
 */
const DEMO_CREDENTIALS = { email: "demo@ovozai.uz", password: "ovozai-demo" } as const;
const SHOW_DEMO_LOGIN = process.env.NEXT_PUBLIC_HIDE_DEMO_LOGIN !== "true";

/** Read a safe, same-app redirect target from the `?next=` query parameter. */
function readNextParam(): string {
  if (typeof window === "undefined") return "/dashboard";
  return safeNextPath(
    new URLSearchParams(window.location.search).get("next"),
    window.location.origin,
  );
}

export default function LoginPage() {
  const router = useRouter();
  const { status, login } = useAuth();

  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [fieldErrors, setFieldErrors] = useState<FieldErrors>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [slow, setSlow] = useState(false);

  // Wake the API while the user is typing: a sleeping free-tier backend takes
  // tens of seconds to start, and this hides most of it behind form entry.
  useEffect(() => {
    void fetch(livenessUrl(), { cache: "no-store" }).catch(() => undefined);
  }, []);

  // Surface a hint when sign-in is taking unusually long.
  useEffect(() => {
    if (!submitting) {
      setSlow(false);
      return;
    }
    const timer = setTimeout(() => setSlow(true), 4000);
    return () => clearTimeout(timer);
  }, [submitting]);

  // Already signed in: skip the form.
  useEffect(() => {
    if (status === "authenticated") {
      router.replace(readNextParam());
    }
  }, [status, router]);

  const signIn = async (credentials: { email: string; password: string }) => {
    setFormError(null);
    setFieldErrors({});

    const parsed = loginRequestSchema.safeParse(credentials);
    if (!parsed.success) {
      setFieldErrors(zodFieldErrors(parsed.error));
      return;
    }

    setSubmitting(true);
    try {
      await login(parsed.data);
      router.replace(readNextParam());
    } catch (error) {
      const described = describeError(error);
      setFormError(described.message);
      setFieldErrors(described.fieldErrors);
    } finally {
      setSubmitting(false);
    }
  };

  const onSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    void signIn({ email, password });
  };

  const useDemo = () => {
    setEmail(DEMO_CREDENTIALS.email);
    setPassword(DEMO_CREDENTIALS.password);
    void signIn(DEMO_CREDENTIALS);
  };

  return (
    <AuthShell
      title="Welcome back"
      subtitle="Sign in to your SpeechAI dashboard."
      footer={
        <>
          No account?{" "}
          <Link href="/register" className="font-medium text-white underline underline-offset-4">
            Create one
          </Link>
        </>
      }
    >
      {SHOW_DEMO_LOGIN ? (
        <div className="mb-5 rounded-xl border border-[var(--lp-accent)]/30 bg-[var(--lp-accent)]/[0.07] p-4">
          <p className="text-sm font-medium text-white">Try the live demo</p>
          <p className="mt-1 text-xs text-white/60">
            A sample beauty salon with an AI receptionist, calls and bookings — no sign-up needed.
          </p>
          <dl className="mt-3 grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-xs">
            <dt className="text-white/50">Email</dt>
            <dd className="select-all font-mono text-white">{DEMO_CREDENTIALS.email}</dd>
            <dt className="text-white/50">Password</dt>
            <dd className="select-all font-mono text-white">{DEMO_CREDENTIALS.password}</dd>
          </dl>
          <Button
            type="button"
            variant="outline"
            disabled={submitting}
            onClick={useDemo}
            className="mt-3 w-full rounded-full border-white/20 bg-transparent text-white hover:bg-white/10"
          >
            Sign in with the demo account
          </Button>
        </div>
      ) : null}

      <form className="flex flex-col gap-4" onSubmit={onSubmit} noValidate>
        {formError ? <Alert variant="destructive">{formError}</Alert> : null}

        <FormField
          label="Email"
          type="email"
          name="email"
          autoComplete="email"
          value={email}
          onChange={(e) => setEmail(e.target.value)}
          error={fieldErrors.email}
          required
        />
        <FormField
          label="Password"
          type="password"
          name="password"
          autoComplete="current-password"
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          error={fieldErrors.password}
          required
        />

        <Button type="submit" disabled={submitting} className="mt-1 w-full rounded-full">
          {submitting ? "Signing in…" : "Sign in"}
        </Button>
        {slow ? (
          <p role="status" className="text-center text-xs text-white/50">
            Waking up the server — the first sign-in after a quiet period can take up to a minute.
          </p>
        ) : null}
      </form>
    </AuthShell>
  );
}
