"use client";
import type { AdminOverview } from "@mimii/domain";
import { fmtDate, JOB_LABEL, KIND_LABEL, Loading, PageHead, Status, useAdmin } from "./ui";

export function OverviewView() {
  const { data, error } = useAdmin<AdminOverview>("overview");
  if (!data) return <Loading error={error} />;
  const p = data.products;
  return (
    <>
      <PageHead title="ダッシュボード">
        <a className="btn" href="/admin/products?new=1">作品を追加</a>
      </PageHead>
      <div className="cards">
        <a className="stat" href="/admin/products?status=draft"><b>{p.draft}</b><span>下書き</span></a>
        <a className="stat" href="/admin/products?status=review"><b>{p.review}</b><span>承認済み・公開待ち</span></a>
        <a className="stat" href="/admin/products?status=published"><b>{p.published}</b><span>公開中</span></a>
        <div className={`stat${data.pendingQc.length ? " alert" : ""}`}><b>{data.pendingQc.length}</b><span>QC 待ちの音源</span></div>
        <div className={`stat${data.failedJobs.length ? " alert" : ""}`}><b>{data.failedJobs.length}</b><span>処理に失敗した音源</span></div>
      </div>
      <p className="sub">売上・返金の集計はスプリント5（管理売上）で追加します。</p>

      <div className="cols">
        <section className="panel">
          <div className="panel-head"><h2>QC 待ち（聴いて確認）</h2></div>
          {data.pendingQc.length === 0 ? (
            <p className="empty">確認待ちの音源はありません。</p>
          ) : (
            <table className="t">
              <thead><tr><th>トラック</th><th>種類</th><th>版</th><th /></tr></thead>
              <tbody>
                {data.pendingQc.map((a) => (
                  <tr key={a.assetId}>
                    <td><a className="title" href={`/admin/tracks/${a.trackId}`}>{a.trackTitle}</a></td>
                    <td>{a.kind === "delivery" ? "配信用" : "試聴"}</td>
                    <td className="num">v{a.version}</td>
                    <td className="num"><a className="btn ghost small" href={`/admin/tracks/${a.trackId}#qc-${a.assetId}`}>聴く</a></td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </section>

        <section className="panel">
          <div className="panel-head"><h2>公開待ち</h2></div>
          {data.reviewQueue.length === 0 ? (
            <p className="empty">承認済みで公開待ちの作品はありません。</p>
          ) : (
            <table className="t">
              <tbody>
                {data.reviewQueue.map((r) => (
                  <tr key={r.id}>
                    <td><a className="title" href={`/admin/products/${r.id}`}>{r.title}</a><div className="sub">{r.castName}・{KIND_LABEL[r.kind]}</div></td>
                    <td className="num"><Status s={r.status} /></td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </section>
      </div>

      <section className="panel">
        <div className="panel-head"><h2>処理に失敗した音源</h2></div>
        {data.failedJobs.length === 0 ? (
          <p className="empty">失敗はありません。</p>
        ) : (
          <table className="t">
            <thead><tr><th>トラック</th><th>処理</th><th>理由</th><th>日時</th></tr></thead>
            <tbody>
              {data.failedJobs.map((j) => (
                <tr key={j.id}>
                  <td><a className="title" href={`/admin/tracks/${j.trackId}`}>{j.trackTitle}</a><div className="sub">v{j.sourceVersion}</div></td>
                  <td>{JOB_LABEL[j.kind]}</td>
                  <td className="sub" style={{ maxWidth: 420 }}>{j.lastError}</td>
                  <td className="num sub">{fmtDate(j.updatedAt)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>
    </>
  );
}
