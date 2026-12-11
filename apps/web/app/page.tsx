import { queryCasts, queryCatalog } from "@mimii/server";
import { CastList, ProductGrid } from "../src/components";
import { readDeps } from "../src/deps";

export const dynamic = "force-dynamic";

/** Storefront top: 新着 and キャスト. Purchases on the web arrive with Stripe Checkout (sprint 4). */
export default async function Home() {
  const { db } = readDeps();
  const [latest, casts] = await Promise.all([queryCatalog(db, { limit: 24 }), queryCasts(db)]);
  return (
    <main className="wrap">
      <section aria-labelledby="latest" style={{ display: "grid", gap: 16 }}>
        <h2 id="latest">新着</h2>
        <ProductGrid items={latest.items} />
      </section>
      {casts.length ? (
        <section aria-labelledby="casts" style={{ display: "grid", gap: 16 }}>
          <h2 id="casts">キャスト</h2>
          <CastList casts={casts} />
        </section>
      ) : null}
    </main>
  );
}
