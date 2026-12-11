import { formatClock, SLEEP_TIMER_MINUTES, type SleepTimerChoice } from "@mimii/domain";
import Slider from "@react-native-community/slider";
import { router } from "expo-router";
import { useState } from "react";
import { Pressable, ScrollView, Text, useWindowDimensions, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { Banner, formatRemaining, IconButton, Sheet } from "../src/components";
import { type RepeatMode, usePlayer } from "../src/player";
import { theme } from "../src/theme";
import { Artwork, Button, s, Sub } from "../src/ui";

/**
 * L02 プレイヤー: artwork, title, timeline, ±15 s, previous/next, repeat, sleep timer, queue.
 * "画質ではなく音質": no quality switch in Phase1 (single 256 kbps AAC rendition).
 */
const REPEAT_NEXT: Record<RepeatMode, RepeatMode> = { off: "all", all: "one", one: "off" };
const REPEAT_LABEL: Record<RepeatMode, string> = { off: "リピートなし", all: "全曲リピート", one: "1曲リピート" };

export default function PlayerScreen() {
  const p = usePlayer();
  const insets = useSafeAreaInsets();
  const { width } = useWindowDimensions();
  const [timerOpen, setTimerOpen] = useState(false);
  const [scrub, setScrub] = useState<number | null>(null);
  const art = Math.min(width - theme.space(6), 340);

  if (!p.current) {
    return (
      <View style={[s.screen, { paddingTop: insets.top, alignItems: "center", justifyContent: "center", gap: theme.space(2) }]}>
        <Sub>再生中の作品はありません。</Sub>
        <Button label="閉じる" kind="secondary" onPress={() => router.back()} />
      </View>
    );
  }
  const pos = scrub ?? p.positionSec;
  const dur = Math.max(1, p.durationSec);
  const timerLabel = p.sleep
    ? p.sleep.choice.kind === "endOfTrack"
      ? "この曲の終わりで停止"
      : p.sleep.remainingMs !== null
        ? `${formatRemaining(p.sleep.remainingMs)}で停止`
        : "タイマー作動中"
    : "スリープタイマー";

  return (
    <View style={[s.screen, { paddingTop: insets.top }]}>
      <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", paddingHorizontal: theme.space(1) }}>
        <IconButton glyph="⌄" label="プレイヤーを閉じる" onPress={() => router.back()} />
        <Text style={s.sub}>{p.offline ? "ダウンロード済みを再生中" : "ストリーミング再生中"}</Text>
        <IconButton glyph="■" label="再生を終了" onPress={() => { p.stop(); router.back(); }} />
      </View>

      <ScrollView contentContainerStyle={{ padding: theme.space(3), paddingBottom: theme.space(4) + insets.bottom, gap: theme.space(3), alignItems: "stretch" }}>
        <View style={{ alignItems: "center" }}>
          <Artwork uri={p.current.artworkUrl} size={art} label={`${p.current.title}のジャケット`} seed={p.current.title} />
        </View>
        <View style={{ gap: 4 }}>
          <Text style={s.h2} accessibilityRole="header" numberOfLines={2}>{p.current.title}</Text>
          <Text style={[s.body, { color: theme.sub }]}>{p.current.castName}</Text>
        </View>

        {p.error ? <Banner tone="warn">{p.error}</Banner> : null}

        <View>
          <Slider
            minimumValue={0}
            maximumValue={dur}
            value={pos}
            step={1}
            onValueChange={(v) => setScrub(v)}
            onSlidingComplete={(v) => {
              p.seekTo(v);
              setScrub(null);
            }}
            minimumTrackTintColor={theme.accent}
            maximumTrackTintColor={theme.border}
            thumbTintColor={theme.accent}
            accessibilityLabel="再生位置"
            accessibilityValue={{ text: `${formatClock(pos)}、全体${formatClock(dur)}` }}
            accessibilityActions={[{ name: "increment" }, { name: "decrement" }]}
            onAccessibilityAction={(e) => p.skip(e.nativeEvent.actionName === "increment" ? 15 : -15)}
          />
          <View style={{ flexDirection: "row", justifyContent: "space-between" }}>
            <Sub>{formatClock(pos)}</Sub>
            <Sub>{`-${formatClock(dur - pos)}`}</Sub>
          </View>
        </View>

        <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between" }}>
          <IconButton glyph="⏮" label="前の曲／最初から" onPress={p.prev} />
          <IconButton glyph="↺" label="15秒戻る" onPress={() => p.skip(-15)} size={56} />
          <IconButton
            glyph={p.loading ? "…" : p.playing ? "❚❚" : "▶"}
            label={p.error ? "再試行" : p.playing ? "一時停止" : "再生"}
            onPress={p.toggle}
            primary
            size={76}
          />
          <IconButton glyph="↻" label="15秒進む" onPress={() => p.skip(15)} size={56} />
          <IconButton glyph="⏭" label="次の曲" onPress={p.next} disabled={p.index + 1 >= p.queue.length && p.repeat !== "all"} />
        </View>

        <View style={{ flexDirection: "row", gap: theme.space(1) }}>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={`${REPEAT_LABEL[p.repeat]}。タップで切り替え`}
            onPress={() => p.setRepeat(REPEAT_NEXT[p.repeat])}
            style={[chip, p.repeat !== "off" && chipOn]}
          >
            <Text style={[s.sub, { color: p.repeat !== "off" ? theme.onAccent : theme.text, fontWeight: "600" }]}>{`⟲ ${REPEAT_LABEL[p.repeat]}`}</Text>
          </Pressable>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={`${timerLabel}。タイマーを設定`}
            onPress={() => setTimerOpen(true)}
            style={[chip, p.sleep && chipOn, { flex: 1 }]}
          >
            <Text style={[s.sub, { color: p.sleep ? theme.onAccent : theme.text, fontWeight: "600" }]} numberOfLines={1}>{`☾ ${timerLabel}`}</Text>
          </Pressable>
        </View>

        {p.queue.length > 1 ? (
          <View style={{ gap: theme.space(1) }}>
            <Text style={[s.body, { fontWeight: "700" }]} accessibilityRole="header">曲順</Text>
            {p.queue.map((q, i) => (
              <Pressable
                key={q.trackId}
                accessibilityRole="button"
                accessibilityLabel={`${i + 1}、${q.title}${i === p.index ? "、再生中" : ""}`}
                accessibilityState={{ selected: i === p.index }}
                onPress={() => p.playQueue(p.queue, i)}
                style={{ flexDirection: "row", gap: theme.space(1.5), alignItems: "center", minHeight: theme.minTap }}
              >
                <Text style={[s.sub, { width: 20, color: i === p.index ? theme.accent : theme.sub }]}>{i === p.index ? "♪" : String(i + 1)}</Text>
                <Text style={[s.body, { flex: 1, color: i === p.index ? theme.accent : theme.text }]} numberOfLines={1}>{q.title}</Text>
                <Sub>{formatClock(q.durationMs / 1000)}</Sub>
              </Pressable>
            ))}
          </View>
        ) : null}
      </ScrollView>

      <Sheet visible={timerOpen} title="スリープタイマー" onClose={() => setTimerOpen(false)}>
        <Sub>設定した時間になると、最後の5秒でゆっくり音量を下げて停止します。</Sub>
        {[...SLEEP_TIMER_MINUTES.map((m): [string, SleepTimerChoice] => [`${m}分`, { kind: "minutes", minutes: m }]), ["この曲の終わりまで", { kind: "endOfTrack" }] as [string, SleepTimerChoice]].map(([label, choice]) => (
          <Button key={label} label={label} kind="secondary" onPress={() => { p.setSleep(choice); setTimerOpen(false); }} />
        ))}
        {p.sleep ? <Button label="タイマーを解除" kind="secondary" onPress={() => { p.setSleep(null); setTimerOpen(false); }} /> : null}
      </Sheet>
    </View>
  );
}

const chip = {
  minHeight: 44, paddingHorizontal: theme.space(2), borderRadius: 22, backgroundColor: theme.card,
  justifyContent: "center" as const, borderWidth: 1, borderColor: theme.border,
};
const chipOn = { backgroundColor: theme.accent, borderColor: theme.accent };
