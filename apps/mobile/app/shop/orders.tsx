import { router, Stack } from "expo-router";
import { Pressable, ScrollView, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { api } from "../../src/api";
import { useAsync } from "../../src/hooks";
import { FULFILMENT, ORDER_STATUS, ShopPhoto, yen } from "../../src/shop";
import { theme } from "../../src/theme";
import { s, StateView, Sub } from "../../src/ui";

/** Shop order history (ADR-0031): the signed-in user's own orders only (server-enforced). */
export default function ShopOrdersScreen() {
  const insets = useSafeAreaInsets();
  const st = useAsync(() => api.shopOrders(), []);
  return (
    <ScrollView style={s.screen} contentContainerStyle={{ padding: theme.space(2), gap: theme.space(1.5), paddingBottom: insets.bottom + theme.space(6) }}>
      <Stack.Screen options={{ title: "ショップのご注文" }} />
      {!st.data ? <StateView loading={st.loading} error={st.error} onRetry={st.reload} />
        : st.data.orders.length === 0 ? <StateView empty="ショップのご注文はまだありません。" />
        : st.data.orders.map((o) => (
          <Pressable
            key={o.orderId}
            accessibilityRole="button"
            accessibilityLabel={`${o.item.title}、${ORDER_STATUS[o.status]}、${yen(o.amount)}`}
            onPress={() => router.push(`/shop/order/${o.orderId}`)}
            style={({ pressed }) => [s.card, { flexDirection: "row", gap: theme.space(1.5), alignItems: "center", opacity: pressed ? 0.75 : 1 }]}
          >
            <ShopPhoto uri={o.item.imageUrl} size={56} label="" />
            <View style={{ flex: 1, gap: 2 }}>
              <Text style={s.tileTitle} numberOfLines={1}>{o.item.title}</Text>
              <Sub>{`${new Date(o.createdAt).toLocaleDateString("ja-JP")}・${yen(o.amount)}・${ORDER_STATUS[o.status]}${o.fulfilment !== "none" ? `・${FULFILMENT[o.fulfilment]}` : ""}`}</Sub>
            </View>
          </Pressable>
        ))}
      <Pressable accessibilityRole="button" onPress={() => router.push("/shop/prizes")} style={{ minHeight: theme.minTap, justifyContent: "center" }}>
        <Text style={[s.body, { textDecorationLine: "underline" }]}>くじの特典</Text>
      </Pressable>
    </ScrollView>
  );
}
