"use client";

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import type {
  AuthSession,
  CreateOrganizationRequest,
  LoginRequest,
  MembershipRole,
  MembershipSummary,
  OrganizationDto,
  RegisterRequest,
  UserDto,
} from "@ovozai/contracts";
import { ApiError, setAuthClearedHandler } from "./api-client";
import {
  acceptInvitation as acceptInvitationRequest,
  createOrganization as createOrganizationRequest,
  fetchMe,
  login as loginRequest,
  logout as logoutRequest,
  register as registerRequest,
  switchOrganization as switchOrganizationRequest,
} from "./auth-api";
import {
  TOKENS_STORAGE_KEY,
  clearTokens,
  hasTokens,
  readSessionSnapshot,
  setTokens,
  writeSessionSnapshot,
} from "./token-store";

/** The cached, non-secret part of a session used for instant reloads. */
interface SessionSnapshot {
  user: UserDto;
  activeOrganization: OrganizationDto | null;
  memberships: MembershipSummary[];
}

function isSnapshot(value: unknown): value is SessionSnapshot {
  return (
    typeof value === "object" &&
    value !== null &&
    typeof (value as SessionSnapshot).user === "object" &&
    (value as SessionSnapshot).user !== null &&
    Array.isArray((value as SessionSnapshot).memberships)
  );
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

export type AuthStatus = "loading" | "authenticated" | "anonymous";

export interface AuthContextValue {
  status: AuthStatus;
  user: UserDto | null;
  activeOrganization: OrganizationDto | null;
  memberships: MembershipSummary[];
  /** The caller's role in the active organization, or `null` when orgless. */
  activeRole: MembershipRole | null;
  register: (input: RegisterRequest) => Promise<void>;
  login: (input: LoginRequest) => Promise<void>;
  logout: () => Promise<void>;
  switchOrg: (organizationId: string) => Promise<void>;
  createOrganization: (input: CreateOrganizationRequest) => Promise<void>;
  acceptInvitation: (token: string) => Promise<void>;
  refreshMe: () => Promise<void>;
}

const AuthContext = createContext<AuthContextValue | null>(null);

function roleFor(
  memberships: MembershipSummary[],
  activeOrganization: OrganizationDto | null,
): MembershipRole | null {
  if (!activeOrganization) return null;
  const match = memberships.find((m) => m.organization.id === activeOrganization.id);
  return match?.role ?? null;
}

export function AuthProvider({ children }: { children: ReactNode }) {
  const [status, setStatus] = useState<AuthStatus>("loading");
  const [user, setUser] = useState<UserDto | null>(null);
  const [activeOrganization, setActiveOrganization] = useState<OrganizationDto | null>(null);
  const [memberships, setMemberships] = useState<MembershipSummary[]>([]);

  const resetToAnonymous = useCallback(() => {
    setUser(null);
    setActiveOrganization(null);
    setMemberships([]);
    setStatus("anonymous");
  }, []);

  const applyProfile = useCallback((profile: SessionSnapshot) => {
    setUser(profile.user);
    setActiveOrganization(profile.activeOrganization);
    setMemberships(profile.memberships);
    setStatus("authenticated");
    writeSessionSnapshot({
      user: profile.user,
      activeOrganization: profile.activeOrganization,
      memberships: profile.memberships,
    } satisfies SessionSnapshot);
  }, []);

  const applySession = useCallback(
    (session: AuthSession) => {
      setTokens(session.tokens);
      applyProfile(session);
    },
    [applyProfile],
  );

  // Keep the latest reset handler in a ref so the apiFetch hook registered on
  // mount always calls the current closure.
  const resetRef = useRef(resetToAnonymous);
  resetRef.current = resetToAnonymous;

  useEffect(() => {
    // apiFetch calls this when a 401 cannot be refreshed.
    setAuthClearedHandler(() => {
      resetRef.current();
    });

    let cancelled = false;

    const hydrate = async () => {
      if (!hasTokens()) {
        if (!cancelled) resetToAnonymous();
        return;
      }

      // Paint instantly from the cached profile; `/auth/me` then revalidates in
      // the background instead of blocking the whole dashboard on a round trip.
      const snapshot = readSessionSnapshot<unknown>();
      if (isSnapshot(snapshot)) applyProfile(snapshot);

      // Retry transient failures with backoff (a sleeping free-tier API can take
      // ~50 s to wake). Only a 401 — the session is really gone — signs out.
      for (let attempt = 0; !cancelled; attempt += 1) {
        try {
          const me = await fetchMe();
          if (!cancelled) applyProfile(me);
          return;
        } catch (error) {
          if (cancelled) return;
          if (error instanceof ApiError && (error.status === 401 || error.status === 403)) {
            clearTokens();
            resetToAnonymous();
            return;
          }
          if (attempt >= 6) {
            // Give up quietly if we already show cached data; otherwise fall
            // back to the sign-in screen without discarding the tokens.
            if (!isSnapshot(snapshot)) resetToAnonymous();
            return;
          }
          await sleep(Math.min(1000 * 2 ** attempt, 15_000));
        }
      }
    };

    void hydrate();

    // Another tab signed out (tokens removed) → follow it.
    const onStorage = (event: StorageEvent) => {
      if (event.key === TOKENS_STORAGE_KEY && event.newValue === null) {
        resetRef.current();
      }
    };
    window.addEventListener("storage", onStorage);

    return () => {
      cancelled = true;
      setAuthClearedHandler(null);
      window.removeEventListener("storage", onStorage);
    };
  }, [resetToAnonymous, applyProfile]);

  const register = useCallback(
    async (input: RegisterRequest) => {
      applySession(await registerRequest(input));
    },
    [applySession],
  );

  const login = useCallback(
    async (input: LoginRequest) => {
      applySession(await loginRequest(input));
    },
    [applySession],
  );

  const logout = useCallback(async () => {
    try {
      await logoutRequest();
    } catch {
      // Even if the server call fails, drop the local session.
    }
    clearTokens();
    resetToAnonymous();
  }, [resetToAnonymous]);

  const switchOrg = useCallback(
    async (organizationId: string) => {
      applySession(await switchOrganizationRequest(organizationId));
    },
    [applySession],
  );

  const createOrganization = useCallback(
    async (input: CreateOrganizationRequest) => {
      applySession(await createOrganizationRequest(input));
    },
    [applySession],
  );

  const acceptInvitation = useCallback(
    async (token: string) => {
      applySession(await acceptInvitationRequest(token));
    },
    [applySession],
  );

  const refreshMe = useCallback(async () => {
    applyProfile(await fetchMe());
  }, [applyProfile]);

  const value = useMemo<AuthContextValue>(
    () => ({
      status,
      user,
      activeOrganization,
      memberships,
      activeRole: roleFor(memberships, activeOrganization),
      register,
      login,
      logout,
      switchOrg,
      createOrganization,
      acceptInvitation,
      refreshMe,
    }),
    [
      status,
      user,
      activeOrganization,
      memberships,
      register,
      login,
      logout,
      switchOrg,
      createOrganization,
      acceptInvitation,
      refreshMe,
    ],
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

/** Access the auth context. Throws if used outside {@link AuthProvider}. */
export function useAuth(): AuthContextValue {
  const context = useContext(AuthContext);
  if (!context) {
    throw new Error("useAuth must be used within an AuthProvider");
  }
  return context;
}
