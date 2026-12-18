import type { Language } from "./agent";

/**
 * Uzbek Latin → Cyrillic transliteration (official 1995 Latin alphabet ↔ the
 * Uzbek Cyrillic alphabet). Pure and dependency-free so the web app and the
 * API/workers can share it.
 *
 * Rules covered:
 * - Letters: a b d f g h i j k l m n o p q r s t u v x y z → а б д ф г ҳ и ж к л м н о п қ р с т у в х й з.
 * - Digraphs: sh → ш, ch → ч; `ng` stays н+г (нг). `s'h` (tutuq as a separator,
 *   e.g. Is'hoq) → сҳ.
 * - o‘ / g‘ in every common apostrophe form (‘ ʻ ' ` ’) → ў / ғ.
 * - yo → ё, yu → ю, ya → я, ye → е — but `yo‘` is й+ў (yo‘l → йўл).
 * - e → э at the start of a word or after a vowel (ertaga → эртага, poeziya →
 *   поэзия), otherwise е.
 * - ts → ц only where it is a Russian loan: word-initially before a vowel
 *   (tsement → цемент), before `e` (litsey → лицей, kontsert → концерт) or
 *   before `i`+vowel (stantsiya → станция). Native verb forms keep т+с
 *   (ketsa → кетса, ketsin → кетсин).
 * - The tutuq belgisi (ʼ ' ’ …) between letters → ъ (ma’lumot → маълумот);
 *   apostrophes used as quotes (not between letters) are left alone.
 * - Case is preserved, including Title-case and ALL-CAPS digraphs
 *   (Sh → Ш, SHAHAR → ШАҲАР, O‘ZBEKISTON → ЎЗБЕКИСТОН).
 * - Anything that is not Uzbek Latin (Cyrillic, digits, punctuation, emoji) is
 *   passed through unchanged, and URL / e-mail tokens are skipped entirely.
 */

export type UzScript = "latin" | "cyrillic";

/** All the characters writers use for the o‘/g‘ modifier and the tutuq belgisi. */
const APOSTROPHES = new Set(["'", "`", "\u02BB", "\u02BC", "\u2018", "\u2019", "\u00B4"]);

const SINGLE: Record<string, string> = {
  a: "а",
  b: "б",
  c: "ц",
  d: "д",
  f: "ф",
  g: "г",
  h: "ҳ",
  i: "и",
  j: "ж",
  k: "к",
  l: "л",
  m: "м",
  n: "н",
  o: "о",
  p: "п",
  q: "қ",
  r: "р",
  s: "с",
  t: "т",
  u: "у",
  v: "в",
  x: "х",
  y: "й",
  z: "з",
};

const Y_DIGRAPH: Record<string, string> = { o: "ё", u: "ю", a: "я", e: "е" };

const CYRILLIC_VOWELS = new Set(["а", "е", "э", "и", "о", "у", "ў", "ё", "ю", "я"]);
const LATIN_VOWELS = new Set(["a", "e", "i", "o", "u"]);

function isLatinLetter(ch: string | undefined): boolean {
  return ch !== undefined && /^[A-Za-z]$/.test(ch);
}

function isLetter(ch: string | undefined): boolean {
  return ch !== undefined && /^\p{L}$/u.test(ch);
}

function isUpper(ch: string): boolean {
  return ch !== ch.toLowerCase() && ch === ch.toUpperCase();
}

function cased(target: string, source: string): string {
  return isUpper(source) ? target.toUpperCase() : target;
}

/** Whether a `t`+`s` pair at `i` is the Russian-loan ц rather than native т+с. */
function isTse(src: string, i: number, atWordStart: boolean): boolean {
  const after = src.slice(i + 2, i + 4).toLowerCase();
  const first = after.charAt(0);
  if (atWordStart) return LATIN_VOWELS.has(first);
  if (first === "e") return true;
  // tsi + vowel/y: stantsiya, ofitsiant, funktsional.
  const second = after.charAt(1);
  return first === "i" && (LATIN_VOWELS.has(second) || second === "y");
}

function transliterateToken(src: string): string {
  let out = "";
  const lastOut = (): string | undefined => out.charAt(out.length - 1) || undefined;
  const atWordStart = (): boolean => !isLetter(lastOut());

  let i = 0;
  while (i < src.length) {
    const c = src.charAt(i);
    const lc = c.toLowerCase();
    const next = src.charAt(i + 1);
    const nl = next.toLowerCase();

    // o‘ / g‘ (any apostrophe form).
    if ((lc === "o" || lc === "g") && APOSTROPHES.has(next)) {
      out += cased(lc === "o" ? "ў" : "ғ", c);
      i += 2;
      continue;
    }
    // s'h — the tutuq separates s and h (Is'hoq → Исҳоқ).
    if (lc === "s" && APOSTROPHES.has(next) && src.charAt(i + 2).toLowerCase() === "h") {
      out += cased("с", c) + cased("ҳ", src.charAt(i + 2));
      i += 3;
      continue;
    }
    if (lc === "s" && nl === "h") {
      out += cased("ш", c);
      i += 2;
      continue;
    }
    if (lc === "c" && nl === "h") {
      out += cased("ч", c);
      i += 2;
      continue;
    }
    if (lc === "y" && nl in Y_DIGRAPH) {
      // yo‘ is й + ў (yo‘l → йўл), not ё + ‘.
      if (!(nl === "o" && APOSTROPHES.has(src.charAt(i + 2)))) {
        out += cased(Y_DIGRAPH[nl] as string, c);
        i += 2;
        continue;
      }
    }
    if (lc === "t" && nl === "s" && isTse(src, i, atWordStart())) {
      out += cased("ц", c);
      i += 2;
      continue;
    }
    if (lc === "e") {
      const prev = lastOut()?.toLowerCase();
      const hard = atWordStart() || (prev !== undefined && CYRILLIC_VOWELS.has(prev));
      out += cased(hard ? "э" : "е", c);
      i += 1;
      continue;
    }
    if (APOSTROPHES.has(c)) {
      // Tutuq belgisi only between letters; otherwise it is a quote mark.
      out += isLetter(lastOut()) && isLatinLetter(next) ? "ъ" : c;
      i += 1;
      continue;
    }
    const mapped = SINGLE[lc];
    out += mapped !== undefined && isLatinLetter(c) ? cased(mapped, c) : c;
    i += 1;
  }
  return out;
}

/** URL / e-mail / handle-like tokens are never transliterated. */
function isVerbatimToken(token: string): boolean {
  return /@|:\/\/|^www\./i.test(token);
}

/** Transliterate Uzbek Latin text to Uzbek Cyrillic. Non-Latin text passes through. */
export function uzLatinToCyrillic(text: string): string {
  if (!text) return text;
  return text
    .split(/(\s+)/)
    .map((part) => (/^\s*$/.test(part) || isVerbatimToken(part) ? part : transliterateToken(part)))
    .join("");
}

/**
 * Render `text` in the requested Uzbek script. Only Uzbek content is converted:
 * Russian/English (or unknown-language) text is returned untouched.
 */
export function toUzScript(
  text: string,
  language: Language | null | undefined,
  script: UzScript,
): string {
  if (script !== "cyrillic" || language !== "UZ") return text;
  return uzLatinToCyrillic(text);
}
