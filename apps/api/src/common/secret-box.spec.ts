import { randomBytes } from "node:crypto";
import { describe, expect, it } from "vitest";
import { SecretBox, deriveSecretKey } from "./secret-box";

describe("SecretBox (AES-256-GCM)", () => {
  const box = new SecretBox(randomBytes(32).toString("hex"));
  const token = "123456789:AAH-example_bot_token_value_0123456789";

  it("round-trips a secret and never contains the plaintext", () => {
    const sealed = box.encrypt(token, "telegram-bot:org-1");
    expect(sealed.startsWith("v1.")).toBe(true);
    expect(sealed).not.toContain(token);
    expect(box.decrypt(sealed, "telegram-bot:org-1")).toBe(token);
  });

  it("uses a fresh IV per encryption", () => {
    expect(box.encrypt(token)).not.toBe(box.encrypt(token));
  });

  it("rejects a ciphertext bound to another owner (AAD)", () => {
    const sealed = box.encrypt(token, "telegram-bot:org-1");
    expect(() => box.decrypt(sealed, "telegram-bot:org-2")).toThrow();
  });

  it("rejects tampering and a wrong key", () => {
    const sealed = box.encrypt(token, "a");
    const parts = sealed.split(".");
    const data = Buffer.from(parts[3]!, "base64url");
    data[0] = (data[0] ?? 0) ^ 0xff;
    parts[3] = data.toString("base64url");
    expect(() => box.decrypt(parts.join("."), "a")).toThrow();
    expect(() => new SecretBox("another-key-material-entirely").decrypt(sealed, "a")).toThrow();
    expect(() => box.decrypt("not-a-ciphertext")).toThrow(/format/);
  });

  it("derives 32-byte keys from hex, base64 or a passphrase", () => {
    const raw = randomBytes(32);
    expect(deriveSecretKey(raw.toString("hex")).equals(raw)).toBe(true);
    expect(deriveSecretKey(raw.toString("base64url")).equals(raw)).toBe(true);
    expect(deriveSecretKey("a long random passphrase").length).toBe(32);
  });
});
