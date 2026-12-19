import {
  brandFromEnv, featureFlagsFromEnv, LEGAL_DRAFT_NOTE, LEGAL_OUTLINES, LEGAL_PENDING_NOTE, LEGAL_TITLES, legalIsFinal, legalOperatorFromEnv,
  renderPrivacy, renderTerms, renderTokushoho, splitLegalText, type LegalDocId,
} from "@mimii/domain";
import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { Ja } from "../../../src/client/Ja";

type Props = { params: Promise<{ doc: string }> };
const brand = brandFromEnv(process.env);
const isDoc = (id: string): id is LegalDocId => Object.hasOwn(LEGAL_TITLES, id);
/** Shop clauses (ADR-0031) appear only while the shop is switched on. */
const features = () => {
  const f = featureFlagsFromEnv(process.env);
  return { shop: f.shopGoods || f.shopLottery, gifts: f.gifts, cards: f.downloadCards };
};

/** Terms, privacy policy and 特商法 are full texts (legal.ts, ADR-0025); final only once filled in and approved. */
function finalOf(doc: LegalDocId): boolean {
  const op = legalOperatorFromEnv(process.env);
  if (doc === "terms") return legalIsFinal(renderTerms("web", brand.name, op, features()), op);
  if (doc === "privacy") return legalIsFinal(renderPrivacy("web", brand.name, op, features()), op);
  if (doc === "tokushoho") return legalIsFinal(renderTokushoho("web", op, features()), op);
  return false;
}

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const doc = (await params).doc;
  if (!isDoc(doc)) return { title: "ページが見つかりません", robots: { index: false } };
  // Drafts are not indexed; a page is indexed once the operator's approved text is complete.
  return { title: LEGAL_TITLES[doc], robots: { index: finalOf(doc) } };
}

/** Text with 運営者確認待ち markers highlighted. */
function Marked({ text }: { text: string }) {
  return <>{splitLegalText(text).map((p, i) => (p.tbd ? <mark key={i} className="tbd">{p.text}</mark> : p.text))}</>;
}

export default async function LegalPage({ params }: Props) {
  const doc = (await params).doc;
  if (!isDoc(doc)) notFound();
  const op = legalOperatorFromEnv(process.env);

  if (doc === "terms" || doc === "privacy") {
    const t = doc === "terms" ? renderTerms("web", brand.name, op, features()) : renderPrivacy("web", brand.name, op, features());
    return (
      <main className="wrap legal" style={{ maxWidth: 760, paddingTop: 40 }}>
        <p className="eyebrow sub">{brand.name}</p>
        <h1 style={{ fontSize: "clamp(26px, 7vw, 36px)", wordBreak: "keep-all", overflowWrap: "anywhere" }}>{LEGAL_TITLES[doc]}</h1>
        {legalIsFinal(t, op) ? null : <p className="note warn">{LEGAL_DRAFT_NOTE}</p>}
        {/* W28: a table of contents with in-page links (the text itself is unchanged) */}
        <nav className="panel legal-toc" aria-labelledby="legal-toc-h" id="toc">
          <h2 id="legal-toc-h">目次</h2>
          <ol>
            {t.articles.map((a) => <li key={a.no}><a href={`#art-${a.no}`}>{`第${a.no}条（${a.heading}）`}</a></li>)}
          </ol>
        </nav>
        <section className="panel">
          {t.articles.map((a) => {
            const single = a.paras.length === 1 && a.paras[0]?.no === null ? a.paras[0] : undefined;
            return (
            <article key={a.no} aria-labelledby={`art-${a.no}`}>
              <h2 id={`art-${a.no}`}>{`第${a.no}条（${a.heading}）`}</h2>
              {single ? (
                <Para text={single.text} items={single.items} />
              ) : (
                <ol className="paras">
                  {a.paras.map((p) => <li key={p.no}><Para text={p.text} items={p.items} /></li>)}
                </ol>
              )}
            </article>
            );
          })}
          <p><Marked text={t.supplement} /></p>
          <p className="legal-top"><a href="#toc">目次へ戻る</a></p>
        </section>
      </main>
    );
  }

  if (doc === "tokushoho") {
    const k = renderTokushoho("web", op, features());
    return (
      <main className="wrap legal" style={{ maxWidth: 760, paddingTop: 40 }}>
        <p className="eyebrow sub">{brand.name}</p>
        <h1 style={{ fontSize: "clamp(26px, 7vw, 36px)", wordBreak: "keep-all", overflowWrap: "anywhere" }}>{k.title}</h1>
        {legalIsFinal(k, op) ? null : <p className="note warn">{LEGAL_DRAFT_NOTE}</p>}
        <section className="panel">
          <dl className="legal-rows">
            {k.rows.map((r) => (
              <div key={r.label}>
                <dt><Ja>{r.label}</Ja></dt>
                <dd><Marked text={r.value} /></dd>
              </div>
            ))}
          </dl>
        </section>
      </main>
    );
  }

  const outline = LEGAL_OUTLINES.contact;
  return (
    <main className="wrap" style={{ maxWidth: 760, paddingTop: 40 }}>
      <p className="eyebrow sub">{brand.name}</p>
      <h1 style={{ fontSize: "clamp(26px, 7vw, 36px)", wordBreak: "keep-all", overflowWrap: "anywhere" }}>{LEGAL_TITLES[doc]}</h1>
      <p className="note warn">{LEGAL_PENDING_NOTE}</p>
      <section className="panel">
        <h2>窓口</h2>
        <p>
          {op.email ? `メール：${op.email}` : <mark className="tbd">【運営者確認待ち：問い合わせ用メールアドレス】</mark>}
          {op.contactUrl?.startsWith("https://") ? <><br />お問い合わせフォーム：<a href={op.contactUrl} style={{ textDecoration: "underline" }}>{op.contactUrl}</a></> : null}
        </p>
      </section>
      {outline.sections.map((s) => (
        <section key={s.heading} className="panel">
          <h2>{s.heading}</h2>
          <ul style={{ margin: 0, paddingLeft: 20, display: "grid", gap: 6 }}>{s.items.map((i) => <li key={i}>{i}</li>)}</ul>
        </section>
      ))}
    </main>
  );
}

function Para({ text, items }: { text: string; items: string[] }) {
  return (
    <>
      <Marked text={text} />
      {items.length ? (
        <ol className="items">{items.map((i) => <li key={i}><Marked text={i} /></li>)}</ol>
      ) : null}
    </>
  );
}
