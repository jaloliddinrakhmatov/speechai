import { describe, expect, it } from "vitest";
import { parseUzScript, uzScriptStorageKey } from "./uz-script";

describe("uz script preference", () => {
  it("keys the preference per user", () => {
    expect(uzScriptStorageKey("u1")).toBe("speechai:uz-script:u1");
    expect(uzScriptStorageKey(null)).toBe("speechai:uz-script");
  });

  it("defaults to Latin for unknown values", () => {
    expect(parseUzScript("cyrillic")).toBe("cyrillic");
    expect(parseUzScript("latin")).toBe("latin");
    expect(parseUzScript(null)).toBe("latin");
    expect(parseUzScript("klingon")).toBe("latin");
  });
});
