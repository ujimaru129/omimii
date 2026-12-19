import { Ionicons } from "@expo/vector-icons";
import { chapterIndexAt, formatClock, SLEEP_TIMER_MINUTES, type SleepTimerChoice } from "@mimii/domain";
import Slider from "@react-native-community/slider";
import { router } from "expo-router";
import { StatusBar } from "expo-status-bar";
import { useState } from "react";
import { ActivityIndicator, Pressable, ScrollView, Text, useWindowDimensions, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { ChapterList } from "../src/chapters";
import { Banner, formatRemaining, IconButton, Sheet } from "../src/components";
import { type RepeatMode, usePlayer } from "../src/player";
import { NightGlow } from "../src/motion";
import { FONT_JP, night, theme } from "../src/theme";
import { Artwork, Button, EnLabel, ja, s, Sub } from "../src/ui";

/**
 * L02 プレイヤー (D: always B ナイト, ADR-0030 — people listen in a dark room before sleep): night ground
 * with slow red / lime / cream light, photo jacket, lime timeline, paper play disc, dark glass panels for
 * repeat / sleep timer / chapters / queue. ±15 s, previous/next.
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
      <View style={[s.screen, { backgroundColor: night.bg, paddingTop: insets.top, alignItems: "center", justifyContent: "center", gap: theme.space(2) }]}>
        <StatusBar style="light" />
        <Text style={[s.sub, { color: night.sub }]}>再生中の作品はありません。</Text>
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
  // On the button: the moon and a short word or the time left, so it never gets cut at 360 wide (A30).
  // The full wording stays in the spoken label.
  const timerShort = p.sleep
    ? p.sleep.choice.kind === "endOfTrack"
      ? "曲の終わり"
      : p.sleep.remainingMs !== null
        ? formatRemaining(p.sleep.remainingMs)
        : "作動中"
    : "タイマー";

  const chapters = p.current.chapters ?? null;
  const chapterIdx = chapters ? chapterIndexAt(chapters, pos * 1000) : -1;
  const chapter = chapters?.[chapterIdx];

  return (
    <View style={[s.screen, { backgroundColor: night.bg, paddingTop: insets.top }]}>
      <StatusBar style="light" />
      <NightGlow />
      <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", paddingHorizontal: theme.space(1.5), paddingTop: theme.space(0.5) }}>
        <IconButton icon="chevron-down" label="プレイヤーを閉じる" onPress={() => router.back()} size={44} iconSize={24} color={night.text} style={ring} />
        <View style={{ alignItems: "center", flex: 1, gap: 2 }}>
          <EnLabel color={night.sub} size={10} spacing={3}>NOW PLAYING</EnLabel>
          <Text style={{ color: night.sub, fontFamily: FONT_JP, fontSize: theme.font.small }}>
            {p.offline ? "ダウンロード済みを再生中" : "ストリーミング再生中"}
          </Text>
        </View>
        <IconButton icon="stop" label="再生を終了" onPress={() => { p.stop(); router.back(); }} size={44} iconSize={20} color={night.text} style={ring} />
      </View>

      <ScrollView contentContainerStyle={{ paddingHorizontal: theme.space(3), paddingTop: theme.space(2), paddingBottom: theme.space(4) + insets.bottom, gap: theme.space(3), alignItems: "stretch" }}>
        <View style={{ alignItems: "center" }}>
          <Artwork uri={p.current.artworkUrl} size={art} label={`${p.current.title}のジャケット`} seed={p.current.title} caption={p.current.castName} meta={formatClock(p.durationSec)} style={{ shadowColor: "#000", shadowOpacity: 0.5, shadowRadius: 30, shadowOffset: { width: 0, height: 18 } }} />
        </View>
        <View style={{ flexDirection: "row", alignItems: "center", gap: theme.space(1) }}>
          <View style={{ flex: 1, gap: 3 }}>
            {p.queue.length > 1 ? <EnLabel color={night.lime} size={10.5} spacing={2.8}>{`TRACK ${String(p.index + 1).padStart(2, "0")} / ${String(p.queue.length).padStart(2, "0")}`}</EnLabel> : null}
            <Text style={[s.h1, { fontSize: 24, color: night.text }]} accessibilityRole="header" numberOfLines={2}>{ja(p.current.title)}</Text>
            <Text style={[s.body, { color: night.sub }]} numberOfLines={1}>{ja(p.current.castName)}</Text>
            {chapter ? <Text style={[s.sub, { color: night.lime }]} numberOfLines={1} accessibilityLabel={`現在のチャプター：${chapter.label}`}>{ja(chapter.label)}</Text> : null}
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
            minimumTrackTintColor={night.lime}
            maximumTrackTintColor={night.line}
            thumbTintColor={night.text}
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
          <IconButton icon="play-skip-back" label="前の曲／最初から" onPress={p.prev} iconSize={28} color={night.text} />
          <IconButton icon="mci:rewind-15" label="15秒戻る" onPress={() => p.skip(-15)} size={56} iconSize={32} color={night.text} />
          {p.loading ? (
            <View style={{ width: 76, height: 76, borderRadius: 38, backgroundColor: night.text, alignItems: "center", justifyContent: "center" }} accessibilityLabel="読み込み中">
              <ActivityIndicator color={night.bg} />
            </View>
          ) : (
            <IconButton
              icon={p.error ? "refresh" : p.playing ? "pause" : "play"}
              label={p.error ? "再試行" : p.playing ? "一時停止" : "再生"}
              onPress={p.toggle}
              light
              fill={night.text}
              color={night.bg}
              size={76}
              iconSize={34}
              style={{ shadowColor: night.text, shadowOpacity: 0.18, shadowRadius: 16 }}
            />
          )}
          <IconButton icon="mci:fast-forward-15" label="15秒進む" onPress={() => p.skip(15)} size={56} iconSize={32} color={night.text} />
          <IconButton icon="play-skip-forward" label="次の曲" onPress={p.next} disabled={p.index + 1 >= p.queue.length && p.repeat !== "all"} iconSize={28} color={night.text} />
        </View>

        <View style={{ flexDirection: "row", alignItems: "center", gap: theme.space(1) }}>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={`${REPEAT_LABEL[p.repeat]}。タップで切り替え`}
            onPress={() => p.setRepeat(REPEAT_NEXT[p.repeat])}
            style={pill}
          >
            <Ionicons name="repeat" size={18} color={p.repeat !== "off" ? night.lime : night.text} accessibilityElementsHidden importantForAccessibility="no" />
            <Text style={[s.sub, { color: p.repeat !== "off" ? night.lime : night.text }]} numberOfLines={1}>
              {p.repeat === "one" ? "1曲リピート" : p.repeat === "all" ? "全曲リピート" : "リピートなし"}
            </Text>
          </Pressable>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={`${timerLabel}。タイマーを設定`}
            onPress={() => setTimerOpen(true)}
            style={pill}
          >
            <Ionicons name="moon-outline" size={17} color={p.sleep ? night.lime : night.text} accessibilityElementsHidden importantForAccessibility="no" />
            <Text style={[s.sub, { color: p.sleep ? night.lime : night.text }]} numberOfLines={1}>{timerShort}</Text>
          </Pressable>
        </View>

        {chapters ? (
          <View style={panel}>
            <PanelHead title="チャプター" en="CHAPTERS" />
            <ChapterList chapters={chapters} durationMs={p.current.durationMs} current={chapterIdx} onJump={(ms) => p.seekTo(ms / 1000)} tone="night" />
          </View>
        ) : null}

        {p.queue.length > 1 ? (
          <View style={panel}>
            <PanelHead title="次に再生" en="UP NEXT" />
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
                  <Ionicons name="volume-medium" size={16} color={night.lime} style={{ width: 20 }} accessibilityElementsHidden importantForAccessibility="no" />
                ) : (
                  <Text style={[s.sub, { width: 20, color: night.sub }]}>{String(i + 1)}</Text>
                )}
                <Text style={[s.body, { flex: 1, color: i === p.index ? night.lime : night.text }]} numberOfLines={1}>{ja(q.title)}</Text>
                <Text style={[s.sub, { color: night.sub }]}>{formatClock(q.durationMs / 1000)}</Text>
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

/** Position / remaining time: 13pt and a lighter paper tone so it reads on night (A32). */
const timeText = { color: "rgba(248,246,239,0.82)", fontFamily: FONT_JP, fontSize: theme.font.small, lineHeight: 18, fontVariant: ["tabular-nums" as const] };

const ring = { borderWidth: 1, borderColor: "rgba(248,246,239,0.3)" };
const pill = { flex: 1, flexDirection: "row" as const, alignItems: "center" as const, justifyContent: "center" as const, gap: 8, minHeight: 46, paddingHorizontal: 12, borderRadius: 23, backgroundColor: night.glass, borderWidth: 1, borderColor: night.glassLine };
const panel = { backgroundColor: night.glass, borderWidth: 1, borderColor: night.glassLine, borderRadius: theme.radiusLg, padding: theme.space(2), gap: 2 };

function PanelHead({ title, en }: { title: string; en: string }) {
  return (
    <View style={{ flexDirection: "row", alignItems: "baseline", gap: 10, marginBottom: 6 }}>
      <Text style={[s.body, { color: night.text }]} accessibilityRole="header">{title}</Text>
      <EnLabel color={night.sub}>{en}</EnLabel>
    </View>
  );
}
