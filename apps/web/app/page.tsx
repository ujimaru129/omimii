import { brandFromEnv } from "@mimii/domain";

export default function Home() {
  const brand = brandFromEnv(process.env);
  return (
    <main style={{ padding: 32 }}>
      <h1 style={{ fontSize: 24 }}>
        {brand.name}
        <span style={{ fontSize: 13, color: "#BBB5C8", marginLeft: 8 }}>{brand.nameKana}</span>
      </h1>
      <p style={{ color: "#BBB5C8" }}>Phase0: API only. Web storefront (W01/W02) is Phase1.</p>
    </main>
  );
}
