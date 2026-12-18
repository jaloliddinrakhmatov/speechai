import { Injectable } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { DEV_SECRETS_KEY, SecretBox } from "../common/secret-box";
import { Problems } from "../common/problem.exception";

/**
 * Encrypts customer bot tokens at rest (AES-256-GCM, `SECRETS_ENCRYPTION_KEY`).
 * The ciphertext is bound to its organization (AAD), so a token copied onto
 * another tenant's row cannot be decrypted. Outside production a fixed dev key
 * is used when none is configured; production refuses to store tokens without one.
 */
@Injectable()
export class TelegramTokenCrypto {
  private readonly box: SecretBox | null;

  constructor(config: ConfigService) {
    const key = config.get<string>("SECRETS_ENCRYPTION_KEY")?.trim();
    const production = config.get<string>("NODE_ENV") === "production";
    this.box = key ? new SecretBox(key) : production ? null : new SecretBox(DEV_SECRETS_KEY);
  }

  get configured(): boolean {
    return this.box !== null;
  }

  encrypt(token: string, organizationId: string): string {
    return this.require().encrypt(token, `telegram-bot:${organizationId}`);
  }

  decrypt(ciphertext: string, organizationId: string): string {
    return this.require().decrypt(ciphertext, `telegram-bot:${organizationId}`);
  }

  private require(): SecretBox {
    if (!this.box) {
      throw Problems.unprocessable(
        "Telegram bots are not configured on the server (set SECRETS_ENCRYPTION_KEY).",
      );
    }
    return this.box;
  }
}
