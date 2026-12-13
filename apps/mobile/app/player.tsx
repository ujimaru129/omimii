import { Ionicons } from "@expo/vector-icons";
import { artTint, chapterIndexAt, formatClock, SLEEP_TIMER_MINUTES, type SleepTimerChoice } from "@mimii/domain";
import Slider from "@react-native-community/slider";
import { LinearGradient } from "expo-linear-gradient";
import { router } from "expo-router";
import { useState } from "react";
import { ActivityIndicator, Pressable, ScrollView, Text, useWindowDimensions, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { ChapterList } from "../src/chapters";
import { Banner, formatRemaining, IconButton, Sheet, withAlpha } from "../src/components";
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

  const tint = artTint(p.current.title);
  const chapters = p.current.chapters ?? null;
  const chapterIdx = chapters ? chapterIndexAt(chapters, pos * 1000) : -1;
  const chapter = chapters?.[chapterIdx];

  return (
    <View style={[s.screen, { paddingTop: insets.top }]}>
      <LinearGradient
        pointerEvents="none"
        colors={[withAlpha(tint.glow, 1), withAlpha(tint.glow, 0.55), theme.bg]}
        locations={[0, 0.5, 0.95]}
        style={{ position: "absolute", left: 0, right: 0, top: 0, bottom: 0 }}
      />
      <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", paddingHorizontal: theme.space(1) }}>
        <IconButton icon="chevron-down" label="プレイヤーを閉じる" onPress={() => router.back()} iconSize={28} />
        <View style={{ alignItems: "center", flex: 1 }}>
          <Text style={{ color: "rgba(255,255,255,0.75)", fontSize: theme.font.tiny, fontWeight: "700", letterSpacing: 1 }}>
            {p.offline ? "ダウンロード済みを再生中" : "ストリーミング再生中"}
          </Text>
          <Text style={{ color: theme.text, fontSize: theme.font.small, fontWeight: "700" }} numberOfLines={1}>{p.current.castName}</Text>
        </View>
        <IconButton icon="stop" label="再生を終了" onPress={() => { p.stop(); router.back(); }} iconSize={22} />
      </View>

      <ScrollView contentContainerStyle={{ paddingHorizontal: theme.space(3), paddingTop: theme.space(2), paddingBottom: theme.space(4) + insets.bottom, gap: theme.space(3), alignItems: "stretch" }}>
        <View style={{ alignItems: "center" }}>
          <Artwork uri={p.current.artworkUrl} size={art} label={`${p.current.title}のジャケット`} seed={p.current.title} style={s.shadow} />
        </View>
        <View style={{ flexDirection: "row", alignItems: "center", gap: theme.space(1) }}>
          <View style={{ flex: 1, gap: 2 }}>
            <Text style={[s.h1, { fontSize: 23 }]} accessibilityRole="header" numberOfLines={2}>{p.current.title}</Text>
            <Text style={[s.body, { color: "rgba(255,255,255,0.72)" }]} numberOfLines={1}>{p.current.castName}</Text>
            {chapter ? <Text style={[s.sub, { color: theme.accent, fontWeight: "700" }]} numberOfLines={1} accessibilityLabel={`現在のチャプター：${chapter.label}`}>{chapter.label}</Text> : null}
          </View>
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
            minimumTrackTintColor={theme.text}
            maximumTrackTintColor="rgba(255,255,255,0.28)"
            thumbTintColor={theme.text}
            accessibilityLabel="再生位置"
            accessibilityValue={{ min: 0, max: Math.round(dur), now: Math.round(pos), text: `${formatClock(pos)}、全体${formatClock(dur)}` }}
            // react-native-web reads the aria-* props, not accessibilityValue.
            aria-valuemin={0}
            aria-valuemax={Math.round(dur)}
            aria-valuenow={Math.round(pos)}
            aria-valuetext={`${formatClock(pos)}、全体${formatClock(dur)}`}
            accessibilityActions={[{ name: "increment" }, { name: "decrement" }]}
            onAccessibilityAction={(e) => p.skip(e.nativeEvent.actionName === "increment" ? 15 : -15)}
          />
          <View style={{ flexDirection: "row", justifyContent: "space-between" }}>
            <Text style={timeText}>{formatClock(pos)}</Text>
            <Text style={timeText}>{`-${formatClock(dur - pos)}`}</Text>
          </View>
        </View>

        <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between" }}>
          <IconButton icon="play-skip-back" label="前の曲／最初から" onPress={p.prev} iconSize={30} />
          <IconButton icon="mci:rewind-15" label="15秒戻る" onPress={() => p.skip(-15)} size={56} iconSize={32} />
          {p.loading ? (
            <View style={{ width: 72, height: 72, borderRadius: 36, backgroundColor: theme.text, alignItems: "center", justifyContent: "center" }} accessibilityLabel="読み込み中">
              <ActivityIndicator color={theme.onAccent} />
            </View>
          ) : (
            <IconButton
              icon={p.error ? "refresh" : p.playing ? "pause" : "play"}
              label={p.error ? "再試行" : p.playing ? "一時停止" : "再生"}
              onPress={p.toggle}
              light
              size={72}
              iconSize={34}
            />
          )}
          <IconButton icon="mci:fast-forward-15" label="15秒進む" onPress={() => p.skip(15)} size={56} iconSize={32} />
          <IconButton icon="play-skip-forward" label="次の曲" onPress={p.next} disabled={p.index + 1 >= p.queue.length && p.repeat !== "all"} iconSize={30} />
        </View>

        <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between" }}>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={`${REPEAT_LABEL[p.repeat]}。タップで切り替え`}
            onPress={() => p.setRepeat(REPEAT_NEXT[p.repeat])}
            style={{ flexDirection: "row", alignItems: "center", gap: 6, minHeight: theme.minTap }}
          >
            <Ionicons name="repeat" size={22} color={p.repeat !== "off" ? theme.accent : theme.text} accessibilityElementsHidden importantForAccessibility="no" />
            <Text style={[s.sub, { color: p.repeat !== "off" ? theme.accent : "rgba(255,255,255,0.8)", fontWeight: "700" }]}>
              {p.repeat === "one" ? "1曲リピート" : p.repeat === "all" ? "全曲リピート" : "リピートなし"}
            </Text>
          </Pressable>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={`${timerLabel}。タイマーを設定`}
            onPress={() => setTimerOpen(true)}
            style={{ flexDirection: "row", alignItems: "center", gap: 6, minHeight: theme.minTap }}
          >
            <Ionicons name="timer-outline" size={20} color={p.sleep ? theme.accent : theme.text} accessibilityElementsHidden importantForAccessibility="no" />
            <Text style={[s.sub, { color: p.sleep ? theme.accent : "rgba(255,255,255,0.8)", fontWeight: "700" }]} numberOfLines={1}>{timerLabel}</Text>
          </Pressable>
        </View>

        {chapters ? (
          <View style={{ backgroundColor: "rgba(0,0,0,0.32)", borderRadius: theme.radiusLg, padding: theme.space(2), gap: 2 }}>
            <Text style={[s.body, { fontWeight: "700", marginBottom: 4 }]} accessibilityRole="header">チャプター</Text>
            <ChapterList chapters={chapters} durationMs={p.current.durationMs} current={chapterIdx} onJump={(ms) => p.seekTo(ms / 1000)} />
          </View>
        ) : null}

        {p.queue.length > 1 ? (
          <View style={{ backgroundColor: "rgba(0,0,0,0.32)", borderRadius: theme.radiusLg, padding: theme.space(2), gap: 2 }}>
            <Text style={[s.body, { fontWeight: "700", marginBottom: 4 }]} accessibilityRole="header">次に再生</Text>
            {p.queue.map((q, i) => (
              <Pressable
                key={q.trackId}
                accessibilityRole="button"
                accessibilityLabel={`${i + 1}、${q.title}${i === p.index ? "、再生中" : ""}`}
                accessibilityState={{ selected: i === p.index }}
                onPress={() => p.playQueue(p.queue, i)}
                style={{ flexDirection: "row", gap: theme.space(1.5), alignItems: "center", minHeight: theme.minTap }}
              >
                {i === p.index ? (
                  <Ionicons name="volume-medium" size={16} color={theme.accent} style={{ width: 20 }} accessibilityElementsHidden importantForAccessibility="no" />
                ) : (
                  <Text style={[s.sub, { width: 20 }]}>{String(i + 1)}</Text>
                )}
                <Text style={[s.body, { flex: 1, fontWeight: "600", color: i === p.index ? theme.accent : theme.text }]} numberOfLines={1}>{q.title}</Text>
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

const timeText = { color: "rgba(255,255,255,0.7)", fontSize: theme.font.tiny, fontVariant: ["tabular-nums" as const] };
