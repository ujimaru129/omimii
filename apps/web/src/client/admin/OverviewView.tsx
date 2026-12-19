"use client";
import type { AdminOverview } from "@mimii/domain";
import { BillingAttentionCards } from "./OrdersView";
import { Ja } from "../Ja";
import { ArtThumb, fmtDate, Help, hasRole, JOB_LABEL, KIND_LABEL, Loading, PageHead, Status, useAdmin, useMe } from "./ui";

export function OverviewView() {
  const me = useMe();
  const isEditor = hasRole(me, "editor");
  const seesBilling = hasRole(me, "support") || hasRole(me, "finance");
  // The content overview is for editors; support / finance get their own queue (no 403 page).
  const { data, error } = useAdmin<AdminOverview>(isEditor ? "overview" : null);
  if (!isEditor) {
    return (
      <>
        <PageHead title="ダッシュボード" />
        {seesBilling ? (
          <>
            <h2 className="section-title">決済の対応待ち</h2>
            <BillingAttentionCards />
            <p className="sub">注文の検索・一部返金の確認・止まった決済通知の再実行は <a href="/admin/orders">注文・返金</a> で行います。</p>
          </>
        ) : null}
        {hasRole(me, "finance") ? <p className="sub">日ごとの売上・試聴から購入までの流れは <a href="/admin/sales">売上</a>、月ごとのロイヤリティ・支払額は <a href="/admin/royalties">ロイヤリティ精算</a> で確認できます。</p> : null}
      </>
    );
  }
  if (!data) return <Loading error={error} />;
  const p = data.products;
  return (
    <>
      <PageHead title="ダッシュボード">
        <a className="btn" href="/admin/products?new=1">作品を追加</a>
      </PageHead>
      {/* M10: tiles with nothing in them are faint; only the ones that need someone to act are coloured.
          M12: each row of tiles has a heading. M13: the lists below appear only when they have something in them,
          so a tile at 0 is not a link to an empty list. */}
      <section className="dash-group" aria-labelledby="dash-products">
        <h2 id="dash-products">作品</h2>
        <div className="cards">
          <a className={`stat${p.draft ? "" : " zero"}`} href="/admin/products?status=draft"><b>{p.draft}</b><span>下書き</span><small>お客さんにはまだ見えません</small></a>
          <a className={`stat${p.review ? " todo" : " zero"}`} href="/admin/products?status=review"><b>{p.review}</b><span>承認済み・公開待ち</span><small>公開の操作を待っています</small></a>
          <a className={`stat${p.published ? "" : " zero"}`} href="/admin/products?status=published"><b>{p.published}</b><span>公開中</span><small>いま販売しています</small></a>
          {data.pendingQc.length ? (
            <a className="stat todo" href="#qc"><b>{data.pendingQc.length}</b><span>聴いて確認待ちの音源</span><small>下の一覧から聴いて確認</small></a>
          ) : (
            <div className="stat zero"><b>0</b><span>聴いて確認待ちの音源</span><small>確認待ちはありません</small></div>
          )}
          {data.failedJobs.length ? (
            <a className="stat alert" href="#failed"><b>{data.failedJobs.length}</b><span>処理に失敗した音源</span><small>下の一覧から開いて再実行</small></a>
          ) : (
            <div className="stat zero"><b>0</b><span>処理に失敗した音源</span><small>失敗はありません</small></div>
          )}
        </div>
      </section>
      {seesBilling ? (
        <section className="dash-group" aria-labelledby="dash-billing">
          <h2 id="dash-billing">注文・決済</h2>
          <BillingAttentionCards />
        </section>
      ) : null}
      {hasRole(me, "finance") ? (
        <p className="sub">日ごとの売上・試聴から購入までの流れは <a href="/admin/sales">売上</a>、月ごとのロイヤリティ・支払額は <a href="/admin/royalties">ロイヤリティ精算</a> で確認できます。</p>
      ) : null}

      {data.contractEnded.length ? (
        <section className="panel" aria-labelledby="contract-ended">
          <div className="panel-head"><h2 id="contract-ended">契約が終了したキャスト</h2></div>
          <Help lead="有効な契約がないため、新規の販売は自動で止まっています（ストア・Web とも）。">
            購入済みの人の再生は止まっていません。契約で既購入者への提供が認められていない場合は、根拠を確認してトラックごとに再生を停止してください。
          </Help>
          <table className="t">
            <thead><tr><th>キャスト</th><th>契約終了</th><th>既購入者への提供</th><th>再生停止済み</th></tr></thead>
            <tbody>
              {data.contractEnded.map((c) => (
                <tr key={c.castId}>
                  <td><a className="title" href={`/admin/casts/${c.castId}`}>{c.castName}</a></td>
                  <td className="num sub">{c.endedAt ? fmtDate(c.endedAt) : "契約なし"}</td>
                  <td>{c.continuingAccess ? <Status s="ok" label="契約で継続可" /> : <Status s="ng" label="契約で継続不可・要判断" />}</td>
                  <td className="num">{c.blockedTrackCount} / {c.trackCount} トラック</td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>
      ) : null}

      {(() => {
        const qcPanel = data.pendingQc.length ? (
          <section className="panel" id="qc">
            <div className="panel-head"><h2>聴いて確認待ち</h2></div>
            <Help lead="アップロードした音源を、公開の前に耳で聴いて確かめます（QC＝品質確認）。">
              ノイズ・音切れ・音量・試聴の切り出し位置を耳で確かめ、問題なければ合格にします。
            </Help>
            <table className="t">
              <thead><tr><th>トラック</th><th>種類</th><th title="音源を差し替えるたびに増える番号（v1, v2…）">何回目の音源</th><th /></tr></thead>
              <tbody>
                {data.pendingQc.map((a) => (
                  <tr key={a.assetId}>
                    <td className="col-title"><a className="title" href={`/admin/tracks/${a.trackId}`}><Ja>{a.trackTitle}</Ja></a></td>
                    <td>{a.kind === "delivery" ? "配信用" : "試聴"}</td>
                    <td className="num">v{a.version}</td>
                    <td className="num"><a className="btn ghost small" href={`/admin/tracks/${a.trackId}#qc-${a.assetId}`}>聴く</a></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </section>
        ) : null;
        const reviewPanel = data.reviewQueue.length ? (
          <section className="panel">
            <div className="panel-head"><h2>公開待ち</h2></div>
            <table className="t">
              <tbody>
                {data.reviewQueue.map((r) => (
                  <tr key={r.id}>
                    <td className="col-title"><div className="title-cell"><ArtThumb seed={r.title} /><div><a className="title" href={`/admin/products/${r.id}`}><Ja>{r.title}</Ja></a><div className="sub">{r.castName}・{KIND_LABEL[r.kind]}</div></div></div></td>
                    <td className="num"><Status s={r.status} /></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </section>
        ) : null;
        return qcPanel && reviewPanel ? <div className="cols">{qcPanel}{reviewPanel}</div> : qcPanel ?? reviewPanel;
      })()}

      {data.failedJobs.length ? (
        <section className="panel" id="failed">
          <div className="panel-head"><h2>処理に失敗した音源</h2></div>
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
        </section>
      ) : null}
    </>
  );
}
