import { type BonusItem, PHOTOBOOK_PREPARING_POLL_MS, type ShopPrizeListResponse } from "@mimii/domain";
import { router, Stack, useFocusEffect } from "expo-router";
import { useCallback, useEffect, useState } from "react";
import { ScrollView, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { api } from "../../src/api";
import { useAuth } from "../../src/auth";
import { type SavedBonus, sourceOf, useBonusOffline } from "../../src/bonus-offline";
import { Banner } from "../../src/components";
import { errorMessage } from "../../src/hooks";
import { useConnectivity } from "../../src/prefs";
import { theme } from "../../src/theme";
import { Button, LoginPrompt, s, StateView, Sub } from "../../src/ui";
import { BonusCard } from "../bonuses/[id]";

const RENEW_BEFORE_MS = 30_000;

/**
 * Digital prizes won in lotteries (ADR-0031): wallpapers to save, voice / video to play in the app.
 * Media comes with short-lived tickets (renewed while open). Refunded draws disappear from the list.
 * Voice / video prizes can be kept on the device for offline play under the lottery's own license
 * (B43, same rules as purchase bonuses ADR-0027); a refunded or blocked prize leaves the device when
 * this list is read. Offline, the screen lists what was kept.
 */
export default function ShopPrizesScreen() {
  const insets = useSafeAreaInsets();
  const { signedIn, ready } = useAuth();
  const net = useConnectivity();
  const offline = useBonusOffline();
  const reconcilePrizes = offline.reconcilePrizes;
  const [data, setData] = useState<ShopPrizeListResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const saved = offline.entries.filter((e) => sourceOf(e) === "lottery" && e.status === "done");
  const load = useCallback(async () => {
    if (!signedIn) return;
    try {
      const d = await api.shopPrizes();
      setData(d);
      setError(null);
      // Refunded or blocked prizes leave the device as they leave this list.
      void reconcilePrizes(d);
    } catch (e) {
      setError(errorMessage(e));
    }
  }, [reconcilePrizes, signedIn]);
  useFocusEffect(useCallback(() => { void load(); }, [load]));
  // Wallpapers are the winner's own copies (purchase code, B39): ask again until they are made.
  useEffect(() => {
    if (data?.status !== "preparing") return;
    const t = setTimeout(() => void load(), PHOTOBOOK_PREPARING_POLL_MS);
    return () => clearTimeout(t);
  }, [data, load]);
  useEffect(() => {
    if (!data) return;
    const t = setTimeout(() => void load(), Math.max(5_000, Date.parse(data.expiresAt) - Date.now() - RENEW_BEFORE_MS));
    return () => clearTimeout(t);
  }, [data, load]);

  if (!ready) return <StateView loading />;
  // Signed out: the shared login prompt, not a red error with 再試行 (A59).
  if (!signedIn) {
    return (
      <View style={[s.screen, { paddingHorizontal: theme.space(2) }]}>
        <Stack.Screen options={{ title: "くじの特典" }} />
        <LoginPrompt message="ログインすると、くじで当たった特典を見られます。" onLogin={() => router.push("/login")} />
      </View>
    );
  }
  // Offline (or the list could not be read): what this device kept still plays.
  if (!data && saved.length && (!net.online || error)) return <SavedPrizes entries={saved} online={net.online} onRetry={() => void load()} />;
  return (
    <ScrollView style={s.screen} contentContainerStyle={{ padding: theme.space(2), gap: theme.space(3), paddingBottom: insets.bottom + theme.space(6) }}>
      <Stack.Screen options={{ title: "くじの特典" }} />
      {!net.online && data ? <Banner tone="caution">オフラインです。この端末に保存したボイス・動画は再生できます。</Banner> : null}
      <OfflineError />
      {data?.status === "preparing" ? <Banner tone="info">あなた専用の壁紙を用意しています。数秒で表示されます。</Banner> : null}
      {data?.status === "failed" ? <Banner tone="warn">壁紙の準備に失敗しました。時間をおいて開き直してください。</Banner> : null}
      {!data ? <StateView loading={!error} error={error} onRetry={() => void load()} />
        : data.prizes.length === 0 ? <StateView empty="くじで当たったデジタル特典はまだありません。" />
        : data.prizes.map((p) => (
          <View key={`${p.item.id}:${p.bonus.id}`} style={{ gap: theme.space(1) }}>
            <Sub>{`${p.item.title}・${p.rankLabel}${p.count > 1 ? `（${p.count}枚）` : ""}`}</Sub>
            <BonusCard b={p.bonus} product={{ productId: p.item.id, title: p.item.title, source: "lottery" }} />
          </View>
        ))}
      {/* Note at 13pt (A62). */}
      <Text style={s.sub}>
        当たった特典はご本人の端末で楽しむためのものです。再配布・転載・AI 学習への利用は禁止されています。ボイスと動画はアプリ内での再生のみです（この端末に保存すると、アプリの中でオフラインでも再生できます。7日ごとにオンラインで更新されます）。
      </Text>
    </ScrollView>
  );
}

function OfflineError() {
  const offline = useBonusOffline();
  if (!offline.lastError) return null;
  return <Banner tone="warn">{offline.lastError}</Banner>;
}

/** Offline: the voice / video prizes this device kept, from its own index, grouped by lottery. */
function SavedPrizes({ entries, online, onRetry }: { entries: SavedBonus[]; online: boolean; onRetry: () => void }) {
  const insets = useSafeAreaInsets();
  const sorted = [...entries].sort((a, b) => a.savedAt - b.savedAt);
  const item = (e: SavedBonus): BonusItem => ({
    id: e.bonusId, kind: e.kind, title: e.title, description: e.description, available: true,
    width: e.width, height: e.height, durationMs: e.durationMs, media: null, thumb: null, saveable: false, bytes: e.bytes,
  });
  return (
    <ScrollView style={s.screen} contentContainerStyle={{ padding: theme.space(2), gap: theme.space(3), paddingBottom: insets.bottom + theme.space(6) }}>
      <Stack.Screen options={{ title: "くじの特典" }} />
      <Banner tone="warn">{online ? "特典の一覧を読み込めませんでした。この端末に保存した景品だけを表示しています。" : "オフラインです。この端末に保存した景品だけを表示しています。"}</Banner>
      {online ? <Button label="再読み込み" kind="secondary" onPress={onRetry} /> : null}
      {sorted.map((e) => (
        <View key={e.bonusId} style={{ gap: theme.space(1) }}>
          <Sub>{e.productTitle}</Sub>
          <BonusCard b={item(e)} product={{ productId: e.productId, title: e.productTitle, source: "lottery" }} />
        </View>
      ))}
    </ScrollView>
  );
}
