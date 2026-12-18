"use client";

import { useCallback, useEffect, useState } from "react";
import type { UzScript } from "@ovozai/contracts";

const KEY_PREFIX = "speechai:uz-script";

/** localStorage key for a user's preferred Uzbek script (per user). */
export function uzScriptStorageKey(userId: string | null | undefined): string {
  return userId ? `${KEY_PREFIX}:${userId}` : KEY_PREFIX;
}

export function parseUzScript(value: string | null | undefined): UzScript {
  return value === "cyrillic" ? "cyrillic" : "latin";
}

/** The user's Latin/Cyrillic preference for Uzbek text, persisted in localStorage. */
export function useUzScript(userId: string | null | undefined): [UzScript, (s: UzScript) => void] {
  const key = uzScriptStorageKey(userId);
  const [script, setScriptState] = useState<UzScript>("latin");

  useEffect(() => {
    try {
      setScriptState(parseUzScript(window.localStorage.getItem(key)));
    } catch {
      // Storage unavailable (private mode): keep the default.
    }
  }, [key]);

  const setScript = useCallback(
    (next: UzScript) => {
      setScriptState(next);
      try {
        window.localStorage.setItem(key, next);
      } catch {
        // Not persisted; the choice still applies for this page view.
      }
    },
    [key],
  );

  return [script, setScript];
}
