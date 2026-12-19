import { type CastSummary, type CatalogItem, itemLengthLabel, jacketTone, KIND_LABEL, KIND_LABEL_EN } from "@mimii/domain";
import type { CSSProperties } from "react";
import { Ja } from "./client/Ja";
import { KindMark, markFor } from "./client/ui";

/** CSS variables for a work's paper tone (typographic jacket, photo-card ground). Same tone as the app. */
export function toneVars(seed: string): CSSProperties {
  const t = jacketTone(seed);
  return { "--jk-bg": t.bg, "--jk-fg": t.fg, "--jk-sub": t.sub, "--jk-rule": t.rule } as CSSProperties;
}

/**
 * Artwork. Plain <img> for approved public URLs; otherwise the typographic jacket (B 誌面, as in the
 * app): a paper tone from the seed, the title set in type, a hairline and the cast / length. Mid sizes
 * show no text below 120px, only a small kind mark (container queries in globals.css; rule 4, W12); casts
 * (`round`) show a person's silhouette. The type inside is decorative: the image is labelled as a whole.
 */
export function Art({ src, alt, seed, className, round, title, label, caption, meta, kind }: {
  src: string | null;
  alt: string;
  seed: string;
  className?: string;
  round?: boolean;
  /** text set on the jacket; defaults to the seed */
  title?: string;
  /** short English label, top left (large sizes) */
  label?: string;
  /** cast name, bottom left (large sizes) */
  caption?: string;
  /** length, bottom right (large sizes) */
  meta?: string;
  /** product kind: picks the small mark (waveform for voice, book for photobooks) */
  kind?: string;
}) {
  const cls = `art${round ? " art-round" : ""}${className ? ` ${className}` : ""}`;
  if (src) return <img className={cls} src={src} alt={alt} loading="lazy" />;
  const text = title ?? seed;
  return (
    <div className={`jk ${cls}`} style={toneVars(seed)} role={alt ? "img" : undefined} aria-label={alt || undefined} aria-hidden={alt ? undefined : true}>
      <div className="jk-in" aria-hidden="true">
        {round ? (
          <KindMark kind="cast" className="jk-mark" />
        ) : (
          <>
            <span className="jk-label">{label ?? ""}</span>
            <span className="jk-body">
              <span className="jk-title">{text}</span>
              {caption || meta ? <span className="jk-foot"><span>{caption ?? ""}</span><span>{meta ?? ""}</span></span> : null}
            </span>
            <KindMark kind={markFor(kind)} className="jk-mark" />
          </>
        )}
      </div>
    </div>
  );
}

/**
 * Photo card (C 誌面): the jacket photo fills a 4:5 card with a dark scrim at the bottom carrying the
 * English kind label, the title and cast / length. Without an image the paper tone stands in.
 * The text is real text: it is the link's accessible name.
 */
export function ProductTile({ p }: { p: CatalogItem }) {
  const photo = Boolean(p.artworkUrl);
  return (
    <a className={`card${photo ? " photo" : ""}`} href={`/products/${p.slug}`} style={toneVars(p.title)}>
      {p.artworkUrl ? <img src={p.artworkUrl} alt="" loading="lazy" /> : null}
      <span className="card-txt">
        <span className="en" aria-hidden="true">{KIND_LABEL_EN[p.kind]}</span>
        <span className="visually-hidden">{`${KIND_LABEL[p.kind]}、`}</span>
        <span className="t"><Ja>{p.title}</Ja></span>
        <span className="s">{`${p.cast.name} · ${itemLengthLabel(p)}`}</span>
      </span>
    </a>
  );
}

export function Shelf({ items, label }: { items: CatalogItem[]; label: string }) {
  if (!items.length) return null;
  return (
    <ul className="shelf" aria-label={label}>
      {items.map((p) => <li key={p.id}><ProductTile p={p} /></li>)}
    </ul>
  );
}

export function ProductGrid({ items }: { items: CatalogItem[] }) {
  if (!items.length) return <p className="sub">公開中の作品はまだありません。</p>;
  return <ul className="grid">{items.map((p) => <li key={p.id}><ProductTile p={p} /></li>)}</ul>;
}

/**
 * Section heading on browsing pages: the Japanese title with a quiet English label to its right (below
 * when narrow), never above it (rule 5). The label is decorative.
 */
export function SectionHead({ id, title, en, link }: { id: string; title: string; en?: string; link?: { href: string; label: string } }) {
  return (
    <div className="section-head">
      <h2 id={id}>{title}</h2>
      {en ? <span className="en" aria-hidden="true">{en}</span> : null}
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
