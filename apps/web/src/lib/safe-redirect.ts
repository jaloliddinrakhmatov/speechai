/**
 * Resolve a post-login `?next=` target to a same-origin path, or `/dashboard`.
 * Resolving against the origin also catches tricks a prefix check misses, e.g.
 * `/\evil.com`, which browsers normalize to `//evil.com` (an open redirect).
 */
export function safeNextPath(next: string | null, origin: string): string {
  if (!next || !next.startsWith("/")) return "/dashboard";
  try {
    const url = new URL(next, origin);
    if (url.origin !== origin) return "/dashboard";
    return `${url.pathname}${url.search}${url.hash}`;
  } catch {
    return "/dashboard";
  }
}
