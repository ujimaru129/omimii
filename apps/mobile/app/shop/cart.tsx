import { SHOP_CART_MAX_LINES, shopCartShipping, type ShopItemView, shopReturnSummary } from "@mimii/domain";
import { router, Stack } from "expo-router";
import { useRef, useState } from "react";
import { Linking, ScrollView, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { api, ApiError } from "../../src/api";
import { useAuth } from "../../src/auth";
import { removeFromCart, setCartQuantity, useCart } from "../../src/cart";
import { Banner } from "../../src/components";
import { useAsync } from "../../src/hooks";
import { attemptKey, QtyButton, shopError, ShopPhoto, yen } from "../../src/shop";
import { theme } from "../../src/theme";
import { Body, Button, LoginPrompt, PrimaryCta, s, StateView, Sub } from "../../src/ui";

/**
 * Goods cart (B41): several goods in one Stripe Checkout (opened in the browser, never the stores)
 * with one shipping fee — the highest among the items. Prices and stock shown are the server's
 * current ones; the server recomputes everything at checkout.
 */
export default function ShopCartScreen() {
  const insets = useSafeAreaInsets();
  const { signedIn } = useAuth();
  const lines = useCart();
  const st = useAsync(() => api.shopItems(), []);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  // One key per cart content: a double tap reuses the same checkout.
  const keys = useRef(new Map<string, string>());

  if (!lines || !st.data) return <View style={s.screen}><Stack.Screen options={{ title: "カート" }} /><StateView loading={!st.error} error={st.error} onRetry={st.reload} /></View>;
  const items = new Map<string, ShopItemView>(st.data.items.map((i) => [i.id, i]));
  const rows = lines.map((line) => ({ line, item: items.get(line.itemId) ?? null }));
  const buyable = rows.flatMap((r) => (r.item && r.item.kind === "goods" && r.item.status === "on_sale" ? [{ line: r.line, item: r.item }] : []));
  const qtyOf = (r: (typeof buyable)[number]) => Math.max(1, Math.min(r.line.quantity, r.item.maxPerOrder, r.item.stockLeft));
  const shipping = shopCartShipping(buyable.map((r) => r.item));
  const subtotal = buyable.reduce((t, r) => t + r.item.priceJpy * qtyOf(r), 0);
  const pieces = buyable.reduce((t, r) => t + qtyOf(r), 0);

  const go = async () => {
    setBusy(true);
    setErr(null);
    const body = buyable.map((r) => ({ itemId: r.line.itemId, quantity: qtyOf(r) }));
    const sig = JSON.stringify(body);
    const key = keys.current.get(sig) ?? attemptKey();
    keys.current.set(sig, key);
    try {
      const r = await api.shopCartCheckout(body, key).catch((e: unknown) => {
        if (!(e instanceof ApiError) || e.reason !== "checkout_closed") throw e;
        const fresh = attemptKey(); // that cart's checkout has ended (paid, expired): a new one
        keys.current.set(sig, fresh);
        return api.shopCartCheckout(body, fresh);
      });
      if (r.url?.startsWith("https://")) await Linking.openURL(r.url); // our server's Stripe link: https only
      const first = r.orderIds[0];
      if (first) router.push(`/shop/order/${first}`);
    } catch (e) {
      setErr(e instanceof ApiError && e.reason === "sold_out"
        ? "残りが足りない商品があります。数を減らすか、その商品をカートから外してください。"
        : shopError(e));
      st.reload();
    } finally {
      setBusy(false);
    }
  };

  return (
    <ScrollView style={s.screen} contentContainerStyle={{ padding: theme.space(2), gap: theme.space(2), paddingBottom: insets.bottom + theme.space(6) }}>
      <Stack.Screen options={{ title: "カート" }} />
      {rows.length === 0 ? (
        <View style={{ gap: theme.space(1.5) }}>
          <Body>カートは空です。</Body>
          <Button label="ショップへ" kind="secondary" onPress={() => router.push("/shop")} />
        </View>
      ) : (
        <>
          {rows.map(({ line, item }) => {
            const ok = item && item.kind === "goods" && item.status === "on_sale";
            const max = item ? Math.max(1, Math.min(item.maxPerOrder, item.stockLeft)) : 1;
            const q = Math.min(line.quantity, max);
            return (
              <View key={line.itemId} style={[s.card, { gap: theme.space(1) }]}>
                <View style={{ flexDirection: "row", gap: theme.space(1.5), alignItems: "center" }}>
                  <ShopPhoto uri={item?.imageUrl ?? null} size={56} label="" />
                  <View style={{ flex: 1, gap: 2 }}>
                    <Text style={s.tileTitle} numberOfLines={2}>{item?.title ?? "販売していない商品"}</Text>
                    <Sub>{ok ? `${yen(item.priceJpy)}・送料 ${yen(item.shippingJpy)}` : "現在は購入できません（お支払いに含めません）"}</Sub>
                  </View>
                </View>
                <View style={{ flexDirection: "row", alignItems: "center", gap: theme.space(1.5) }}>
                  {ok ? (
                    <>
                      <QtyButton sign="−" onPress={() => void setCartQuantity(line.itemId, Math.max(1, q - 1))} disabled={busy || q <= 1} accessibilityHint="1つ減らします" />
                      <Text style={[s.h2, { minWidth: 32, textAlign: "center" }]} accessibilityLiveRegion="polite" accessibilityLabel={`${item.title}、${q}個`}>{q}</Text>
                      <QtyButton sign="＋" onPress={() => void setCartQuantity(line.itemId, Math.min(max, q + 1))} disabled={busy || q >= max} accessibilityHint="1つ増やします" />
                    </>
                  ) : null}
                  <View style={{ marginLeft: "auto" }}>
                    <Button label="削除" kind="secondary" disabled={busy} onPress={() => void removeFromCart([line.itemId])} />
                  </View>
                </View>
              </View>
            );
          })}
          <View style={{ gap: 4 }}>
            <Body>{`商品代 ${yen(subtotal)}`}</Body>
            {/* A57: plain wording; with several items only one shipping fee is charged. */}
            <Body>{pieces > 1 ? `送料 ${yen(shipping)}（何点でも1回分だけ）` : `送料 ${yen(shipping)}`}</Body>
            <Text style={s.h2}>{`合計 ${yen(subtotal + shipping)}（税込）`}</Text>
          </View>
          {buyable.length < rows.length ? <Banner tone="warn">{`購入できない商品が ${rows.length - buyable.length} 点あります。お支払いには含めません。`}</Banner> : null}
          <Sub>{`返品・キャンセル：${shopReturnSummary("goods", true)}`}</Sub>
          {err ? <Banner tone="warn">{err}</Banner> : null}
          {signedIn ? (
            <PrimaryCta label="まとめてお支払いへ進む" en="CHECKOUT" sub="ブラウザで開きます（クレジットカードなど）" busy={busy} disabled={buyable.length === 0} onPress={() => void go()} />
          ) : (
            <LoginPrompt message="購入するにはログインしてください。" onLogin={() => router.push("/login")} />
          )}
          <Sub>{`原則として 1 つの荷物でまとめてお届けします（発送時期が違う商品は、遅いほうに合わせることがあります）。お届け先はお支払い画面で入力します。カートには ${SHOP_CART_MAX_LINES} 種類まで入ります（くじは 1 回ずつ購入します）。`}</Sub>
        </>
      )}
    </ScrollView>
  );
}
