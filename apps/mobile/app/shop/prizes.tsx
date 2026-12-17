import type { ShopPrizeListResponse } from "@mimii/domain";
import { Stack, useFocusEffect } from "expo-router";
import { useCallback, useEffect, useState } from "react";
import { ScrollView, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { api } from "../../src/api";
import { errorMessage } from "../../src/hooks";
import { FONT_JP, theme } from "../../src/theme";
import { s, StateView, Sub } from "../../src/ui";
import { BonusCard } from "../bonuses/[id]";

const RENEW_BEFORE_MS = 30_000;

/**
 * Digital prizes won in lotteries (ADR-0031): wallpapers to save, voice / video to play in the app.
 * Media comes with short-lived tickets (renewed while open). Refunded draws disappear from the list.
 * Prizes are not kept offline (no offline license for them yet).
 */
export default function ShopPrizesScreen() {
  const insets = useSafeAreaInsets();
  const [data, setData] = useState<ShopPrizeListResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const load = useCallback(async () => {
    try {
      setData(await api.shopPrizes());
      setError(null);
    } catch (e) {
      setError(errorMessage(e));
    }
  }, []);
  useFocusEffect(useCallback(() => { void load(); }, [load]));
  useEffect(() => {
    if (!data) return;
    const t = setTimeout(() => void load(), Math.max(5_000, Date.parse(data.expiresAt) - Date.now() - RENEW_BEFORE_MS));
    return () => clearTimeout(t);
  }, [data, load]);

  return (
    <ScrollView style={s.screen} contentContainerStyle={{ padding: theme.space(2), gap: theme.space(3), paddingBottom: insets.bottom + theme.space(6) }}>
      <Stack.Screen options={{ title: "くじの特典" }} />
      {!data ? <StateView loading={!error} error={error} onRetry={() => void load()} />
        : data.prizes.length === 0 ? <StateView empty="くじで当たったデジタル特典はまだありません。" />
        : data.prizes.map((p) => (
          <View key={`${p.item.id}:${p.bonus.id}`} style={{ gap: theme.space(1) }}>
            <Sub>{`${p.item.title}・${p.rankLabel}${p.count > 1 ? `（${p.count}枚）` : ""}`}</Sub>
            <BonusCard b={p.bonus} product={{ productId: p.item.id, title: p.item.title }} keep={false} />
          </View>
        ))}
      <Text style={[s.sub, { fontFamily: FONT_JP, fontSize: 11 }]}>
        当たった特典はご本人の端末で楽しむためのものです。再配布・転載・AI 学習への利用は禁止されています。ボイスと動画はアプリ内での再生のみです。
      </Text>
    </ScrollView>
  );
}
