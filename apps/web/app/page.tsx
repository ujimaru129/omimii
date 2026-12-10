export default function Home() {
  return (
    <main style={{ padding: 32 }}>
      <h1 style={{ fontSize: 24 }}>{process.env.BRAND_NAME ?? "mimii."}</h1>
      <p style={{ color: "#BBB5C8" }}>Phase0: API only. Web storefront (W01/W02) is Phase1.</p>
    </main>
  );
}
