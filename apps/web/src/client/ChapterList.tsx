import { type Chapter, CHAPTER_KIND_LABEL, chapterLengths, formatBreakdown, formatClock, formatDuration } from "@mimii/domain";

/**
 * Breakdown of a long track (SPEC 2: ループ/環境音の内訳, ADR-0015). Plain text so it reads the same
 * with a screen reader; no colour carries meaning. Server-rendered on the product page.
 * With `onJump`, each row is a button that seeks the player (library).
 */
export function ChapterList({ chapters, durationMs, current, onJump }: {
  chapters: Chapter[];
  durationMs: number;
  current?: number;
  onJump?: (ms: number) => void;
}) {
  const lengths = chapterLengths(chapters, durationMs);
  return (
    <>
      <p className="breakdown">{formatBreakdown(chapters, durationMs)}</p>
      <ol className="chapters">
        {chapters.map((c, i) => {
          const body = (
            <>
              <span className="at">{formatClock(c.startMs / 1000)}</span>
              <span className="kind">{CHAPTER_KIND_LABEL[c.kind]}</span>
              <span className="label">{c.label}</span>
              <span className="len">{(lengths[i] ?? 0) < 60_000 ? "1分未満" : formatDuration(lengths[i] ?? 0)}</span>
            </>
          );
          return (
            <li key={c.startMs} className={i === current ? "is-current" : undefined} aria-current={i === current ? "true" : undefined}>
              {onJump ? (
                <button type="button" onClick={() => onJump(c.startMs)} aria-label={`${formatClock(c.startMs / 1000)}から再生：${CHAPTER_KIND_LABEL[c.kind]}、${c.label}`}>
                  {body}
                </button>
              ) : body}
            </li>
          );
        })}
      </ol>
    </>
  );
}
