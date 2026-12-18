"use client";
import type { ProductDetail } from "@mimii/domain";
import { useEffect, useState } from "react";
import { api } from "./api";
import { useAuth } from "./auth";
import { ProductBody } from "./ProductBody";

/**
 * Page of a card-only product (ADR-0040 §10): the API returns it only to someone who owns it, so the
 * page asks with the visitor's sign-in. Anyone else sees the same "not found" as a missing page.
 */
export function OwnedProduct({ slug, brandName }: { slug: string; brandName: string }) {
  const { ready, signedIn } = useAuth();
  const [p, setP] = useState<ProductDetail | null | "none">(null);
  useEffect(() => {
    if (!ready) return;
    if (!signedIn) {
      setP("none");
      return;
    }
    let live = true;
    api<ProductDetail>("GET", `/v1/products/${encodeURIComponent(slug)}`)
      .then((d) => {
        if (!live) return;
        setP(d);
        document.title = `${d.title}（${d.cast.name}）｜${brandName}`;
      })
      .catch(() => live && setP("none"));
    return () => {
      live = false;
    };
  }, [ready, signedIn, slug, brandName]);

  if (p === null) return <main className="wrap"><div className="center"><div className="spinner" aria-label="読み込み中" /></div></main>;
  if (p === "none") {
    return (
      <main className="wrap narrow" style={{ paddingTop: 64 }}>
        <div className="center">
          <h1 style={{ fontSize: 36 }}>ページが見つかりません</h1>
          <p className="sub">販売が終了したか、URL が変わった可能性があります。</p>
          {signedIn ? null : <p className="sub">お持ちの作品は、ログインするとライブラリで見られます。</p>}
          <div style={{ display: "flex", gap: 12, flexWrap: "wrap", justifyContent: "center" }}>
            <a href="/" className="btn">トップへ</a>
            {signedIn ? null : <a href={`/login?next=${encodeURIComponent(`/products/${slug}`)}`} className="btn ghost">ログイン</a>}
          </div>
        </div>
      </main>
    );
  }
  return <div><ProductBody p={p} gift={false} /></div>;
}
