import type { ShopItemView } from "@mimii/domain";
import { router, Stack } from "expo-router";
import { Pressable, ScrollView, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { api, ApiError } from "../../src/api";
import { useCart } from "../../src/cart";
import { useAsync } from "../../src/hooks";
import { ITEM_STATUS, kindLabel, ShopPhoto, yen } from "../../src/shop";
import { FONT_JP, theme } from "../../src/theme";
import { EnLabel, s, StateView } from "../../src/ui";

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
      <Stack.Screen options={{ title: "ショップ" }} />
      <View style={{ gap: 4 }}>
        <EnLabel color={theme.brandRed}>SHOP</EnLabel>
        <Text style={s.h1} accessibilityRole="header">グッズ・くじ</Text>
      </View>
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
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`${item.title}、${kindLabel(item)}、${ITEM_STATUS[item.status]}、${meta}`}
      onPress={() => router.push(`/shop/${item.id}`)}
      style={({ pressed }) => [s.card, { flexDirection: "row", gap: theme.space(1.5), alignItems: "center", opacity: pressed ? 0.75 : 1 }]}
    >
      <ShopPhoto uri={item.imageUrl} size={88} label="" />
      <View style={{ flex: 1, gap: 4 }}>
        <Text style={{ fontFamily: FONT_JP, fontSize: 11.5, color: theme.sub, letterSpacing: 1 }}>{`${kindLabel(item)}${item.cast ? `・${item.cast.name}` : ""}`}</Text>
        <Text style={s.tileTitle} numberOfLines={2}>{item.title}</Text>
        <Text style={s.sub} numberOfLines={1}>{meta}</Text>
        {item.status !== "on_sale" ? <Text style={{ fontFamily: FONT_JP, fontSize: 12, color: theme.brandRed }}>{ITEM_STATUS[item.status]}</Text> : null}
      </View>
    </Pressable>
  );
}
