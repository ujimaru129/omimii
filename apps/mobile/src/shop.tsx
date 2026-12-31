import { formatOdds, lotteryBoxLeft, lotteryOdds, type ShopItemView, type ShopOrderView } from "@mimii/domain";
import { Image } from "expo-image";
import { useEffect, useState } from "react";
import { Pressable, Text, View } from "react-native";
import { api, ApiError } from "./api";
import { errorMessage } from "./hooks";
import { fillStyle } from "./glass";
import { FONT_JP, FONT_JP_BOLD, FONT_NUM_MEDIUM, theme } from "./theme";
import { artRadius, ja, NoImage, type NoImageKind, s, type TagTone } from "./ui";

/**
 * 「−」「＋」 of a quantity stepper (A56). When it cannot be pressed the outline stays and only the
 * sign fades, so the stepper keeps its shape at 1 or at the limit.
 */
export function QtyButton({ sign, onPress, disabled, accessibilityHint }: { sign: "−" | "＋"; onPress: () => void; disabled?: boolean; accessibilityHint?: string }) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={sign === "−" ? "減らす" : "増やす"}
      accessibilityHint={accessibilityHint}
      accessibilityState={{ disabled: Boolean(disabled) }}
      disabled={disabled}
      onPress={onPress}
      style={({ pressed }) => ({ width: 48, height: 48, borderRadius: 24, ...fillStyle, alignItems: "center", justifyContent: "center", opacity: pressed ? 0.7 : 1 })}
    >
      <Text style={{ fontFamily: FONT_JP, fontSize: 20, lineHeight: 24, color: disabled ? "#B5B1AA" : theme.text }}>{sign}</Text>
    </Pressable>
  );
}

/** Shared bits of the shop screens (ADR-0031). */
export const yen = (n: number) => `¥${n.toLocaleString("ja-JP")}`;

export const ITEM_STATUS: Record<ShopItemView["status"], string> = { on_sale: "販売中", upcoming: "販売前", sold_out: "完売", ended: "販売終了" };
export const ORDER_STATUS: Record<ShopOrderView["status"], string> = {
  pending: "お支払いの確認中", paid: "お支払い済み", closed: "お支払いなし（終了）", refunded: "返金済み", needs_support: "確認中（サポートからご連絡します）",
};
export const FULFILMENT: Record<ShopOrderView["fulfilment"], string> = { none: "", to_ship: "発送準備中", hold: "発送準備中", shipped: "発送済み", canceled: "発送取消" };

export const kindLabel = (i: Pick<ShopItemView, "kind" | "lotteryMode">) =>
  i.kind === "goods" ? "グッズ" : i.lotteryMode === "digital" ? "くじ・デジタル特典" : "くじ・グッズ";

/** Short status for the order tag (the full wording stays in the spoken label and the order screen). */
export function orderTag(o: Pick<ShopOrderView, "status" | "fulfilment">): { label: string; tone: TagTone } {
  if (o.status === "paid" && o.fulfilment !== "none") {
    return { label: FULFILMENT[o.fulfilment], tone: o.fulfilment === "shipped" ? "done" : o.fulfilment === "canceled" ? "neutral" : "caution" };
  }
  switch (o.status) {
    case "pending": return { label: "お支払い確認中", tone: "caution" };
    case "paid": return { label: "お支払い済み", tone: "done" };
    case "needs_support": return { label: "確認中", tone: "caution" };
    case "refunded": return { label: "返金済み", tone: "neutral" };
    default: return { label: "終了", tone: "neutral" };
  }
}

/** Date as the shop and the app write it: 2026年12月18日. */
export function jaDate(iso: string): string {
  const d = new Date(iso);
  return `${d.getFullYear()}年${d.getMonth() + 1}月${d.getDate()}日`;
}

/** Square photo; without one, the paper placeholder with the kind's icon (voice = waveform, A51). */
export function ShopPhoto({ uri, size, label, kind = "goods" }: { uri: string | null; size: number; label: string; kind?: NoImageKind }) {
  return uri ? (
    <Image source={{ uri }} style={{ width: size, height: size, borderRadius: artRadius(size), backgroundColor: theme.surface }} contentFit="cover" accessible accessibilityLabel={label} />
  ) : (
    <NoImage kind={kind} size={size} label={label} seed={label || kind} />
  );
}

/** Placeholder kind for a lottery prize without a photo. */
const prizeKind = (k: ShopItemView["prizes"][number]["digitalKind"]): NoImageKind => (k === "audio" ? "voice" : k === "video" ? "video" : k === "wallpaper" ? "wallpaper" : "goods");

/** The box: every prize with what is left and the chance of the next draw (counts are the odds). */
export function PrizeTable({ item }: { item: ShopItemView }) {
  const odds = lotteryOdds(item.prizes);
  const left = lotteryBoxLeft(item.prizes);
  const lastOne = item.prizes.find((p) => p.lastOne);
  return (
    <View style={{ gap: theme.space(1) }}>
      {item.prizes.filter((p) => !p.lastOne).map((p) => (
        <View
          key={p.id}
          accessible
          accessibilityLabel={`${p.rankLabel}、${p.title}、残り${p.quantityLeft}、全${p.quantityTotal}、次に出る確率${left ? formatOdds(odds.get(p.id) ?? 0) : "なし"}`}
          style={{ flexDirection: "row", gap: theme.space(1.5), alignItems: "center", paddingVertical: 8, borderBottomWidth: 1, borderBottomColor: theme.line }}
        >
          <ShopPhoto uri={p.imageUrl} size={52} label="" kind={prizeKind(p.digitalKind)} />
          <View style={{ flex: 1, gap: 2 }}>
            <Text style={[s.body, { fontSize: 13, lineHeight: 19 }]} numberOfLines={2}>
              <Text style={{ color: theme.text, fontFamily: FONT_JP_BOLD }}>{p.rankLabel}</Text>
              {` ${ja(p.title)}`}
            </Text>
            <Text style={s.sub}>{`残り${p.quantityLeft}/${p.quantityTotal}`}{p.digitalKind ? `・${p.digitalKind === "wallpaper" ? "壁紙" : p.digitalKind === "audio" ? "ボイス" : "動画"}` : ""}</Text>
          </View>
          <Text style={{ fontFamily: FONT_NUM_MEDIUM, fontVariant: ["tabular-nums"], fontSize: 13, color: p.quantityLeft ? theme.text : theme.sub, minWidth: 64, textAlign: "right" }}>
            {left ? formatOdds(odds.get(p.id) ?? 0) : "—"}
          </Text>
        </View>
      ))}
      <Text style={s.sub}>{ja(`ボックスの残り${left}回。確率は「その賞の残り ÷ ボックスの残り」で、引かれるたびに変わります。ハズレはありません。`)}</Text>
      {lastOne ? (
        <View accessible style={[s.card, { flexDirection: "row", gap: theme.space(1.5), alignItems: "center" }]}>
          <ShopPhoto uri={lastOne.imageUrl} size={52} label="" kind={prizeKind(lastOne.digitalKind)} />
          <View style={{ flex: 1, gap: 2 }}>
            <Text style={[s.body, { fontSize: 13, lineHeight: 19 }]}>
              <Text style={{ color: theme.text, fontFamily: FONT_JP_BOLD }}>ラストワン賞</Text>
              {` ${ja(lastOne.title)}${lastOne.quantityLeft ? "" : "（渡りました）"}`}
            </Text>
            <Text style={s.sub}>箱の最後の1回を引いた方に、その回の賞とは別に差し上げます。確率と残りの数には入りません。販売が終わるまでに箱が空にならなかったときは、どなたにも差し上げません。</Text>
          </View>
        </View>
      ) : null}
    </View>
  );
}

/** Idempotency key for one purchase attempt (the server reuses the same order for a retry with the same key). */
export function attemptKey(): string {
  return `app-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;
}

/** Whether the server has the shop on (404 feature_disabled otherwise). Checked once per mount. */
export function useShopAvailable(): boolean {
  const [on, setOn] = useState(false);
  useEffect(() => {
    let alive = true;
    api.shopItems().then(() => alive && setOn(true), () => alive && setOn(false));
    return () => { alive = false; };
  }, []);
  return on;
}

/** Japanese text for the shop's refusals (the server decides; this only explains). */
export function shopError(e: unknown): string {
  if (e instanceof ApiError) {
    if (e.reason === "sold_out" || /sold_out/.test(e.message)) return "残りが足りません。数を減らすか、ほかの商品をご覧ください。";
    if (e.reason === "too_many_open_orders" || /too_many_open_orders/.test(e.message)) return "お支払い待ちのご注文が3件あります。お支払いを済ませるか、45分ほど待ってからお試しください。";
    if (e.reason === "checkout_closed") return "このお支払い画面は終了しました。もう一度お試しください。";
    if (e.reason === "age_required") return "くじを引く前に、生年月を登録してください。";
    if (e.reason === "minor_limit") return "今月のくじの上限を超えるため、購入できません（18歳未満の方の上限）。回数を減らすか、来月までお待ちください。";
    if (e.reason === "age_locked") return "生年月はすでに登録されています。誤りがあるときはお問い合わせ窓口にご連絡ください。";
    if (e.reason === "not_for_sale" || /not_for_sale/.test(e.message)) return "現在この商品は販売していません。";
  }
  return errorMessage(e);
}
