import { z } from "zod";
import { formatDuration } from "./format";

/**
 * Chapters of a track (Phase2 long-form, ADR-0015). SPEC 2: a long track must explain what it is made
 * of (voice / ASMR / ambient / loop). Chapters are the breakdown buyers read on the product page and
 * the jump points in the player. They are descriptive metadata: written by an editor while the track
 * is a draft, frozen with the track once its product goes to review (same rule as title/description).
 */
export const CHAPTER_KINDS = ["voice", "asmr", "ambient", "loop"] as const;
export type ChapterKind = (typeof CHAPTER_KINDS)[number];
export const CHAPTER_KIND_LABEL: Record<ChapterKind, string> = { voice: "セリフ", asmr: "ASMR音", ambient: "環境音", loop: "ループ" };

export const CHAPTER_MAX = 50;
/** Shortest chapter worth listing; also keeps two jump points from landing on the same second. */
export const CHAPTER_MIN_MS = 10_000;

/** SPEC 2 SLEEP: one track of 60–120 minutes (SPEC said 180; operator lowered it 2026-12-28, ADR-0015 addendum). */
export const SLEEP_MIN_MS = 60 * 60_000;
export const SLEEP_MAX_MS = 120 * 60_000;

// No control characters: labels are shown as plain text on every surface and read by screen readers.
const Label = z.string().trim().min(1).max(40).regex(/^[^\p{Cc}]+$/u, "control characters are not allowed");

export const Chapter = z.object({
  startMs: z.int().min(0).max(SLEEP_MAX_MS),
  kind: z.enum(CHAPTER_KINDS),
  label: Label,
}).strict();
export type Chapter = z.infer<typeof Chapter>;

/** Shape rules that do not need the audio's length: first at 0:00, ascending, at least 10 s apart. */
export const Chapters = z.array(Chapter).min(1).max(CHAPTER_MAX).superRefine((list, ctx) => {
  if (list[0] && list[0].startMs !== 0) ctx.addIssue({ code: "custom", path: [0, "startMs"], message: "the first chapter must start at 0:00" });
  for (let i = 1; i < list.length; i++) {
    const prev = list[i - 1] as Chapter;
    const cur = list[i] as Chapter;
    if (cur.startMs - prev.startMs < CHAPTER_MIN_MS) {
      ctx.addIssue({ code: "custom", path: [i, "startMs"], message: "chapters must be in order and at least 10 seconds apart" });
    }
  }
});

/**
 * Problems once the audio length is known (null = no ready audio yet, only shape is checked).
 * The DB applies the same rule at publish time (chapters_fit); this gives the CMS readable messages.
 */
export function chapterProblems(chapters: readonly Chapter[], durationMs: number | null): string[] {
  const parsed = Chapters.safeParse(chapters);
  if (!parsed.success) return parsed.error.issues.map((i) => i.message);
  if (durationMs == null) return [];
  const last = chapters.at(-1) as Chapter;
  return durationMs - last.startMs < CHAPTER_MIN_MS ? ["the last chapter starts after (or within 10 s of) the end of the audio"] : [];
}

/** Index of the chapter playing at `positionMs` (-1 before the first, which cannot happen for valid lists). */
export function chapterIndexAt(chapters: readonly Chapter[], positionMs: number): number {
  let found = -1;
  for (let i = 0; i < chapters.length; i++) {
    if ((chapters[i] as Chapter).startMs <= positionMs) found = i;
    else break;
  }
  return found;
}

/** Length of each chapter. */
export function chapterLengths(chapters: readonly Chapter[], durationMs: number): number[] {
  return chapters.map((c, i) => Math.max(0, (chapters[i + 1]?.startMs ?? durationMs) - c.startMs));
}

/** Total time per kind, in CHAPTER_KINDS order, kinds with no time left out. */
export function chapterBreakdown(chapters: readonly Chapter[], durationMs: number): { kind: ChapterKind; ms: number }[] {
  const lengths = chapterLengths(chapters, durationMs);
  const totals = new Map<ChapterKind, number>();
  chapters.forEach((c, i) => totals.set(c.kind, (totals.get(c.kind) ?? 0) + (lengths[i] ?? 0)));
  return CHAPTER_KINDS.filter((k) => (totals.get(k) ?? 0) > 0).map((k) => ({ kind: k, ms: totals.get(k) as number }));
}

/** "セリフ 約12分・環境音 約2時間36分" — the one-line breakdown (SPEC 2: ループ/環境音の内訳). */
export function formatBreakdown(chapters: readonly Chapter[], durationMs: number): string {
  return chapterBreakdown(chapters, durationMs)
    .map((b) => `${CHAPTER_KIND_LABEL[b.kind]} 約${b.ms < 60_000 ? "1分未満" : formatDuration(b.ms)}`)
    .join("・");
}

/** "1:02:03", "62:03" or "45" (seconds) → ms. Null when not a time. For the CMS chapter editor. */
export function parseClock(text: string): number | null {
  const t = text.trim();
  if (!/^\d{1,3}(:\d{1,2}){0,2}$/.test(t)) return null;
  const parts = t.split(":").map(Number);
  if (parts.slice(1).some((p) => p > 59)) return null;
  const sec = parts.reduce((acc, p) => acc * 60 + p, 0);
  return sec * 1000;
}

export function isSleepLength(durationMs: number | null): boolean {
  return durationMs != null && durationMs >= SLEEP_MIN_MS && durationMs <= SLEEP_MAX_MS;
}
