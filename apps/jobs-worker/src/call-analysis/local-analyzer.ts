import type { CallAnalysisResult, CallIntent, CallOutcome, CallSentiment } from "@ovozai/contracts";
import {
  groundTruthOutcome,
  type CallAnalysisInput,
  type CallAnalyzer,
  type CallLanguage,
} from "./types";

export const LOCAL_ANALYZER_MODEL = "local-heuristic-v1";

/** Lowercase + unify the many Uzbek apostrophe variants (ʻ ʼ ’ ‘ `) to "'". */
export function normalize(text: string): string {
  return text.toLowerCase().replace(/[ʻʼ’‘`]/g, "'");
}

function countHits(text: string, words: readonly string[]): number {
  return words.reduce((n, w) => (text.includes(w) ? n + 1 : n), 0);
}

const NEGATIVE = [
  // uz
  "yomon",
  "norozi",
  "shikoyat",
  "jahl",
  "xafa",
  "afsus",
  "ishlamayapti",
  "kechikdi",
  "dahshat",
  "noto'g'ri",
  "bo'lmaydi",
  "hech kim",
  "qo'pol",
  // ru
  "плохо",
  "ужасн",
  "недовол",
  "жалоб",
  "безобраз",
  "отвратит",
  "разочаров",
  "не работает",
  "грубо",
  "кошмар",
  // en
  "terrible",
  "awful",
  "angry",
  "complain",
  "disappointed",
  "unacceptable",
  "worst",
  "rude",
  "not working",
  "bad service",
] as const;

const POSITIVE = [
  // uz
  "rahmat",
  "raxmat",
  "zo'r",
  "ajoyib",
  "mamnun",
  "barakalla",
  "juda yaxshi",
  "yoqdi",
  // ru
  "спасибо",
  "отлично",
  "замечательно",
  "супер",
  "благодарю",
  "прекрасно",
  // en
  "thank",
  "great",
  "perfect",
  "excellent",
  "awesome",
  "wonderful",
] as const;

const INTENT_KEYWORDS: Array<[CallIntent, readonly string[]]> = [
  ["COMPLAINT", ["shikoyat", "norozi", "жалоб", "недовол", "complain", "complaint"]],
  ["CANCEL", ["bekor", "отмен", "cancel"]],
  [
    "RESCHEDULE",
    [
      "ko'chir",
      "boshqa vaqt",
      "o'zgartir",
      "перенес",
      "перенос",
      "reschedul",
      "move my",
      "change my",
    ],
  ],
  [
    "PRICE_INQUIRY",
    [
      "narx",
      "qancha",
      "necha pul",
      "to'lov",
      "цен",
      "стоимост",
      "сколько стоит",
      "price",
      "cost",
      "how much",
    ],
  ],
  [
    "BOOKING",
    [
      "yozil",
      "band qil",
      "qabul",
      "uchrashuv",
      "запис",
      "приём",
      "прием",
      "book",
      "appointment",
      "schedule",
    ],
  ],
];

const NAME_PATTERNS: RegExp[] = [
  /\bismim\s+([a-zа-яё'ʻ’-]{2,30})/i,
  /меня зовут\s+([a-zа-яё-]{2,30})/i,
  /\bmy name is\s+([a-z'-]{2,30})/i,
];

const SUMMARY_PREFIX: Record<CallLanguage, string> = {
  UZ: "Mijoz",
  RU: "Клиент",
  EN: "Caller",
};

const OUTCOME_TEXT: Record<CallLanguage, Record<CallOutcome, string>> = {
  UZ: {
    BOOKED: "uchrashuv band qilindi",
    RESCHEDULED: "uchrashuv vaqti o'zgartirildi",
    CANCELED: "uchrashuv bekor qilindi",
    ANSWERED: "savoliga javob berildi",
    TRANSFERRED: "operatorga yo'naltirildi",
    UNRESOLVED: "masala hal bo'lmadi",
    ABANDONED: "qo'ng'iroq uzildi",
  },
  RU: {
    BOOKED: "запись оформлена",
    RESCHEDULED: "запись перенесена",
    CANCELED: "запись отменена",
    ANSWERED: "на вопрос ответили",
    TRANSFERRED: "переведён на оператора",
    UNRESOLVED: "вопрос не решён",
    ABANDONED: "звонок прерван",
  },
  EN: {
    BOOKED: "appointment booked",
    RESCHEDULED: "appointment rescheduled",
    CANCELED: "appointment canceled",
    ANSWERED: "question answered",
    TRANSFERRED: "transferred to a human",
    UNRESOLVED: "request not resolved",
    ABANDONED: "call abandoned",
  },
};

const FOLLOW_UP_NOTE: Record<CallLanguage, string> = {
  UZ: "Mijoz bilan qayta bog'laning.",
  RU: "Перезвоните клиенту.",
  EN: "Call the customer back.",
};

function truncate(text: string, max: number): string {
  const clean = text.replace(/\s+/g, " ").trim();
  return clean.length > max ? `${clean.slice(0, max - 1).trimEnd()}…` : clean;
}

function capitalize(word: string): string {
  return word.charAt(0).toUpperCase() + word.slice(1);
}

/**
 * Deterministic, dependency-free analyzer (no API key, no network): outcome
 * from server records/status, keyword sentiment + intent for uz/ru/en, summary =
 * the caller's first request, and a rule-based quality score. Used in dev/tests
 * and as the default when no ANTHROPIC_API_KEY is configured.
 */
export class LocalCallAnalyzer implements CallAnalyzer {
  readonly name = "local";
  readonly model = LOCAL_ANALYZER_MODEL;

  async analyze(input: CallAnalysisInput): Promise<{ result: CallAnalysisResult; model: string }> {
    return { result: analyzeLocally(input), model: this.model };
  }
}

export function analyzeLocally(input: CallAnalysisInput): CallAnalysisResult {
  const callerTurns = input.turns.filter((t) => t.role === "CALLER" && t.text.trim());
  const agentTurns = input.turns.filter((t) => t.role === "AGENT" && t.text.trim());
  const callerText = normalize(callerTurns.map((t) => t.text).join(" \n "));
  const { facts } = input;

  // Sentiment: negative words weigh double (politeness words are cheap).
  const score = countHits(callerText, POSITIVE) - 2 * countHits(callerText, NEGATIVE);
  const sentiment: CallSentiment = score > 0 ? "POSITIVE" : score < 0 ? "NEGATIVE" : "NEUTRAL";

  // Intent: server facts first, then keywords in priority order.
  let intent: CallIntent = callerTurns.length > 0 ? "INFO" : "OTHER";
  if (facts.booked) intent = "BOOKING";
  else if (facts.rescheduled) intent = "RESCHEDULE";
  else if (facts.canceled) intent = "CANCEL";
  else {
    const match = INTENT_KEYWORDS.find(([, words]) => countHits(callerText, words) > 0);
    if (match) intent = match[0];
  }

  // Outcome: records > abandonment > unmet booking-type request > answered.
  let outcome: CallOutcome = groundTruthOutcome(facts, input.status) ?? "ANSWERED";
  if (!groundTruthOutcome(facts, input.status)) {
    if (callerTurns.length === 0) outcome = "ABANDONED";
    else if (["BOOKING", "RESCHEDULE", "CANCEL"].includes(intent) || input.status === "FAILED") {
      outcome = "UNRESOLVED";
    }
  }

  // Quality: start at 70 and adjust.
  let quality = 70;
  if (facts.booked || facts.rescheduled || facts.canceled) quality += 15;
  if (outcome === "UNRESOLVED") quality -= 20;
  if (sentiment === "NEGATIVE") quality -= 15;
  if (sentiment === "POSITIVE") quality += 5;
  if (outcome === "TRANSFERRED") quality -= 5;
  quality -= 10 * Math.min(facts.toolFailures, 3);
  if (agentTurns.length === 0) quality = 20;
  const qualityScore = Math.max(0, Math.min(100, Math.round(quality)));

  let customerName = input.knownCustomerName?.trim() || null;
  if (!customerName) {
    for (const pattern of NAME_PATTERNS) {
      const found = callerTurns.map((t) => pattern.exec(t.text)?.[1]).find(Boolean);
      if (found) {
        customerName = capitalize(found);
        break;
      }
    }
  }

  const followUpNeeded =
    outcome === "UNRESOLVED" || sentiment === "NEGATIVE" || intent === "COMPLAINT";

  const firstRequest = callerTurns[0]?.text ?? "";
  const lang = input.language;
  const summary = firstRequest
    ? `${SUMMARY_PREFIX[lang]}: "${truncate(firstRequest, 160)}" — ${OUTCOME_TEXT[lang][outcome]}.`
    : `${capitalize(OUTCOME_TEXT[lang][outcome])}.`;

  return {
    summary,
    sentiment,
    intent,
    outcome,
    qualityScore,
    customerName,
    followUpNeeded,
    followUpNote: followUpNeeded ? FOLLOW_UP_NOTE[lang] : null,
  };
}
