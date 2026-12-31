import { type CastSummary, type CatalogItem, hashSeed, itemLengthLabel, jacketTone, KIND_LABEL } from "@mimii/domain";
import type { CSSProperties } from "react";
import { Ja } from "./client/Ja";
import { KindMark } from "./client/ui";

/**
 * CSS variables for a work without an image: its jacketTone colour (same tone as the app) and where the
 * glow sits in the square (from the same seed, so a work looks the same everywhere).
 */
export function toneVars(seed: string): CSSProperties {
  const t = jacketTone(seed);
  const h = hashSeed(seed);
  return { "--jk-bg": t.glow, "--jk-x": `${22 + (h % 5) * 12}%`, "--jk-y": `${22 + ((h >>> 4) % 4) * 14}%` } as CSSProperties;
}

/**
 * Square artwork (ADR-0042 §3). Plain <img> for approved public URLs; otherwise a glow in the work's
 * jacketTone colour, with no text inside (small squares especially). Casts (`round`) show a person's
 * silhouette in a circle. Labelled as a whole by `alt` (empty = decorative).
 */
export function Art({ src, alt, seed, className, round }: {
  src: string | null;
  alt: string;
  seed: string;
  className?: string;
  round?: boolean;
  /** product kind (kept for callers; the glow is the same for every kind) */
  kind?: string;
}) {
  const cls = `art${round ? " art-round" : ""}${className ? ` ${className}` : ""}`;
  if (src) return <img className={cls} src={src} alt={alt} loading="lazy" />;
  return (
    <div className={`jk ${cls}`} style={round ? undefined : toneVars(seed)} role={alt ? "img" : undefined} aria-label={alt || undefined} aria-hidden={alt ? undefined : true}>
      {round ? <div className="jk-in" aria-hidden="true"><KindMark kind="cast" className="jk-mark" /></div> : null}
    </div>
  );
}

/** 「ロング 60分」「写真集 ・ 48ページ」「写真集＋ボイス」: the kind and size of a work, under its card (ADR-0048 §5). */
export function kindLengthLabel(p: CatalogItem): string {
  if (p.kind === "premium") return KIND_LABEL.premium;
  if (p.kind === "photobook") return `${KIND_LABEL.photobook} ・ ${itemLengthLabel(p)}`;
  return `${KIND_LABEL[p.kind]} ${itemLengthLabel(p)}`;
}

/**
 * Work card: the square artwork (photobooks upright), the title (two lines at most) and the kind / length
 * under it (the cast is read out too). The text is the link's accessible name.
 */
export function ProductTile({ p }: { p: CatalogItem }) {
  return (
    <a className="tile" href={`/products/${p.slug}`}>
      <Art src={p.artworkUrl} alt="" seed={p.title} />
      <span className="t"><Ja>{p.title}</Ja></span>
      <span className="s">{kindLengthLabel(p)}</span>
      <span className="visually-hidden">{`、${p.cast.name}`}</span>
    </a>
  );
}

/** One row of a list of works: a small square (56px), the title and kind / cast / length. */
export function ProductRow({ p }: { p: CatalogItem }) {
  return (
    <a className="list-row" href={`/products/${p.slug}`}>
      <Art src={p.artworkUrl} alt="" seed={p.title} />
      <span style={{ minWidth: 0 }}>
        <span className="t">{p.title}</span>
        <span className="s">{`${KIND_LABEL[p.kind]} ・ ${p.cast.name} ・ ${itemLengthLabel(p)}`}</span>
      </span>
    </a>
  );
}

/** A horizontal shelf of square cards; `tall` = 2:3 upright cards (the home 写真集 shelf). */
export function Shelf({ items, label, tall }: { items: CatalogItem[]; label: string; tall?: boolean }) {
  if (!items.length) return null;
  return (
    <ul className={tall ? "shelf shelf-tall" : "shelf"} aria-label={label}>
      {items.map((p) => <li key={p.id}><ProductTile p={p} /></li>)}
    </ul>
  );
}

export function ProductGrid({ items }: { items: CatalogItem[] }) {
  if (!items.length) return <p className="sub">公開中の作品はまだありません。</p>;
  return <ul className="grid">{items.map((p) => <li key={p.id}><ProductTile p={p} /></li>)}</ul>;
}

/** Section heading on browsing pages: Japanese only (ADR-0042 §4), with an optional link on the right. */
export function SectionHead({ id, title, link }: { id: string; title: string; link?: { href: string; label: string } }) {
  return (
    <div className="section-head">
      <h2 id={id}>{title}</h2>
      {link ? <a href={link.href}>{link.label}</a> : null}
    </div>
  );
}

export function CastShelf({ casts }: { casts: CastSummary[] }) {
  return (
    <ul className="shelf cast-shelf" aria-label="キャスト">
      {casts.map((c) => (
        <li key={c.slug}>
          <a className="tile cast-tile" href={`/casts/${c.slug}`}>
            <Art src={c.imageUrl} alt="" seed={c.name} round />
            <span className="t"><Ja>{c.name}</Ja></span>
            <span className="s">{`${c.productCount}作品`}</span>
          </a>
        </li>
      ))}
    </ul>
  );
}
