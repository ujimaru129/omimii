import { SLEEP_TIMER_MINUTES } from "@mimii/domain";
import Constants from "expo-constants";
import { Redirect, Stack } from "expo-router";
import { useCallback, useState } from "react";
import { Pressable, ScrollView, StyleSheet, Text, TextInput, View } from "react-native";
import { setAccessToken } from "../src/api";
import { config } from "../src/config";
import { FONT_JP, theme } from "../src/theme";
import { useBillingPoc } from "../src/useBillingPoc";
import { usePocPlayer } from "../src/usePocPlayer";

/**
 * Phase0 PoC screen. Not a product screen; see docs/phase0/verification.md for the procedure.
 * Development builds only: a release build sends a deep link to it back to the home screen (it can
 * set an access token by hand and start test purchases).
 */
export default function PocRoute() {
  if (!__DEV__) return <Redirect href="/" />;
  return <PocScreen />;
}

function PocScreen() {
  const [lines, setLines] = useState<string[]>([]);
  const log = useCallback((line: string) => {
    const stamp = new Date().toISOString().slice(11, 19);
    setLines((l) => [`${stamp} ${line}`, ...l].slice(0, 80));
  }, []);
  const p = usePocPlayer(log);
  const b = useBillingPoc(log);
  const [token, setToken] = useState("");
  const [userId, setUserId] = useState("");
  const [trackId, setTrackId] = useState("");

  const fmt = (s: number) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, "0")}`;
  const brand = String(Constants.expoConfig?.extra?.brandName ?? "");

  return (
    <ScrollView style={s.root} contentContainerStyle={{ padding: 16, gap: 16 }}>
      <Stack.Screen options={{ title: `${brand} Phase0 PoC` }} />

      <Section title="セッション（開発用）">
        <TextInput style={s.input} placeholder="Supabase access token (dev)" placeholderTextColor={theme.sub} value={token} onChangeText={setToken} autoCapitalize="none" accessibilityLabel="アクセストークン" />
        <TextInput style={s.input} placeholder="user id (uuid)" placeholderTextColor={theme.sub} value={userId} onChangeText={setUserId} autoCapitalize="none" accessibilityLabel="ユーザーID" />
        <Btn label="トークンを設定" onPress={() => { setAccessToken(token || null); log("token set"); }} />
      </Section>

      <Section title="音声 PoC">
        <Text style={s.body} accessibilityLiveRegion="polite">
          {p.source ? p.source.title : "未選択"} — {p.status.playing ? "再生中" : "停止中"} {fmt(p.status.currentTime)} / {fmt(p.status.duration)}
          {p.status.isBuffering ? "（バッファ中）" : ""}
        </Text>
        <Row>
          {config.pocUrl10 ? <Btn label="10分（直URL）" onPress={() => p.load({ id: "10", title: "テストトーン 10分", directUrl: config.pocUrl10 })} /> : null}
          {config.pocUrl180 ? <Btn label="180分（直URL）" onPress={() => p.load({ id: "180", title: "テストトーン 180分", directUrl: config.pocUrl180 })} /> : null}
        </Row>
        <TextInput style={s.input} placeholder="track id（チケット経由）" placeholderTextColor={theme.sub} value={trackId} onChangeText={setTrackId} autoCapitalize="none" accessibilityLabel="トラックID" />
        <Row>
          <Btn label="チケットで再生" onPress={() => p.load({ id: trackId, title: "チケット再生", trackId }).catch((e: unknown) => log(`load failed: ${String(e)}`))} />
          <Btn label="チケット更新" onPress={() => p.renew("manual").catch((e: unknown) => log(String(e)))} />
        </Row>
        <Row>
          <Btn label="−15秒" onPress={() => p.skip(-15)} />
          <Btn label={p.status.playing ? "一時停止" : "再生"} onPress={() => (p.status.playing ? p.pause() : p.play())} />
          <Btn label="+15秒" onPress={() => p.skip(15)} />
          <Btn label="中間へ" onPress={() => p.seekFraction(0.5)} />
        </Row>
        <Text style={s.sub}>スリープタイマー{p.timer ? "（作動中）" : ""}</Text>
        <Row>
          {SLEEP_TIMER_MINUTES.map((m) => (
            <Btn key={m} label={`${m}分`} onPress={() => { p.armTimer({ kind: "minutes", minutes: m }); log(`timer ${m}m`); }} />
          ))}
          <Btn label="曲終了" onPress={() => p.armTimer({ kind: "endOfTrack" })} />
          <Btn label="解除" onPress={() => p.armTimer(null)} />
        </Row>
      </Section>

      <Section title="課金 PoC（sandbox）">
        <Text style={s.body}>状態: {b.phase} ・ サーバー確認済みトラック: {b.granted.length}</Text>
        <Btn label="RevenueCat 初期化＋ログイン" onPress={() => b.init(userId).catch((e: unknown) => log(`init failed: ${String(e)}`))} />
        {b.products.map((prod) => (
          <Btn key={prod.identifier} label={`${prod.title} ${prod.priceString}（税込・${prod.currencyCode}）`} onPress={() => b.buy(prod)} />
        ))}
        <Row>
          <Btn label="購入を復元" onPress={() => b.restore().catch((e: unknown) => log(String(e)))} />
          <Btn label="再同期" onPress={() => b.resync().catch((e: unknown) => log(String(e)))} />
        </Row>
      </Section>

      <Section title="ログ">
        {lines.map((l, i) => (
          <Text key={i} style={s.log}>{l}</Text>
        ))}
      </Section>
    </ScrollView>
  );
}

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <View style={s.card}>
      <Text style={s.h2} accessibilityRole="header">{title}</Text>
      {children}
    </View>
  );
}
function Row({ children }: { children: React.ReactNode }) {
  return <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>{children}</View>;
}
function Btn({ label, onPress }: { label: string; onPress: () => unknown }) {
  return (
    <Pressable onPress={() => void onPress()} accessibilityRole="button" accessibilityLabel={label} style={({ pressed }) => [s.btn, pressed && { opacity: 0.7 }]}>
      <Text style={s.btnText}>{label}</Text>
    </Pressable>
  );
}

const s = StyleSheet.create({
  root: { flex: 1, backgroundColor: theme.bg },
  card: { backgroundColor: theme.card, borderRadius: theme.radius, padding: 16, gap: 8 },
  h2: { color: theme.text, fontFamily: FONT_JP, fontSize: 20 },
  body: { color: theme.text, fontFamily: FONT_JP, fontSize: 16 },
  sub: { color: theme.sub, fontFamily: FONT_JP, fontSize: 13 },
  log: { color: theme.sub, fontFamily: FONT_JP, fontSize: 12, fontVariant: ["tabular-nums"] },
  input: { minHeight: theme.minTap, borderRadius: 8, borderWidth: 1, borderColor: theme.sub, color: theme.text, paddingHorizontal: 12, fontFamily: FONT_JP, fontSize: 16 },
  btn: { minHeight: theme.minTap, minWidth: theme.minTap, paddingHorizontal: 16, justifyContent: "center", borderRadius: 24, backgroundColor: theme.accent },
  btnText: { color: theme.bg, fontFamily: FONT_JP, fontSize: 16 },
});
