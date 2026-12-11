import { brandFromEnv, LEGAL_DOCS, LEGAL_PENDING_NOTE, type LegalDocId } from "@mimii/domain";
import type { Metadata } from "next";
import { notFound } from "next/navigation";

type Props = { params: Promise<{ doc: string }> };
const brand = brandFromEnv(process.env);
const docOf = (id: string) => (Object.hasOwn(LEGAL_DOCS, id) ? LEGAL_DOCS[id as LegalDocId] : null);

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const d = docOf((await params).doc);
  // Not indexed until the operator's final text is in place.
  return { title: d?.title ?? "ページが見つかりません", robots: { index: false } };
}

/** Legal pages: outline only until the operator's texts are approved (never invented content). */
export default async function LegalPage({ params }: Props) {
  const d = docOf((await params).doc);
  if (!d) notFound();
  return (
    <main className="wrap" style={{ maxWidth: 760, paddingTop: 40 }}>
      <p className="eyebrow sub">{brand.name}</p>
      <h1 style={{ fontSize: 36 }}>{d.title}</h1>
      <p className="note warn">{LEGAL_PENDING_NOTE}</p>
      {d.sections.map((s) => (
        <section key={s.heading} className="panel">
          <h2>{s.heading}</h2>
          <ul style={{ margin: 0, paddingLeft: 20, display: "grid", gap: 6 }}>{s.items.map((i) => <li key={i}>{i}</li>)}</ul>
        </section>
      ))}
    </main>
  );
}
