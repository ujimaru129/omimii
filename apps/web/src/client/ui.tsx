import type { CSSProperties, ReactNode } from "react";
import { Ja } from "./Ja";

/*
 * Shared storefront parts (docs/design/ui-rules.md rule 4). No hooks, no "use client": they render the
 * same on the server and in the browser.
 */

// ------------------------------------------------------------------------------------------- icons

/** Completion / "done" check, drawn as a line (rule 4: never the text "✓" or "√"). Decorative. */
export function CheckIcon({ size = 24 }: { size?: number }) {
  return (
    <svg viewBox="0 0 24 24" width={size} height={size} aria-hidden="true" focusable="false">
      <path d="M5 12.5l4.5 4.5L19 7.5" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

/** The round completion mark at the top of a "done" screen (購入が完了しました, 受け取りました). */
export function DoneMark() {
  return <div className="check" aria-hidden="true"><CheckIcon size={36} /></div>;
}

export type NoImageKind = "voice" | "photo" | "cast" | "logo";

/** A small mark for a missing image: voice = waveform, photobook = book, cast = a person's silhouette. */
export function KindMark({ kind, className }: { kind: Exclude<NoImageKind, "logo">; className?: string }) {
  const common = { fill: "none", stroke: "currentColor", strokeWidth: 1.4, strokeLinecap: "round", strokeLinejoin: "round" } as const;
  return (
    <svg className={className} viewBox="0 0 24 24" aria-hidden="true" focusable="false">
      {kind === "voice" ? <path d="M4 10.5v3M7.5 8v8M11 5v14M14.5 8.5v7M18 10v4M21 11.25v1.5" {...common} /> : null}
      {kind === "photo" ? <path d="M3.5 6c2.8-1.2 5.8-1.1 8.5.6 2.7-1.7 5.7-1.8 8.5-.6v12.5c-2.8-1.2-5.8-1.1-8.5.6-2.7-1.7-5.7-1.8-8.5-.6zM12 6.6v12.5" {...common} /> : null}
      {kind === "cast" ? <><circle cx="12" cy="8.5" r="3.6" {...common} /><path d="M4.8 20c1.2-3.7 4-5.6 7.2-5.6s6 1.9 7.2 5.6" {...common} /></> : null}
    </svg>
  );
}

/** Which mark a product / shop kind gets when it has no image. */
export function markFor(kind: string | null | undefined): Exclude<NoImageKind, "logo"> {
  return kind === "photobook" || kind === "premium" ? "photo" : "voice";
}

/**
 * No image (rule 4): the paper tone with a small wordmark or a kind icon, never text inside a small
 * thumbnail. Decorative (the item's name is next to it).
 */
export function NoImage({ kind = "logo", className, style }: { kind?: NoImageKind; className?: string; style?: CSSProperties }) {
  return (
    <span className={className ? `noimg ${className}` : "noimg"} style={style} aria-hidden="true">
      {kind === "logo" ? (
        <>
          <img className="wm-ink" src="/brand/wordmark-ink.svg" alt="" width={83} height={22} />
          <img className="wm-light" src="/brand/wordmark.svg" alt="" width={83} height={22} />
        </>
      ) : <KindMark kind={kind} />}
    </span>
  );
}

// ---------------------------------------------------------------------------------------- status

export type TagTone = "neutral" | "done" | "caution" | "error";

/** A status as a small coloured tag, apart from dates (rule 4). Four tones; red only for errors. */
export function Tag({ tone = "neutral", children }: { tone?: TagTone; children: ReactNode }) {
  return (
    <span className={tone === "neutral" ? "tag" : `tag ${tone}`}>
      {tone === "done" ? <CheckIcon size={14} /> : null}
      {children}
    </span>
  );
}

const DATE_JA = new Intl.DateTimeFormat("ja-JP", { timeZone: "Asia/Tokyo", year: "numeric", month: "long", day: "numeric" });

/** The store's date format (rule 8): 「2026年12月18日」 (Japan time). */
export function formatDateJa(iso: string | null | undefined): string {
  if (!iso) return "—";
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? "—" : DATE_JA.format(d);
}

// ------------------------------------------------------------------------------------ page states

/**
 * Sign-in needed (rule 4): left-aligned, the heading 「ログインが必要です」, one line on why, and a
 * full-width primary 「ログイン」 that comes back to `next`. No red, no "retry".
 */
export function LoginPrompt({ next, reason, level = 2 }: { next: string; reason: string; level?: 1 | 2 }) {
  const H = level === 1 ? "h1" : "h2";
  return (
    <section className="panel login-prompt" aria-labelledby="login-prompt-h">
      <H id="login-prompt-h" className={level === 1 ? "page-title" : undefined}>ログインが必要です</H>
      <p><Ja>{reason}</Ja></p>
      <a className="btn block" href={`/login?next=${encodeURIComponent(next)}`}>ログイン</a>
    </section>
  );
}

/** Nothing here (rule 4): one line saying so, and one button for what to do next. */
export function EmptyState({ text, href, action }: { text: string; href: string; action: string }) {
  return (
    <div className="empty-state">
      <p><Ja>{text}</Ja></p>
      <a className="btn" href={href}>{action}</a>
    </div>
  );
}
