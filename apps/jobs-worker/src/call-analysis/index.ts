import { AnthropicCallAnalyzer, DEFAULT_CALL_ANALYSIS_MODEL } from "./anthropic-analyzer";
import { LocalCallAnalyzer } from "./local-analyzer";
import type { CallAnalyzer } from "./types";

export * from "./types";
export * from "./local-analyzer";
export * from "./anthropic-analyzer";

/**
 * Pick the analyzer from env: `CALL_ANALYSIS_PROVIDER=anthropic|local`
 * (default: anthropic when ANTHROPIC_API_KEY is set, else local) and
 * `CALL_ANALYSIS_MODEL` (default claude-opus-5-5).
 */
export function createCallAnalyzerFromEnv(env: NodeJS.ProcessEnv = process.env): CallAnalyzer {
  const apiKey = env.ANTHROPIC_API_KEY?.trim();
  const provider = env.CALL_ANALYSIS_PROVIDER?.trim() || (apiKey ? "anthropic" : "local");
  if (provider === "anthropic") {
    if (!apiKey) {
      console.warn(
        "[jobs-worker] CALL_ANALYSIS_PROVIDER=anthropic but ANTHROPIC_API_KEY is unset — using the local analyzer",
      );
      return new LocalCallAnalyzer();
    }
    return new AnthropicCallAnalyzer({
      apiKey,
      model: env.CALL_ANALYSIS_MODEL?.trim() || DEFAULT_CALL_ANALYSIS_MODEL,
    });
  }
  if (provider !== "local") {
    console.warn(`[jobs-worker] unknown CALL_ANALYSIS_PROVIDER "${provider}" — using local`);
  }
  return new LocalCallAnalyzer();
}
