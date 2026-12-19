import { formatDuration, KIND_LABEL } from "@mimii/domain";
import { loadProduct } from "@mimii/server";
import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { CheckoutPanel } from "../../../src/client/CheckoutPanel";
import { Ja } from "../../../src/client/Ja";
import { Art } from "../../../src/components";
import { readDeps } from "../../../src/deps";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "購入内容の確認", robots: { index: false } };

/**
 * B01 on the web: final confirmation before Stripe Checkout. Shows what 特商法 requires on the
 * last screen before ordering (item, quantity, price incl. tax, payment method/timing, delivery
 * timing, cancellation). The amount comes from the server, never from the browser.
 */
export default async function PurchasePage({ params }: { params: Promise<{ slug: string }> }) {
  const p = await loadProduct(readDeps(), (await params).slug, null);
  if (!p) notFound();
  return (
    <main className="wrap proc" style={{ maxWidth: 760, paddingTop: 32 }}>
      <a href={`/products/${p.slug}`} className="sub">‹ 作品ページに戻る</a>
      <h1 className="page-title">購入内容の確認</h1>
      <div style={{ display: "grid", gridTemplateColumns: "96px minmax(0, 1fr)", gap: 16, alignItems: "center" }}>
        <Art src={p.artworkUrl} alt="" seed={p.title} kind={p.kind} />
        <div style={{ display: "grid", gap: 4 }}>
          <b style={{ fontSize: 18 }}><Ja>{p.title}</Ja></b>
          <span className="sub">{p.kind === "photobook"
            ? `${p.cast.name}・${KIND_LABEL[p.kind]}・写真${p.photobook?.photoCount ?? 0}枚`
            : `${p.cast.name}・${KIND_LABEL[p.kind]}・${p.tracks.length}本・合計${formatDuration(p.durationMs)}`}</span>
        </div>
      </div>
      <CheckoutPanel product={{ id: p.id, slug: p.slug, title: p.title, kind: p.kind, purchasable: p.purchasable, price: p.webPrice?.amount ?? null, trackIds: p.tracks.map((t) => t.id) }} />
    </main>
  );
}
