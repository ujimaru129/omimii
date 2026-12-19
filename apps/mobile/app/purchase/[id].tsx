import { Ionicons } from "@expo/vector-icons";
import { formatDuration, isPhotobookKind, KIND_LABEL, type ProductDetail } from "@mimii/domain";
import { router, useLocalSearchParams } from "expo-router";
import { useEffect, useState } from "react";
import { ActivityIndicator, Platform, ScrollView, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { api } from "../../src/api";
import { useAuth } from "../../src/auth";
import { confirmWithServer, previewPurchase, purchase, storeAvailable, storePriceFor, supportId, type PurchaseOutcome } from "../../src/billing";
import { Banner } from "../../src/components";
import { errorMessage } from "../../src/hooks";
import { usePlayer } from "../../src/player";
import { previewMode } from "../../src/preview/mode";
import { FONT_JP, theme } from "../../src/theme";
import { Artwork, Body, Button, Card, Chip, H2, ja, LoginPrompt, PrimaryCta, s, StateView, Sub } from "../../src/ui";
import { track } from "../../src/analytics";

/**
 * B01 購入確認 → B02 同期中. The store result is provisional: ownership is only shown after the
 * server verified the purchase. pending/cancel/failure never grant anything, and a slow
 * confirmation never asks the user to pay again.
 */
type Phase =
  | { kind: "ready"; note?: string }
  | { kind: "purchasing" }
  | { kind: "confirming"; attempt: number }
  | { kind: "done" }
  | { kind: "payment_pending" }
  | { kind: "unconfirmed"; supportId: string }
  | { kind: "failed"; message: string };

/** This platform's store product only: an Apple id never goes to Google Play (and the other way round). */
function storeSku(ids: { apple: string | null; google: string | null }): string | null {
  if (Platform.OS === "ios") return ids.apple;
  if (Platform.OS === "android") return ids.google;
  return ids.apple ?? ids.google; // browser preview (no store)
}

export default function PurchaseScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const { userId, signedIn } = useAuth();
  const player = usePlayer();
  const insets = useSafeAreaInsets();
  const [product, setProduct] = useState<ProductDetail | null>(null);
  const [price, setPrice] = useState<string | null | undefined>(undefined);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [phase, setPhase] = useState<Phase>({ kind: "ready" });
  const [, force] = useState(0);

  useEffect(() => {
    let alive = true;
    (async () => {
      try {
        const p = await api.product(String(id));
        if (!alive) return;
        setProduct(p);
        const sku = storeSku(p.skuIds);
        setPrice(await storePriceFor(userId, sku).catch(() => null));
      } catch (e) {
        if (alive) setLoadError(errorMessage(e));
      }
    })();
    return () => {
      alive = false;
    };
  }, [id, userId]);

  // Signed out: the shared login prompt (A66).
  if (!signedIn) {
    return (
      <View style={[s.screen, { paddingHorizontal: theme.space(2) }]}>
        <LoginPrompt message="購入するには、ログインしてください。" onLogin={() => router.push("/login")} />
      </View>
    );
  }
  if (!product) return <StateView loading={!loadError} error={loadError} />;

  const owned = new Set(product.ownedTrackIds);
  const ownedCount = product.tracks.filter((t) => owned.has(t.id)).length;
  const sku = storeSku(product.skuIds);

  async function buy() {
    if (!userId || !sku || !product) return;
    setPhase({ kind: "purchasing" });
    track({ name: "checkout_start", productId: product.id });
    let r: { outcome: PurchaseOutcome; message?: string };
    try {
      r = await purchase(userId, sku, product.id);
    } catch (e) {
      setPhase({ kind: "failed", message: errorMessage(e) });
      return;
    }
    if (r.outcome === "cancelled") return setPhase({ kind: "ready", note: "購入をキャンセルしました。お支払いは発生していません。" });
    if (r.outcome === "pending") return setPhase({ kind: "payment_pending" });
    if (r.outcome === "failed") return setPhase({ kind: "failed", message: r.message ?? "ストアで購入を完了できませんでした。" });
    setPhase({ kind: "confirming", attempt: 1 });
    const c = await confirmWithServer((n) => setPhase({ kind: "confirming", attempt: n }), product?.tracks.map((t) => t.id));
    setPhase(c === "verified" ? { kind: "done" } : { kind: "unconfirmed", supportId: supportId(userId) });
  }

  async function retryConfirm() {
    setPhase({ kind: "confirming", attempt: 1 });
    const c = await confirmWithServer((n) => setPhase({ kind: "confirming", attempt: n }), product?.tracks.map((t) => t.id));
    setPhase(c === "verified" ? { kind: "done" } : { kind: "unconfirmed", supportId: supportId(userId) });
  }

  function listenNow() {
    if (!product) return;
    player.playQueue(product.tracks.map((t) => ({ trackId: t.id, title: t.title, castName: product.cast.name, artworkUrl: product.artworkUrl, durationMs: t.durationMs, chapters: t.chapters })), 0);
    router.dismissAll();
    router.push("/player");
  }

  const busy = phase.kind === "purchasing" || phase.kind === "confirming";

  return (
    <ScrollView style={s.screen} contentContainerStyle={[s.pad, { paddingBottom: theme.space(4) + insets.bottom }]}>
      <View style={{ flexDirection: "row", gap: theme.space(2), alignItems: "center" }}>
        <Artwork uri={product.artworkUrl} size={88} label="" seed={product.title} style={s.shadow} />
        <View style={{ flex: 1, gap: 4 }}>
          <Text style={s.body} numberOfLines={2}>{ja(product.title)}</Text>
          <Sub>{product.cast.name}</Sub>
          <Sub>{product.kind === "photobook"
            ? `${KIND_LABEL[product.kind]}・写真${product.photobook?.photoCount ?? 0}枚`
            : `${KIND_LABEL[product.kind]}・${product.photobook ? `写真${product.photobook.photoCount}枚・` : ""}${product.tracks.length}本・合計${formatDuration(product.durationMs)}`}</Sub>
        </View>
      </View>

      {phase.kind === "done" ? (
        <Card style={{ alignItems: "center", gap: theme.space(2), paddingVertical: theme.space(3) }}>
          <Ionicons name="checkmark-circle" size={56} color={theme.accent} accessibilityElementsHidden importantForAccessibility="no" />
          <H2>購入が完了しました</H2>
          <Body style={{ textAlign: "center", color: theme.sub }}>{product.kind === "photobook"
            ? "ライブラリの「写真集」に追加しました。同じアカウントでログインすれば、別の端末でも閲覧できます。"
            : "ライブラリに追加しました。同じアカウントでログインすれば、別の端末でも再生できます。"}</Body>
          {product.kind === "photobook" ? null : <Button label="今すぐ聴く" onPress={listenNow} style={{ alignSelf: "stretch" }} />}
          {isPhotobookKind(product.kind) ? <Button label="写真集を見る" kind={product.kind === "photobook" ? "primary" : "secondary"} onPress={() => { router.dismissAll(); router.push({ pathname: "/photobooks/[id]", params: { id: product.id } }); }} style={{ alignSelf: "stretch" }} /> : null}
          <Button label="閉じる" kind="secondary" onPress={() => router.back()} style={{ alignSelf: "stretch" }} />
        </Card>
      ) : phase.kind === "confirming" ? (
        <Card style={{ alignItems: "center", gap: theme.space(2), paddingVertical: theme.space(4) }} >
          <ActivityIndicator color={theme.accent} size="large" />
          <H2>お支払いを確認しています</H2>
          <Body style={{ textAlign: "center", color: theme.sub }}>ストアからの通知を待っています。アプリを閉じても購入は失われません。</Body>
          <Sub>{`確認 ${phase.attempt}回目`}</Sub>
        </Card>
      ) : phase.kind === "payment_pending" ? (
        <Card style={{ gap: theme.space(1.5) }}>
          <H2>お支払いの完了を待っています</H2>
          <Body style={{ color: theme.sub }}>保護者の承認やコンビニ払いなど、ストアでの手続きが終わると自動でライブラリに追加されます。まだ料金は確定していません。</Body>
          <Button label="閉じる" kind="secondary" onPress={() => router.back()} />
        </Card>
      ) : phase.kind === "unconfirmed" ? (
        <Card style={{ gap: theme.space(1.5) }}>
          <H2>確認に時間がかかっています</H2>
          <Body style={{ color: theme.sub }}>
            ストアでの購入は受け付けられています。反映までしばらくかかることがあります。もう一度購入する必要はありません。
          </Body>
          <Button label="もう一度確認する" onPress={() => void retryConfirm()} />
          <Button label="閉じる（あとで自動反映）" kind="secondary" onPress={() => router.back()} />
          <Sub>{`反映されない場合は、マイページの「購入の復元」をお試しいただくか、このサポートIDを添えてお問い合わせください：${phase.supportId}`}</Sub>
        </Card>
      ) : (
        <>
          <Card style={{ gap: theme.space(1.5) }}>
            <View style={{ flexDirection: "row", alignItems: "baseline", justifyContent: "space-between" }}>
              <Body>お支払い金額</Body>
              {price === undefined ? (
                <ActivityIndicator color={theme.accent} />
              ) : price ? (
                <Text style={{ color: theme.text, fontFamily: FONT_JP, fontSize: 28 }} accessibilityLabel={`価格 ${price} 税込`}>{price}</Text>
              ) : (
                <Sub>取得できません</Sub>
              )}
            </View>
            <Sub>税込。お支払いは App Store / Google Play で行われます。</Sub>
          </Card>

          {/* Something to be aware of, not an error: yellow, not red (A65). */}
          {ownedCount > 0 ? (
            <Banner tone="caution">{isPhotobookKind(product.kind)
              ? `音声のうち${ownedCount}本は単品で購入済みです。写真集は含まれていないため購入できますが、差額の精算はなく、購入済みの音声分も含めた価格でのお支払いになります。`
              : `このセットのうち${ownedCount}本は購入済みです。差額の精算はなく、購入済みの作品分も含めたセット価格でのお支払いになります。`}</Banner>
          ) : null}
          {phase.kind === "ready" && phase.note ? <Banner>{phase.note}</Banner> : null}
          {phase.kind === "failed" ? <Banner tone="warn">{`${phase.message} 料金は発生していません。時間をおいて再試行してください。`}</Banner> : null}
          {!storeAvailable ? <Banner tone="caution">この端末ではストアでのお支払いを利用できません。</Banner> : null}

          {previewMode ? (
            <View style={{ gap: 6 }}>
              <Sub>プレビュー：ストアの結果を選ぶ</Sub>
              <View style={{ flexDirection: "row", flexWrap: "wrap", gap: theme.space(1) }}>
                {([["purchased", "成功"], ["slow", "反映遅延"], ["pending", "保留"], ["cancelled", "キャンセル"], ["failed", "失敗"]] as const).map(([o, label]) => (
                  <Chip key={o} label={label} selected={previewPurchase.outcome === o} onPress={() => { previewPurchase.outcome = o; force((n) => n + 1); }} />
                ))}
              </View>
            </View>
          ) : null}

          {/* Same primary as 「購入へ進む」 on the product page, so the flow reads as one (A64). */}
          <PrimaryCta
            label={phase.kind === "purchasing" ? "ストアで手続き中…" : price ? `${price}で購入する` : "購入する"}
            onPress={() => void buy()}
            busy={busy}
            disabled={!price || !storeAvailable || !product.purchasable}
          />
          <View style={{ gap: 6 }}>
            <Sub>・購入した作品は期限なく再生できます（出演者との契約により配信が停止される場合を除く）。</Sub>
            <Sub>・購入後のキャンセル・返金は各ストアの規定に従います。</Sub>
            <Sub>・セットの収録内容は発売時に確定しており、後から変わりません。</Sub>
          </View>
        </>
      )}
    </ScrollView>
  );
}
