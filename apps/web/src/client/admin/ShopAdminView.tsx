"use client";
import {
  type AdminBonuses, type AdminCast, type AdminLotteryPrize, type AdminProductSummary, type AdminShopItem, type AdminShopOrder,
  formatShipTo, formatOdds, lotteryBoxLeft, lotteryOdds, normalizeTrackingNumber, SHOP_CARRIERS, SHOP_TRACKING_NUMBER, type ShopCarrier, type ShopShipping,
} from "@mimii/domain";
import { useSearchParams } from "next/navigation";
import { useEffect, useState } from "react";
import { ImageField } from "./ImageField";
import { Ja } from "../Ja";
import { adm, fmtDate, Help, hasRole, Loading, PageHead, Status, useAction, useAdmin, useMe, useToast, yen } from "./ui";

/**
 * Goods and lotteries (ADR-0031). Editors build drafts; only an admin publishes or registers store
 * products; shipping labels are for support / finance. Every rule is enforced by the server
 * (assert_staff + audit in SQL): hidden buttons here are a convenience, not authorization.
 */
type Items = { enabled: boolean; items: AdminShopItem[] };

const KIND_TEXT = (i: Pick<AdminShopItem, "kind" | "lotteryMode">) =>
  i.kind === "goods" ? "グッズ" : i.lotteryMode === "digital" ? "くじ（デジタル特典）" : "くじ（グッズ）";
const ITEM_STATUS: Record<AdminShopItem["status"], { s: string; label: string }> = {
  draft: { s: "draft", label: "下書き" },
  published: { s: "published", label: "公開中" },
  closed: { s: "delisted", label: "販売終了" },
};
const FULFIL: Record<AdminShopOrder["fulfilment"], string> = {
  none: "発送なし", to_ship: "発送待ち", hold: "保留", shipped: "発送済み", canceled: "取消",
};

/** `datetime-local` value ⇄ ISO 8601 (the server stores timestamptz). */
const toLocal = (iso: string | null) => {
  if (!iso) return "";
  const d = new Date(iso);
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`;
};
const fromLocal = (v: string) => (v ? new Date(v).toISOString() : null);

// ------------------------------------------------------------------------------- list
export function ShopItemsView() {
  const me = useMe();
  const canEdit = hasRole(me, "editor");
  const params = useSearchParams();
  const [creating, setCreating] = useState(params.get("new") === "1");
  const { data, error } = useAdmin<Items>("shop/items");
  return (
    <>
      <PageHead title="ショップ（グッズ・くじ）">
        {hasRole(me, "support") || hasRole(me, "finance") ? <a className="btn ghost" href="/admin/shop/orders">発送管理</a> : null}
        {/* M19 / M41: hidden while the form is open, and when the empty list below carries it. */}
        {canEdit && !creating && data?.items.length !== 0 ? <button type="button" className="btn" onClick={() => setCreating(true)}>商品を追加</button> : null}
      </PageHead>
      {data && !data.enabled ? (
        <p className="note">ショップ機能はオフです（FEATURE_SHOP_GOODS / FEATURE_SHOP_LOTTERY）。公開してもストアには表示されません。</p>
      ) : null}
      {creating ? <ItemForm item={null} onDone={(id) => (location.href = `/admin/shop/${id}`)} onClose={() => setCreating(false)} /> : null}
      {!data ? (
        <Loading error={error} />
      ) : data.items.length === 0 ? (
        <div className="empty-box">
          <p>まだ商品がありません。</p>
          <p className="sub">グッズ（アクリルスタンドなど）か、くじを作れます。作った商品は下書きで保存され、公開するまでお客さんには見えません。</p>
          {canEdit && !creating ? <button type="button" className="btn" onClick={() => setCreating(true)}>商品を追加</button> : null}
        </div>
      ) : (
        <section className="panel">
          <table className="t">
            <thead>
              <tr><th>商品</th><th className="ph-hide">種類</th><th className="num ph-hide">価格</th><th className="num">残り / 総数</th><th className="num ph-hide">売上数</th><th>状態</th><th className="ph-hide">販売期間</th></tr>
            </thead>
            <tbody>
              {data.items.map((i) => (
                <tr key={i.id}>
                  <td className="col-title"><a className="title" href={`/admin/shop/${i.id}`}><Ja>{i.title}</Ja></a><div className="sub">/{i.slug}</div></td>
                  <td className="ph-hide">{KIND_TEXT(i)}</td>
                  <td className="num ph-hide">{yen(i.priceJpy)}{i.kind === "lottery" ? " / 回" : ""}</td>
                  <td className="num">{i.stockLeft} / {i.stockTotal}{i.heldUnits ? <div className="sub">決済中 {i.heldUnits}</div> : null}</td>
                  <td className="num ph-hide">{i.soldUnits}</td>
                  <td><Status s={ITEM_STATUS[i.status].s} label={ITEM_STATUS[i.status].label} /></td>
                  <td className="sub ph-hide">{fmtDate(i.saleStartsAt)} 〜 {i.saleEndsAt ? fmtDate(i.saleEndsAt) : ""}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>
      )}
    </>
  );
}

// ------------------------------------------------------------------------------- item form
type Form = {
  slug: string; kind: "goods" | "lottery"; lotteryMode: "physical" | "digital"; title: string; description: string; notes: string;
  castId: string; productId: string; priceJpy: number; shippingJpy: number; maxPerOrder: number; shipsNote: string;
  saleStartsAt: string; saleEndsAt: string;
};
const formOf = (i: AdminShopItem | null): Form => ({
  slug: i?.slug ?? "", kind: i?.kind ?? "goods", lotteryMode: i?.lotteryMode ?? "physical", title: i?.title ?? "",
  description: i?.description ?? "", notes: i?.notes ?? "", castId: i?.castId ?? "", productId: i?.productId ?? "",
  priceJpy: i?.priceJpy ?? 1000, shippingJpy: i?.shippingJpy ?? 0, maxPerOrder: i?.maxPerOrder ?? 5, shipsNote: i?.shipsNote ?? "",
  saleStartsAt: toLocal(i?.saleStartsAt ?? null), saleEndsAt: toLocal(i?.saleEndsAt ?? null),
});

function ItemForm({ item, onDone, onClose }: { item: AdminShopItem | null; onDone: (id: string) => void; onClose?: () => void }) {
  const toast = useToast();
  const { busy, run } = useAction(toast);
  const casts = useAdmin<{ items: AdminCast[] }>("casts");
  const products = useAdmin<{ items: AdminProductSummary[] }>("products");
  const [f, setF] = useState<Form>(formOf(item));
  // Reset only when the saved values themselves change (a save, another item): a reload for the stock
  // or the prizes must not throw away what is being typed.
  const saved = JSON.stringify(formOf(item));
  useEffect(() => setF(JSON.parse(saved) as Form), [saved]);
  const set = <K extends keyof Form>(k: K, v: Form[K]) => setF((x) => ({ ...x, [k]: v }));
  const live = item != null && item.status !== "draft";
  const digital = f.kind === "lottery" && f.lotteryMode === "digital";
  const id = item?.id ?? "new";

  const submit = () =>
    run("save", async () => {
      const body = {
        slug: f.slug.trim(), kind: f.kind, lotteryMode: f.kind === "lottery" ? f.lotteryMode : null, title: f.title, description: f.description,
        notes: f.notes, castId: f.castId || null, productId: f.productId || null, priceJpy: Number(f.priceJpy),
        shippingJpy: digital ? 0 : Number(f.shippingJpy), maxPerOrder: Number(f.maxPerOrder), shipsNote: digital ? "" : f.shipsNote,
        saleStartsAt: fromLocal(f.saleStartsAt), saleEndsAt: fromLocal(f.saleEndsAt),
      };
      if (item) {
        await adm("PUT", `shop/items/${item.id}`, body);
        onDone(item.id);
      } else {
        const r = await adm<{ id: string }>("POST", "shop/items", body);
        onDone(r.id);
      }
    }, item ? "保存しました" : undefined);

  return (
    <section className="panel" aria-labelledby={`f-${id}`}>
      <div className="panel-head">
        <h2 id={`f-${id}`}>{item ? "商品の内容" : "商品を追加"}</h2>
        {onClose ? <button type="button" className="btn ghost small" onClick={onClose}>やめる</button> : null}
      </div>
      {live ? <p className="hint">公開後に変えられるのは、説明・注意事項・発送目安・販売終了日時だけです（価格・種類・販売開始は固定）。</p> : null}
      <form className="form" onSubmit={(e) => { e.preventDefault(); void submit(); }}>
        <div className="field">
          <label htmlFor={`kind-${id}`}>種類</label>
          <select id={`kind-${id}`} className="input sm" value={f.kind === "goods" ? "goods" : f.lotteryMode} disabled={live} aria-describedby={`where-${id}`}
            onChange={(e) => {
              const v = e.target.value;
              if (v === "goods") set("kind", "goods");
              else setF((x) => ({ ...x, kind: "lottery", lotteryMode: v as Form["lotteryMode"], shippingJpy: v === "digital" ? 0 : x.shippingJpy }));
            }}>
            <option value="goods">グッズ（在庫数を販売）</option>
            <option value="physical">くじ・グッズが当たる（ボックス式・ハズレなし）</option>
            <option value="digital">くじ・デジタル特典が当たる（ボックス式・ハズレなし）</option>
          </select>
          {/* M43: where the prizes are registered and where it is sold (ADR-0031 §5; shop.ts shopSellable). */}
          <Help field id={`where-${id}`} lead={
            f.kind === "goods"
              ? `${item ? "" : "下書きを作ったあと、この商品の画面で在庫数と画像を登録します。"}販売先：Web とアプリ。`
              : `${item ? "" : "下書きを作ったあと、この商品の画面で賞（景品）を登録します。"}販売先：Web。アプリはくじを有効にしたときだけ${digital ? "（アプリ内課金）" : ""}。`
          }>
            {f.kind === "goods" ? (
              <p>アプリでも、お支払いはブラウザの決済画面です（物品はアプリ内課金で売れないため）。</p>
            ) : (
              <>
                <p>アプリにくじを出すのは、アプリのくじを有効にしたとき（FEATURE_SHOP_LOTTERY_IN_APP）だけです。オフのあいだは Web だけで売られます。</p>
                {digital
                  ? <p>アプリではアプリ内課金で売るため、公開後に管理者が「アプリ内課金の商品」に App Store・Google Play の商品 ID を登録します。賞は、関連する作品の「くじ専用」の購入特典から選びます。</p>
                  : <p>アプリでも、お支払いはブラウザの決済画面です（物品はアプリ内課金で売れないため）。</p>}
              </>
            )}
          </Help>
        </div>
        <div className="two">
          <div className="field">
            <label htmlFor={`title-${id}`}>商品名</label>
            <input id={`title-${id}`} className="input" required maxLength={80} value={f.title} onChange={(e) => set("title", e.target.value)} />
          </div>
          <div className="field">
            <label htmlFor={`slug-${id}`}>URL 用 ID（半角英数とハイフン）</label>
            <input id={`slug-${id}`} className="input sm" required pattern="[a-z0-9][a-z0-9\-]{1,62}" value={f.slug} onChange={(e) => set("slug", e.target.value.toLowerCase())} />
          </div>
        </div>
        <div className="two">
          <div className="field">
            <label htmlFor={`cast-${id}`}>キャスト（任意）</label>
            <select id={`cast-${id}`} className="input sm" value={f.castId} onChange={(e) => set("castId", e.target.value)}>
              <option value="">指定しない</option>
              {casts.data?.items.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
            </select>
          </div>
          <div className="field">
            <label htmlFor={`prod-${id}`}>関連する作品{digital ? "（必須）" : "（任意）"}</label>
            <select id={`prod-${id}`} className="input sm" value={f.productId} required={digital} disabled={live && digital} onChange={(e) => set("productId", e.target.value)}>
              <option value="">指定しない</option>
              {products.data?.items.map((p) => <option key={p.id} value={p.id}>{p.title}（{p.castName}）</option>)}
            </select>
            {digital ? <span className="hint">賞はこの作品の「くじ専用」特典から選びます。</span> : null}
          </div>
        </div>
        {/* M42: short numbers side by side with short fields (not the full width). */}
        <div className="shop-nums">
          <div className="field">
            <label htmlFor={`price-${id}`}>{f.kind === "lottery" ? "1 回の価格（税込・円）" : "価格（税込・円）"}</label>
            <input id={`price-${id}`} className="input sm" type="number" min={100} max={100000} required disabled={live} value={f.priceJpy} onChange={(e) => set("priceJpy", Number(e.target.value))} />
          </div>
          {!digital ? (
            <div className="field">
              <label htmlFor={`ship-${id}`}>送料（1 注文・税込・円）</label>
              <input id={`ship-${id}`} className="input sm" type="number" min={0} max={10000} disabled={live} value={f.shippingJpy} onChange={(e) => set("shippingJpy", Number(e.target.value))} />
            </div>
          ) : null}
          <div className="field">
            <label htmlFor={`max-${id}`}>{f.kind === "lottery" ? "1 回の注文で引ける上限" : "1 回の注文の個数上限"}</label>
            <input id={`max-${id}`} className="input sm" type="number" min={1} max={50} disabled={live} value={f.maxPerOrder} onChange={(e) => set("maxPerOrder", Number(e.target.value))} />
          </div>
        </div>
        {!digital ? (
          <div className="field">
            <label htmlFor={`sn-${id}`}>発送目安（例：ご注文から 14 日以内に発送）</label>
            <input id={`sn-${id}`} className="input" maxLength={200} value={f.shipsNote} onChange={(e) => set("shipsNote", e.target.value)} />
          </div>
        ) : null}
        <div className="two">
          <div className="field">
            <label htmlFor={`start-${id}`}>販売開始（空欄なら公開と同時）</label>
            <input id={`start-${id}`} className="input sm" type="datetime-local" disabled={live} value={f.saleStartsAt} onChange={(e) => set("saleStartsAt", e.target.value)} />
          </div>
          <div className="field">
            <label htmlFor={`end-${id}`}>販売終了（空欄なら在庫がなくなるまで）</label>
            <input id={`end-${id}`} className="input sm" type="datetime-local" value={f.saleEndsAt} onChange={(e) => set("saleEndsAt", e.target.value)} />
          </div>
        </div>
        <div className="field">
          <label htmlFor={`desc-${id}`}>説明</label>
          <textarea id={`desc-${id}`} className="input" maxLength={2000} value={f.description} onChange={(e) => set("description", e.target.value)} />
        </div>
        <div className="field">
          <label htmlFor={`notes-${id}`}>{f.kind === "lottery" ? "くじのルール・注意事項（必須）" : "注意事項"}</label>
          <textarea id={`notes-${id}`} className="input" maxLength={2000} value={f.notes} onChange={(e) => set("notes", e.target.value)}
            placeholder={f.kind === "lottery" ? "例：ハズレなし。残っている賞の中から抽選します。特定の賞を揃えると別の景品がもらえる仕組みはありません。" : ""} />
          <Help field lead="アプリにも同じ文が出ます。Web やほかの買い方には触れないでください。">「サイト」「Web で買う」などの言葉はストアの審査で問題になります。</Help>
        </div>
        <div className="btn-row">
          <button className="btn" disabled={busy != null}>{item ? "保存" : "下書きを作成"}</button>
        </div>
      </form>
      {toast.node}
    </section>
  );
}

// ------------------------------------------------------------------------------- detail
export function ShopItemView({ id }: { id: string }) {
  const { data, error, reload } = useAdmin<AdminShopItem>(`shop/items/${id}`);
  const me = useMe();
  if (!data) return <Loading error={error} />;
  const canEdit = hasRole(me, "editor");
  return (
    <>
      <PageHead title={data.title} crumbs={[{ href: "/admin/shop", label: "ショップ" }]}>
        <Status s={ITEM_STATUS[data.status].s} label={ITEM_STATUS[data.status].label} />
        {data.status === "published" ? <a className="btn ghost" href={`/shop/${data.slug}`} target="_blank" rel="noreferrer">ストアで見る</a> : null}
      </PageHead>
      <p className="sub">{KIND_TEXT(data)}・/{data.slug}</p>
      <div className="cards">
        <div className="stat"><b style={{ whiteSpace: "nowrap" }}>{data.stockLeft}<small style={{ fontSize: ".5em" }}>{` / ${data.stockTotal}`}</small></b><span>{data.kind === "lottery" ? "残り / 総数（回）" : "在庫 残り / 総数"}</span></div>
        <div className="stat"><b>{data.heldUnits}</b><span>決済中（確保中）</span></div>
        <div className="stat"><b>{data.paidOrders}</b><span>支払済みの注文</span></div>
        <div className="stat"><b>{data.soldUnits}</b><span>{data.kind === "lottery" ? "引かれた回数" : "販売個数"}</span></div>
      </div>
      <Publish item={data} refresh={reload} />
      {canEdit ? <ItemForm item={data} onDone={() => void reload()} /> : null}
      <section className="panel" aria-labelledby="img">
        <h2 id="img">商品画像</h2>
        {canEdit ? <ImageField target="shop_item" id={data.id} url={data.imageUrl} approved={data.imageApproved} onChanged={reload} /> : data.imageUrl ? <img className="thumb" src={data.imageUrl} alt="" /> : null}
      </section>
      {data.kind === "goods" ? <Stock item={data} refresh={reload} /> : <Prizes item={data} refresh={reload} />}
      {data.kind === "lottery" && data.lotteryMode === "digital" ? <Skus item={data} refresh={reload} /> : null}
    </>
  );
}

function Publish({ item, refresh }: { item: AdminShopItem; refresh: () => Promise<void> }) {
  const me = useMe();
  const toast = useToast();
  const { busy, run } = useAction(toast);
  const checks = [
    { ok: item.imageUrl != null && item.imageApproved, text: "審査済みの商品画像" },
    ...(item.kind === "goods"
      ? [{ ok: item.stockLeft > 0, text: "在庫がある" }, { ok: item.shippingJpy > 0 || item.shipsNote.trim() !== "", text: "送料・発送目安" }]
      : [
          { ok: item.prizes.length > 0, text: "賞が登録されている" },
          { ok: item.notes.trim() !== "", text: "くじのルール・注意事項" },
          ...(item.lotteryMode === "digital" ? [{ ok: item.prizes.every((p) => p.bonusId), text: "すべての賞に「くじ専用」特典" }] : []),
          ...(item.lotteryMode === "physical" ? [{ ok: item.shippingJpy > 0 || item.shipsNote.trim() !== "", text: "送料・発送目安" }] : []),
        ]),
  ];
  const isAdmin = me.roles.includes("admin");
  return (
    <section className="panel" aria-labelledby="pub">
      <h2 id="pub">公開</h2>
      {item.status === "draft" ? (
        <>
          <ul className="checks">
            {checks.map((c) => <li key={c.text}><span className={c.ok ? "ok" : "ng"} aria-hidden="true">{c.ok ? "✓" : "×"}</span><span>{c.text}<span className="visually-hidden">{c.ok ? "（済み）" : "（未完了）"}</span></span></li>)}
          </ul>
          <p className="note caution">公開すると価格・種類・販売開始日時{item.kind === "lottery" ? "・賞の内容と数" : ""}は変えられません。公開は管理者が行います。</p>
          <div className="btn-row">
            <button type="button" className="btn" disabled={!isAdmin || busy != null || checks.some((c) => !c.ok)}
              onClick={() => { if (window.confirm(`「${item.title}」を公開しますか？`)) void run("publish", async () => { await adm("POST", `shop/items/${item.id}/publish`, {}); await refresh(); }, "公開しました"); }}>
              公開する
            </button>
            {!isAdmin ? <span className="hint">管理者の権限が必要です。</span> : null}
          </div>
        </>
      ) : item.status === "published" ? (
        <div className="btn-row">
          <span className="sub">公開日時 {fmtDate(item.publishedAt)}</span>
          {hasRole(me, "editor") ? (
            <button type="button" className="btn danger small" disabled={busy != null}
              onClick={() => { if (window.confirm("販売を終了しますか？（再開はできません。決済中の注文はそのまま処理されます）")) void run("close", async () => { await adm("POST", `shop/items/${item.id}/close`, {}); await refresh(); }, "販売を終了しました"); }}>
              販売を終了する
            </button>
          ) : null}
        </div>
      ) : (
        <p className="sub">販売を終了しました。発送や返金は発送管理・注文画面で続けて扱えます。</p>
      )}
      {toast.node}
    </section>
  );
}

function Stock({ item, refresh }: { item: AdminShopItem; refresh: () => Promise<void> }) {
  const me = useMe();
  const toast = useToast();
  const { busy, run } = useAction(toast);
  const [delta, setDelta] = useState(0);
  const [reason, setReason] = useState("");
  if (!hasRole(me, "editor")) return null;
  return (
    <section className="panel" aria-labelledby="stock">
      <h2 id="stock">在庫の調整</h2>
      <p className="hint">入荷はプラス、破損・検品落ちはマイナスで入れます。理由は操作ログに残ります。決済中の分は減らせません。</p>
      <form className="btn-row" onSubmit={(e) => {
        e.preventDefault();
        void run("stock", async () => { await adm("POST", `shop/items/${item.id}/stock`, { delta: Number(delta), reason }); setDelta(0); setReason(""); await refresh(); }, "在庫を更新しました");
      }}>
        <label className="visually-hidden" htmlFor="delta">増減数</label>
        <input id="delta" className="input sm" type="number" style={{ width: 120 }} value={delta} onChange={(e) => setDelta(Number(e.target.value))} />
        <label className="visually-hidden" htmlFor="reason">理由</label>
        <input id="reason" className="input sm" style={{ flex: "1 1 220px" }} placeholder="理由（例：初回入荷 200 個）" maxLength={200} value={reason} onChange={(e) => setReason(e.target.value)} />
        <button className="btn small" disabled={busy != null || !delta || reason.trim().length < 2}>反映</button>
      </form>
      {toast.node}
    </section>
  );
}

// ------------------------------------------------------------------------------- prizes
type PrizeForm = { position: number; rankLabel: string; title: string; description: string; quantity: number; bonusId: string; lastOne: boolean };

function Prizes({ item, refresh }: { item: AdminShopItem; refresh: () => Promise<void> }) {
  const me = useMe();
  const canEdit = hasRole(me, "editor") && item.status === "draft";
  const digital = item.lotteryMode === "digital";
  const bonuses = useAdmin<AdminBonuses>(digital && item.productId ? `products/${item.productId}/bonuses` : null);
  const choices = (bonuses.data?.items ?? []).filter((b) => b.lotteryOnly);
  const total = lotteryBoxLeft(item.prizes);
  const odds = lotteryOdds(item.prizes);
  const lastOne = item.prizes.find((p) => p.lastOne);
  return (
    <section className="panel" aria-labelledby="prizes">
      <div className="panel-head">
        <h2 id="prizes">賞（ボックスの中身）</h2>
        <span className="sub">合計 {total} 回分</span>
      </div>
      <p className="hint">
        ボックス式・ハズレなしです。引くたびに残っている賞の数に応じた確率で 1 つ出て、その賞の残りが 1 減ります。全部引かれると売り切れです。
        特定の賞をそろえると別の景品がもらえる仕組み（コンプリートガチャ）は景品表示法で禁止のため作れません。
        {digital ? "デジタル賞は、関連作品の購入特典のうち「くじ専用」にしたもの（審査済み）から選びます。" : ""}
      </p>
      <p className="hint">
        ラストワン賞（任意・1 つだけ）は箱に入らず、箱の最後の 1 回を引いた人に、その回の賞とは別に渡します。確率と回数には入りません。
        販売が終わるまでに箱が空にならなければ、誰にも渡りません。景品表示法の上限（懸賞の景品）に当たるかの確認が済んでから使ってください。
      </p>
      {lastOne && item.status !== "draft" ? (
        <p className="note">{lastOne.quantityLeft ? `ラストワン賞（${lastOne.title}）はまだ渡っていません。` : `ラストワン賞（${lastOne.title}）は渡りました。`}</p>
      ) : null}
      {item.prizes.length ? (
        <table className="t">
          <thead><tr><th>順</th><th>賞</th><th>内容</th><th>残り / 総数</th><th>現在の確率</th>{digital ? <th>特典</th> : <th>画像</th>}</tr></thead>
          <tbody>
            {item.prizes.map((p) => (
              <PrizeRow key={p.id} item={item} p={p} odds={odds.get(p.id) ?? 0} canEdit={canEdit} choices={choices} refresh={refresh} />
            ))}
          </tbody>
        </table>
      ) : <p className="empty">まだ賞がありません。</p>}
      {canEdit ? <NewPrize item={item} choices={choices} refresh={refresh} /> : null}
      {digital && !item.productId ? <p className="note warn">関連する作品を選んでください。</p> : null}
      {digital && item.productId && bonuses.data && choices.length === 0 ? (
        <p className="note warn">関連作品に「くじ専用」の特典がありません。<a href={`/admin/products/${item.productId}`}>作品の購入特典</a>で特典を登録し、「くじ専用」にして審査してください。</p>
      ) : null}
    </section>
  );
}

function PrizeFields({ id, f, set, choices, digital }: {
  id: string; f: PrizeForm; set: (p: Partial<PrizeForm>) => void; choices: AdminBonuses["items"]; digital: boolean;
}) {
  return (
    <>
      <div className="field"><label htmlFor={`pp-${id}`}>表示順</label>
        <input id={`pp-${id}`} className="input sm" type="number" min={1} max={30} value={f.position} onChange={(e) => set({ position: Number(e.target.value) })} /></div>
      <div className="field"><label htmlFor={`pr-${id}`}>賞の名前（例：A賞）</label>
        <input id={`pr-${id}`} className="input sm" required maxLength={12} value={f.rankLabel} onChange={(e) => set({ rankLabel: e.target.value })} /></div>
      <div className="field"><label htmlFor={`pt-${id}`}>内容</label>
        <input id={`pt-${id}`} className="input" required maxLength={80} value={f.title} onChange={(e) => set({ title: e.target.value })} /></div>
      <div className="field"><label htmlFor={`pd-${id}`}>説明（任意）</label>
        <input id={`pd-${id}`} className="input" maxLength={500} value={f.description} onChange={(e) => set({ description: e.target.value })} /></div>
      <div className="field"><label htmlFor={`pq-${id}`}>数</label>
        <input id={`pq-${id}`} className="input sm" type="number" min={1} max={f.lastOne ? 1 : 100000} disabled={f.lastOne} value={f.quantity} onChange={(e) => set({ quantity: Number(e.target.value) })} /></div>
      <label className="toggle"><input type="checkbox" checked={f.lastOne} onChange={(e) => set(e.target.checked ? { lastOne: true, quantity: 1 } : { lastOne: false })} />ラストワン賞にする（数は 1、箱に入らない）</label>
      {digital ? (
        <div className="field"><label htmlFor={`pb-${id}`}>くじ専用特典</label>
          <select id={`pb-${id}`} className="input sm" required value={f.bonusId} onChange={(e) => set({ bonusId: e.target.value })}>
            <option value="">選ぶ</option>
            {choices.map((b) => <option key={b.id} value={b.id}>{b.title ?? "（題名未入力）"}{b.approved ? "" : "（未審査）"}</option>)}
          </select></div>
      ) : null}
    </>
  );
}

const prizeBody = (f: PrizeForm, digital: boolean) => ({
  position: Number(f.position), rankLabel: f.rankLabel, title: f.title, description: f.description, quantity: Number(f.quantity),
  bonusId: digital ? f.bonusId || null : null, lastOne: f.lastOne,
});

function NewPrize({ item, choices, refresh }: { item: AdminShopItem; choices: AdminBonuses["items"]; refresh: () => Promise<void> }) {
  const toast = useToast();
  const { busy, run } = useAction(toast);
  const digital = item.lotteryMode === "digital";
  const blank = (): PrizeForm => ({ position: item.prizes.length + 1, rankLabel: "", title: "", description: "", quantity: 1, bonusId: "", lastOne: false });
  const [f, setF] = useState<PrizeForm>(blank);
  return (
    <form className="form" onSubmit={(e) => {
      e.preventDefault();
      void run("add", async () => { await adm("POST", `shop/items/${item.id}/prizes`, prizeBody(f, digital)); await refresh(); setF({ ...blank(), position: item.prizes.length + 2 }); }, "賞を追加しました");
    }}>
      <h3>賞を追加</h3>
      <PrizeFields id="new" f={f} set={(p) => setF((x) => ({ ...x, ...p }))} choices={choices} digital={digital} />
      <div className="btn-row"><button className="btn small" disabled={busy != null}>賞を追加</button></div>
      {toast.node}
    </form>
  );
}

function PrizeRow({ item, p, odds, canEdit, choices, refresh }: {
  item: AdminShopItem; p: AdminLotteryPrize; odds: number; canEdit: boolean; choices: AdminBonuses["items"]; refresh: () => Promise<void>;
}) {
  const me = useMe();
  const toast = useToast();
  const { busy, run } = useAction(toast);
  const digital = item.lotteryMode === "digital";
  const [open, setOpen] = useState(false);
  const [f, setF] = useState<PrizeForm>({ position: p.position, rankLabel: p.rankLabel, title: p.title, description: p.description, quantity: p.quantityTotal, bonusId: p.bonusId ?? "", lastOne: p.lastOne });
  return (
    <>
      <tr>
        <td className="num">{p.position}</td>
        <td><b>{p.rankLabel}</b>{p.lastOne ? <div className="sub">ラストワン賞</div> : null}</td>
        <td>{p.title}{p.description ? <div className="sub">{p.description}</div> : null}</td>
        <td className="num">{p.quantityLeft} / {p.quantityTotal}</td>
        <td className="num">{p.lastOne ? "最後の 1 回" : item.stockLeft ? formatOdds(odds) : "—"}</td>
        <td>
          {digital ? (p.bonusTitle ?? <span className="sub">未選択</span>) : (
            hasRole(me, "editor")
              ? <ImageField target="prize" id={p.id} url={p.imageUrl} approved={p.imageApproved} label={`${p.rankLabel}の画像`} onChanged={refresh} />
              : p.imageUrl ? <img className="thumb" src={p.imageUrl} alt="" /> : null
          )}
          {canEdit ? (
            <div className="btn-row">
              <button type="button" className="btn ghost small" aria-expanded={open} onClick={() => setOpen(!open)}>編集</button>
              <button type="button" className="btn danger small" disabled={busy != null}
                onClick={() => { if (window.confirm(`${p.rankLabel}を削除しますか？`)) void run("del", async () => { await adm("DELETE", `shop/items/${item.id}/prizes/${p.id}`); await refresh(); }, "削除しました"); }}>
                削除
              </button>
            </div>
          ) : null}
          {toast.node}
        </td>
      </tr>
      {open ? (
        <tr>
          <td colSpan={6}>
            <form className="form" onSubmit={(e) => {
              e.preventDefault();
              void run("save", async () => { await adm("PUT", `shop/items/${item.id}/prizes/${p.id}`, prizeBody(f, digital)); await refresh(); setOpen(false); }, "保存しました");
            }}>
              <PrizeFields id={p.id} f={f} set={(x) => setF((y) => ({ ...y, ...x }))} choices={choices} digital={digital} />
              <div className="btn-row"><button className="btn small" disabled={busy != null}>保存</button></div>
            </form>
          </td>
        </tr>
      ) : null}
    </>
  );
}

// ------------------------------------------------------------------------------- store products
function Skus({ item, refresh }: { item: AdminShopItem; refresh: () => Promise<void> }) {
  const me = useMe();
  const isAdmin = me.roles.includes("admin");
  const toast = useToast();
  const { busy, run } = useAction(toast);
  const [f, setF] = useState({ provider: "apple" as "apple" | "google", externalId: "", environment: "any" as "any" | "sandbox" | "production", draws: 1, active: true });
  return (
    <section className="panel" aria-labelledby="skus">
      <h2 id="skus">アプリ内課金の商品（消耗型）</h2>
      <Help lead={`ストア側で商品を作り、価格を 1 回 ${yen(item.priceJpy)} × 回数に合わせてから ID を登録します。`}>
        <p>アプリではデジタル特典のくじを App Store / Google Play の消耗型アイテムで販売します。</p>
        <p>アプリでの表示は FEATURE_SHOP_LOTTERY_IN_APP がオンのときだけです（ストア審査は未確認）。</p>
      </Help>
      {item.skus.length ? (
        <table className="t sku-table">
          <thead><tr><th>ストア</th><th>商品 ID</th><th>環境</th><th>回数</th><th>状態</th></tr></thead>
          <tbody>
            {item.skus.map((s) => (
              <tr key={`${s.provider}:${s.externalId}`}>
                <td>{s.provider === "apple" ? "App Store" : "Google Play"}</td>
                <td className="mono">{s.externalId}</td>
                <td>{s.environment === "any" ? "本番・テスト両方" : s.environment === "sandbox" ? "テストのみ" : "本番のみ"}</td>
                <td className="num">{s.draws}</td>
                <td>
                  <Status s={s.active ? "ok" : "draft"} label={s.active ? "有効" : "停止"} />
                  {isAdmin ? (
                    <button type="button" className={`btn small ${s.active ? "danger" : "ghost"}`} disabled={busy != null}
                      onClick={() => {
                        if (s.active && !window.confirm(`${s.externalId} の販売を停止しますか？`)) return;
                        void run("toggle", async () => { await adm("POST", `shop/items/${item.id}/skus`, { provider: s.provider, externalId: s.externalId, environment: s.environment, draws: s.draws, active: !s.active }); await refresh(); }, "更新しました");
                      }}>
                      {s.active ? "停止" : "有効にする"}
                    </button>
                  ) : null}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : <p className="empty">まだ登録がありません。</p>}
      {isAdmin ? (
        <form className="form" onSubmit={(e) => {
          e.preventDefault();
          void run("sku", async () => { await adm("POST", `shop/items/${item.id}/skus`, { ...f, draws: Number(f.draws) }); setF((x) => ({ ...x, externalId: "" })); await refresh(); }, "追加しました");
        }}>
          <div className="btn-row">
            <label className="visually-hidden" htmlFor="sku-p">ストア</label>
            <select id="sku-p" className="input sm" value={f.provider} onChange={(e) => setF({ ...f, provider: e.target.value as "apple" | "google" })}>
              <option value="apple">App Store</option><option value="google">Google Play</option>
            </select>
            <label className="visually-hidden" htmlFor="sku-id">商品 ID</label>
            <input id="sku-id" className="input sm mono" style={{ flex: "1 1 220px" }} placeholder="ストアの商品 ID" minLength={3} maxLength={150} required value={f.externalId} onChange={(e) => setF({ ...f, externalId: e.target.value })} />
            <label className="visually-hidden" htmlFor="sku-env">環境</label>
            <select id="sku-env" className="input sm" value={f.environment} onChange={(e) => setF({ ...f, environment: e.target.value as typeof f.environment })}>
              <option value="any">本番・テスト両方</option><option value="sandbox">テストのみ</option><option value="production">本番のみ</option>
            </select>
            <label htmlFor="sku-d" className="sub">回数</label>
            <input id="sku-d" className="input sm" type="number" min={1} max={10} style={{ width: 80 }} value={f.draws} onChange={(e) => setF({ ...f, draws: Number(e.target.value) })} />
            <button className="btn small" disabled={busy != null}>商品 ID を追加</button>
          </div>
        </form>
      ) : <p className="hint">登録は管理者が行います。</p>}
      {toast.node}
    </section>
  );
}

// ------------------------------------------------------------------------------- fulfilment
const shipCells = (s: ShopShipping) => { const t = formatShipTo(s); return [t.name, `〒${t.postalCode}`, t.address, s.phone]; };

function ShipTo({ s }: { s: ShopShipping }) {
  const t = formatShipTo(s);
  return (
    <address className="ship-to">
      〒{t.postalCode}<br />{t.address}<br />{t.name} 様{s.phone ? <><br />{s.phone}</> : null}
    </address>
  );
}

const FILTERS = [
  { v: "to_ship", label: "発送待ち" },
  { v: "hold", label: "保留" },
  { v: "review", label: "要確認" },
  { v: "shipped", label: "発送済み" },
  { v: "all", label: "すべて" },
] as const;
type FilterCounts = Record<(typeof FILTERS)[number]["v"], number>;

export function ShopOrdersView() {
  const params = useSearchParams();
  const code = params.get("code");
  const filter = code ? "all" : params.get("filter") ?? "to_ship";
  const { data, error, reload } = useAdmin<{ orders: AdminShopOrder[]; counts?: FilterCounts }>(`shop/orders?filter=${encodeURIComponent(filter)}${code ? `&code=${encodeURIComponent(code)}` : ""}`);
  const copyAll = () => {
    if (!data) return;
    const rows = data.orders.filter((o) => o.shipping).map((o) => [o.id, o.itemTitle, o.quantity, ...(o.shipping ? shipCells(o.shipping) : [])].join("\t"));
    void navigator.clipboard.writeText(rows.join("\n"));
  };
  return (
    <>
      <PageHead title="発送管理" crumbs={[{ href: "/admin/shop", label: "ショップ" }]}>
        {filter === "to_ship" && data?.orders.length ? <button type="button" className="btn ghost" onClick={copyAll}>宛先をまとめてコピー（タブ区切り）</button> : null}
      </PageHead>
      <Help lead="住所・電話番号は発送のためだけに使います。">
        発送・取消から 180 日後、または退会時に自動で消去されます。画面の閲覧と操作は操作ログに残ります。
      </Help>
      <nav className="chips" aria-label="状態で絞り込み">
        {FILTERS.map((t) => (
          <a key={t.v} className="chip" aria-current={!code && filter === t.v ? "page" : undefined} href={`/admin/shop/orders?filter=${t.v}`}>
            {t.label}{data?.counts ? `（${data.counts[t.v]}）` : ""}
          </a>
        ))}
      </nav>
      <p className="hint">「保留」は発送を止めている注文、「要確認」は判断が要る注文です（保留中の注文と、支払額の不一致など自動で決められなかった注文）。</p>
      <form className="btn-row" method="get" action="/admin/shop/orders" role="search" aria-label="購入コードで検索">
        <label htmlFor="shop-code">購入コード</label>
        <input id="shop-code" name="code" className="input sm mono" style={{ width: 140 }} placeholder="XXXX-XXXX" pattern="[0-9A-Za-z]{4}-[0-9A-Za-z]{4}"
          defaultValue={code ?? ""} title="くじの壁紙から読み取った購入コード（XXXX-XXXX）" />
        <button type="submit" className="btn ghost small">検索</button>
        {code ? <a className="sub" href="/admin/shop/orders">解除</a> : null}
      </form>
      {!data ? <Loading error={error} /> : data.orders.length === 0 ? <p className="empty">該当する注文はありません。</p> : (
        <section className="panel">
          <ul className="contracts">
            {data.orders.map((o) => <OrderCard key={o.id} o={o} refresh={reload} />)}
          </ul>
        </section>
      )}
    </>
  );
}

function OrderCard({ o, refresh }: { o: AdminShopOrder; refresh: () => Promise<void> }) {
  const toast = useToast();
  const { busy, run } = useAction(toast);
  const [note, setNote] = useState("");
  const [carrier, setCarrier] = useState<ShopCarrier | "">(o.carrier ?? "");
  const [tracking, setTracking] = useState(o.trackingNumber ?? "");
  const post = (path: string, body: unknown, ok: string) => run(path, async () => { await adm("POST", `shop/orders/${o.id}/${path}`, body); setNote(""); await refresh(); }, ok);
  const num = normalizeTrackingNumber(tracking);
  // A number needs its carrier; the server checks the same.
  const trackingError = num && !SHOP_TRACKING_NUMBER.test(num) ? "追跡番号は英数字とハイフン（4〜40 文字）です" : num && !carrier ? "配送事業者を選んでください" : null;
  const trackingFields = (
    <>
      <label className="visually-hidden" htmlFor={`c-${o.id}`}>配送事業者</label>
      <select id={`c-${o.id}`} className="input sm" value={carrier} onChange={(e) => setCarrier(e.target.value as ShopCarrier | "")}>
        <option value="">配送事業者（任意）</option>
        {(Object.keys(SHOP_CARRIERS) as ShopCarrier[]).map((c) => <option key={c} value={c}>{SHOP_CARRIERS[c].label}</option>)}
      </select>
      <label className="visually-hidden" htmlFor={`t-${o.id}`}>追跡番号</label>
      <input id={`t-${o.id}`} className="input sm mono" style={{ width: 180 }} maxLength={60} placeholder="追跡番号（任意）" value={tracking}
        onChange={(e) => setTracking(e.target.value)} aria-invalid={trackingError ? true : undefined} />
    </>
  );
  const prizes = o.draws.filter((d) => !d.revoked);
  return (
    <li>
      <div className="btn-row">
        <b>{o.itemTitle}</b>
        <Status s={o.fulfilment === "shipped" ? "ok" : o.fulfilment === "hold" ? "review" : "draft"} label={FULFIL[o.fulfilment]} />
        {o.needsReview ? <Status s="ng" label="要確認" /> : null}
        <span className="sub mono">{o.id.slice(0, 8)}</span>
        {o.purchaseCode ? <span className="sub mono" title="くじの壁紙に入れた購入コード">{o.purchaseCode}</span> : null}
        {o.cart ? <span className="sub" title="カートでまとめて支払った注文。1つの荷物で送ります">{`カート ${o.cart.id.slice(0, 8)}（${o.cart.lines}点・送料 ${yen(o.cart.shippingJpy)}）`}</span> : null}
        <span className="sub">{o.provider}・{yen(o.amount)}・支払 {fmtDate(o.paidAt)}</span>
      </div>
      {o.reviewNote ? <p className="sub">確認事項：{o.reviewNote}</p> : null}
      <p>{o.kind === "lottery" ? `${o.quantity} 回：` : `${o.quantity} 個`}{prizes.length ? prizes.map((d) => `${d.lastOne ? "ラストワン賞 " : ""}${d.rankLabel} ${d.title}`).join("、") : ""}</p>
      {o.shipping ? <ShipTo s={o.shipping} /> : o.shippingPurged ? <p className="sub">住所は消去済みです。</p> : null}
      {o.shippedAt ? (
        <p className="sub">
          発送 {fmtDate(o.shippedAt)}
          {o.carrier ? `・${SHOP_CARRIERS[o.carrier].label}` : ""}
          {o.trackingNumber ? <>・<span className="mono">{o.trackingNumber}</span></> : o.fulfilment === "shipped" ? "・追跡番号なし" : ""}
          {o.trackingNote ? `・${o.trackingNote}` : ""}
        </p>
      ) : null}
      {o.fulfilment === "shipped" ? (
        <details>
          <summary className="sub">追跡番号を直す</summary>
          <form className="btn-row" onSubmit={(e) => e.preventDefault()}>
            {trackingFields}
            <button type="button" className="btn ghost small" disabled={busy != null || trackingError != null}
              onClick={() => void post("tracking", { carrier: carrier || null, trackingNumber: num || null }, "追跡番号を直しました")}>保存</button>
          </form>
          {trackingError ? <p className="sub" role="alert">{trackingError}</p> : null}
        </details>
      ) : null}
      {o.fulfilment === "to_ship" || o.fulfilment === "hold" ? (
        <form className="btn-row" onSubmit={(e) => e.preventDefault()}>
          {o.fulfilment === "to_ship" ? trackingFields : null}
          <label className="visually-hidden" htmlFor={`n-${o.id}`}>メモ</label>
          <input id={`n-${o.id}`} className="input sm" style={{ flex: "1 1 220px" }} maxLength={200} placeholder="社内メモ・保留理由（購入者には見えません）" value={note} onChange={(e) => setNote(e.target.value)} />
          {o.fulfilment === "to_ship" ? (
            <>
              <button type="button" className="btn small" disabled={busy != null || trackingError != null}
                onClick={() => void post("ship", { ...(note ? { note } : {}), ...(carrier ? { carrier } : {}), ...(num ? { trackingNumber: num } : {}) }, "発送済みにしました")}>発送済みにする</button>
              {o.cart && o.cart.lines > 1 ? (
                <button type="button" className="btn ghost small" disabled={busy != null || trackingError != null}
                  onClick={() => void run("cart", async () => {
                    await adm("POST", `shop/carts/${o.cart?.id ?? ""}/ship`, { ...(note ? { note } : {}), ...(carrier ? { carrier } : {}), ...(num ? { trackingNumber: num } : {}) });
                    setNote("");
                    await refresh();
                  }, "カートの発送待ちをまとめて発送済みにしました")}>カートをまとめて発送済みにする</button>
              ) : null}
              <button type="button" className="btn ghost small" disabled={busy != null} onClick={() => void post("hold", { hold: true, ...(note ? { note } : {}) }, "保留にしました")}>保留</button>
            </>
          ) : (
            <button type="button" className="btn small" disabled={busy != null} onClick={() => void post("hold", { hold: false, ...(note ? { note } : {}) }, "発送待ちに戻しました")}>発送待ちに戻す</button>
          )}
        </form>
      ) : null}
      {o.fulfilment === "to_ship" && trackingError ? <p className="sub" role="alert">{trackingError}</p> : null}
      {toast.node}
    </li>
  );
}
