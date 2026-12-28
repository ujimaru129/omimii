import { brandFromEnv, formatDuration, KIND_LABEL } from "@mimii/domain";
import { isCardOnlySlug, loadProduct } from "@mimii/server";
import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { cache } from "react";
import { OwnedProduct } from "../../../src/client/OwnedProduct";
import { ProductBody } from "../../../src/client/ProductBody";
import { readDeps } from "../../../src/deps";

export const dynamic = "force-dynamic";

type Props = { params: Promise<{ slug: string }> };
const load = cache((slug: string) => loadProduct(readDeps(), slug, null));

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const p = await load((await params).slug);
  if (!p) return { title: "作品が見つかりません", robots: { index: false }, referrer: "no-referrer" };
  const description = p.description ?? (p.kind === "photobook" && p.photobook
    ? `${p.cast.name}のデジタル写真集（${p.photobook.pageCount}ページ）。見本の写真があります。`
    : p.photobook
    ? `${p.cast.name}の${KIND_LABEL[p.kind]}（写真集${p.photobook.pageCount}ページ・音声${p.tracks.length}本・合計${formatDuration(p.durationMs)}）。見本の写真と試聴があります。`
    : `${p.cast.name}の${KIND_LABEL[p.kind]}音声作品（${p.tracks.length}本・合計${formatDuration(p.durationMs)}）。無料で試聴できます。`);
  return {
    title: `${p.title}（${p.cast.name}）`,
    description,
    alternates: { canonical: `/products/${p.slug}` },
    openGraph: { title: p.title, description, type: "website", ...(p.artworkUrl ? { images: [p.artworkUrl] } : {}) },
  };
}

/**
 * W01 Web商品: SEO page with preview, price and track list. The preview is the independent short
 * file. Purchase goes to the confirmation page (/purchase/:slug) and then Stripe Checkout.
 * A card-only product (ADR-0040 §10) is not rendered here: the browser asks the API with the visitor's
 * sign-in and shows it only to an owner (anyone else sees "not found").
 */
export default async function ProductPage({ params }: Props) {
  const slug = (await params).slug;
  const p = await load(slug);
  if (!p) {
    if (await isCardOnlySlug(readDeps(), slug)) return <OwnedProduct slug={slug} brandName={brandFromEnv(process.env).name} />;
    notFound();
  }
  const jsonLd = {
    "@context": "https://schema.org",
    "@type": "Product",
    name: p.title,
    ...(p.artworkUrl ? { image: p.artworkUrl } : {}),
    ...(p.description ? { description: p.description } : {}),
    brand: { "@type": "Person", name: p.cast.name },
    ...(p.webPrice && p.purchasable
      ? { offers: { "@type": "Offer", price: p.webPrice.amount, priceCurrency: "JPY", availability: "https://schema.org/InStock" } }
      : {}),
  };

  return (
    <div>
      <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: JSON.stringify(jsonLd).replace(/</g, "\\u003c") }} />
      <ProductBody p={p} gift={readDeps().giftsEnabled === true} />
    </div>
  );
}
