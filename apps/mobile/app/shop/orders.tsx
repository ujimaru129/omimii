import { router, Stack } from "expo-router";
import { Pressable, ScrollView, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { api } from "../../src/api";
import { useAuth } from "../../src/auth";
import { useAsync } from "../../src/hooks";
import { FULFILMENT, jaDate, ORDER_STATUS, orderTag, ShopPhoto, yen } from "../../src/shop";
import { FONT_JP_MEDIUM, theme } from "../../src/theme";
import { ja, LoginPrompt, s, StateView, Sub, Tag } from "../../src/ui";

/** Shop order history (ADR-0031): the signed-in user's own orders only (server-enforced). */
export default function ShopOrdersScreen() {
  const insets = useSafeAreaInsets();
  const { signedIn, ready } = useAuth();
  const st = useAsync(() => (signedIn ? api.shopOrders() : Promise.resolve(null)), [signedIn]);
  if (!ready) return <StateView loading />;
  // Signed out: the shared login prompt, not a red error with 再試行 (A59).
  if (!signedIn) {
    return (
      <View style={[s.screen, { paddingHorizontal: theme.space(2) }]}>
        <Stack.Screen options={{ title: "ショップのご注文" }} />
        <LoginPrompt message="ログインすると、ショップのご注文を確認できます。" onLogin={() => router.push("/login")} />
      </View>
    );
  }
  return (
    <ScrollView style={s.screen} contentContainerStyle={{ padding: theme.space(2), gap: theme.space(1.5), paddingBottom: insets.bottom + theme.space(6) }}>
      <Stack.Screen options={{ title: "ショップのご注文" }} />
      {!st.data ? <StateView loading={st.loading} error={st.error} onRetry={st.reload} />
        : st.data.orders.length === 0 ? <StateView empty="ショップのご注文はまだありません。" />
        : st.data.orders.map((o) => {
          const tag = orderTag(o);
          return (
            <Pressable
              key={o.orderId}
              accessibilityRole="button"
              accessibilityLabel={`${o.item.title}、${ORDER_STATUS[o.status]}${o.fulfilment !== "none" ? `、${FULFILMENT[o.fulfilment]}` : ""}、${yen(o.amount)}`}
              onPress={() => router.push(`/shop/order/${o.orderId}`)}
              style={({ pressed }) => [s.card, { flexDirection: "row", gap: theme.space(1.5), alignItems: "center", opacity: pressed ? 0.75 : 1 }]}
            >
              <ShopPhoto uri={o.item.imageUrl} size={56} label="" kind={o.item.kind === "lottery" && o.item.lotteryMode === "digital" ? "wallpaper" : "goods"} />
              <View style={{ flex: 1, gap: 4 }}>
                {/* Status as a small tag at the top right, apart from the date (A61). */}
                <View style={{ flexDirection: "row", alignItems: "flex-start", gap: theme.space(1) }}>
                  <Text style={[s.tileTitle, { flex: 1 }]} numberOfLines={2}>{ja(o.item.title)}</Text>
                  <Tag label={tag.label} tone={tag.tone} />
                </View>
                <Sub numberOfLines={1}>{`${jaDate(o.createdAt)}・${yen(o.amount)}`}</Sub>
              </View>
            </Pressable>
          );
        })}
      <Pressable accessibilityRole="button" onPress={() => router.push("/shop/prizes")} style={{ minHeight: theme.minTap, justifyContent: "center" }}>
        <Text style={[s.body, { color: theme.accent, fontFamily: FONT_JP_MEDIUM, fontSize: 13 }]}>くじの特典</Text>
      </Pressable>
    </ScrollView>
  );
}
