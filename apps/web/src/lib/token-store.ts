import type { AuthTokens } from "@ovozai/contracts";

/**
 * SSR-safe access/refresh token store.
 *
 * Tokens live in a module-level variable (the source of truth for the running
 * tab) and are mirrored to `localStorage` so a page reload re-hydrates the
 * session. Every `localStorage` access is guarded for server rendering and
 * wrapped in try/catch (private mode, blocked storage, quota).
 */

const STORAGE_KEY = "ovozai.auth.tokens";

/** The subset of {@link AuthTokens} we persist. */
export interface StoredTokens {
  accessToken: string;
  refreshToken: string;
}

let memoryTokens: StoredTokens | null = null;
let hydrated = false;
// Set when persisting failed (quota, blocked storage): memory is then the only
// source of truth and must not be overwritten by an empty storage read.
let storageWriteFailed = false;

/** Resolve `localStorage`, or `null` when unavailable (SSR, private mode). */
function getStorage(): Storage | null {
  if (typeof window === "undefined") return null;
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

function readFromStorage(): StoredTokens | null {
  const storage = getStorage();
  if (!storage) return null;
  try {
    const raw = storage.getItem(STORAGE_KEY);
    if (!raw) return null;
    const parsed: unknown = JSON.parse(raw);
    if (
      typeof parsed === "object" &&
      parsed !== null &&
      "accessToken" in parsed &&
      "refreshToken" in parsed &&
      typeof (parsed as Record<string, unknown>).accessToken === "string" &&
      typeof (parsed as Record<string, unknown>).refreshToken === "string"
    ) {
      const value = parsed as Record<"accessToken" | "refreshToken", string>;
      return { accessToken: value.accessToken, refreshToken: value.refreshToken };
    }
    return null;
  } catch {
    return null;
  }
}

function writeToStorage(tokens: StoredTokens): void {
  const storage = getStorage();
  if (!storage) return;
  try {
    storage.setItem(STORAGE_KEY, JSON.stringify(tokens));
    storageWriteFailed = false;
  } catch {
    storageWriteFailed = true;
    // Ignore write failures (quota, private mode): memory remains authoritative.
  }
}

function removeFromStorage(): void {
  const storage = getStorage();
  if (!storage) return;
  try {
    storage.removeItem(STORAGE_KEY);
  } catch {
    // Ignore.
  }
}

/**
 * Current tokens. When `localStorage` is available it is re-read on every call
 * so a refresh-token rotation done by another tab is picked up immediately
 * (otherwise this tab would later present the rotated-out token, which the API
 * treats as theft and revokes the whole session). Memory is the fallback when
 * storage is unavailable.
 */
export function getTokens(): StoredTokens | null {
  if (getStorage() && !storageWriteFailed) {
    const fromStorage = readFromStorage();
    if (fromStorage || hydrated) {
      memoryTokens = fromStorage;
    }
    hydrated = true;
    return memoryTokens;
  }
  if (!hydrated && memoryTokens === null) {
    memoryTokens = readFromStorage();
    hydrated = true;
  }
  return memoryTokens;
}

/** Replace the stored tokens (accepts the full {@link AuthTokens} pair). */
export function setTokens(tokens: StoredTokens | AuthTokens): void {
  const normalized: StoredTokens = {
    accessToken: tokens.accessToken,
    refreshToken: tokens.refreshToken,
  };
  memoryTokens = normalized;
  hydrated = true;
  writeToStorage(normalized);
}

/** Clear tokens (and the cached session snapshot) from memory and `localStorage`. */
export function clearTokens(): void {
  memoryTokens = null;
  hydrated = true;
  removeFromStorage();
  clearSessionSnapshot();
}

/** `localStorage` key the token pair is persisted under (for `storage` events). */
export const TOKENS_STORAGE_KEY = STORAGE_KEY;

// ---------------------------------------------------------------------------
// Session snapshot: the last known (non-secret) profile — user, active org and
// memberships — so a reload can paint the dashboard instantly and revalidate
// `/auth/me` in the background instead of blocking on it.
// ---------------------------------------------------------------------------

const SNAPSHOT_KEY = "ovozai.auth.session";

export function readSessionSnapshot<T>(): T | null {
  const storage = getStorage();
  if (!storage) return null;
  try {
    const raw = storage.getItem(SNAPSHOT_KEY);
    return raw ? (JSON.parse(raw) as T) : null;
  } catch {
    return null;
  }
}

export function writeSessionSnapshot(snapshot: unknown): void {
  const storage = getStorage();
  if (!storage) return;
  try {
    storage.setItem(SNAPSHOT_KEY, JSON.stringify(snapshot));
  } catch {
    // Best-effort cache.
  }
}

export function clearSessionSnapshot(): void {
  const storage = getStorage();
  if (!storage) return;
  try {
    storage.removeItem(SNAPSHOT_KEY);
  } catch {
    // Ignore.
  }
}

/** The current access token, or `null` when signed out. */
export function getAccessToken(): string | null {
  return getTokens()?.accessToken ?? null;
}

/** The current refresh token, or `null` when signed out. */
export function getRefreshToken(): string | null {
  return getTokens()?.refreshToken ?? null;
}

/** True when a token pair is present. */
export function hasTokens(): boolean {
  return getTokens() !== null;
}
