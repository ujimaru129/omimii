import type { ShopItemView } from "@mimii/domain";
import { router, Stack } from "expo-router";
import { Pressable, ScrollView, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { api, ApiError } from "../../src/api";
import { useCart } from "../../src/cart";
import { useAsync } from "../../src/hooks";
import { ITEM_STATUS, kindLabel, ShopPhoto, yen } from "../../src/shop";
import { FONT_JP_MEDIUM, theme } from "../../src/theme";
import { ja, s, StateView, Tag, TextButton } from "../../src/ui";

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
    <ScrollView style={s.screen} contentContainerStyle={{ padding: theme.space(2.5), gap: theme.space(4), paddingBottom: insets.bottom + theme.space(6) }}>
      {/* One heading: the screen title; the sections below are plain Japanese headings (A52, ADR-0042). */}
      <Stack.Screen options={{ title: "グッズ・くじ" }} />
      {!st.data ? (
        <StateView loading={st.loading} error={st.error} onRetry={st.reload} />
      ) : items.length === 0 ? (
        <StateView empty={off ? "ショップは現在ご利用いただけません。" : "いま販売中の商品はありません。"} />
      ) : (
        <>
          {lotteries.length ? (
            <View style={{ gap: theme.space(1.5) }}>
              <Head title="くじ" />
              {lotteries.map((i) => <ItemCard key={i.id} item={i} />)}
            </View>
          ) : null}
          {goods.length ? (
            <View style={{ gap: theme.space(1.5) }}>
              <Head title="グッズ" />
              {goods.map((i) => <ItemCard key={i.id} item={i} />)}
            </View>
          ) : null}
        </>
      )}
      {pieces > 0 ? <TextButton label={`カート（${pieces}個）`} accessibilityLabel={`カート、${pieces}個`} onPress={() => router.push("/shop/cart")} /> : null}
      <TextButton label="ショップのご注文" onPress={() => router.push("/shop/orders")} />
    </ScrollView>
  );
}

function Head({ title }: { title: string }) {
  return <Text style={s.h2} accessibilityRole="header">{title}</Text>;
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
      <ShopPhoto uri={item.imageUrl} size={80} label="" kind={lottery && item.lotteryMode === "digital" ? (item.prizes.some((p) => p.digitalKind === "audio") ? "voice" : "wallpaper") : "goods"} />
      <View style={{ flex: 1, gap: 4 }}>
        <View style={{ flexDirection: "row", alignItems: "flex-start", gap: theme.space(1) }}>
          <Text style={{ flex: 1, fontFamily: FONT_JP_MEDIUM, fontSize: 11, lineHeight: 16, color: theme.accent }} numberOfLines={1}>{kindLabel(item)}</Text>
          {off ? <Tag label={ITEM_STATUS[item.status]} tone={item.status === "upcoming" ? "caution" : "neutral"} /> : null}
        </View>
        <Text style={s.tileTitle} numberOfLines={2}>{ja(item.title)}</Text>
        {/* Cast on its own line, cut with … rather than broken mid-name (A53). */}
        {item.cast ? <Text style={s.meta} numberOfLines={1}>{ja(item.cast.name)}</Text> : null}
        <Text style={[s.sub, { color: theme.soft }]} numberOfLines={1}>{meta}</Text>
      </View>
    </Pressable>
  );
}
