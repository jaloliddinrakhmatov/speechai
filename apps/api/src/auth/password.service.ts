import { Injectable } from "@nestjs/common";
import * as argon2 from "argon2";

/**
 * Password hashing with **argon2id** (docs/SECURITY.md §2). Uses the library's
 * vetted defaults (memory/time cost tuned for interactive logins). Verification
 * never throws — a malformed/foreign hash simply returns `false`.
 */
/**
 * OWASP Password Storage Cheat Sheet minimum for argon2id (m=19 MiB, t=2, p=1).
 * The library default (m=64 MiB, t=3, p=4) takes ~1 s per login on a
 * fractional-vCPU host, which made sign-in noticeably slow; these parameters
 * keep argon2id's memory-hardness at a fraction of the cost.
 */
const HASH_OPTIONS = {
  type: argon2.argon2id,
  memoryCost: 19_456,
  timeCost: 2,
  parallelism: 1,
} as const;

@Injectable()
export class PasswordService {
  hash(plain: string): Promise<string> {
    return argon2.hash(plain, HASH_OPTIONS);
  }

  /**
   * After a successful verify: a new hash when `hash` was made with different
   * parameters (so it gets upgraded on login), else null.
   */
  async rehashIfNeeded(hash: string, plain: string): Promise<string | null> {
    if (!argon2.needsRehash(hash, HASH_OPTIONS)) return null;
    return this.hash(plain);
  }

  async verify(hash: string, plain: string): Promise<boolean> {
    try {
      return await argon2.verify(hash, plain);
    } catch {
      return false;
    }
  }
}
