import { formatDuration, KIND_LABEL } from "@mimii/domain";
import { loadProduct } from "@mimii/server";
import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { GiftForm } from "../../../../src/client/GiftForm";
import { Art } from "../../../../src/components";
import { readDeps } from "../../../../src/deps";

// Feature flags are read per request (not at build time): an OFF feature is a 404.
export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "プレゼントする", robots: { index: false } };

/** Gift checkout (ADR-0032): the card, the sender's name and message, then Stripe (card only). */
export default async function GiftNewPage({ params }: { params: Promise<{ slug: string }> }) {
  if (readDeps().giftsEnabled !== true) notFound();
  const p = await loadProduct(readDeps(), (await params).slug, null);
  if (!p) notFound();
  return (
    <main className="wrap" style={{ maxWidth: 760, paddingTop: 32 }}>
      <a href={`/products/${p.slug}`} className="sub">‹ 作品ページに戻る</a>
      <h1 style={{ fontSize: 32 }}>プレゼントする</h1>
      <div style={{ display: "grid", gridTemplateColumns: "96px 1fr", gap: 16, alignItems: "center" }}>
        <Art src={p.artworkUrl} alt="" seed={p.title} className="shadow" />
        <div style={{ display: "grid", gap: 2 }}>
          <b style={{ fontSize: 18 }}>{p.title}</b>
          <span className="sub">{p.kind === "photobook"
            ? `${p.cast.name}・${KIND_LABEL[p.kind]}・写真${p.photobook?.photoCount ?? 0}枚`
            : `${p.cast.name}・${KIND_LABEL[p.kind]}・${p.tracks.length}本・合計${formatDuration(p.durationMs)}`}</span>
        </div>
      </div>
      <p className="sub">お支払いの後にできるリンクを、LINE などで相手に送ります。相手の連絡先や住所は必要ありません。受け取りは Web で行い、受け取った作品はアプリでも見られます。</p>
      <GiftForm product={{ id: p.id, slug: p.slug, title: p.title, kind: p.kind, purchasable: p.purchasable, price: p.webPrice?.amount ?? null }} />
    </main>
  );
}
