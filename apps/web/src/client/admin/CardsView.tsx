"use client";
import {
  type AdminCard, type AdminCardBatch, type AdminCardSale, type AdminCardSalesSummary, type AdminCardSalesSummaryRow, CARD_BATCH_MAX, CARD_DEFAULT_EXPIRY_DAYS, CARD_SALE_CHANNEL_LABEL,
  type CardSaleChannel, type CardSaleKind,
} from "@mimii/domain";
import { Fragment, useEffect, useId, useState } from "react";
import { apiDownload } from "../api";
import { Ja } from "../Ja";
import { adm, fmtDate, fmtDay, Help, hasRole, KIND_LABEL, Loading, PageHead, Status, useAction, useAdmin, useMe, useToast, yen } from "./ui";

/** Download cards (ADR-0040): a card is sold offline; the buyer redeems its code on the Web. */
interface CardsData { enabled: boolean; configured: boolean; batches: AdminCardBatch[]; redeemPageUrl: string | null }
interface CardProduct { id: string; title: string; kind: string; status: string; priceJpy: number; castName: string; cardOnly: boolean }

const CARD_STATE: Record<string, string> = { active: "未使用", redeemed: "受け取り済み", voided: "無効", revoked: "取り消し" };
const PRODUCT_STATUS: Record<string, string> = { draft: "下書き", review: "公開待ち", published: "販売中", delisted: "販売停止" };

const dateInput = (d: Date) => {
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
};
/** The end of the chosen day (Japan time), so a card is good through that whole day. */
const endOfDay = (s: string) => new Date(`${s}T23:59:59+09:00`).toISOString();

export function CardsView() {
  const me = useMe();
  const finance = hasRole(me, "finance");
  const cards = useAdmin<CardsData>("cards");
  const [issuing, setIssuing] = useState<boolean | null>(null);
  if (!cards.data) return <Loading error={cards.error} />;
  const d = cards.data;
  // Issuing is occasional (M59): behind a button, the lot list first. Open by itself before the first lot.
  const canIssue = finance && d.configured;
  const issueOpen = canIssue && (issuing ?? d.batches.length === 0);
  return (
    <>
      <PageHead title="ダウンロードカード">
        {canIssue && !issueOpen ? <button type="button" className="btn" onClick={() => setIssuing(true)}>＋カードを発行</button> : null}
      </PageHead>
      <Help lead="カードやチェキに印刷するシリアルコードを発行し、売れた枚数を記録します。">
        <p>買った人は Web の受け取りページでシリアルコードを入れると、作品がライブラリに入ります（アプリでも見られます）。</p>
        <p>アプリにはシリアルコードの入力もカードの案内も出しません。</p>
      </Help>
      {!d.configured ? (
        <p className="note warn">カード用の秘密鍵（CARD_CODE_SECRET）がサーバーに設定されていないため、発行・書き出しができません。</p>
      ) : !d.enabled ? (
        <p className="note">引き換えページはまだ公開していません（FEATURE_DOWNLOAD_CARDS がオフ）。発行と CSV の書き出しはできます。</p>
      ) : null}

      {issueOpen ? (
        <IssuePanel onIssued={async () => { setIssuing(false); await cards.reload(); }} onCancel={d.batches.length ? () => setIssuing(false) : null} />
      ) : null}

      <section className="panel" aria-labelledby="card-batches">
        <h2 id="card-batches">発行したロット</h2>
        {finance && d.configured && d.batches.length > 0 ? (
          <>
            <Help lead="各ロットの「CSV」から、印刷会社に渡す「印刷会社用 CSV」と確認用の「一覧 CSV」を書き出せます。">
              <p>「印刷会社用 CSV」は印刷会社のデータ差し込み（バリアブル印刷）用です。未使用のカードだけを 1 行 1 枚で、英数字だけで書き出します。カードに差し込むのは「code」の列（シリアルコード）だけです。</p>
              <p>「一覧 CSV」は作品名や使用状況も入った確認用です。</p>
            </Help>
            {d.redeemPageUrl ? (
              <p className="sub">全カード共通で版に入れるもの：受け取りページのアドレスと、そのアドレスの QR コード <span className="mono">{d.redeemPageUrl}</span></p>
            ) : null}
          </>
        ) : null}
        {d.batches.length === 0 ? <p className="empty">まだ発行していません。</p> : (
          <div className="table-scroll">
            <table className="t card-table">
              <caption className="visually-hidden">発行したロット（新しい順）</caption>
              <thead>
                <tr>
                  <th scope="col">ロット</th><th scope="col">作品</th><th scope="col" className="num">枚数</th>
                  <th scope="col" className="num">売れた枚数</th><th scope="col" className="num">残り</th><th scope="col" className="num">受け取り済み</th><th scope="col">有効期限</th>
                  <th scope="col"><span className="visually-hidden">操作</span></th>
                </tr>
              </thead>
              <tbody>
                {d.batches.map((b) => <BatchRow key={b.id} b={b} finance={finance} configured={d.configured} onChanged={cards.reload} />)}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {finance && d.batches.length > 0 ? <ShopSummaryPanel version={d.batches} /> : null}

      <LookupPanel finance={finance} />
    </>
  );
}

function IssuePanel({ onIssued, onCancel }: { onIssued: () => Promise<void>; onCancel: (() => void) | null }) {
  const products = useAdmin<{ items: CardProduct[] }>("cards/products");
  const toast = useToast();
  const { busy, run } = useAction(toast);
  const id = useId();
  const [productId, setProductId] = useState("");
  const [label, setLabel] = useState("");
  const [quantity, setQuantity] = useState("100");
  const [price, setPrice] = useState("");
  const [noExpiry, setNoExpiry] = useState(false);
  const [expires, setExpires] = useState(() => dateInput(new Date(Date.now() + CARD_DEFAULT_EXPIRY_DAYS * 86_400_000)));
  const items = products.data?.items ?? [];
  const chosen = items.find((p) => p.id === productId) ?? null;
  const qty = Number(quantity);
  const yenValue = Number(price);
  const valid = !!chosen && label.trim().length > 0 && Number.isInteger(qty) && qty >= 1 && qty <= CARD_BATCH_MAX
    && price.trim() !== "" && Number.isInteger(yenValue) && yenValue >= 0 && (noExpiry || !!expires);

  const submit = () => run("issue", async () => {
    await adm<AdminCardBatch>("POST", "cards/batches", {
      productId, label: label.trim(), quantity: qty, unitPriceJpy: yenValue, expiresAt: noExpiry ? null : endOfDay(expires),
    });
    setLabel("");
    await onIssued();
  }, `${qty} 枚を発行しました。一覧の「印刷会社用 CSV」から印刷会社に渡すリストを書き出せます。`);

  return (
    <section className="panel" aria-labelledby={`${id}-h`}>
      {toast.node}
      <h2 id={`${id}-h`}>カードを発行する</h2>
      {!products.data ? <Loading error={products.error} /> : (
        <form className="form" onSubmit={(e) => { e.preventDefault(); if (valid) void submit(); }}>
          <div className="field">
            <label htmlFor={`${id}-p`}>作品（1 枚＝1 作品）</label>
            <select id={`${id}-p`} className="input" value={productId} onChange={(e) => {
              setProductId(e.target.value);
              const p = items.find((x) => x.id === e.target.value);
              if (p && price === "") setPrice(String(p.priceJpy));
            }}>
              <option value="">選んでください</option>
              {items.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.title}（{p.castName}・{KIND_LABEL[p.kind] ?? p.kind}・{PRODUCT_STATUS[p.status] ?? p.status}{p.cardOnly ? "・カード限定" : ""}）
                </option>
              ))}
            </select>
            {chosen && chosen.status !== "published" && chosen.status !== "delisted" ? (
              <span className="hint">この作品は公開前です。カードは先に印刷できますが、引き換えは公開後からです。</span>
            ) : null}
          </div>
          <div className="field">
            <label htmlFor={`${id}-l`}>ロット名（社内用・カードには出ません）</label>
            <input id={`${id}-l`} className="input" maxLength={60} value={label} placeholder="例：12月イベント手売り"
              onChange={(e) => setLabel(e.target.value)} />
          </div>
          <div className="two">
            <div className="field">
              <label htmlFor={`${id}-q`}>枚数（{CARD_BATCH_MAX.toLocaleString("ja-JP")} 枚まで）</label>
              <input id={`${id}-q`} className="input sm" inputMode="numeric" value={quantity} onChange={(e) => setQuantity(e.target.value.replace(/\D/g, ""))} />
            </div>
            <div className="field">
              <label htmlFor={`${id}-y`}>1 枚の販売価格（税込・円）</label>
              <input id={`${id}-y`} className="input sm" inputMode="numeric" value={price} onChange={(e) => setPrice(e.target.value.replace(/\D/g, ""))} />
              <Help field lead="販売を記録するときの 1 枚の金額の初期値です。">
                ロイヤリティは、ロットの「販売」で記録した売れた枚数で計算します（受け取りでは数えません）。
              </Help>
            </div>
          </div>
          <div className="field" role="group" aria-labelledby={`${id}-e`}>
            <span id={`${id}-e`} className="label">有効期限</span>
            <label className="toggle">
              <input type="checkbox" checked={noExpiry} onChange={(e) => setNoExpiry(e.target.checked)} />期限なし
            </label>
            {!noExpiry ? (
              <input aria-label="有効期限（この日の終わりまで）" className="input sm" type="date" value={expires} min={dateInput(new Date())}
                onChange={(e) => setExpires(e.target.value)} />
            ) : null}
            <span className="hint">期限を過ぎたカードは引き換えられません（あとから延ばせません）。</span>
          </div>
          <div className="btn-row">
            <button className="btn" disabled={!valid || busy != null}>{busy ? "発行中…" : "発行する"}</button>
            {onCancel ? <button type="button" className="btn ghost" onClick={onCancel}>やめる</button> : null}
          </div>
        </form>
      )}
    </section>
  );
}

function BatchRow({ b, finance, configured, onChanged }: { b: AdminCardBatch; finance: boolean; configured: boolean; onChanged: () => Promise<void> }) {
  const toast = useToast();
  const { busy, run } = useAction(toast);
  const [open, setOpen] = useState(false);
  const id = useId();
  const expired = b.expiresAt != null && new Date(b.expiresAt).getTime() <= Date.now();
  // Cards left to sell, counted as the server checks a sale (M61). An expired lot's unsold cards were never delivered.
  const left = Math.max(b.sellable - b.sold, 0);
  const canVoid = !b.voidedAt; // support or finance; the server checks the role
  // The 「CSV」 menu (M60): download, then close the menu.
  const download = (e: { currentTarget: HTMLElement }, path: string, file: string, ok: string) => {
    e.currentTarget.closest("details")?.removeAttribute("open");
    void run("csv", () => apiDownload(path, file), ok);
  };
  return (
    <>
      <tr>
        <th scope="row">
          <span className="mono">{b.ref}</span> {b.label}
          <div className="sub">{fmtDate(b.createdAt)}{b.createdByEmail ? `・${b.createdByEmail}` : ""}</div>
          {b.voidedAt ? <div className="sub">無効にしました（{fmtDate(b.voidedAt)}）：{b.voidReason}</div> : null}
        </th>
        <td className="col-title">
          <Ja>{b.productTitle}</Ja>
          <div className="sub">{KIND_LABEL[b.productKind] ?? b.productKind}・{yen(b.unitPriceJpy)}／枚</div>
        </td>
        <td className="num">{b.quantity.toLocaleString("ja-JP")}</td>
        <td className="num">
          {b.sold.toLocaleString("ja-JP")}{b.sold ? <div className="sub">{yen(b.soldAmount)}</div> : null}
        </td>
        <td className="num">
          {b.voidedAt ? <span className="sub">— 無効</span>
            : expired ? <><span className="sub">— 未納品</span>{left ? <div className="sub">売れ残り {left.toLocaleString("ja-JP")}枚</div> : null}</>
            : left.toLocaleString("ja-JP")}
        </td>
        <td className="num">
          {b.redeemed.toLocaleString("ja-JP")}
          {b.voided || b.revoked ? <div className="sub">無効 {b.voided}{b.revoked ? `・取り消し ${b.revoked}` : ""}</div> : null}
        </td>
        <td className="nowrap">
          {b.expiresAt ? <>{fmtDay(b.expiresAt)}{expired ? <div><Status s="review" label="期限切れ" /></div> : null}</> : "期限なし"}
        </td>
        <td>
          {toast.node}
          <div className="btn-row">
            {finance && configured ? (
              <details className="csv-menu">
                <summary className="btn ghost small">CSV</summary>
                <div className="csv-menu-list" role="group" aria-label={`${b.ref} の CSV`}>
                  <button type="button" className="btn-text" disabled={busy != null}
                    onClick={(e) => download(e, `/v1/admin/cards/batches/${b.id}/csv`, `cards-${b.ref}.csv`, "CSV を書き出しました")}>
                    一覧 CSV（確認用）
                  </button>
                  {!b.voidedAt ? (
                    <button type="button" className="btn-text" disabled={busy != null}
                      onClick={(e) => download(e, `/v1/admin/cards/batches/${b.id}/csv?format=print`, `cards-${b.ref}-print.csv`, "印刷会社用 CSV を書き出しました")}>
                      印刷会社用 CSV
                    </button>
                  ) : null}
                </div>
              </details>
            ) : null}
            {finance || canVoid ? (
              <button type="button" className="btn ghost small" aria-expanded={open} aria-controls={`${id}-s`} onClick={() => setOpen(!open)}>
                {finance ? "販売" : "ロットの操作"}
              </button>
            ) : null}
          </div>
        </td>
      </tr>
      {open ? (
        <tr id={`${id}-s`}>
          <td colSpan={8}>
            {finance ? <SalesPanel b={b} onChanged={onChanged} /> : null}
            {canVoid ? <VoidBatch b={b} onChanged={onChanged} /> : null}
          </td>
        </tr>
      ) : null}
    </>
  );
}

/** 「無効にする」 at the bottom of the lot's panel (M60), away from the everyday buttons; a reason confirms it. */
function VoidBatch({ b, onChanged }: { b: AdminCardBatch; onChanged: () => Promise<void> }) {
  const toast = useToast();
  const { busy, run } = useAction(toast);
  const [voiding, setVoiding] = useState(false);
  const [reason, setReason] = useState("");
  const id = useId();
  const voidBatch = () => run("void", async () => {
    await adm("POST", `cards/batches/${b.id}/void`, { reason: reason.trim() });
    setVoiding(false);
    await onChanged();
  }, "未使用のカードを無効にしました");
  return (
    <div className="card-void">
      {toast.node}
      {!voiding ? (
        <div className="btn-row">
          <button type="button" className="btn danger small" aria-expanded={false} aria-controls={`${id}-v`} onClick={() => setVoiding(true)}>このロットを無効にする</button>
        </div>
      ) : (
        <form id={`${id}-v`} className="form" onSubmit={(e) => { e.preventDefault(); if (reason.trim().length >= 5) void voidBatch(); }}>
          <p className="note caution">このロットの未使用のカードをすべて使えなくします（元に戻せません）。受け取り済みのカードはそのままです。</p>
          <div className="field">
            <label htmlFor={`${id}-r`}>理由（5 文字以上・記録されます）</label>
            <input id={`${id}-r`} className="input" maxLength={300} value={reason} placeholder="例：印刷ミスで刷り直し" onChange={(e) => setReason(e.target.value)} />
          </div>
          <div className="btn-row">
            <button className="btn danger" disabled={reason.trim().length < 5 || busy != null}>無効にする</button>
            <button type="button" className="btn ghost" onClick={() => setVoiding(false)}>やめる</button>
          </div>
        </form>
      )}
    </div>
  );
}

/** Yen with a leading minus sign for returns (¥-1,400 reads badly). */
const signedYen = (n: number) => (n < 0 ? `−${yen(-n)}` : yen(n));

/** Today in Japan, as YYYY-MM-DD. */
const todayJst = () => new Date(Date.now() + 9 * 3_600_000).toISOString().slice(0, 10);
/** A moment's day in Japan, as YYYY-MM-DD. */
const jstDay = (iso: string) => new Date(new Date(iso).getTime() + 9 * 3_600_000).toISOString().slice(0, 10);

/** Card sales of a batch (ADR-0040 §15): royalties are paid on the cards sold, recorded here. */
function SalesPanel({ b, onChanged }: { b: AdminCardBatch; onChanged: () => Promise<void> }) {
  const sales = useAdmin<{ items: AdminCardSale[]; counterparties: string[]; rate: { royaltyBps: number | null; cardRoyaltyBps: number | null } | null }>(`cards/batches/${b.id}/sales`);
  const toast = useToast();
  const { busy, run } = useAction(toast);
  const id = useId();
  const [kind, setKind] = useState<CardSaleKind>("sale");
  const [channel, setChannel] = useState<CardSaleChannel>("direct");
  const [bookedOn, setBookedOn] = useState(todayJst);
  // An expired batch's last sale day comes first (a sale after it cannot be recorded).
  const [soldOn, setSoldOn] = useState(() => {
    const last = b.expiresAt ? jstDay(b.expiresAt) : null;
    return last && last < todayJst() ? last : todayJst();
  });
  const [quantity, setQuantity] = useState("");
  const [unit, setUnit] = useState(String(b.unitPriceJpy));
  const [counterparty, setCounterparty] = useState("");
  const [note, setNote] = useState("");
  const [ratePct, setRatePct] = useState("");
  const qty = Number(quantity);
  const rateOk = ratePct.trim() === "" || (/^\d{1,3}(\.\d{1,2})?$/.test(ratePct.trim()) && Number(ratePct) <= 100);
  const r = sales.data?.rate;
  const talentBps = r ? (r.cardRoyaltyBps ?? r.royaltyBps) : null;
  const unitValue = Number(unit);
  const sellable = b.sellable;
  // The last day a card of this batch could sell: an expired card left unsold was never delivered.
  const lastSaleDay = b.expiresAt ? jstDay(b.expiresAt) : null;
  const expired = b.expiresAt != null && new Date(b.expiresAt).getTime() <= Date.now();
  const soldMax = kind === "sale" && lastSaleDay && lastSaleDay < bookedOn ? lastSaleDay : bookedOn;
  const issuedDay = jstDay(b.createdAt);
  const datesOk = !!bookedOn && !!soldOn && bookedOn <= todayJst() && soldOn <= soldMax && soldOn >= issuedDay;
  const valid = Number.isInteger(qty) && qty >= 1 && qty <= CARD_BATCH_MAX && unit.trim() !== "" && Number.isInteger(unitValue) && datesOk
    && (kind === "return" || !b.voidedAt) && rateOk;
  const total = valid ? qty * unitValue : null;

  const submit = () => run("sale", async () => {
    await adm("POST", `cards/batches/${b.id}/sales`, {
      kind, channel, soldOn, bookedOn, quantity: qty, unitAmountJpy: unitValue,
      counterparty: counterparty.trim() || null, note: note.trim() || null,
      royaltyBps: ratePct.trim() === "" ? null : Math.round(Number(ratePct) * 100),
    });
    setQuantity("");
    setNote("");
    setRatePct("");
    await Promise.all([sales.reload(), onChanged()]);
  }, kind === "sale" ? `${qty} 枚の販売を記録しました` : `${qty} 枚の返品を記録しました`);
  const remove = (x: AdminCardSale) => {
    if (!window.confirm(`${fmtDay(x.bookedOn)} の${x.kind === "sale" ? "販売" : "返品"}の記録を削除しますか？`)) return;
    void run(`del-${x.id}`, async () => {
      await adm("DELETE", `cards/sales/${x.id}`);
      await Promise.all([sales.reload(), onChanged()]);
    }, "記録を削除しました");
  };

  return (
    <div className="card-sales">
      {toast.node}
      <h3 id={`${id}-h`}>販売の記録（{b.ref}）</h3>
      <Help lead={<>ロイヤリティは<b>売れた枚数 × 定価（{yen(b.unitPriceJpy)}）× 料率</b>で、<b>計上日の月</b>に計算します。</>}>
        お客さんが受け取ったときには数えません。売上の画面も同じ枚数と定価で数えます。
      </Help>
      <p className="sub">
        売れた {b.sold.toLocaleString("ja-JP")} 枚／売れるカード {sellable.toLocaleString("ja-JP")} 枚（発行 {b.quantity.toLocaleString("ja-JP")} 枚から、1 枚ずつ無効にしたカードを除く）・受け取り済み {b.redeemed.toLocaleString("ja-JP")} 枚
      </p>
      {expired && b.expiresAt ? (
        <p className="note caution">
          有効期限（{fmtDay(b.expiresAt)}）を過ぎました。売れ残りの {Math.max(sellable - b.sold, 0).toLocaleString("ja-JP")} 枚は在庫にも売上にも数えません（未納品扱い）。期限までに売れた分は、明細が届いたあとでも記録できます。
        </p>
      ) : null}
      <form className="form" aria-labelledby={`${id}-h`} onSubmit={(e) => { e.preventDefault(); if (valid) void submit(); }}>
        <div className="chips" role="group" aria-label="記録の種類">
          <button type="button" className="chip" aria-pressed={kind === "sale"} onClick={() => setKind("sale")}>販売</button>
          <button type="button" className="chip" aria-pressed={kind === "return"} onClick={() => setKind("return")}>返品（お店から戻った分）</button>
        </div>
        <div className="two">
          <div className="field">
            <label htmlFor={`${id}-d`}>{kind === "sale" ? "販売日" : "戻った日"}</label>
            <input id={`${id}-d`} className="input sm" type="date" value={soldOn} min={issuedDay} max={soldMax} aria-invalid={!!soldOn && (soldOn > soldMax || soldOn < issuedDay)}
              onChange={(e) => setSoldOn(e.target.value)} />
            <Help field lead={kind === "sale" && lastSaleDay ? `有効期限（${fmtDay(lastSaleDay)}）までに売れた分だけ記録できます。` : "記録用です。計上日より後にはできません。"}>
              {kind === "sale" ? "実際に売れた日（お店の明細なら、その期間の最後の日など）。記録用で、計上日より後にはできません。" : "実際に戻ってきた日。記録用で、計上日より後にはできません。"}
            </Help>
          </div>
          <div className="field">
            <label htmlFor={`${id}-b`}>計上日（明細を出す日）</label>
            <input id={`${id}-b`} className="input sm" type="date" value={bookedOn} max={todayJst()} onChange={(e) => setBookedOn(e.target.value)} />
            <Help field lead="この日の月のロイヤリティ・売上・集計に入ります。">
              お店の明細が遅れて届いたときも、登録して明細を出す日にします。
            </Help>
          </div>
        </div>
        <div className="two">
          <div className="field">
            <label htmlFor={`${id}-c`}>売り先</label>
            <select id={`${id}-c`} className="input" value={channel} onChange={(e) => setChannel(e.target.value as CardSaleChannel)}>
              {(Object.keys(CARD_SALE_CHANNEL_LABEL) as CardSaleChannel[]).map((c) => <option key={c} value={c}>{CARD_SALE_CHANNEL_LABEL[c]}</option>)}
            </select>
          </div>
          <div className="field">
            <label htmlFor={`${id}-q`}>枚数</label>
            <input id={`${id}-q`} className="input sm" inputMode="numeric" value={quantity} onChange={(e) => setQuantity(e.target.value.replace(/\D/g, ""))} />
          </div>
        </div>
        <div className="two">
          <div className="field">
            <label htmlFor={`${id}-u`}>1 枚で受け取る金額（税込・円）</label>
            <input id={`${id}-u`} className="input sm" inputMode="numeric" value={unit} onChange={(e) => setUnit(e.target.value.replace(/\D/g, ""))} />
            <Help field lead="お店のときは、お店の取り分を引いた卸値です。">
              こちらに入る金額です。運営の計算用で、タレントの明細や売上の画面には出ません。
            </Help>
          </div>
          <div className="field">
            <label htmlFor={`${id}-p`}>お店・イベント名（任意）</label>
            <input id={`${id}-p`} className="input" maxLength={80} value={counterparty} placeholder="例：〇〇書店 新宿店" list={`${id}-pl`} autoComplete="off"
              onChange={(e) => setCounterparty(e.target.value)} />
            <datalist id={`${id}-pl`}>{(sales.data?.counterparties ?? []).map((n) => <option key={n} value={n} />)}</datalist>
            <Help field lead="同じお店は同じ名前で（前に入れた名前から選べます）。">
              お店ごとの集計はこの名前でまとめます。
            </Help>
          </div>
        </div>
        <div className="field">
          <label htmlFor={`${id}-n`}>メモ（任意）</label>
          <input id={`${id}-n`} className="input" maxLength={200} value={note} onChange={(e) => setNote(e.target.value)} />
        </div>
        <div className="field">
            <label htmlFor={`${id}-r`}>この記録のロイヤリティの料率（%・任意）</label>
            <span className="unit">
              <input id={`${id}-r`} className="input sm" inputMode="decimal" value={ratePct} aria-invalid={!rateOk}
                placeholder={talentBps == null ? "契約の料率" : `空欄＝${talentBps / 100}`} onChange={(e) => setRatePct(e.target.value)} />%
            </span>
            <Help field lead={`空欄のときはタレントのカードの料率${talentBps == null ? "" : `（${talentBps / 100}%）`}を使います。`}>
              卸値が違うお店の分だけ変えるときに入れます。タレントごとの料率は <a href="/admin/royalties?tab=rates">ロイヤリティ精算の「率の設定」</a> で変えられます。
            </Help>
        </div>
        <div className="btn-row">
          <button className="btn" disabled={!valid || busy != null}>
            {kind === "sale" ? "販売を記録" : "返品を記録"}{total != null ? `（${signedYen(kind === "sale" ? total : -total)}）` : ""}
          </button>
        </div>
        {b.voidedAt && kind === "sale" ? <p className="sub">無効にしたロットには販売を記録できません（返品は記録できます）。</p> : null}
      </form>
      {!sales.data ? <Loading error={sales.error} /> : sales.data.items.length === 0 ? <p className="empty">まだ記録がありません。</p> : (
        <div className="table-scroll">
          <table className="t">
            <caption className="visually-hidden">販売と返品の記録（新しい順）</caption>
            <thead>
              <tr>
                <th scope="col">計上日</th><th scope="col">内容</th><th scope="col" className="num">枚数</th><th scope="col" className="num">受け取り額</th>
                <th scope="col"><span className="visually-hidden">操作</span></th>
              </tr>
            </thead>
            <tbody>
              {sales.data.items.map((x) => (
                <tr key={x.id}>
                  <td>
                    {fmtDay(x.bookedOn)}
                    {x.soldOn !== x.bookedOn ? <div className="sub">{x.kind === "sale" ? "販売日" : "戻った日"} {fmtDay(x.soldOn)}</div> : null}
                  </td>
                  <td>
                    {x.kind === "sale" ? "販売" : "返品"}・{CARD_SALE_CHANNEL_LABEL[x.channel]}{x.counterparty ? `・${x.counterparty}` : ""}
                    {x.note ? <div className="sub">{x.note}</div> : null}
                    <div className="sub">受け取り {yen(x.unitAmountJpy)}／枚{x.royaltyBps != null ? `・料率 ${x.royaltyBps / 100}%` : ""}{x.createdByEmail ? `・${x.createdByEmail}` : ""}</div>
                  </td>
                  <td className="num">{x.kind === "return" ? "−" : ""}{x.quantity.toLocaleString("ja-JP")}</td>
                  <td className="num">{signedYen(x.amount)}</td>
                  <td>
                    {x.locked ? <span className="sub">確定済み</span> : (
                      <button type="button" className="btn danger small" disabled={busy != null} onClick={() => void remove(x)}
                        aria-label={`${fmtDay(x.bookedOn)} の${x.kind === "sale" ? "販売" : "返品"}の記録を削除`}>
                        削除
                      </button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

/** This month in Japan, as YYYY-MM. */
const thisMonthJst = () => todayJst().slice(0, 7);
const monthLabel = (m: string) => (m === "all" ? "全期間" : `${Number(m.slice(0, 4))}年${Number(m.slice(5))}月`);

/** Card sales per shop or event for a month (ADR-0040 §15): to settle consignment and check the shops' reports. */
function ShopSummaryPanel({ version }: { version: unknown }) {
  const [month, setMonth] = useState(thisMonthJst);
  const sum = useAdmin<AdminCardSalesSummary>(`cards/sales/summary?month=${month}`);
  const toast = useToast();
  const { busy, run } = useAction(toast);
  const id = useId();
  const { reload } = sum;
  // A sale recorded or deleted in a batch above changes the batch list: count again.
  useEffect(() => { void reload(); }, [version, reload]);
  const months = [...new Set([thisMonthJst(), ...(sum.data?.months ?? [])])].sort().reverse();
  // One group per shop or event (channel + name), with a subtotal when it has more than one work.
  const groups: { key: string; rows: AdminCardSalesSummaryRow[] }[] = [];
  for (const r of sum.data?.rows ?? []) {
    const key = `${r.channel}\u0000${r.counterparty ?? ""}`;
    const g = groups.at(-1);
    if (g && g.key === key) g.rows.push(r);
    else groups.push({ key, rows: [r] });
  }
  const name = (r: AdminCardSalesSummaryRow) => r.counterparty ?? (r.channel === "shop" ? "（お店の名前なし）" : "（名前なし）");
  const count = (n: number) => n.toLocaleString("ja-JP");
  return (
    <section className="panel" aria-labelledby={`${id}-h`}>
      {toast.node}
      <h2 id={`${id}-h`}>お店ごとの集計</h2>
      <Help lead="「販売」で記録した枚数と金額を、計上日の月ごと・お店ごとにまとめます。">
        <p>委託のお店との精算や、お店の売上報告との突き合わせに使えます。</p>
        <p>金額はこちらが受け取る額（税込・卸値）で、運営の計算用です（タレントの明細や売上の画面は定価で数えます）。</p>
      </Help>
      <div className="card-sum-bar">
        <div className="field">
          <label htmlFor={`${id}-m`}>期間</label>
          <select id={`${id}-m`} className="input sm" value={month} onChange={(e) => setMonth(e.target.value)}>
            {months.map((m) => <option key={m} value={m}>{monthLabel(m)}</option>)}
            <option value="all">全期間</option>
          </select>
        </div>
        <button type="button" className="btn ghost small" disabled={busy != null || !sum.data || sum.data.rows.length === 0}
          onClick={() => void run("csv", () => apiDownload(`/v1/admin/cards/sales/summary?month=${month}&format=csv`, `card-sales-${month}.csv`), "CSV を書き出しました")}>
          CSV
        </button>
      </div>
      {!sum.data ? <Loading error={sum.error} /> : sum.data.rows.length === 0 ? <p className="empty">{monthLabel(month)}の記録はありません。</p> : (
        <div className="table-scroll">
          <table className="t">
            <caption className="visually-hidden">{monthLabel(month)}のお店ごとの販売</caption>
            <thead>
              <tr>
                <th scope="col">お店・イベント</th><th scope="col">作品</th>
                <th scope="col" className="num">販売</th><th scope="col" className="num">返品</th>
                <th scope="col" className="num">差し引き</th><th scope="col" className="num">金額</th>
              </tr>
            </thead>
            <tbody>
              {groups.map((g) => {
                const t = g.rows.reduce((a, r) => ({ sold: a.sold + r.sold, returned: a.returned + r.returned, net: a.net + r.net, amount: a.amount + r.amount }),
                  { sold: 0, returned: 0, net: 0, amount: 0 });
                const first = g.rows[0] as AdminCardSalesSummaryRow;
                return (
                  <Fragment key={g.key}>
                    {g.rows.map((r) => (
                      <tr key={r.batchId}>
                        <td>{name(r)}<div className="sub">{CARD_SALE_CHANNEL_LABEL[r.channel]}</div></td>
                        <td className="col-title"><Ja>{r.productTitle}</Ja><div className="sub"><span className="mono">{r.batchRef}</span> {r.batchLabel}</div></td>
                        <td className="num">{count(r.sold)}</td>
                        <td className="num">{r.returned ? `−${count(r.returned)}` : "0"}</td>
                        <td className="num">{count(r.net)}</td>
                        <td className="num">{signedYen(r.amount)}</td>
                      </tr>
                    ))}
                    {g.rows.length > 1 ? (
                      <tr className="subtotal">
                        <th scope="row" colSpan={2}>{name(first)} の計</th>
                        <td className="num">{count(t.sold)}</td>
                        <td className="num">{t.returned ? `−${count(t.returned)}` : "0"}</td>
                        <td className="num">{count(t.net)}</td>
                        <td className="num">{signedYen(t.amount)}</td>
                      </tr>
                    ) : null}
                  </Fragment>
                );
              })}
            </tbody>
            <tfoot>
              <tr>
                <th scope="row" colSpan={2}>合計（{monthLabel(month)}）</th>
                <td className="num">{count(sum.data.total.sold)}</td>
                <td className="num">{sum.data.total.returned ? `−${count(sum.data.total.returned)}` : "0"}</td>
                <td className="num">{count(sum.data.total.net)}</td>
                <td className="num">{signedYen(sum.data.total.amount)}</td>
              </tr>
            </tfoot>
          </table>
        </div>
      )}
    </section>
  );
}

function LookupPanel({ finance }: { finance: boolean }) {
  const toast = useToast();
  const { busy, run } = useAction(toast);
  const id = useId();
  const [q, setQ] = useState("");
  const [card, setCard] = useState<AdminCard | null>(null);
  const [action, setAction] = useState<"void" | "revoke" | null>(null);
  const [reason, setReason] = useState("");
  const search = () => run("find", async () => {
    setCard(null);
    setAction(null);
    setCard(await adm<AdminCard>("GET", `cards/lookup?${new URLSearchParams({ q: q.trim() })}`));
  });
  const act = (kind: "void" | "revoke") => run(kind, async () => {
    if (!card) return;
    setCard(await adm<AdminCard>("POST", `cards/${card.id}/${kind}`, { reason: reason.trim() }));
    setAction(null);
    setReason("");
  }, kind === "void" ? "このカードを無効にしました" : "作品の権利を取り消しました");

  return (
    <section className="panel" aria-labelledby={`${id}-h`}>
      {toast.node}
      <h2 id={`${id}-h`}>カードを検索</h2>
      <Help lead="お問い合わせのときに、シリアルコードかカード番号で検索します。">
        カードに印刷されたシリアルコードか、カード番号（例 K7Q2M9-0042。一覧 CSV にあります）を入れてください。
      </Help>
      <form className="form" onSubmit={(e) => { e.preventDefault(); if (q.trim()) void search(); }}>
        <div className="field">
          <label htmlFor={`${id}-q`} className="visually-hidden">シリアルコードまたはカード番号</label>
          <input id={`${id}-q`} className="input" value={q} autoComplete="off" spellCheck={false} placeholder="シリアルコードまたはカード番号"
            onChange={(e) => setQ(e.target.value)} />
        </div>
        <div className="btn-row"><button className="btn" disabled={!q.trim() || busy != null}>検索</button></div>
      </form>
      {card ? (
        <div className="card-found">
          <dl className="kv">
            <dt>カード番号</dt><dd className="mono">{card.number}</dd>
            <dt>作品</dt><dd>{card.productTitle}</dd>
            {/* M65: the lot number and expiry, so a support reply can tell an expired card at once. */}
            <dt>ロット</dt><dd>{card.batchLabel}<div className="sub">ロット番号 <span className="mono">{card.batchRef}</span></div></dd>
            <dt>有効期限</dt>
            <dd>
              {card.expiresAt ? fmtDay(card.expiresAt) : "期限なし"}
              {card.expired ? <> <Status s="review" label="期限切れ" /></> : null}
            </dd>
            <dt>状態</dt>
            <dd>
              {CARD_STATE[card.state] ?? card.state}
              {card.state === "active" && !card.usable
                ? card.batchVoidedAt ? `（ロットごと無効・${fmtDay(card.batchVoidedAt)}）` : card.expired ? "（期限切れのため使えません）" : ""
                : ""}
            </dd>
            {card.redeemedAt ? <><dt>引き換え</dt><dd>{fmtDate(card.redeemedAt)}{card.redeemedByEmail ? `・${card.redeemedByEmail}` : ""}</dd></> : null}
            {card.orderId ? <><dt>注文</dt><dd><a href={`/admin/orders?q=${encodeURIComponent(card.orderId)}`} className="mono small">{card.orderId}</a></dd></> : null}
            {card.voidReason ? <><dt>理由</dt><dd>{card.voidReason}（{fmtDate(card.voidedAt)}）</dd></> : null}
          </dl>
          <div className="btn-row">
            {card.state === "active" ? (
              <button type="button" className="btn danger small" aria-pressed={action === "void"} onClick={() => setAction(action === "void" ? null : "void")}>このカードを無効にする</button>
            ) : null}
            {card.state === "redeemed" && finance ? (
              <button type="button" className="btn danger small" aria-pressed={action === "revoke"} onClick={() => setAction(action === "revoke" ? null : "revoke")}>権利を取り消す</button>
            ) : null}
          </div>
          {action ? (
            <form className="form" onSubmit={(e) => { e.preventDefault(); if (reason.trim().length >= 5) void act(action); }}>
              <p className="note caution">
                {action === "void"
                  ? "このカードを使えなくします（元に戻せません）。盗難・紛失・印刷ミスなどのときに使います。"
                  : "引き換えた人のライブラリから作品を外し、売上から差し引きます（元に戻せません。同じカードでもう一度は受け取れません）。"}
              </p>
              <div className="field">
                <label htmlFor={`${id}-r`}>理由（5 文字以上・記録されます）</label>
                <input id={`${id}-r`} className="input" maxLength={300} value={reason} onChange={(e) => setReason(e.target.value)} />
              </div>
              <div className="btn-row">
                <button className="btn danger" disabled={reason.trim().length < 5 || busy != null}>{action === "void" ? "無効にする" : "取り消す"}</button>
                <button type="button" className="btn ghost" onClick={() => setAction(null)}>やめる</button>
              </div>
            </form>
          ) : null}
        </div>
      ) : null}
    </section>
  );
}
