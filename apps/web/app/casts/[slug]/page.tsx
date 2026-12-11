import { loadCast } from "@mimii/server";
import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { cache } from "react";
import { Art, ProductGrid } from "../../../src/components";
import { readDeps } from "../../../src/deps";

export const dynamic = "force-dynamic";

type Props = { params: Promise<{ slug: string }> };
const load = cache((slug: string) => loadCast(readDeps().db, slug, null));

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const c = await load((await params).slug);
  if (!c) return { title: "キャストが見つかりません", robots: { index: false } };
  return {
    title: c.name,
    description: c.bio ?? `${c.name}の音声作品一覧`,
    alternates: { canonical: `/casts/${c.slug}` },
    openGraph: { title: c.name, ...(c.imageUrl ? { images: [c.imageUrl] } : {}) },
  };
}

/** Cast page (share target of C01). Only on-sale works are listed. */
export default async function CastPage({ params }: Props) {
  const c = await load((await params).slug);
  if (!c) notFound();
  return (
    <main className="wrap">
      <section style={{ display: "grid", gap: 16, gridTemplateColumns: "minmax(0, 200px) minmax(0, 1fr)", alignItems: "center" }}>
        <Art src={c.imageUrl} alt={`${c.name}の写真`} />
        <div style={{ display: "grid", gap: 8 }}>
          <h1>{c.name}</h1>
          {c.bio ? <p style={{ margin: 0 }}>{c.bio}</p> : null}
        </div>
      </section>
      <section aria-labelledby="works" style={{ display: "grid", gap: 16 }}>
        <h2 id="works">作品</h2>
        <ProductGrid items={c.products} />
      </section>
    </main>
  );
}
