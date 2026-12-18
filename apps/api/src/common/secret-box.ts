import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";

/**
 * Authenticated encryption (AES-256-GCM) for secrets stored at rest — e.g. an
 * organization's Telegram bot token. Ciphertext format (all base64url):
 *
 *   v1.<12-byte IV>.<16-byte auth tag>.<ciphertext>
 *
 * The key comes from `SECRETS_ENCRYPTION_KEY`: 32 bytes as 64 hex chars or
 * base64/base64url, or — for convenience — any other string, which is stretched
 * with SHA-256 (use a long random value). Rotating the key makes existing
 * ciphertexts undecryptable (reconnect the bots).
 *
 * `aad` (associated data) binds a ciphertext to its owner (e.g. the row's org),
 * so a ciphertext copied onto another tenant's row fails to decrypt.
 */
const VERSION = "v1";
const IV_BYTES = 12;
const TAG_BYTES = 16;

/** Dev-only fallback so local setups work without configuring a key. */
export const DEV_SECRETS_KEY = "dev-insecure-secrets-encryption-key-change-me";

export function deriveSecretKey(material: string): Buffer {
  const trimmed = material.trim();
  if (/^[0-9a-fA-F]{64}$/.test(trimmed)) return Buffer.from(trimmed, "hex");
  if (/^[A-Za-z0-9+/_-]{43}=?$/.test(trimmed)) {
    const decoded = Buffer.from(trimmed, "base64url");
    if (decoded.length === 32) return decoded;
  }
  return createHash("sha256").update(trimmed, "utf8").digest();
}

export class SecretBox {
  private readonly key: Buffer;

  constructor(keyMaterial: string) {
    if (!keyMaterial.trim()) throw new Error("SecretBox requires a non-empty key");
    this.key = deriveSecretKey(keyMaterial);
  }

  encrypt(plaintext: string, aad?: string): string {
    const iv = randomBytes(IV_BYTES);
    const cipher = createCipheriv("aes-256-gcm", this.key, iv);
    if (aad) cipher.setAAD(Buffer.from(aad, "utf8"));
    const ciphertext = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
    const tag = cipher.getAuthTag();
    return [VERSION, iv, tag, ciphertext]
      .map((p) => (typeof p === "string" ? p : p.toString("base64url")))
      .join(".");
  }

  /** Throws on a wrong key, wrong `aad`, or any tampering (GCM auth failure). */
  decrypt(token: string, aad?: string): string {
    const [version, ivB64, tagB64, dataB64] = token.split(".");
    if (version !== VERSION || !ivB64 || !tagB64 || dataB64 === undefined) {
      throw new Error("Unsupported secret ciphertext format");
    }
    const iv = Buffer.from(ivB64, "base64url");
    const tag = Buffer.from(tagB64, "base64url");
    if (iv.length !== IV_BYTES || tag.length !== TAG_BYTES) {
      throw new Error("Malformed secret ciphertext");
    }
    const decipher = createDecipheriv("aes-256-gcm", this.key, iv);
    if (aad) decipher.setAAD(Buffer.from(aad, "utf8"));
    decipher.setAuthTag(tag);
    return Buffer.concat([
      decipher.update(Buffer.from(dataB64, "base64url")),
      decipher.final(),
    ]).toString("utf8");
  }
}
