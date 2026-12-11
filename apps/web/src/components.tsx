import { artTint, type CastSummary, type CatalogItem, formatDuration, KIND_LABEL } from "@mimii/domain";
import type { CSSProperties } from "react";

/** CSS variables for the per-work tint (placeholder art and header washes). */
export function tintVars(seed: string): CSSProperties {
  const t = artTint(seed);
  return { "--bg-tint": t.bg, "--fg": t.fg, "--glow": t.glow, "--ox": `${t.ox * 100}%`, "--oy": `${t.oy * 100}%` } as CSSProperties;
}

/** Artwork. Plain <img> for approved public URLs; tinted ripple placeholder otherwise. */
export function Art({ src, alt, seed, className }: { src: string | null; alt: string; seed: string; className?: string }) {
  const cls = `art${className ? ` ${className}` : ""}`;
  return src ? (
    <img className={cls} src={src} alt={alt} loading="lazy" />
  ) : (
    <div className={`ph ${cls}`} style={tintVars(seed)} role={alt ? "img" : undefined} aria-label={alt || undefined} aria-hidden={alt ? undefined : true} />
  );
}

export function ProductTile({ p }: { p: CatalogItem }) {
  return (
    <a className="tile" href={`/products/${p.slug}`}>
      <Art src={p.artworkUrl} alt="" seed={p.title} className="shadow" />
      <span className="t">{p.title}</span>
      <span className="s">{`${KIND_LABEL[p.kind]}・${p.cast.name}・${formatDuration(p.durationMs)}`}</span>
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

export function CastShelf({ casts }: { casts: CastSummary[] }) {
  return (
    <ul className="shelf" aria-label="キャスト">
      {casts.map((c) => (
        <li key={c.slug}>
          <a className="tile cast-tile" href={`/casts/${c.slug}`}>
            <Art src={c.imageUrl} alt="" seed={c.name} className="shadow" />
            <span className="t">{c.name}</span>
            <span className="s">{`キャスト・${c.productCount}作品`}</span>
          </a>
        </li>
      ))}
    </ul>
  );
}
