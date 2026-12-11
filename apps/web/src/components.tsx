import { type CastSummary, type CatalogItem, formatDuration, KIND_LABEL } from "@mimii/domain";

/** Server components for the storefront. Images are plain <img>: they are already-approved public URLs. */
export function Art({ src, alt }: { src: string | null; alt: string }) {
  return src ? <img className="art" src={src} alt={alt} loading="lazy" /> : <div className="ph art" role="img" aria-label={alt} />;
}

export function ProductGrid({ items }: { items: CatalogItem[] }) {
  if (!items.length) return <p className="sub">公開中の作品はまだありません。</p>;
  return (
    <ul className="grid" style={{ listStyle: "none", padding: 0, margin: 0 }}>
      {items.map((p) => (
        <li key={p.id}>
          <a className="tile" href={`/products/${p.slug}`}>
            <Art src={p.artworkUrl} alt="" />
            <span>{p.title}</span>
            <span className="sub">{`${p.cast.name}・${KIND_LABEL[p.kind]}・${formatDuration(p.durationMs)}`}</span>
          </a>
        </li>
      ))}
    </ul>
  );
}

export function CastList({ casts }: { casts: CastSummary[] }) {
  return (
    <ul className="casts" style={{ listStyle: "none", padding: 0, margin: 0 }}>
      {casts.map((c) => (
        <li key={c.slug}>
          <a className="cast" href={`/casts/${c.slug}`}>
            <Art src={c.imageUrl} alt="" />
            <span className="sub" style={{ color: "var(--text)" }}>{c.name}</span>
          </a>
        </li>
      ))}
    </ul>
  );
}
