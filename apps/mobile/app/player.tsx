import { Ionicons } from "@expo/vector-icons";
import { chapterIndexAt, formatClock, jacketTone, SLEEP_TIMER_MINUTES, type SleepTimerChoice } from "@mimii/domain";
import Slider from "@react-native-community/slider";
import { router } from "expo-router";
import { StatusBar } from "expo-status-bar";
import { useState } from "react";
import { ActivityIndicator, Pressable, ScrollView, Text, useWindowDimensions, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { ChapterList } from "../src/chapters";
import { Banner, formatRemaining, IconButton, Sheet } from "../src/components";
import { Glass, glassStyle, Glow, glowColorFor } from "../src/glass";
import { type RepeatMode, usePlayer } from "../src/player";
import { SceneArtwork, useSceneBook } from "../src/scene-photos";
import { FONT_JP_BOLD, FONT_JP_MEDIUM, FONT_NUM_MEDIUM, FONT_NUM_SEMIBOLD, theme } from "../src/theme";
import { Artwork, Button, ja, s, Sub } from "../src/ui";

/**
 * L02 プレイヤー (A+ 夜×すりガラス, ADR-0042 — people listen in a dark room before sleep): the artwork
 * as a big square in a radius-32 frame with the close / stop buttons on it, a strong-glass control panel
 * overlapping its bottom (title, accent progress, glass ±15 s, white play / pause pill, previous / next),
 * glass pills for repeat and the sleep timer, glass panels for chapters and the queue. The work's colour
 * glows behind it all.
 * 写真集＋ボイス with scenes (ADR-0045): the artwork shows the scene photo of the position and can be
 * swiped through (src/scene-photos.tsx). The lock screen keeps the cover (src/player.tsx).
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
  const art = Math.min(width - theme.space(3), 520);
  // 写真集＋ボイス (ADR-0045): the scene photo of the current position instead of the cover.
  const sceneBook = useSceneBook(p.current?.trackId ?? null);

  if (!p.current) {
    return (
      <View style={[s.screen, { paddingTop: insets.top, alignItems: "center", justifyContent: "center", gap: theme.space(2) }]}>
        <StatusBar style="light" />
        <Text style={s.sub}>再生中の作品はありません。</Text>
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
  const glow = glowColorFor(Boolean(p.current.artworkUrl), jacketTone(p.current.title).glow);

  return (
    <View style={[s.screen, { paddingTop: insets.top }]}>
      <StatusBar style="light" />
      <Glow color={glow} x={-width * 0.4} y={width * 0.6} width={width * 1.8} height={width * 1.6} opacity={0.3} />
      <ScrollView contentContainerStyle={{ paddingHorizontal: theme.space(1.5), paddingTop: theme.space(1), paddingBottom: theme.space(4) + insets.bottom, gap: 10 }}>
        <View style={{ width: art, height: art, borderRadius: theme.radiusArt.player, overflow: "hidden", alignSelf: "center" }}>
          {sceneBook ? (
            <SceneArtwork
              book={sceneBook}
              trackId={p.current.trackId}
              positionMs={pos * 1000}
              size={art}
              coverUri={p.current.artworkUrl}
              coverLabel={`${p.current.title}のジャケット`}
              seed={p.current.title}
              topInset={theme.space(2) + 44 + theme.space(1)}
              bottomInset={Math.round(art * 0.26)}
            />
          ) : (
            <Artwork uri={p.current.artworkUrl} size={art} label={`${p.current.title}のジャケット`} seed={p.current.title} style={{ borderRadius: theme.radiusArt.player }} />
          )}
          <View pointerEvents="box-none" style={{ position: "absolute", top: theme.space(2), left: theme.space(2), right: theme.space(2), flexDirection: "row", alignItems: "center", justifyContent: "space-between" }}>
            <IconButton icon="chevron-down" label="プレイヤーを閉じる" onPress={() => router.back()} size={44} iconSize={22} color="#FFFFFF" style={onArt} />
            <View style={{ paddingHorizontal: 10, height: 26, borderRadius: 13, backgroundColor: "rgba(0,0,0,0.45)", justifyContent: "center" }}>
              <Text style={{ color: "#FFFFFF", fontFamily: FONT_JP_MEDIUM, fontSize: 11 }} numberOfLines={1}>
                {p.offline ? "ダウンロード済みを再生中" : "ストリーミング再生中"}
              </Text>
            </View>
            <IconButton icon="stop" label="再生を終了" onPress={() => { p.stop(); router.back(); }} size={44} iconSize={18} color="#FFFFFF" style={onArt} />
          </View>
        </View>

        <Glass strong radius={theme.radiusArt.player} style={{ marginTop: -Math.round(art * 0.26), padding: theme.space(2.5), paddingTop: 22, gap: theme.space(2) }}>
          <View style={{ gap: 4 }}>
            {p.queue.length > 1 ? <Text style={{ color: theme.accent, fontFamily: FONT_JP_BOLD, fontSize: 11 }}>{`${p.index + 1}曲目／${p.queue.length}曲`}</Text> : null}
            <Text style={{ color: theme.text, fontFamily: FONT_JP_BOLD, fontSize: 17, lineHeight: 24 }} accessibilityRole="header" numberOfLines={2}>{ja(p.current.title)}</Text>
            <Text style={[s.sub, { color: theme.soft }]} numberOfLines={1}>{ja(p.current.castName)}</Text>
            {chapter ? <Text style={[s.sub, { color: theme.accent }]} numberOfLines={1} accessibilityLabel={`現在のチャプター：${chapter.label}`}>{ja(chapter.label)}</Text> : null}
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
              maximumTrackTintColor="rgba(255,255,255,0.18)"
              thumbTintColor={theme.accent}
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
            <IconButton icon="play-skip-back" label="前の曲／最初から" onPress={p.prev} iconSize={22} color={theme.soft} />
            <SkipButton label="15秒戻る" text="−15" onPress={() => p.skip(-15)} />
            {p.loading ? (
              <View style={[playPill, { opacity: 0.9 }]} accessibilityLabel="読み込み中">
                <ActivityIndicator color={theme.bg} />
              </View>
            ) : (
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={p.error ? "再試行" : p.playing ? "一時停止" : "再生"}
                onPress={p.toggle}
                style={({ pressed }) => [playPill, { transform: [{ scale: pressed ? 0.96 : 1 }] }]}
              >
                <Ionicons name={p.error ? "refresh" : p.playing ? "pause" : "play"} size={24} color={theme.bg} style={p.playing || p.error ? undefined : { marginLeft: 3 }} accessibilityElementsHidden importantForAccessibility="no" />
              </Pressable>
            )}
            <SkipButton label="15秒進む" text="+15" onPress={() => p.skip(15)} />
            <IconButton icon="play-skip-forward" label="次の曲" onPress={p.next} disabled={p.index + 1 >= p.queue.length && p.repeat !== "all"} iconSize={22} color={theme.soft} />
          </View>
        </Glass>

        <View style={{ flexDirection: "row", alignItems: "center", gap: theme.space(1) }}>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={`${REPEAT_LABEL[p.repeat]}。タップで切り替え`}
            onPress={() => p.setRepeat(REPEAT_NEXT[p.repeat])}
            style={pill}
          >
            <Ionicons name="repeat" size={17} color={p.repeat !== "off" ? theme.accent : theme.text} accessibilityElementsHidden importantForAccessibility="no" />
            <Text style={[s.sub, { color: p.repeat !== "off" ? theme.accent : theme.text }]} numberOfLines={1}>
              {p.repeat === "one" ? "1曲リピート" : p.repeat === "all" ? "全曲リピート" : "リピートなし"}
            </Text>
          </Pressable>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={`${timerLabel}。タイマーを設定`}
            onPress={() => setTimerOpen(true)}
            style={pill}
          >
            <Ionicons name="moon-outline" size={16} color={p.sleep ? theme.accent : theme.text} accessibilityElementsHidden importantForAccessibility="no" />
            <Text style={[s.sub, { color: p.sleep ? theme.accent : theme.text }]} numberOfLines={1}>{timerShort}</Text>
          </Pressable>
        </View>

        {chapters ? (
          <Glass strong radius={theme.radiusArt.player} style={panel}>
            <PanelHead title="チャプター" />
            <ChapterList chapters={chapters} durationMs={p.current.durationMs} current={chapterIdx} onJump={(ms) => p.seekTo(ms / 1000)} />
          </Glass>
        ) : null}

        {p.queue.length > 1 ? (
          <Glass strong radius={theme.radiusArt.player} style={panel}>
            <PanelHead title="次に再生" />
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
                  <Text style={[timeText, { width: 20 }]}>{String(i + 1)}</Text>
                )}
                <Text style={[s.rowTitle, { flex: 1, color: i === p.index ? theme.accent : theme.text }]} numberOfLines={1}>{ja(q.title)}</Text>
                <Text style={timeText}>{formatClock(q.durationMs / 1000)}</Text>
              </Pressable>
            ))}
          </Glass>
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

/** ±15 s: a 56 glass circle with the number in Inter (ADR-0042 見本). */
function SkipButton({ label, text, onPress }: { label: string; text: string; onPress: () => void }) {
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={label} onPress={onPress} style={({ pressed }) => [{ width: 56, height: 56, borderRadius: 28, alignItems: "center", justifyContent: "center", ...glassStyle }, pressed && { opacity: 0.7 }]}>
      <Text style={{ color: theme.text, fontFamily: FONT_NUM_SEMIBOLD, fontSize: 13 }} accessibilityElementsHidden importantForAccessibility="no">{text}</Text>
    </Pressable>
  );
}

/** Position / remaining time: Inter with tabular figures, soft grey on glass (≥ 4.5:1). */
const timeText = { color: theme.soft, fontFamily: FONT_NUM_MEDIUM, fontSize: 11, lineHeight: 16, fontVariant: ["tabular-nums" as const] };

/** Buttons set on the artwork: a dark translucent circle so the glyph reads on any photo. */
const onArt = { backgroundColor: "rgba(0,0,0,0.32)" };
const playPill = { width: 96, height: 56, borderRadius: 28, backgroundColor: theme.text, alignItems: "center" as const, justifyContent: "center" as const };
const pill = { flex: 1, flexDirection: "row" as const, alignItems: "center" as const, justifyContent: "center" as const, gap: 8, minHeight: 46, paddingHorizontal: 12, borderRadius: 23, ...glassStyle };
const panel = { padding: theme.space(2.5), gap: 2 };

function PanelHead({ title }: { title: string }) {
  return <Text style={{ color: theme.text, fontFamily: FONT_JP_BOLD, fontSize: 14, marginBottom: 6 }} accessibilityRole="header">{title}</Text>;
}
