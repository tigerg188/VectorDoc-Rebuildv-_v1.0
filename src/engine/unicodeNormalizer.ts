/**
 * Purely generic Unicode & Southeast Asian / Lao script orthographic
 * integrity analyzer and normalizer. Contains zero document-specific words.
 */

const COMBINING_LAO_RE = /[\u0EB1\u0EB4-\u0EBC\u0EC8-\u0ECD]/;
const DETACHED_COMBINING_RE = /[ \u00A0]([\u0EB1\u0EB4-\u0EBC\u0EC8-\u0ECD\u0300-\u036F])/g;
const DUPLICATE_COMBINING_RE = /([\u0EB1\u0EB4-\u0EB9\u0EBB-\u0EBC\u0EC8-\u0ECD])\1+/g;
const DECOMPOSED_AM_RE = /\u0ECD\u0EB2/g;
const REPLACEMENT_OR_PUA_RE = /[\uFFFD\uE000-\uF8FF]/g;

export interface TextIntegrityReport {
  score: number; // 0..1
  totalChars: number;
  anomalyCount: number;
  anomalies: string[];
}

/**
 * Evaluates whether extracted PDF text stream has clean Unicode mapping
 * or exhibits ToUnicode / legacy font encoding corruption.
 */
export function analyzeTextIntegrity(texts: string[]): TextIntegrityReport {
  const joined = texts.join("\n");
  const nonWs = joined.replace(/\s+/g, "");
  const totalChars = nonWs.length;

  if (totalChars === 0) {
    return {
      score: 0,
      totalChars: 0,
      anomalyCount: 0,
      anomalies: ["未检测到可提取的矢量文本层"],
    };
  }

  let penalty = 0;
  let anomalyCount = 0;
  const anomalies: string[] = [];

  const detachedMatches = joined.match(DETACHED_COMBINING_RE) ?? [];
  if (detachedMatches.length > 0) {
    anomalyCount += detachedMatches.length;
    penalty += detachedMatches.length * 4;
    anomalies.push(
      `检测到 ${detachedMatches.length} 处游离组合元音/声调符（空格前置组合符号）`
    );
  }

  const dupMatches = joined.match(DUPLICATE_COMBINING_RE) ?? [];
  if (dupMatches.length > 0) {
    anomalyCount += dupMatches.length;
    penalty += dupMatches.length * 3;
    anomalies.push(`检测到 ${dupMatches.length} 处重复叠加的组合变音符`);
  }

  const decomposedAmMatches = joined.match(DECOMPOSED_AM_RE) ?? [];
  if (decomposedAmMatches.length > 0) {
    anomalyCount += decomposedAmMatches.length;
    penalty += decomposedAmMatches.length * 2.5;
    anomalies.push(
      `检测到 ${decomposedAmMatches.length} 处异常分解字符（ToUnicode 字体映射偏移风险）`
    );
  }

  const puaMatches = joined.match(REPLACEMENT_OR_PUA_RE) ?? [];
  if (puaMatches.length > 0) {
    anomalyCount += puaMatches.length;
    penalty += puaMatches.length * 5;
    anomalies.push(`检测到 ${puaMatches.length} 处私用区或替换字符 (U+FFFD/PUA)`);
  }

  // Also check if a script with Lao consonants has suspiciously high isolated spaces
  // between short 1-2 char fragments (common when ToUnicode maps missing glyphs to 0x0020)
  const laoChars = (joined.match(/[\u0E80-\u0EFF]/g) ?? []).length;
  if (laoChars > 20) {
    const brokenSingleSpaces = (
      joined.match(/[\u0E80-\u0EFF] [\u0EB0-\u0ECD]/g) ?? []
    ).length;
    if (brokenSingleSpaces > 0) {
      anomalyCount += brokenSingleSpaces;
      penalty += brokenSingleSpaces * 4;
    }
  }

  const ratio = Math.min(1, penalty / Math.max(10, totalChars));
  const score = Math.max(0, Number((1 - ratio).toFixed(3)));

  return {
    score,
    totalChars,
    anomalyCount,
    anomalies,
  };
}

/**
 * Generic Unicode & Lao script canonical normalizer:
 * - Applies NFC normalization
 * - Reattaches spaces accidentally inserted before combining diacritics
 * - Collapses accidental duplicate identical combining marks
 * - Enforces canonical combining order (subjoined -> vowel above/below -> tone -> niggahita)
 */
export function normalizeScriptUnicode(input: string): string {
  if (!input) return "";

  let s = input.normalize("NFC");

  // Remove accidental space before combining mark (common PDF extraction artifact)
  s = s.replace(DETACHED_COMBINING_RE, "$1");

  // Collapse identical consecutive combining marks
  s = s.replace(DUPLICATE_COMBINING_RE, "$1");

  // Collapse consecutive horizontal spaces while preserving newlines
  s = s
    .split(/\r?\n/)
    .map((line) => line.replace(/[ \t\u00A0]+/g, " ").trim())
    .join("\n")
    .trim();

  // Reorder Lao combining marks attached to a base consonant into canonical order:
  // [subjoined \u0EBC] -> [vowel above/below \u0EB1,\u0EB4-\u0EB9,\u0EBB] -> [tone \u0EC8-\u0ECB] -> [sign \u0ECC-\u0ECD]
  s = s.replace(
    /([\u0E81-\u0EAE\u0EDC-\u0EDF])([\u0EB1\u0EB4-\u0EB9\u0EBB\u0EBC\u0EC8-\u0ECD]{2,})/g,
    (_m, base: string, marks: string) => {
      const rank = (ch: string): number => {
        const c = ch.charCodeAt(0);
        if (c === 0x0ebc) return 1;
        if (c === 0x0eb1 || (c >= 0x0eb4 && c <= 0x0eb9) || c === 0x0ebb) return 2;
        if (c >= 0x0ec8 && c <= 0x0ecb) return 3;
        return 4;
      };
      const sorted = Array.from(marks)
        .sort((a, b) => rank(a) - rank(b))
        .filter((ch, idx, arr) => idx === 0 || ch !== arr[idx - 1])
        .join("");
      return base + sorted;
    }
  );

  // If combining mark ended up at start of string/line, keep clean
  if (COMBINING_LAO_RE.test(s[0] ?? "")) {
    s = s.replace(/^[\u0EB1\u0EB4-\u0EBC\u0EC8-\u0ECD]+/, "");
  }

  return s;
}
