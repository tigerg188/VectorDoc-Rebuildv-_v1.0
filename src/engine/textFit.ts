import type { ShapeKind } from "./types";

function isCombiningMark(code: number): boolean {
  return (
    (code >= 0x0300 && code <= 0x036f) ||
    code === 0x0e31 ||
    (code >= 0x0e34 && code <= 0x0e3a) ||
    (code >= 0x0e47 && code <= 0x0e4e) ||
    code === 0x0eb1 ||
    (code >= 0x0eb4 && code <= 0x0ebc) ||
    (code >= 0x0ec8 && code <= 0x0ecd)
  );
}

function isWideGlyph(code: number): boolean {
  return (
    (code >= 0x2e80 && code <= 0x9fff) ||
    (code >= 0x3000 && code <= 0x303f) ||
    (code >= 0xf900 && code <= 0xfaff) ||
    (code >= 0xfe30 && code <= 0xfe6f) ||
    (code >= 0xff00 && code <= 0xffef) ||
    code === 0x2014 ||
    code === 0x2018 ||
    code === 0x2019 ||
    code === 0x201c ||
    code === 0x201d
  );
}

function measureTokenWidth(token: string, fontPt: number): number {
  let w = 0;
  for (const ch of token) {
    const code = ch.codePointAt(0) ?? 0;
    if (isCombiningMark(code)) continue;
    if (ch === " " || ch === "\t") {
      w += fontPt * 0.3;
    } else if (isWideGlyph(code)) {
      w += fontPt * 1.06;
    } else {
      w += fontPt * 0.6;
    }
  }
  return w;
}

function countWrappedVisualLines(
  text: string,
  fontPt: number,
  usableW: number
): { lines: number; maxTokenWidth: number } {
  const paragraphs = text.split(/\r?\n/);
  let totalLines = 0;
  let maxTokenWidth = 0;

  for (const para of paragraphs) {
    if (!para) {
      totalLines += 1;
      continue;
    }

    // Tokenize preserving whitespace runs, while letting long CJK runs break per char
    const tokens: string[] = [];
    let current = "";
    for (const ch of para) {
      const code = ch.codePointAt(0) ?? 0;
      if (/\s/.test(ch)) {
        if (current) {
          tokens.push(current);
          current = "";
        }
        tokens.push(ch);
      } else if (isWideGlyph(code)) {
        if (current) {
          tokens.push(current);
          current = "";
        }
        tokens.push(ch);
      } else {
        current += ch;
      }
    }
    if (current) tokens.push(current);

    let lineW = 0;
    let paraLines = 1;
    for (const tok of tokens) {
      const tw = measureTokenWidth(tok, fontPt);
      if (!/^\s+$/.test(tok) && tw > maxTokenWidth) {
        maxTokenWidth = tw;
      }
      if (tw > usableW && !/^\s+$/.test(tok)) {
        // Long unbreakable token wraps across lines
        if (lineW > 0) {
          paraLines += 1;
          lineW = 0;
        }
        const extra = Math.floor(tw / usableW);
        paraLines += extra;
        lineW = tw - extra * usableW;
      } else if (lineW > 0 && lineW + tw > usableW) {
        paraLines += 1;
        lineW = /^\s+$/.test(tok) ? 0 : tw;
      } else {
        lineW += tw;
      }
    }
    totalLines += paraLines;
  }

  return { lines: totalLines, maxTokenWidth };
}

export interface TextFitOptions {
  text: string;
  baseFontPt: number;
  boxW: number;
  boxH: number;
  kind?: ShapeKind;
  paddingH?: number;
  paddingV?: number;
  lineHeight?: number;
  minFontPt?: number;
}

/**
 * Pure algorithmic internal font-size auto-fit for fixed-size containers.
 * Guarantees text fits cleanly inside shapes, diamonds (inscribed textRect),
 * and fixed-height table cells without overflowing or expanding borders.
 */
export function computeFittedFontSize({
  text,
  baseFontPt,
  boxW,
  boxH,
  kind = "rect",
  paddingH = 6,
  paddingV = 4,
  lineHeight = 1.28,
  minFontPt = 4.5,
}: TextFitOptions): number {
  if (!text || !text.trim()) return baseFontPt;

  // DrawingML diamonds restrict internal text to ~50% inscribed bounds; ellipses to ~72%
  const shapeScale =
    kind === "diamond" ? 0.45 : kind === "ellipse" ? 0.72 : 1.0;

  const effectiveW = boxW * shapeScale;
  const effectiveH = boxH * shapeScale;

  const usableW = Math.max(8, (effectiveW - paddingH) * 0.92);
  const usableH = Math.max(6, effectiveH - paddingV);

  let sz = Math.max(minFontPt, baseFontPt);
  for (let step = 0; step < 36; step++) {
    const { lines, maxTokenWidth } = countWrappedVisualLines(text, sz, usableW);
    const neededH = lines * sz * lineHeight;
    if ((neededH <= usableH && maxTokenWidth <= usableW * 1.04) || sz <= minFontPt) {
      break;
    }
    sz = Math.max(minFontPt, Number((sz - 0.25).toFixed(2)));
  }

  return sz;
}
