import { Ionicons } from "@expo/vector-icons";
import { chapterIndexAt, formatClock, SLEEP_TIMER_MINUTES, type SleepTimerChoice } from "@mimii/domain";
import { LinearGradient } from "expo-linear-gradient";
import { router } from "expo-router";
import { StatusBar } from "expo-status-bar";
import { type ReactNode, useRef, useState } from "react";
import { ActivityIndicator, Animated, PanResponder, ScrollView, StyleSheet, Text, useWindowDimensions, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { ChapterList } from "../src/chapters";
import { Banner, formatRemaining, type AnyIcon, Icon, IconButton, Sheet } from "../src/components";
import { Glass } from "../src/glass";
import { PressScale, useSlowZoom } from "../src/motion";
import { type RepeatMode, usePlayer } from "../src/player";
import { SceneArtwork, useSceneBook } from "../src/scene-photos";
import { FONT_JP, FONT_JP_BOLD, FONT_JP_MEDIUM, FONT_NUM_MEDIUM, LIGHT, ON_LIGHT, theme } from "../src/theme";
import { Artwork, Button, GlassIconButton, ja, s, Sub } from "../src/ui";

/**
 * L02 プレイヤー — 「夜の窓」 (ADR-0046 3; people listen in a dark room before sleep):
 * - the cover (写真集＋ボイス with scenes: the scene photo of the position, ADR-0045) fills the screen
 *   behind everything, with dark gradients at the top and bottom so the text reads, and zooms in very
 *   slowly (1 → 1.06 over 16s and back; still with "reduce motion" on).
 * - top: close (glass round button), the position in small type (「シーン 2 / 6」 or 「1曲目／2曲」), and
 *   「その他の操作」 (glass round button: what is playing from where, stop).
 * - bottom: a `glassStrong` panel (radius 24, 16 from the sides): 種類, the title (Noto Sans JP bold), the
 *   cast, the chapter, the progress line (small ticks at the scenes / chapters), the times, then ±15s,
 *   previous / next and the light 64 play / pause disc; under them repeat, the sleep timer, chapters and
 *   the queue (chapters and the queue open in sheets).
 * - 「シーンに合わせる」 (glass pill) shows over the photo while the buyer browses scenes by hand.
 * The lock screen keeps the cover (src/player.tsx). "画質ではなく音質": no quality switch in Phase1
 * (single 256 kbps AAC rendition). The accent is kept for small marks (repeat / timer on, the chapter
 * playing).
 */
const REPEAT_NEXT: Record<RepeatMode, RepeatMode> = { off: "all", all: "one", one: "off" };
const REPEAT_LABEL: Record<RepeatMode, string> = { off: "リピートなし", all: "全曲リピート", one: "1曲リピート" };
const REPEAT_SHORT: Record<RepeatMode, string> = { off: "リピート", all: "全曲", one: "1曲" };
const SIDE = theme.space(2);
type SheetName = "timer" | "chapters" | "queue" | "more";

export default function PlayerScreen() {
  const p = usePlayer();
  const insets = useSafeAreaInsets();
  const { width, height } = useWindowDimensions();
  const [sheet, setSheet] = useState<SheetName | null>(null);
  const [scrub, setScrub] = useState<number | null>(null);
  const [panelH, setPanelH] = useState(Math.round(height * 0.42));
  const zoom = useSlowZoom();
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
  // Under the icon: a short word or the time left, so it never gets cut at 360 wide (A30).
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
  const scenes = sceneBook ? [...sceneBook.scenes].sort((a, b) => a.startMs - b.startMs) : [];
  const sceneNo = scenes.filter((sc) => sc.startMs <= pos * 1000).length;
  const trackLabel = p.queue.length > 1 ? `${p.index + 1}曲目／${p.queue.length}曲` : "";
  const positionLabel = sceneNo > 0 ? `シーン ${sceneNo} / ${scenes.length}` : trackLabel;
  const ticks = (scenes.length ? scenes.map((sc) => sc.startMs) : (chapters ?? []).map((c) => c.startMs)).filter((ms) => ms > 0).map((ms) => ms / 1000 / dur);
  const source = p.offline ? "ダウンロード済みを再生中" : "ストリーミング再生中";
  const eyebrow = [sceneBook ? "写真集＋ボイス" : null, p.offline ? "ダウンロード済み" : null, sceneNo > 0 ? trackLabel || null : null].filter(Boolean).join(" ・ ");
  const panelBottom = insets.bottom + SIDE;
  const topRow = insets.top + theme.space(1);
  const close = () => router.back();

  return (
    <View style={{ flex: 1, backgroundColor: theme.stage }}>
      <StatusBar style="light" />
      <View style={StyleSheet.absoluteFill}>
        {sceneBook ? (
          <SceneArtwork
            book={sceneBook}
            trackId={p.current.trackId}
            positionMs={pos * 1000}
            width={width}
            height={height}
            coverUri={p.current.artworkUrl}
            coverLabel={`${p.current.title}のジャケット`}
            seed={p.current.title}
            topInset={topRow + 44 + theme.space(1)}
            bottomInset={panelH + panelBottom}
            zoom={zoom}
          />
        ) : (
          <Animated.View style={[StyleSheet.absoluteFill, { transform: [{ scale: zoom }] }]}>
            <Artwork uri={p.current.artworkUrl} size={width} height={height} label={`${p.current.title}のジャケット`} seed={p.current.title} style={{ borderRadius: 0, borderWidth: 0 }} />
          </Animated.View>
        )}
      </View>
      {/* Dark at the top and the bottom, so the buttons and the panel read on any photo. */}
      <LinearGradient pointerEvents="none" colors={["rgba(12,10,9,0.55)", "rgba(12,10,9,0)"]} style={{ position: "absolute", left: 0, right: 0, top: 0, height: Math.round(height * 0.24) }} />
      <LinearGradient pointerEvents="none" colors={["rgba(12,10,9,0)", "rgba(12,10,9,0.88)"]} style={{ position: "absolute", left: 0, right: 0, bottom: 0, height: Math.round(height * 0.5) }} />

      <View pointerEvents="box-none" style={{ position: "absolute", top: topRow, left: theme.space(1.5), right: theme.space(1.5), flexDirection: "row", alignItems: "center", gap: theme.space(1) }}>
        <GlassIconButton icon="chevron-down" label="プレイヤーを閉じる" onPress={close} />
        <Text style={{ flex: 1, textAlign: "center", color: "rgba(245,242,238,0.85)", fontFamily: FONT_JP_MEDIUM, fontSize: 11, lineHeight: 16, letterSpacing: 1.4 }} numberOfLines={1}>
          {positionLabel}
        </Text>
        <GlassIconButton icon="ellipsis-horizontal" label="その他の操作" onPress={() => setSheet("more")} />
      </View>

      <View style={{ position: "absolute", left: SIDE, right: SIDE, bottom: panelBottom }} onLayout={(e) => setPanelH(Math.round(e.nativeEvent.layout.height))}>
        <Glass strong radius={theme.radiusPanel} style={{ paddingTop: 20, paddingHorizontal: 18, paddingBottom: theme.space(1), gap: theme.space(1.5), width: "100%", maxWidth: 560, alignSelf: "center" }}>
          <View style={{ gap: 2 }}>
            {eyebrow ? <Text style={{ color: "rgba(245,242,238,0.72)", fontFamily: FONT_JP, fontSize: 11, lineHeight: 16, letterSpacing: 1.4 }} numberOfLines={1}>{eyebrow}</Text> : null}
            <Text style={{ color: LIGHT, fontFamily: FONT_JP_BOLD, fontSize: theme.font.display, lineHeight: 29 }} accessibilityRole="header" numberOfLines={2}>{ja(p.current.title)}</Text>
            <Text style={{ color: "rgba(245,242,238,0.72)", fontFamily: FONT_JP, fontSize: 12, lineHeight: 18 }} numberOfLines={1}>{ja(p.current.castName)}</Text>
            {chapter ? <Text style={[s.sub, { color: theme.accent }]} numberOfLines={1} accessibilityLabel={`現在のチャプター：${chapter.label}`}>{ja(chapter.label)}</Text> : null}
          </View>

          {p.error ? <Banner tone="warn">{p.error}</Banner> : null}

          <View>
            <Scrubber
              pos={pos}
              dur={dur}
              ticks={ticks}
              onScrub={setScrub}
              onSeek={(v) => { p.seekTo(v); setScrub(null); }}
              onStep={(d) => p.skip(d)}
            />
            <View style={{ flexDirection: "row", justifyContent: "space-between" }}>
              <Text style={timeText}>{formatClock(pos)}</Text>
              <Text style={timeText}>{`-${formatClock(dur - pos)}`}</Text>
            </View>
          </View>

          <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", paddingHorizontal: 2 }}>
            <IconButton icon="mci:rewind-15" label="15秒戻る" onPress={() => p.skip(-15)} iconSize={26} color={LIGHT} />
            <IconButton icon="play-skip-back" label="前の曲／最初から" onPress={p.prev} iconSize={22} color={LIGHT} />
            {p.loading ? (
              <View style={[playDisc, { opacity: 0.9 }]} accessibilityLabel="読み込み中">
                <ActivityIndicator color={ON_LIGHT} />
              </View>
            ) : (
              <PressScale
                accessibilityRole="button"
                accessibilityLabel={p.error ? "再試行" : p.playing ? "一時停止" : "再生"}
                onPress={p.toggle}
                style={playDisc}
              >
                <Ionicons name={p.error ? "refresh" : p.playing ? "pause" : "play"} size={26} color={ON_LIGHT} style={p.playing || p.error ? undefined : { marginLeft: 3 }} accessibilityElementsHidden importantForAccessibility="no" />
              </PressScale>
            )}
            <IconButton icon="play-skip-forward" label="次の曲" onPress={p.next} disabled={p.index + 1 >= p.queue.length && p.repeat !== "all"} iconSize={22} color={LIGHT} />
            <IconButton icon="mci:fast-forward-15" label="15秒進む" onPress={() => p.skip(15)} iconSize={26} color={LIGHT} />
          </View>

          <View style={{ flexDirection: "row", borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: "rgba(255,255,255,0.14)", paddingTop: 2 }}>
            <Tool
              icon="repeat"
              label={REPEAT_SHORT[p.repeat]}
              on={p.repeat !== "off"}
              a11yLabel={`${REPEAT_LABEL[p.repeat]}。タップで切り替え`}
              onPress={() => p.setRepeat(REPEAT_NEXT[p.repeat])}
            />
            <Tool icon="moon-outline" label={timerShort} on={Boolean(p.sleep)} a11yLabel={`${timerLabel}。タイマーを設定`} onPress={() => setSheet("timer")} />
            {chapters ? <Tool icon="list-outline" label="チャプター" a11yLabel="チャプターを開く" onPress={() => setSheet("chapters")} /> : null}
            {p.queue.length > 1 ? <Tool icon="albums-outline" label="次に再生" a11yLabel={`次に再生、${p.queue.length}曲`} onPress={() => setSheet("queue")} /> : null}
          </View>
        </Glass>
      </View>

      <Sheet visible={sheet === "timer"} title="スリープタイマー" onClose={() => setSheet(null)}>
        <Sub>設定した時間になると、最後の5秒でゆっくり音量を下げて停止します。</Sub>
        {[...SLEEP_TIMER_MINUTES.map((m): [string, SleepTimerChoice] => [`${m}分`, { kind: "minutes", minutes: m }]), ["この曲の終わりまで", { kind: "endOfTrack" }] as [string, SleepTimerChoice]].map(([label, choice]) => (
          <Button key={label} label={label} kind="secondary" onPress={() => { p.setSleep(choice); setSheet(null); }} />
        ))}
        {p.sleep ? <Button label="タイマーを解除" kind="secondary" onPress={() => { p.setSleep(null); setSheet(null); }} /> : null}
      </Sheet>

      {chapters ? (
        <Sheet visible={sheet === "chapters"} title="チャプター" onClose={() => setSheet(null)}>
          <SheetScroll maxHeight={height * 0.6}>
            <ChapterList chapters={chapters} durationMs={p.current.durationMs} current={chapterIdx} onJump={(ms) => p.seekTo(ms / 1000)} />
          </SheetScroll>
        </Sheet>
      ) : null}

      {p.queue.length > 1 ? (
        <Sheet visible={sheet === "queue"} title="次に再生" onClose={() => setSheet(null)}>
          <SheetScroll maxHeight={height * 0.6}>
            {p.queue.map((q, i) => (
              <PressScale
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
              </PressScale>
            ))}
          </SheetScroll>
        </Sheet>
      ) : null}

      <Sheet visible={sheet === "more"} title="その他の操作" onClose={() => setSheet(null)}>
        <View style={{ flexDirection: "row", alignItems: "center", gap: 8, minHeight: 32 }} accessible accessibilityLabel={source}>
          <Ionicons name={p.offline ? "checkmark-circle-outline" : "cloud-outline"} size={16} color={theme.soft} accessibilityElementsHidden importantForAccessibility="no" />
          <Text style={[s.sub, { color: theme.soft }]}>{source}</Text>
        </View>
        {chapters ? <Button label="チャプター" kind="secondary" icon="list-outline" onPress={() => setSheet("chapters")} /> : null}
        {p.queue.length > 1 ? <Button label="次に再生" kind="secondary" icon="albums-outline" onPress={() => setSheet("queue")} /> : null}
        <Button label="再生を終了" kind="secondary" icon="stop" onPress={() => { setSheet(null); p.stop(); router.back(); }} />
      </Sheet>
    </View>
  );
}

/**
 * The progress line (ADR-0046 3): a thin track with the played part in the light colour, a small
 * round thumb, and 1px ticks where scenes (else chapters) start. Drag or tap to move; screen readers
 * adjust it by 15 seconds.
 */
function Scrubber({ pos, dur, ticks, onScrub, onSeek, onStep }: {
  pos: number;
  dur: number;
  /** 0–1 */
  ticks: readonly number[];
  onScrub: (sec: number) => void;
  onSeek: (sec: number) => void;
  onStep: (deltaSec: number) => void;
}) {
  const [w, setW] = useState(0);
  const [held, setHeld] = useState(false);
  const live = useRef({ w, dur, onScrub, onSeek });
  live.current = { w, dur, onScrub, onSeek };
  const startX = useRef(0);
  const toSec = (x: number) => {
    const { w: width, dur: d } = live.current;
    return width ? Math.round(Math.max(0, Math.min(1, x / width)) * d) : 0;
  };
  const pan = useRef(PanResponder.create({
    onStartShouldSetPanResponder: () => true,
    onMoveShouldSetPanResponder: () => true,
    onPanResponderTerminationRequest: () => false,
    onPanResponderGrant: (e) => {
      startX.current = e.nativeEvent.locationX;
      setHeld(true);
      live.current.onScrub(toSec(startX.current));
    },
    onPanResponderMove: (_, g) => live.current.onScrub(toSec(startX.current + g.dx)),
    onPanResponderRelease: (_, g) => { setHeld(false); live.current.onSeek(toSec(startX.current + g.dx)); },
    onPanResponderTerminate: (_, g) => { setHeld(false); live.current.onSeek(toSec(startX.current + g.dx)); },
  })).current;
  const frac = Math.max(0, Math.min(1, pos / dur));
  const thumb = held ? 16 : 12;
  const valueText = `${formatClock(pos)}、全体${formatClock(dur)}`;
  return (
    <View
      {...pan.panHandlers}
      onLayout={(e) => setW(e.nativeEvent.layout.width)}
      hitSlop={{ top: 8, bottom: 8 }}
      accessible
      accessibilityRole="adjustable"
      accessibilityLabel="再生位置"
      accessibilityValue={{ min: 0, max: Math.round(dur), now: Math.round(pos), text: valueText }}
      // react-native-web reads the aria-* props, not accessibilityValue.
      aria-valuemin={0}
      aria-valuemax={Math.round(dur)}
      aria-valuenow={Math.round(pos)}
      aria-valuetext={valueText}
      accessibilityActions={[{ name: "increment" }, { name: "decrement" }]}
      onAccessibilityAction={(e) => onStep(e.nativeEvent.actionName === "increment" ? 15 : -15)}
      style={{ height: 28, justifyContent: "center" }}
    >
      <View pointerEvents="none" style={{ height: 3, borderRadius: 2, backgroundColor: "rgba(255,255,255,0.18)" }}>
        <View style={{ width: `${frac * 100}%`, height: 3, borderRadius: 2, backgroundColor: LIGHT }} />
      </View>
      {ticks.map((t, i) => (
        <View key={i} pointerEvents="none" style={{ position: "absolute", left: `${Math.min(1, t) * 100}%`, top: 10, width: 1, height: 8, backgroundColor: "rgba(255,255,255,0.5)" }} />
      ))}
      <View pointerEvents="none" style={{ position: "absolute", left: frac * w - thumb / 2, top: 14 - thumb / 2, width: thumb, height: thumb, borderRadius: thumb / 2, backgroundColor: LIGHT }} />
    </View>
  );
}

/** One of the panel's smaller tools (repeat, timer, chapters, queue): icon over a short word, 48 high. */
function Tool({ icon, label, on, a11yLabel, onPress }: { icon: AnyIcon; label: string; on?: boolean; a11yLabel: string; onPress: () => void }) {
  return (
    <PressScale
      accessibilityRole="button"
      accessibilityLabel={a11yLabel}
      {...(on === undefined ? {} : { accessibilityState: { selected: on } })}
      onPress={onPress}
      style={({ pressed }) => ({ flex: 1, minHeight: 48, alignItems: "center", justifyContent: "center", gap: 2, opacity: pressed ? 0.7 : 1 })}
    >
      <Icon name={icon} size={18} color={on ? theme.accent : LIGHT} />
      <Text style={{ color: on ? theme.accent : theme.soft, fontFamily: FONT_JP, fontSize: 10, lineHeight: 14 }} numberOfLines={1}>{label}</Text>
    </PressScale>
  );
}

function SheetScroll({ maxHeight, children }: { maxHeight: number; children: ReactNode }) {
  return <ScrollView style={{ maxHeight }} contentContainerStyle={{ gap: 2 }}>{children}</ScrollView>;
}

/** Position / remaining time: Inter with tabular figures, soft on glass (≥ 4.5:1). */
const timeText = { color: theme.soft, fontFamily: FONT_NUM_MEDIUM, fontSize: 11, lineHeight: 16, fontVariant: ["tabular-nums" as const] };
/** The play / pause disc (ADR-0046 3): 64, light, dark glyph. */
const playDisc = { width: 64, height: 64, borderRadius: 32, backgroundColor: LIGHT, alignItems: "center" as const, justifyContent: "center" as const };
