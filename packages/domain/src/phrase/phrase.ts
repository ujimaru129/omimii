/*
 * Japanese line breaks by phrase (docs/design/ui-rules.md, rule 1).
 *
 * The scoring loop is BudouX's Parser.parseBoundaries (BudouX 0.11.0, https://github.com/google/budoux,
 * Copyright 2021 Google LLC, Apache License 2.0), ported to TypeScript. Changes: the grapheme check is a
 * simple code point range test, and our own rules for titles are added on top (short brackets and
 * numbers with their units stay on one line).
 */
import { JA_MODEL } from "./ja-model";

const MODEL = new Map(Object.entries(JA_MODEL).map(([k, v]) => [k, new Map(Object.entries(v))]));
const TOTAL = [...MODEL.values()].flatMap((m) => [...m.values()]).reduce((a, b) => a + b, 0);
const get = (group: string, key: string): number => MODEL.get(group)?.get(key) ?? 0;
const at = (a: readonly string[], i: number): string => a[i] ?? "";

/** U+2060 WORD JOINER: no line break here (used where the text engine has no phrase breaking, e.g. the app). */
export const WORD_JOINER = "\u2060";
const ZWSP = "\u200b";

/** Code points that belong to the previous character (marks, variation selectors, emoji joiners and modifiers). */
function joinsPrevious(ch: string, prev: string): boolean {
  if (ch === "\u200d" || prev === "\u200d") return true;
  const cp = ch.codePointAt(0) ?? 0;
  return (
    (cp >= 0x300 && cp <= 0x36f) ||
    (cp >= 0x1ab0 && cp <= 0x1aff) ||
    (cp >= 0x20d0 && cp <= 0x20ff) ||
    (cp >= 0x3099 && cp <= 0x309a) ||
    (cp >= 0xfe00 && cp <= 0xfe0f) ||
    (cp >= 0xfe20 && cp <= 0xfe2f) ||
    cp === 0xff9e ||
    cp === 0xff9f ||
    (cp >= 0x1f3fb && cp <= 0x1f3ff) ||
    (cp >= 0xe0020 && cp <= 0xe007f) ||
    (cp >= 0xe0100 && cp <= 0xe01ef)
  );
}

const DIGIT = /^[0-9０-９]$/;
/** Characters that bind to a neighbouring number: "10分×5", "¥1,500", "第2話", "1:30". */
const NUMBER_GLUE = new Set(["×", "x", "X", "＋", "+", "/", "／", "~", "〜", "～", "-", "－", ":", "：", ".", ",", "，", "¥", "￥", "#", "＃", "%", "％"]);
const PUNCT = new Set(["、", "。", "・", "，", "．", "！", "？", "!", "?", "」", "』", "）", ")", "】", "］", "]"]);
const OPEN = new Set(["（", "(", "「", "『", "【", "［", "[", "〈", "《", "“", "‘"]);
const CLOSE: Record<string, string> = { "（": "）", "(": ")", "「": "」", "『": "』", "【": "】", "［": "］", "[": "]", "〈": "〉", "《": "》" };
/** Brackets this short (characters inside) stay on one line: "（テスト05）", "（10分×5）". */
const SHORT_BRACKET = 12;

/**
 * Where a line may break, as indexes into the characters of `chars`: a break is allowed before chars[i].
 * BudouX's phrase boundaries, minus breaks inside short brackets and around numbers.
 */
function boundaries(chars: string[]): boolean[] {
  const n = chars.length;
  const ok = new Array<boolean>(n).fill(false);
  for (let i = 1; i < n; i++) {
    let score = -TOTAL;
    const c = chars;
    if (i > 2) {
      score += 2 * get("UW1", at(c, i - 3));
      score += 2 * get("TW1", at(c, i - 3) + at(c, i - 2) + at(c, i - 1));
    }
    if (i > 1) {
      score += 2 * get("UW2", at(c, i - 2));
      score += 2 * get("BW1", at(c, i - 2) + at(c, i - 1));
      score += 2 * get("TW2", at(c, i - 2) + at(c, i - 1) + at(c, i));
    }
    score += 2 * get("UW3", at(c, i - 1));
    score += 2 * get("UW4", at(c, i));
    score += 2 * get("BW2", at(c, i - 1) + at(c, i));
    if (i + 1 < n) {
      score += 2 * get("UW5", at(c, i + 1));
      score += 2 * get("BW3", at(c, i) + at(c, i + 1));
      score += 2 * get("TW3", at(c, i - 1) + at(c, i) + at(c, i + 1));
    }
    if (i + 2 < n) {
      score += 2 * get("UW6", at(c, i + 2));
      score += 2 * get("TW4", at(c, i) + at(c, i + 1) + at(c, i + 2));
    }
    ok[i] = score > 0 && !joinsPrevious(at(c, i), at(c, i - 1));
  }
  // Spaces already allow a break; after one, the next word starts a new phrase.
  for (let i = 1; i < n; i++) if (/\s/.test(at(chars, i - 1))) ok[i] = !joinsPrevious(at(chars, i), at(chars, i - 1));
  // Numbers keep their units and signs: "10分×5", "¥1,500", "2時間".
  for (let i = 1; i < n; i++) {
    const a = at(chars, i - 1);
    const b = at(chars, i);
    if ((DIGIT.test(a) && !/\s/.test(b) && !OPEN.has(b) && !PUNCT.has(b)) || (DIGIT.test(b) && (NUMBER_GLUE.has(a) || DIGIT.test(a))) || (NUMBER_GLUE.has(a) && DIGIT.test(b))) ok[i] = false;
  }
  // A line may always break before an opening bracket ("テストセット05" | "（10分×5）"), so a long title
  // breaks there rather than inside a word when it does not fit.
  for (let i = 1; i < n; i++) if (OPEN.has(at(chars, i)) && !OPEN.has(at(chars, i - 1)) && !/\s/.test(at(chars, i - 1))) ok[i] = true;
  // Never break right after an opening bracket; short brackets stay whole.
  for (let i = 0; i < n; i++) {
    const ch = at(chars, i);
    if (!OPEN.has(ch)) continue;
    if (i + 1 < n) ok[i + 1] = false;
    const close = CLOSE[ch];
    if (!close) continue;
    const end = chars.indexOf(close, i + 1);
    if (end > i && end - i - 1 <= SHORT_BRACKET) for (let j = i + 1; j <= end; j++) ok[j] = false;
  }
  return ok;
}

/**
 * Splits Japanese text into phrases that should not be broken across lines. Joining the result gives the
 * input back. Text with no Japanese comes back as one piece (the browser and the app already break it at spaces).
 */
export function jaPhrases(text: string): string[] {
  if (!text) return [];
  if (!/[\u3040-\u30ff\u3400-\u9fff\uff01-\uff60]/.test(text)) return [text];
  const chars: string[] = [];
  for (const ch of text) if (ch !== ZWSP) chars.push(ch);
  const ok = boundaries(chars);
  const out: string[] = [];
  let cur = "";
  chars.forEach((ch, i) => {
    if (i > 0 && ok[i]) {
      out.push(cur);
      cur = "";
    }
    cur += ch;
  });
  if (cur) out.push(cur);
  return out;
}

/**
 * The text with a WORD JOINER between the characters of each phrase, so a text engine that breaks
 * Japanese anywhere (React Native) only breaks between phrases. A phrase longer than the line still
 * breaks (the engine's last-resort break). For display only: never store or compare the result.
 */
export function jaKeepPhrases(text: string): string {
  return jaPhrases(text)
    .map((p) => {
      let s = "";
      let prev = "";
      for (const ch of p) {
        if (prev && !/\s/.test(prev) && !/\s/.test(ch) && !joinsPrevious(ch, prev)) s += WORD_JOINER;
        s += ch;
        prev = ch;
      }
      return s;
    })
    .join("");
}
