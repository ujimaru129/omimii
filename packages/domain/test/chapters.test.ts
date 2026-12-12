import { describe, expect, it } from "vitest";
import {
  type Chapter,
  chapterBreakdown,
  chapterIndexAt,
  chapterLengths,
  chapterProblems,
  Chapters,
  formatBreakdown,
  isSleepLength,
  parseClock,
} from "../src/index";

const MIN = 60_000;
const SLEEP: Chapter[] = [
  { startMs: 0, kind: "voice", label: "おやすみ前のおしゃべり" },
  { startMs: 9 * MIN, kind: "asmr", label: "寝息と布の音" },
  { startMs: 24 * MIN, kind: "ambient", label: "雨音（声なし）" },
  { startMs: 114 * MIN, kind: "voice", label: "おはようのひとこと" },
];

describe("chapters (long-form breakdown, ADR-0015)", () => {
  it("accepts a valid list and rejects shape errors", () => {
    expect(Chapters.safeParse(SLEEP).success).toBe(true);
    expect(Chapters.safeParse([]).success).toBe(false);
    expect(Chapters.safeParse([{ startMs: 1000, kind: "voice", label: "x" }]).success).toBe(false); // not at 0:00
    expect(Chapters.safeParse([SLEEP[0], { startMs: 5000, kind: "voice", label: "x" }]).success).toBe(false); // < 10 s apart
    expect(Chapters.safeParse([SLEEP[1], SLEEP[0]]).success).toBe(false); // out of order
    expect(Chapters.safeParse([{ startMs: 0, kind: "music", label: "x" }]).success).toBe(false);
    expect(Chapters.safeParse([{ startMs: 0, kind: "voice", label: "a\nb" }]).success).toBe(false);
    expect(Chapters.safeParse([{ startMs: 0, kind: "voice", label: "x".repeat(41) }]).success).toBe(false);
    expect(Chapters.safeParse([{ startMs: 0, kind: "voice", label: "x", extra: 1 }]).success).toBe(false);
    expect(Chapters.safeParse(Array.from({ length: 51 }, (_, i) => ({ startMs: i * MIN, kind: "loop", label: "x" }))).success).toBe(false);
  });

  it("checks the fit against the audio length only when it is known", () => {
    expect(chapterProblems(SLEEP, null)).toEqual([]);
    expect(chapterProblems(SLEEP, 120 * MIN)).toEqual([]);
    expect(chapterProblems(SLEEP, 114 * MIN + 5000)).toHaveLength(1); // last chapter 5 s before the end
    expect(chapterProblems([{ startMs: 3, kind: "voice", label: "x" }], 120 * MIN)).toHaveLength(1);
  });

  it("finds the chapter at a position and the per-kind totals", () => {
    expect(chapterIndexAt(SLEEP, 0)).toBe(0);
    expect(chapterIndexAt(SLEEP, 9 * MIN - 1)).toBe(0);
    expect(chapterIndexAt(SLEEP, 9 * MIN)).toBe(1);
    expect(chapterIndexAt(SLEEP, 200 * MIN)).toBe(3);
    expect(chapterLengths(SLEEP, 120 * MIN)).toEqual([9 * MIN, 15 * MIN, 90 * MIN, 6 * MIN]);
    expect(chapterBreakdown(SLEEP, 120 * MIN)).toEqual([
      { kind: "voice", ms: 15 * MIN },
      { kind: "asmr", ms: 15 * MIN },
      { kind: "ambient", ms: 90 * MIN },
    ]);
    expect(formatBreakdown(SLEEP, 120 * MIN)).toBe("セリフ 約15分・ASMR音 約15分・環境音 約1時間30分");
    expect(formatBreakdown([{ startMs: 0, kind: "loop", label: "x" }], 30_000)).toBe("ループ 約1分未満");
  });

  it("parses editor time input and the SLEEP length range", () => {
    expect(parseClock("0")).toBe(0);
    expect(parseClock("45")).toBe(45_000);
    expect(parseClock("9:30")).toBe(570_000);
    expect(parseClock("1:54:00")).toBe(114 * MIN);
    expect(parseClock("114:00")).toBe(114 * MIN);
    for (const bad of ["", "1:60", "a", "1:2:3:4", "-5", "1.5"]) expect(parseClock(bad)).toBeNull();
    expect([59, 60, 180, 181].map((m) => isSleepLength(m * MIN))).toEqual([false, true, true, false]);
    expect(isSleepLength(null)).toBe(false);
  });
});
