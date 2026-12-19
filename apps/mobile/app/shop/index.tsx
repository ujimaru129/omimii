import type { ShopItemView } from "@mimii/domain";
import { router, Stack } from "expo-router";
import { Pressable, ScrollView, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { api, ApiError } from "../../src/api";
import { useCart } from "../../src/cart";
import { useAsync } from "../../src/hooks";
import { ITEM_STATUS, kindLabel, ShopPhoto, yen } from "../../src/shop";
import { FONT_JP, theme } from "../../src/theme";
import { EnLabel, ja, s, StateView, Tag } from "../../src/ui";

/**
 * Shop (ADR-0031, FEATURE_SHOP_*): goods and box lotteries. Goods and goods-prize lotteries are paid
 * on the web checkout (physical goods); digital-prize lotteries through the store (consumables). What
 * the app may show is decided by the server.
 */
export default function ShopScreen() {
  const insets = useSafeAreaInsets();
  const cart = useCart();
  const pieces = cart?.reduce((n, l) => n + l.quantity, 0) ?? 0;
  // 404 = the shop flags are off on the server.
  const st = useAsync(() => api.shopItems().then((r) => ({ items: r.items, off: false }), (e: unknown) => {
    if (e instanceof ApiError && e.status === 404) return { items: [] as ShopItemView[], off: true };
    throw e;
  }), []);
  const off = st.data?.off === true;
  const items = st.data?.items ?? [];
  const lotteries = items.filter((i) => i.kind === "lottery");
  const goods = items.filter((i) => i.kind === "goods");
  return (
    <ScrollView style={s.screen} contentContainerStyle={{ padding: theme.space(2), gap: theme.space(3), paddingBottom: insets.bottom + theme.space(6) }}>
      {/* One heading: the screen title. The sections below carry the quiet English labels (A52). */}
      <Stack.Screen options={{ title: "グッズ・くじ" }} />
      {!st.data ? (
        <StateView loading={st.loading} error={st.error} onRetry={st.reload} />
      ) : items.length === 0 ? (
        <StateView empty={off ? "ショップは現在ご利用いただけません。" : "いま販売中の商品はありません。"} />
      ) : (
        <>
          {lotteries.length ? (
            <View style={{ gap: theme.space(1.5) }}>
              <Head title="くじ" en="LOTTERY" />
              {lotteries.map((i) => <ItemCard key={i.id} item={i} />)}
            </View>
          ) : null}
          {goods.length ? (
            <View style={{ gap: theme.space(1.5) }}>
              <Head title="グッズ" en="GOODS" />
              {goods.map((i) => <ItemCard key={i.id} item={i} />)}
            </View>
          ) : null}
        </>
      )}
      {pieces > 0 ? (
        <Pressable accessibilityRole="button" accessibilityLabel={`カート、${pieces}個`} onPress={() => router.push("/shop/cart")} style={{ minHeight: theme.minTap, justifyContent: "center" }}>
          <Text style={[s.body, { textDecorationLine: "underline" }]}>{`カート（${pieces}個）`}</Text>
        </Pressable>
      ) : null}
      <Pressable accessibilityRole="button" onPress={() => router.push("/shop/orders")} style={{ minHeight: theme.minTap, justifyContent: "center" }}>
        <Text style={[s.body, { textDecorationLine: "underline" }]}>ショップのご注文</Text>
      </Pressable>
    </ScrollView>
  );
}

function Head({ title, en }: { title: string; en: string }) {
  return (
    <View style={{ flexDirection: "row", alignItems: "baseline", gap: 10 }}>
      <Text style={[s.h2, { fontSize: 18, lineHeight: 24 }]} accessibilityRole="header">{title}</Text>
      <EnLabel>{en}</EnLabel>
    </View>
  );
}

function ItemCard({ item }: { item: ShopItemView }) {
  const lottery = item.kind === "lottery";
  const meta = lottery ? `1回 ${yen(item.priceJpy)}・残り ${item.stockLeft} / ${item.stockTotal}` : `${yen(item.priceJpy)}${item.shippingJpy ? `・送料 ${yen(item.shippingJpy)}` : ""}`;
  const off = item.status !== "on_sale";
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`${item.title}、${kindLabel(item)}、${ITEM_STATUS[item.status]}、${meta}`}
      onPress={() => router.push(`/shop/${item.id}`)}
      style={({ pressed }) => [s.card, { flexDirection: "row", gap: theme.space(1.5), alignItems: "center", opacity: pressed ? 0.75 : 1 }]}
    >
      <ShopPhoto uri={item.imageUrl} size={88} label="" kind={lottery && item.lotteryMode === "digital" ? (item.prizes.some((p) => p.digitalKind === "audio") ? "voice" : "wallpaper") : "goods"} />
      <View style={{ flex: 1, gap: 4 }}>
        <View style={{ flexDirection: "row", alignItems: "flex-start", gap: theme.space(1) }}>
          <Text style={{ flex: 1, fontFamily: FONT_JP, fontSize: theme.font.small, lineHeight: 18, color: theme.sub }} numberOfLines={1}>{kindLabel(item)}</Text>
          {off ? <Tag label={ITEM_STATUS[item.status]} tone={item.status === "upcoming" ? "caution" : "neutral"} /> : null}
        </View>
        <Text style={s.tileTitle} numberOfLines={2}>{ja(item.title)}</Text>
        {/* Cast on its own line, cut with … rather than broken mid-name (A53). */}
        {item.cast ? <Text style={s.sub} numberOfLines={1}>{ja(item.cast.name)}</Text> : null}
        <Text style={s.sub} numberOfLines={1}>{meta}</Text>
      </View>
    </Pressable>
  );
}
