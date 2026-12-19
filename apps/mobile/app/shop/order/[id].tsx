import type { ShopOrderView } from "@mimii/domain";
import { router, Stack, useFocusEffect, useLocalSearchParams } from "expo-router";
import { useCallback, useEffect, useRef, useState } from "react";
import { Linking, ScrollView, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { api } from "../../../src/api";
import { removeFromCart } from "../../../src/cart";
import { Banner } from "../../../src/components";
import { errorMessage } from "../../../src/hooks";
import { FULFILMENT, ORDER_STATUS, ShopPhoto, yen } from "../../../src/shop";
import { FONT_JP, theme } from "../../../src/theme";
import { Body, Button, PrimaryCta, s, StateView, Sub } from "../../../src/ui";

/** "A賞×1、C賞×6" in prize order of first appearance. */
function summary(draws: ShopOrderView["draws"]): string {
  const n = new Map<string, number>();
  for (const d of draws) if (!d.revoked && !d.lastOne) n.set(d.rankLabel, (n.get(d.rankLabel) ?? 0) + 1);
  const last = draws.find((d) => !d.revoked && d.lastOne);
  return [...n].sort(([a], [b]) => a.localeCompare(b, "ja")).map(([k, v]) => `${k}×${v}`).concat(last ? [`ラストワン賞「${last.title}」`] : []).join("、");
}

/** How long the screen keeps asking while the payment is being confirmed (webhooks can lag). */
const POLL_MS = 3000;
const POLL_FOR_MS = 120_000;

/**
 * Shop order (ADR-0031). Asking for the order makes the server check the payment itself (Stripe
 * session or RevenueCat); the screen never decides that something was paid. Lottery results are
 * the server's draws, shown behind a "結果を見る" tap.
 */
export default function ShopOrderScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const insets = useSafeAreaInsets();
  const [order, setOrder] = useState<ShopOrderView | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [revealed, setRevealed] = useState(false);
  const since = useRef(Date.now());

  const load = useCallback(async () => {
    try {
      const o = await api.shopOrder(String(id));
      setOrder(o);
      setError(null);
    } catch (e) {
      setError(errorMessage(e));
    }
  }, [id]);
  // Coming back from the browser checkout: ask again.
  useFocusEffect(useCallback(() => { since.current = Date.now(); void load(); }, [load]));
  // Bought from the cart and paid: those items leave the cart on this device.
  useEffect(() => {
    if (order?.cart && order.status === "paid") void removeFromCart(order.cart.orders.map((o) => o.itemId));
  }, [order]);
  useEffect(() => {
    if (order?.status !== "pending" || Date.now() - since.current > POLL_FOR_MS) return;
    const t = setTimeout(() => void load(), POLL_MS);
    return () => clearTimeout(t);
  }, [order, load]);

  if (!order) return <View style={s.screen}><Stack.Screen options={{ title: "ご注文" }} /><StateView loading={!error} error={error} onRetry={() => void load()} /></View>;
  const lottery = order.item.kind === "lottery";
  const waiting = order.status === "pending";
  const gaveUp = waiting && Date.now() - since.current > POLL_FOR_MS;
  const digital = order.draws.filter((d) => d.digital && !d.revoked).length > 0;
  return (
    <ScrollView style={s.screen} contentContainerStyle={{ padding: theme.space(2), gap: theme.space(3), paddingBottom: insets.bottom + theme.space(6) }}>
      <Stack.Screen options={{ title: "ご注文" }} />
      <View style={{ flexDirection: "row", gap: theme.space(1.5), alignItems: "center" }}>
        <ShopPhoto uri={order.item.imageUrl} size={72} label="" />
        <View style={{ flex: 1, gap: 4 }}>
          <Text style={s.tileTitle} numberOfLines={2}>{order.item.title}</Text>
          <Sub>{`${lottery ? `${order.quantity}回` : `${order.quantity}個`}・${yen(order.amount)}`}</Sub>
        </View>
      </View>
      <View style={{ gap: 4 }}>
        <Text style={s.h2} accessibilityRole="header" accessibilityLiveRegion="polite">{ORDER_STATUS[order.status]}</Text>
      </View>
      {waiting ? (
        gaveUp ? (
          <View style={{ gap: theme.space(1) }}>
            <Banner tone="info">お支払いの確認に時間がかかっています。お支払いが済んでいれば、確認でき次第「ショップのご注文」に表示されます。もう一度お支払いをする必要はありません。</Banner>
            <Button label="もう一度確認" kind="secondary" onPress={() => { since.current = Date.now(); void load(); }} />
          </View>
        ) : <Sub>お支払いを確認しています。ブラウザでお支払い中の場合は、完了後にこの画面へ戻ってください。</Sub>
      ) : null}
      {order.status === "closed" ? <Sub>お支払いが完了しなかったため、このご注文は終了しました。代金は請求されていません。</Sub> : null}
      {order.status === "needs_support" ? <Banner tone="warn">在庫の確認が必要になりました。サポートからご連絡します（返金になる場合があります）。</Banner> : null}

      {lottery && order.draws.length ? (
        <View style={{ gap: theme.space(1.5) }}>
          <Text style={s.h2} accessibilityRole="header">くじの結果</Text>
          {revealed && order.draws.length > 1 ? <Body>{summary(order.draws)}</Body> : null}
          {!revealed ? (
            <PrimaryCta label="結果を見る" en="OPEN" onPress={() => setRevealed(true)} />
          ) : (
            order.draws.map((d) => (
              <View key={d.seq} accessible accessibilityLabel={`${d.lastOne ? "ラストワン賞" : `${d.seq}回目`}、${d.rankLabel}、${d.title}${d.revoked ? "、返金済み" : ""}`} style={[s.card, { flexDirection: "row", alignItems: "center", gap: theme.space(1.5), opacity: d.revoked ? 0.5 : 1 }]}>
                <ShopPhoto uri={d.imageUrl} size={56} label="" />
                <View style={{ flex: 1, gap: 2 }}>
                  <Text style={{ fontFamily: FONT_JP, fontSize: 12, color: theme.sub }}>{d.lastOne ? "ラストワン賞（箱の最後の1回）" : `${d.seq}回目`}</Text>
                  <Text style={s.body}><Text style={{ color: theme.text }}>{d.rankLabel}</Text>{` ${d.title}`}</Text>
                  {d.revoked ? <Sub>返金済み</Sub> : null}
                </View>
              </View>
            ))
          )}
          {revealed && digital ? <Button label="くじの特典を見る" onPress={() => router.push("/shop/prizes")} /> : null}
        </View>
      ) : null}

      {order.cart ? (
        // A60: plain wording — what this order holds, then the items paid for together (each opens its own order).
        <View style={{ gap: 6 }}>
          <Text style={s.h2} accessibilityRole="header">ご注文の内容</Text>
          {order.cart.orders.filter((o) => o.orderId === order.orderId).map((o) => <Body key={o.orderId}>{`${o.title} ${o.quantity}個`}</Body>)}
          {order.cart.orders.some((o) => o.orderId !== order.orderId) ? (
            <>
              <Sub>いっしょにお支払いした商品</Sub>
              {order.cart.orders.filter((o) => o.orderId !== order.orderId).map((o) => (
                <Button key={o.orderId} label={`${o.title} ${o.quantity}個`} kind="secondary" accessibilityHint="この商品のご注文を開きます" onPress={() => router.push(`/shop/order/${o.orderId}`)} />
              ))}
            </>
          ) : null}
          <Sub>{`お支払いの合計 ${yen(order.cart.amount)}（送料 ${yen(order.cart.shippingJpy)}を含みます。送料は1回分だけ）。原則として1つの荷物でお届けします。`}</Sub>
        </View>
      ) : null}

      {order.fulfilment !== "none" ? (
        <View style={{ gap: 6 }}>
          <Text style={s.h2} accessibilityRole="header">お届け</Text>
          <Body>{FULFILMENT[order.fulfilment]}{order.shippedAt ? `（${new Date(order.shippedAt).toLocaleDateString("ja-JP")}）` : ""}</Body>
          {order.shipsNote && order.fulfilment !== "shipped" ? <Sub>{order.shipsNote}</Sub> : null}
          {order.tracking ? (
            <View style={{ gap: 4 }}>
              <Body>{order.tracking.carrierLabel}</Body>
              {order.tracking.number ? (
                // Long-press to copy, then paste it into the carrier's tracking page.
                <Text selectable style={[s.body, { fontVariant: ["tabular-nums"] }]} accessibilityLabel={`追跡番号 ${order.tracking.number.split("").join(" ")}`}>
                  {`追跡番号 ${order.tracking.number}`}
                </Text>
              ) : null}
              {order.tracking.trackingPage ? (
                <Button
                  label={`${order.tracking.carrierLabel}の追跡ページを開く`}
                  kind="secondary"
                  onPress={() => void Linking.openURL(order.tracking?.trackingPage ?? "")}
                  accessibilityHint="追跡番号を長押しでコピーし、開いたページに貼り付けてください"
                />
              ) : null}
            </View>
          ) : null}
          {order.shipTo ? <Sub>{`〒${order.shipTo.postalCode} ${order.shipTo.address} ${order.shipTo.name} 様`}</Sub> : null}
        </View>
      ) : null}
    </ScrollView>
  );
}
