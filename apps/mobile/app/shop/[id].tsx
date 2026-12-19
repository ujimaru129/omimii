import { BIRTH_MONTH, type ShopBuyerStatus, type ShopItemView, shopMinorLimitNote, shopReturnSummary } from "@mimii/domain";
import { router, Stack, useLocalSearchParams } from "expo-router";
import { useEffect, useRef, useState } from "react";
import { Linking, Platform, Pressable, ScrollView, Text, TextInput, useWindowDimensions, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { api, ApiError } from "../../src/api";
import { useAuth } from "../../src/auth";
import { purchaseConsumable, storeAvailable, storePriceFor } from "../../src/billing";
import { Banner, SwitchRow } from "../../src/components";
import { errorMessage, useAsync } from "../../src/hooks";
import { attemptKey, ITEM_STATUS, kindLabel, PrizeTable, QtyButton, shopError, ShopPhoto, yen } from "../../src/shop";
import { addToCart } from "../../src/cart";
import { FONT_JP_MEDIUM, FONT_NUM_BOLD, theme } from "../../src/theme";
import { Body, Button, ja, LoginPrompt, PrimaryCta, s, StateView, Sub } from "../../src/ui";

/**
 * Shop item (ADR-0031). Goods and goods-prize lotteries: the checkout opens in the browser (physical
 * goods are paid outside the stores; address and phone are entered there). Digital-prize lotteries:
 * the draws are held on the server, then bought as a store consumable; the result appears only after
 * the server verified the purchase with RevenueCat.
 */
export default function ShopItemScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const insets = useSafeAreaInsets();
  const { width } = useWindowDimensions();
  const st = useAsync(() => api.shopItem(String(id)), [id]);
  const item = st.data;
  if (!item) {
    return <View style={s.screen}><Stack.Screen options={{ title: "" }} /><StateView loading={st.loading} error={st.error} onRetry={st.reload} /></View>;
  }
  const photo = Math.min(width - theme.space(5), 420);
  const lottery = item.kind === "lottery";
  // A58: a short goods note (one line, e.g. 「画像はイメージです。」) goes under the description without
  // a heading; longer notes and every lottery's rules keep theirs.
  const noteText = item.notes?.trim() ?? "";
  const shortNote = !lottery && noteText.length > 0 && noteText.length <= 40 && !noteText.includes("\n");
  const notes = item.notes && !shortNote ? (
    <View style={{ gap: 6 }}>
      <Text style={s.h2} accessibilityRole="header">{lottery ? "くじのルール・注意事項" : "注意事項"}</Text>
      <Body>{item.notes}</Body>
    </View>
  ) : null;
  return (
    <ScrollView style={s.screen} contentContainerStyle={{ padding: theme.space(2.5), gap: theme.space(3), paddingBottom: insets.bottom + theme.space(6) }}>
      <Stack.Screen options={{ title: "" }} />
      <ShopPhoto uri={item.imageUrl} size={photo} label={item.title} />
      <View style={{ gap: 6 }}>
        <Text style={s.display} accessibilityRole="header" accessibilityLabel={item.title}>{ja(item.title)}</Text>
        <Sub>{`${kindLabel(item)}${item.cast ? `・${item.cast.name}` : ""}・${ITEM_STATUS[item.status]}`}</Sub>
        <Text style={{ fontFamily: FONT_NUM_BOLD, fontSize: 20, lineHeight: 28, color: theme.text }}>
          {lottery ? `1回 ${yen(item.priceJpy)}` : yen(item.priceJpy)}
          <Text style={s.sub}>{`（税込）${item.shippingJpy ? ` 送料 ${yen(item.shippingJpy)}／1注文` : ""}`}</Text>
        </Text>
        {!lottery ? <Sub>{`在庫 残り ${item.stockLeft}`}</Sub> : null}
      </View>
      {item.description || shortNote ? (
        <View style={{ gap: theme.space(1) }}>
          {item.description ? <Body>{item.description}</Body> : null}
          {shortNote ? <Sub>{noteText}</Sub> : null}
        </View>
      ) : null}
      {lottery ? (
        <View style={{ gap: theme.space(1) }}>
          <Text style={s.h2} accessibilityRole="header">ボックスの中身</Text>
          <PrizeTable item={item} />
        </View>
      ) : null}
      {/* Lotteries: the rules come before the 「確認しました」 switch, so they are read first (A50). */}
      {lottery ? notes : null}
      <Buy item={item} onChanged={st.reload} />
      {lottery ? null : notes}
      <View style={{ gap: 6 }}>
        {/* Returns are stated once, beside the buy button (「返品・キャンセル：…」); this part is only how it arrives. */}
        <Text style={s.h2} accessibilityRole="header">{item.lotteryMode === "digital" ? "特典の受け取り" : "お届け"}</Text>
        {item.lotteryMode === "digital" ? (
          <Sub>当たった特典は、お支払いの確認後すぐにアプリの「くじの特典」で見られます。</Sub>
        ) : (
          <Sub>{`${item.shipsNote ? `${item.shipsNote.replace(/。$/, "")}。` : "発送時期は商品ページでお知らせします。"}送料は1注文 ${yen(item.shippingJpy)}。お届けは日本国内のみです。`}</Sub>
        )}
        <Pressable accessibilityRole="link" onPress={() => router.push("/legal/tokushoho")} style={{ minHeight: 44, justifyContent: "center" }}>
          <Text style={[s.sub, { color: theme.accent, fontFamily: FONT_JP_MEDIUM }]}>特定商取引法に基づく表記</Text>
        </Pressable>
      </View>
    </ScrollView>
  );
}

function Buy({ item, onChanged }: { item: ShopItemView; onChanged: () => void }) {
  const { signedIn, userId } = useAuth();
  const [agreed, setAgreed] = useState(item.kind !== "lottery");
  const lottery = item.kind === "lottery";
  const [buyer, setBuyer] = useState<ShopBuyerStatus | null>(null);
  const [buyerError, setBuyerError] = useState<string | null>(null);
  // Lotteries: the birth month first, and the monthly cap for minors (B37). The server checks both.
  const loadBuyer = () => {
    setBuyerError(null);
    api.shopBuyer().then(setBuyer, (e: unknown) => setBuyerError(errorMessage(e)));
  };
  useEffect(() => {
    if (lottery && signedIn && item.status === "on_sale") loadBuyer();
  }, [lottery, signedIn, item.status]);
  if (item.status !== "on_sale") return <Banner tone="info">{item.status === "upcoming" && item.saleStartsAt ? `${new Date(item.saleStartsAt).toLocaleString("ja-JP")} から販売します。` : `${ITEM_STATUS[item.status]}です。`}</Banner>;
  if (!signedIn || !userId) return <LoginPrompt message="購入するには、ログインしてください。" onLogin={() => router.push("/login")} />;
  if (lottery && !buyer) return buyerError ? <StateView error={buyerError} onRetry={loadBuyer} /> : <StateView loading />;
  if (lottery && buyer && !buyer.birthMonth) return <BirthMonthForm onDone={setBuyer} />;
  return (
    <View style={{ gap: theme.space(1.5) }}>
      {buyer?.minor && buyer.remainingJpy != null ? (
        <Banner tone={buyer.remainingJpy > 0 ? "info" : "warn"}>
          {`今月くじに使えるのは、あと${yen(buyer.remainingJpy)}です（18歳未満の方の上限 ${yen(buyer.monthlyLimitJpy ?? 0)}／月）。`}
        </Banner>
      ) : null}
      <Sub>{`返品・キャンセル：${shopReturnSummary(item.kind, item.kind === "goods" || item.lotteryMode === "physical")}`}</Sub>
      {item.kind === "lottery" ? (
        <SwitchRow label="くじのルールと注意事項を確認しました" detail="ハズレなし・ボックス式。引いた賞は戻りません。" value={agreed} onChange={setAgreed} />
      ) : null}
      {item.lotteryMode === "digital" ? <StoreBuy item={item} userId={userId} agreed={agreed} onChanged={onChanged} /> : <WebBuy item={item} agreed={agreed} />}
    </View>
  );
}

/** Goods / goods-prize lotteries: Stripe Checkout in the browser, then the order screen (it checks with the server). */
function WebBuy({ item, agreed }: { item: ShopItemView; agreed: boolean }) {
  const max = Math.max(1, Math.min(item.maxPerOrder, item.stockLeft));
  const [qty, setQty] = useState(1);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [added, setAdded] = useState<string | null>(null);
  const keys = useRef(new Map<number, string>());
  const total = item.priceJpy * qty + item.shippingJpy;
  const toCart = async () => {
    const r = await addToCart(item.id, qty, max);
    setAdded(r === "full" ? "カートがいっぱいです（10種類まで）。" : r === "capped" ? `カートに入れました（1回のご注文で ${item.maxPerOrder}個までのため、数を調整しました）。` : "カートに入れました。");
  };
  const go = async () => {
    setBusy(true);
    setErr(null);
    try {
      const key = keys.current.get(qty) ?? attemptKey();
      keys.current.set(qty, key);
      // The earlier checkout with this key has ended (paid, expired): start a new one.
      const r = await api.shopCheckout(item.id, qty, key).catch((e: unknown) => {
        if (!(e instanceof ApiError) || e.reason !== "checkout_closed") throw e;
        const fresh = attemptKey();
        keys.current.set(qty, fresh);
        return api.shopCheckout(item.id, qty, fresh);
      });
      if (r.url?.startsWith("https://")) await Linking.openURL(r.url); // our server's Stripe link: https only
      router.push(`/shop/order/${r.orderId}`);
    } catch (e) {
      setErr(shopError(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <View style={{ gap: theme.space(1.5) }}>
      <View style={{ flexDirection: "row", alignItems: "center", gap: theme.space(1.5) }}>
        <Text style={s.body}>{item.kind === "lottery" ? "回数" : "数量"}</Text>
        <QtyButton sign="−" onPress={() => setQty((q) => Math.max(1, q - 1))} disabled={qty <= 1} accessibilityHint="1つ減らします" />
        <Text style={[s.h2, s.num, { minWidth: 32, textAlign: "center" }]} accessibilityLiveRegion="polite" accessibilityLabel={`${qty}${item.kind === "lottery" ? "回" : "個"}`}>{qty}</Text>
        <QtyButton sign="＋" onPress={() => setQty((q) => Math.min(max, q + 1))} disabled={qty >= max} accessibilityHint="1つ増やします" />
        <Text style={[s.sub, { marginLeft: "auto" }]}>{`上限 ${max}`}</Text>
      </View>
      <Text style={s.body}>{`合計 ${yen(total)}（税込・送料込み）`}</Text>
      {err ? <Banner tone="warn">{err}</Banner> : null}
      <PrimaryCta label="お支払いへ進む" sub="ブラウザで開きます" busy={busy} disabled={!agreed} onPress={() => void go()} />
      {item.kind === "goods" ? (
        <>
          <Button label="カートに入れる" kind="secondary" disabled={busy} onPress={() => void toCart()} accessibilityHint="ほかのグッズと送料1回でまとめて購入できます" />
          {added ? (
            <View style={{ gap: theme.space(0.5) }} accessibilityLiveRegion="polite">
              <Banner tone="info">{added}</Banner>
              <Button label="カートを見る" kind="secondary" onPress={() => router.push("/shop/cart")} />
            </View>
          ) : null}
        </>
      ) : null}
      <Sub>お支払い画面で、お届け先の住所・お名前・電話番号を入力します。お支払いを確認できたら、この画面に戻ると結果が表示されます。お支払い画面は30分で終了します。</Sub>
    </View>
  );
}

/** Digital-prize lotteries in the app: store consumables only (never a link to pay elsewhere). */
function StoreBuy({ item, userId, agreed, onChanged }: { item: ShopItemView; userId: string; agreed: boolean; onChanged: () => void }) {
  const [prices, setPrices] = useState<Record<string, string | null>>({});
  const [busy, setBusy] = useState<string | null>(null);
  const [note, setNote] = useState<{ tone: "info" | "warn"; text: string } | null>(null);
  // One key per store product until it succeeds: a retry after a cancel reuses the same hold.
  const keys = useRef(new Map<string, string>());
  const platform = Platform.OS === "ios" || Platform.OS === "android" ? Platform.OS : "ios";

  useEffect(() => {
    let alive = true;
    void (async () => {
      const out: Record<string, string | null> = {};
      for (const k of item.storeSkus) out[k.sku] = await storePriceFor(userId, k.sku).catch(() => null);
      if (alive) setPrices(out);
    })();
    return () => { alive = false; };
  }, [item.storeSkus, userId]);

  if (!storeAvailable) return <Banner tone="info">この環境ではストアでのお支払いを利用できません。</Banner>;
  if (!item.storeSkus.length) return <Banner tone="info">このくじは現在アプリでは購入できません。</Banner>;

  const buy = async (sku: string) => {
    setBusy(sku);
    setNote(null);
    try {
      const key = keys.current.get(sku) ?? attemptKey();
      keys.current.set(sku, key);
      const hold = await api.shopReserve(item.id, platform, sku, key);
      const r = await purchaseConsumable(userId, sku, hold.orderId);
      if (r.outcome === "purchased" || r.outcome === "pending") {
        keys.current.delete(sku);
        onChanged();
        router.push(`/shop/order/${hold.orderId}`);
      } else if (r.outcome === "cancelled") {
        setNote({ tone: "info", text: "購入をキャンセルしました。確保していた回数は45分以内に自動で戻ります。" });
      } else {
        setNote({ tone: "warn", text: r.message ?? "ストアで購入できませんでした。" });
      }
    } catch (e) {
      // The hold for this key has lapsed: the next tap starts a new one.
      if (e instanceof ApiError && e.reason === "checkout_closed") keys.current.delete(sku);
      setNote({ tone: "warn", text: shopError(e) });
    } finally {
      setBusy(null);
    }
  };

  return (
    <View style={{ gap: theme.space(1.5) }}>
      {item.storeSkus.map((k) => {
        const price = prices[k.sku];
        const enough = item.stockLeft >= k.draws;
        return (
          <PrimaryCta
            key={k.sku}
            label={`${k.draws}回引く`}
            sub={price === undefined ? "価格を確認中…" : price ?? "ストアで価格を確認できません"}
            busy={busy === k.sku}
            disabled={!agreed || busy != null || !price || !enough}
            onPress={() => void buy(k.sku)}
          />
        );
      })}
      {note ? <Banner tone={note.tone}>{note.text}</Banner> : null}
      <Sub>App Store / Google Play のアプリ内課金で購入します。結果はお支払いの確認後に表示されます（通常は数秒）。</Sub>
    </View>
  );
}

/** Before the first lottery: the buyer's birth year and month, declared once (B37). */
function BirthMonthForm({ onDone }: { onDone: (s: ShopBuyerStatus) => void }) {
  const [year, setYear] = useState("");
  const [month, setMonth] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const value = `${year}-${month.padStart(2, "0")}`;
  const valid = BIRTH_MONTH.test(value);
  const save = async () => {
    setBusy(true);
    setErr(null);
    try {
      onDone(await api.declareBirthMonth(value));
    } catch (e) {
      setErr(e instanceof ApiError && e.status === 400 ? "生年月を確認してください。" : shopError(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <View style={{ gap: theme.space(1.5) }}>
      <Text style={s.h2} accessibilityRole="header">生年月の登録</Text>
      <Body>くじを引く前に、生まれた年と月を登録してください。</Body>
      <Sub>{`${shopMinorLimitNote()}登録した生年月は変更できません（誤りはお問い合わせ窓口へ）。くじの上限の確認のためだけに使います。`}</Sub>
      <View style={{ flexDirection: "row", alignItems: "center", gap: theme.space(1) }}>
        <TextInput value={year} onChangeText={(t) => setYear(t.replace(/\D/g, "").slice(0, 4))} placeholder="西暦4桁" placeholderTextColor={theme.sub}
          accessibilityLabel="生まれた年（西暦4桁）" keyboardType="number-pad" maxLength={4} style={[s.input, { width: 112 }]} />
        <Body>年</Body>
        <TextInput value={month} onChangeText={(t) => setMonth(t.replace(/\D/g, "").slice(0, 2))} placeholder="1〜12" placeholderTextColor={theme.sub}
          accessibilityLabel="生まれた月" keyboardType="number-pad" maxLength={2} style={[s.input, { width: 80 }]} />
        <Body>月</Body>
      </View>
      {err ? <Banner tone="warn">{err}</Banner> : null}
      <Button label="登録して続ける" busy={busy} disabled={!valid} onPress={() => void save()} />
    </View>
  );
}
