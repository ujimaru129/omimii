import { formatOdds, lotteryOdds, type ShopItemView, type ShopOrderView } from "@mimii/domain";
import { Image } from "expo-image";
import { useEffect, useState } from "react";
import { Text, View } from "react-native";
import { api } from "./api";
import { FONT_JP, theme } from "./theme";
import { s } from "./ui";

/** Shared bits of the shop screens (ADR-0031). */
export const yen = (n: number) => `¥${n.toLocaleString("ja-JP")}`;

export const ITEM_STATUS: Record<ShopItemView["status"], string> = { on_sale: "販売中", upcoming: "販売前", sold_out: "完売", ended: "販売終了" };
export const ORDER_STATUS: Record<ShopOrderView["status"], string> = {
  pending: "お支払いの確認中", paid: "お支払い済み", closed: "お支払いなし（終了）", refunded: "返金済み", needs_support: "確認中（サポートからご連絡します）",
};
export const FULFILMENT: Record<ShopOrderView["fulfilment"], string> = { none: "", to_ship: "発送準備中", hold: "発送準備中", shipped: "発送済み", canceled: "発送取消" };

export const kindLabel = (i: Pick<ShopItemView, "kind" | "lotteryMode">) =>
  i.kind === "goods" ? "グッズ" : i.lotteryMode === "digital" ? "くじ・デジタル特典" : "くじ・グッズ";

/** Square photo with the paper fallback. */
export function ShopPhoto({ uri, size, label }: { uri: string | null; size: number; label: string }) {
  return uri ? (
    <Image source={{ uri }} style={{ width: size, height: size, borderRadius: theme.radiusPhoto, backgroundColor: theme.elevated }} contentFit="cover" accessible accessibilityLabel={label} />
  ) : (
    <View style={{ width: size, height: size, borderRadius: theme.radiusPhoto, backgroundColor: theme.elevated }} accessibilityElementsHidden importantForAccessibility="no" />
  );
}

/** The box: every prize with what is left and the chance of the next draw (counts are the odds). */
export function PrizeTable({ item }: { item: ShopItemView }) {
  const odds = lotteryOdds(item.prizes);
  const left = item.prizes.reduce((n, p) => n + p.quantityLeft, 0);
  return (
    <View style={{ gap: theme.space(1) }}>
      {item.prizes.map((p) => (
        <View
          key={p.id}
          accessible
          accessibilityLabel={`${p.rankLabel}、${p.title}、残り${p.quantityLeft}、全${p.quantityTotal}、次に出る確率${left ? formatOdds(odds.get(p.id) ?? 0) : "なし"}`}
          style={{ flexDirection: "row", gap: theme.space(1.5), alignItems: "center", paddingVertical: 8, borderBottomWidth: 1, borderBottomColor: theme.border }}
        >
          <ShopPhoto uri={p.imageUrl} size={52} label="" />
          <View style={{ flex: 1, gap: 2 }}>
            <Text style={[s.body, { fontSize: 14 }]} numberOfLines={2}>
              <Text style={{ color: theme.brandRed }}>{p.rankLabel}</Text>
              {` ${p.title}`}
            </Text>
            <Text style={s.sub}>{`残り ${p.quantityLeft} / ${p.quantityTotal}`}{p.digitalKind ? `・${p.digitalKind === "wallpaper" ? "壁紙" : p.digitalKind === "audio" ? "ボイス" : "動画"}` : ""}</Text>
          </View>
          <Text style={{ fontFamily: FONT_JP, fontSize: 14, color: p.quantityLeft ? theme.text : theme.sub, minWidth: 64, textAlign: "right" }}>
            {left ? formatOdds(odds.get(p.id) ?? 0) : "—"}
          </Text>
        </View>
      ))}
      <Text style={s.sub}>{`ボックスの残り ${left} 回。確率は「その賞の残り ÷ ボックスの残り」で、引かれるたびに変わります。ハズレはありません。`}</Text>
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
