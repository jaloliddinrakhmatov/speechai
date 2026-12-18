import { lookup as dnsLookup } from "node:dns/promises";
import { BlockList, isIP } from "node:net";

/**
 * SSRF guard for outbound webhooks: a tenant-controlled URL must not reach the
 * worker's own network (loopback, RFC 1918, link-local / cloud metadata, CGNAT,
 * IPv6 ULA, …). Every address the hostname resolves to must be public.
 *
 * Known limit: `fetch` resolves the name again, so a DNS-rebinding attacker with
 * a very short TTL could still race this check. Pinning the resolved IP needs a
 * custom undici dispatcher (not a dependency here) — tracked in docs/SECURITY.md.
 */
// Separate lists: Node's BlockList matches IPv4 lookups against IPv4-mapped
// IPv6 rules too, so a single list with ::ffff:0:0/96 would block every IPv4.
const blocked4 = new BlockList();
const blocked6 = new BlockList();
for (const [net, prefix] of [
  ["0.0.0.0", 8], // "this" network
  ["10.0.0.0", 8], // RFC 1918
  ["100.64.0.0", 10], // CGNAT (RFC 6598)
  ["127.0.0.0", 8], // loopback
  ["169.254.0.0", 16], // link-local, incl. 169.254.169.254 cloud metadata
  ["172.16.0.0", 12], // RFC 1918
  ["192.0.0.0", 24], // IETF protocol assignments
  ["192.0.2.0", 24], // TEST-NET-1
  ["192.168.0.0", 16], // RFC 1918
  ["198.18.0.0", 15], // benchmarking
  ["198.51.100.0", 24], // TEST-NET-2
  ["203.0.113.0", 24], // TEST-NET-3
  ["224.0.0.0", 4], // multicast
  ["240.0.0.0", 4], // reserved + broadcast
] as const) {
  blocked4.addSubnet(net, prefix, "ipv4");
}
for (const [net, prefix] of [
  ["::", 128], // unspecified
  ["::1", 128], // loopback
  ["::ffff:0:0", 96], // IPv4-mapped (could smuggle a private v4)
  ["64:ff9b:1::", 48], // local-use NAT64
  ["2001:db8::", 32], // documentation
  ["fc00::", 7], // unique local (incl. fd00:ec2::254 metadata)
  ["fe80::", 10], // link-local
  ["fec0::", 10], // site-local (deprecated)
  ["ff00::", 8], // multicast
] as const) {
  blocked6.addSubnet(net, prefix, "ipv6");
}

/** True when `address` is a literal IP in a non-public range. */
export function isPrivateAddress(address: string): boolean {
  const family = isIP(address);
  if (family === 4) return blocked4.check(address, "ipv4");
  if (family === 6) return blocked6.check(address, "ipv6");
  return true; // not an IP literal → refuse rather than guess
}

/** The target is not allowed (terminal — retrying won't help). */
export class UnsafeWebhookTargetError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "UnsafeWebhookTargetError";
  }
}

export type HostLookup = (hostname: string) => Promise<Array<{ address: string }>>;

const defaultLookup: HostLookup = (hostname) => dnsLookup(hostname, { all: true, verbatim: true });

export interface WebhookTargetOptions {
  /** Skip the private-address check (local dev only: WEBHOOK_ALLOW_PRIVATE_HOSTS=true). */
  allowPrivateHosts?: boolean;
  lookup?: HostLookup;
}

/**
 * Throws `UnsafeWebhookTargetError` when the URL isn't http(s), carries
 * credentials, or resolves to any non-public address. DNS failures are thrown
 * as-is (transient → the delivery is retried).
 */
export async function assertSafeWebhookTarget(
  rawUrl: string,
  options: WebhookTargetOptions = {},
): Promise<void> {
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    throw new UnsafeWebhookTargetError("invalid webhook URL");
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") {
    throw new UnsafeWebhookTargetError(`unsupported URL scheme ${url.protocol}`);
  }
  if (url.username || url.password) {
    throw new UnsafeWebhookTargetError("webhook URL must not contain credentials");
  }
  if (options.allowPrivateHosts) return;

  const host = url.hostname.replace(/^\[|\]$/g, "");
  const addresses = isIP(host)
    ? [host]
    : (await (options.lookup ?? defaultLookup)(host)).map((a) => a.address);
  if (addresses.length === 0) {
    throw new Error(`webhook host ${host} did not resolve`);
  }
  const bad = addresses.find(isPrivateAddress);
  if (bad) {
    throw new UnsafeWebhookTargetError(
      `webhook host ${host} resolves to a non-public address (${bad})`,
    );
  }
}
