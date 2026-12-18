import { describe, expect, it } from "vitest";
import { callAnalysisResultSchema } from "@ovozai/contracts";
import { analyzeLocally, normalize } from "./local-analyzer";
import type { CallAnalysisInput, CallFacts } from "./types";
import { reconcileOutcome } from "./types";

const NO_FACTS: CallFacts = {
  booked: false,
  rescheduled: false,
  canceled: false,
  transferred: false,
  toolsInvoked: [],
  toolFailures: 0,
};

function input(overrides: Partial<CallAnalysisInput> = {}): CallAnalysisInput {
  return {
    callId: "c1",
    language: "UZ",
    status: "COMPLETED",
    durationSec: 60,
    endedReason: null,
    knownCustomerName: null,
    turns: [],
    facts: NO_FACTS,
    ...overrides,
  };
}

describe("analyzeLocally", () => {
  it("uses booking records as ground truth (BOOKED) and scores it well", () => {
    const result = analyzeLocally(
      input({
        turns: [
          { role: "AGENT", text: "Assalomu alaykum!" },
          { role: "CALLER", text: "Ertaga soat 10 ga yozilmoqchiman, ismim Aziz" },
          { role: "AGENT", text: "Band qildim." },
          { role: "CALLER", text: "Rahmat, zo‘r!" },
        ],
        facts: { ...NO_FACTS, booked: true },
      }),
    );
    expect(callAnalysisResultSchema.parse(result)).toEqual(result);
    expect(result.outcome).toBe("BOOKED");
    expect(result.intent).toBe("BOOKING");
    expect(result.sentiment).toBe("POSITIVE");
    expect(result.customerName).toBe("Aziz");
    expect(result.qualityScore).toBeGreaterThanOrEqual(85);
    expect(result.followUpNeeded).toBe(false);
    expect(result.summary).toContain("Mijoz");
    expect(result.summary).toContain("uchrashuv band qilindi");
  });

  it("flags a negative Russian complaint as UNRESOLVED-ish with a follow-up", () => {
    const result = analyzeLocally(
      input({
        language: "RU",
        turns: [
          { role: "CALLER", text: "Я недоволен, у меня жалоба на обслуживание, это ужасно" },
          { role: "AGENT", text: "Извините." },
        ],
      }),
    );
    expect(result.sentiment).toBe("NEGATIVE");
    expect(result.intent).toBe("COMPLAINT");
    expect(result.followUpNeeded).toBe(true);
    expect(result.followUpNote).toBe("Перезвоните клиенту.");
    expect(result.qualityScore).toBeLessThan(70);
  });

  it("marks an unmet booking request as UNRESOLVED", () => {
    const result = analyzeLocally(
      input({
        language: "EN",
        turns: [
          { role: "CALLER", text: "I want to book an appointment for Friday" },
          { role: "AGENT", text: "Sorry, that slot is taken." },
        ],
      }),
    );
    expect(result.intent).toBe("BOOKING");
    expect(result.outcome).toBe("UNRESOLVED");
    expect(result.followUpNeeded).toBe(true);
  });

  it("detects price inquiries and answers", () => {
    const result = analyzeLocally(
      input({
        turns: [
          { role: "CALLER", text: "Tish oqartirish narxi qancha?" },
          { role: "AGENT", text: "500 ming so‘m." },
        ],
      }),
    );
    expect(result.intent).toBe("PRICE_INQUIRY");
    expect(result.outcome).toBe("ANSWERED");
    expect(result.sentiment).toBe("NEUTRAL");
  });

  it("treats a transferred call as TRANSFERRED and prefers the name on file", () => {
    const result = analyzeLocally(
      input({
        status: "TRANSFERRED",
        knownCustomerName: "Dilnoza",
        turns: [
          { role: "CALLER", text: "Operator bilan gaplashmoqchiman" },
          { role: "AGENT", text: "Ulayman" },
        ],
      }),
    );
    expect(result.outcome).toBe("TRANSFERRED");
    expect(result.customerName).toBe("Dilnoza");
  });

  it("normalizes Uzbek apostrophe variants", () => {
    expect(normalize("Zoʻr Oʼzgartir")).toBe("zo'r o'zgartir");
  });
});

describe("reconcileOutcome", () => {
  const base = analyzeLocally(input({ turns: [{ role: "CALLER", text: "salom" }] }));

  it("records beat the model", () => {
    expect(
      reconcileOutcome(
        { ...base, outcome: "ANSWERED" },
        { ...NO_FACTS, canceled: true },
        "COMPLETED",
      ),
    ).toBe("CANCELED");
  });

  it("downgrades an unbacked BOOKED claim", () => {
    expect(
      reconcileOutcome({ ...base, outcome: "BOOKED", intent: "BOOKING" }, NO_FACTS, "COMPLETED"),
    ).toBe("UNRESOLVED");
    expect(
      reconcileOutcome({ ...base, outcome: "TRANSFERRED", intent: "INFO" }, NO_FACTS, "COMPLETED"),
    ).toBe("ANSWERED");
  });

  it("keeps non-evidence outcomes from the model", () => {
    expect(reconcileOutcome({ ...base, outcome: "UNRESOLVED" }, NO_FACTS, "COMPLETED")).toBe(
      "UNRESOLVED",
    );
  });
});
