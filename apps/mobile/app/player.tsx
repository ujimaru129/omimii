import { Ionicons } from "@expo/vector-icons";
import { chapterIndexAt, formatClock, SLEEP_TIMER_MINUTES, type SleepTimerChoice } from "@mimii/domain";
import { LinearGradient } from "expo-linear-gradient";
import { router } from "expo-router";
import { StatusBar } from "expo-status-bar";
import { type ReactNode, useRef, useState } from "react";
import { ActivityIndicator, PanResponder, Pressable, ScrollView, StyleSheet, Text, useWindowDimensions, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { pageColor } from "../src/art-color";
import { ChapterList } from "../src/chapters";
import { Banner, formatRemaining, type AnyIcon, Icon, IconButton, Sheet } from "../src/components";
import { Glass } from "../src/glass";
import { PressScale, useSlowZoom } from "../src/motion";
import { type RepeatMode, usePlayer } from "../src/player";
import { SceneArtwork, useSceneBook } from "../src/scene-photos";
import { FONT_JP, FONT_JP_BOLD, FONT_JP_MEDIUM, onArt, theme } from "../src/theme";
import { Artwork, Button, GlassIconButton, ja, s, Sub } from "../src/ui";

/**
 * L02 プレイヤー (A 白, ADR-0048 §5). Two layouts:
 * - Audio: the ground is the work's colour; at the top close (chevron), what is playing in small type and
 *   「その他の操作」; the jacket (up to 350, radius 8, a soft shadow); the title (20 / 700), the cast
 *   (16, white 75%), the chapter; the progress line (4) and the times; −15 / previous / play / next / +15
 *   (the play glyph alone, 40, no disc); and the tools row (repeat, おやすみタイマー, チャプター, 曲の一覧).
 * - 写真集＋ボイス with scenes (ADR-0045): the scene photo fills the screen; close, 「写真だけを見る」 (opens
 *   the photobook) and 「その他の操作」 float over it as dark glass; at the bottom the dark glass panel
 *   (radius 18, 12 from the sides): 「写真集＋ボイス ・ 場面 2 / 6」, the title (18), the cast, the scene
 *   progress in segments, the times, −15 / previous scene / play / next scene / +15 and the tools.
 * The lock screen keeps the cover (src/player.tsx). "画質ではなく音質": no quality switch in Phase1.
 */
const REPEAT_NEXT: Record<RepeatMode, RepeatMode> = { off: "all", all: "one", one: "off" };
const REPEAT_LABEL: Record<RepeatMode, string> = { off: "リピートなし", all: "全曲リピート", one: "1曲リピート" };
const REPEAT_SHORT: Record<RepeatMode, string> = { off: "リピート", all: "全曲", one: "1曲" };
type SheetName = "timer" | "chapters" | "queue" | "more";

export default function PlayerScreen() {
  const p = usePlayer();
  const insets = useSafeAreaInsets();
  const { width, height } = useWindowDimensions();
  const [sheet, setSheet] = useState<SheetName | null>(null);
  const [scrub, setScrub] = useState<number | null>(null);
  const [panelH, setPanelH] = useState(Math.round(height * 0.36));
  const zoom = useSlowZoom();
  // 写真集＋ボイス (ADR-0045): the scene photo of the current position instead of the cover.
  const sceneBook = useSceneBook(p.current?.trackId ?? null);

  if (!p.current) {
    return (
      <View style={[s.screen, { paddingTop: insets.top, alignItems: "center", justifyContent: "center", gap: theme.space(2) }]}>
        <StatusBar style="dark" />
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
    : "おやすみタイマー";
  // Beside the icon: the name, or the time left once set (the full wording stays in the spoken label).
  const timerShort = p.sleep
    ? p.sleep.choice.kind === "endOfTrack"
      ? "曲の終わり"
      : p.sleep.remainingMs !== null
        ? formatRemaining(p.sleep.remainingMs)
        : "作動中"
    : "おやすみタイマー";

  const chapters = p.current.chapters ?? null;
  const chapterIdx = chapters ? chapterIndexAt(chapters, pos * 1000) : -1;
  const chapter = chapters?.[chapterIdx];
  const scenes = sceneBook ? [...sceneBook.scenes].sort((a, b) => a.startMs - b.startMs) : [];
  const sceneMode = scenes.length > 0;
  const sceneNo = scenes.filter((sc) => sc.startMs <= pos * 1000).length;
  const trackLabel = p.queue.length > 1 ? `${p.index + 1}曲目 / ${p.queue.length}曲` : "";
  const ticks = (scenes.length ? scenes.map((sc) => sc.startMs) : (chapters ?? []).map((c) => c.startMs)).filter((ms) => ms > 0).map((ms) => ms / 1000 / dur);
  const source = p.offline ? "ダウンロード済みを再生中" : "ストリーミング再生中";
  const close = () => router.back();
  const seekScene = (dir: -1 | 1) => {
    const now = pos * 1000;
    const target = dir > 0
      ? scenes.find((sc) => sc.startMs > now + 500)
      : [...scenes].reverse().find((sc) => sc.startMs < now - 2000);
    p.seekTo(target ? target.startMs / 1000 : 0);
  };
  const isLast = p.index + 1 >= p.queue.length && p.repeat !== "all";

  const play = p.loading ? (
    <View style={playBox} accessibilityLabel="読み込み中"><ActivityIndicator color="#FFFFFF" /></View>
  ) : (
    <PressScale accessibilityRole="button" accessibilityLabel={p.error ? "再試行" : p.playing ? "一時停止" : "再生"} onPress={p.toggle} style={playBox}>
      <Ionicons name={p.error ? "refresh" : p.playing ? "pause" : "play"} size={sceneMode ? 34 : 40} color="#FFFFFF" style={p.playing || p.error ? undefined : { marginLeft: 4 }} accessibilityElementsHidden importantForAccessibility="no" />
    </PressScale>
  );
  const times = (
    <View style={{ flexDirection: "row", justifyContent: "space-between", marginTop: 2 }}>
      <Text style={timeText}>{formatClock(pos)}</Text>
      <Text style={timeText}>{`-${formatClock(dur - pos)}`}</Text>
    </View>
  );
  const scrubber = (
    <Scrubber
      pos={pos}
      dur={dur}
      ticks={ticks}
      segments={sceneMode}
      onScrub={setScrub}
      onSeek={(v) => { p.seekTo(v); setScrub(null); }}
      onStep={(d) => p.skip(d)}
    />
  );
  const tools = (
    <View style={{ flexDirection: "row", justifyContent: "space-between", gap: 4 }}>
      <Tool icon="repeat" label={REPEAT_SHORT[p.repeat]} on={p.repeat !== "off"} a11yLabel={`${REPEAT_LABEL[p.repeat]}。タップで切り替え`} onPress={() => p.setRepeat(REPEAT_NEXT[p.repeat])} />
      <Tool icon="moon-outline" label={timerShort} on={Boolean(p.sleep)} a11yLabel={`${timerLabel}。タイマーを設定`} onPress={() => setSheet("timer")} />
      {chapters ? <Tool icon="list-outline" label="チャプター" a11yLabel="チャプターを開く" onPress={() => setSheet("chapters")} /> : null}
      {p.queue.length > 1 ? <Tool icon="albums-outline" label="曲の一覧" a11yLabel={`曲の一覧、${p.queue.length}曲`} onPress={() => setSheet("queue")} /> : null}
    </View>
  );

  const sheets = (
    <>
      <Sheet visible={sheet === "timer"} title="おやすみタイマー" onClose={() => setSheet(null)}>
        <Sub>設定した時間になると、最後の5秒で音量を下げて止まります。</Sub>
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
        <Sheet visible={sheet === "queue"} title="曲の一覧" onClose={() => setSheet(null)}>
          <SheetScroll maxHeight={height * 0.6}>
            {p.queue.map((q, i) => (
              <PressScale
                key={q.trackId}
                accessibilityRole="button"
                accessibilityLabel={`${i + 1}、${q.title}${i === p.index ? "、再生中" : ""}`}
                accessibilityState={{ selected: i === p.index }}
                onPress={() => p.playQueue(p.queue, i)}
                style={{ flexDirection: "row", gap: theme.space(1.5), alignItems: "center", minHeight: 48, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: theme.line }}
              >
                {i === p.index ? (
                  <Ionicons name="volume-medium" size={16} color={theme.text} style={{ width: 20 }} accessibilityElementsHidden importantForAccessibility="no" />
                ) : (
                  <Text style={[sheetTime, { width: 20 }]}>{String(i + 1)}</Text>
                )}
                <Text style={[s.rowTitle, { flex: 1, fontSize: 14 }, i === p.index ? { fontFamily: FONT_JP_BOLD } : null]} numberOfLines={1}>{ja(q.title)}</Text>
                <Text style={sheetTime}>{formatClock(q.durationMs / 1000)}</Text>
              </PressScale>
            ))}
          </SheetScroll>
        </Sheet>
      ) : null}

      <Sheet visible={sheet === "more"} title="その他の操作" onClose={() => setSheet(null)}>
        <View style={{ flexDirection: "row", alignItems: "center", gap: 8, minHeight: 32 }} accessible accessibilityLabel={source}>
          <Ionicons name={p.offline ? "checkmark-circle-outline" : "cloud-outline"} size={16} color={theme.sub} accessibilityElementsHidden importantForAccessibility="no" />
          <Text style={s.sub}>{source}</Text>
        </View>
        {sceneBook ? <Button label="写真集を開く" kind="secondary" icon="images-outline" onPress={() => { setSheet(null); router.push({ pathname: "/photobooks/[id]", params: { id: sceneBook.productId } }); }} /> : null}
        {chapters ? <Button label="チャプター" kind="secondary" icon="list-outline" onPress={() => setSheet("chapters")} /> : null}
        {p.queue.length > 1 ? <Button label="曲の一覧" kind="secondary" icon="albums-outline" onPress={() => setSheet("queue")} /> : null}
        <Button label="再生を終了" kind="secondary" icon="stop" onPress={() => { setSheet(null); p.stop(); router.back(); }} />
      </Sheet>
    </>
  );

  if (sceneMode && sceneBook) {
    const panelBottom = Math.max(insets.bottom, 12) + 22;
    const topRow = insets.top + theme.space(1);
    const eyebrow = ["写真集＋ボイス", `場面 ${Math.max(1, sceneNo)} / ${scenes.length}`, p.offline ? "ダウンロード済み" : null].filter(Boolean).join(" ・ ");
    return (
      <View style={{ flex: 1, backgroundColor: theme.stage }}>
        <StatusBar style="light" />
        <View style={StyleSheet.absoluteFill}>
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
        </View>
        <LinearGradient pointerEvents="none" colors={["rgba(0,0,0,0.35)", "rgba(0,0,0,0)"]} style={{ position: "absolute", left: 0, right: 0, top: 0, height: insets.top + 90 }} />

        <View pointerEvents="box-none" style={{ position: "absolute", top: topRow, left: 12, right: 12, flexDirection: "row", alignItems: "center", gap: 8 }}>
          <GlassIconButton icon="chevron-down" label="プレイヤーを閉じる" onPress={close} bright />
          <View style={{ flex: 1, alignItems: "center" }}>
            <PressScale accessibilityRole="button" accessibilityLabel="写真だけを見る" accessibilityHint="写真集を開きます" onPress={() => router.push({ pathname: "/photobooks/[id]", params: { id: sceneBook.productId } })} hitSlop={4}>
              <Glass kind="photoBright" radius={18} style={{ height: 36, paddingHorizontal: 16, flexDirection: "row", alignItems: "center", gap: 6 }}>
                <Ionicons name="images-outline" size={15} color="#FFFFFF" accessibilityElementsHidden importantForAccessibility="no" />
                <Text style={{ color: "#FFFFFF", fontFamily: FONT_JP_MEDIUM, fontSize: 13 }}>写真だけを見る</Text>
              </Glass>
            </PressScale>
          </View>
          <GlassIconButton icon="ellipsis-horizontal" label="その他の操作" onPress={() => setSheet("more")} bright />
        </View>

        <View style={{ position: "absolute", left: 12, right: 12, bottom: panelBottom }} onLayout={(e) => setPanelH(Math.round(e.nativeEvent.layout.height))}>
          <Glass kind="panel" radius={theme.radiusPanel} style={{ paddingTop: 18, paddingHorizontal: 18, paddingBottom: 10, width: "100%", maxWidth: 560, alignSelf: "center" }}>
            <Text style={{ color: onArt.sub, fontFamily: FONT_JP, fontSize: 11, lineHeight: 16 }} numberOfLines={1}>{eyebrow}</Text>
            <Text style={{ color: onArt.text, fontFamily: FONT_JP_BOLD, fontSize: 18, lineHeight: 25, marginTop: 4 }} accessibilityRole="header" numberOfLines={1}>{ja(p.current.title)}</Text>
            <Text style={{ color: onArt.sub, fontFamily: FONT_JP, fontSize: 13, lineHeight: 19 }} numberOfLines={1}>{ja([p.current.castName, trackLabel].filter(Boolean).join(" ・ "))}</Text>
            {p.error ? <View style={{ marginTop: 8 }}><Banner tone="warn">{p.error}</Banner></View> : null}
            <View style={{ marginTop: 10 }}>{scrubber}{times}</View>
            <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", marginTop: 2 }}>
              <IconButton icon="mci:rewind-15" label="15秒戻る" onPress={() => p.skip(-15)} iconSize={22} color="#FFFFFF" />
              <IconButton icon="play-skip-back" label="前の場面" onPress={() => seekScene(-1)} iconSize={24} color="#FFFFFF" />
              {play}
              <IconButton icon="play-skip-forward" label="次の場面" onPress={() => seekScene(1)} disabled={!scenes.some((sc) => sc.startMs > pos * 1000 + 500)} iconSize={24} color="#FFFFFF" />
              <IconButton icon="mci:fast-forward-15" label="15秒進む" onPress={() => p.skip(15)} iconSize={22} color="#FFFFFF" />
            </View>
            <View style={{ borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: onArt.rule, marginTop: 4 }}>{tools}</View>
          </Glass>
        </View>
        {sheets}
      </View>
    );
  }

  const color = pageColor({ title: p.current.title, artColor: p.current.artColor ?? null });
  const art = Math.min(width - 40, 350, Math.max(200, height - insets.top - insets.bottom - 430));
  return (
    <View style={{ flex: 1, backgroundColor: color }}>
      <StatusBar style="light" />
      <ScrollView contentContainerStyle={{ paddingTop: insets.top + 4, paddingBottom: insets.bottom + 16, paddingHorizontal: 20, minHeight: height }} bounces={false}>
        <View style={{ flexDirection: "row", alignItems: "center", marginHorizontal: -8 }}>
          <IconButton icon="chevron-down" label="プレイヤーを閉じる" onPress={close} color="#FFFFFF" iconSize={26} />
          <Text style={{ flex: 1, textAlign: "center", color: onArt.sub, fontFamily: FONT_JP, fontSize: 12, lineHeight: 17 }} numberOfLines={1}>
            {[trackLabel || null, p.offline ? "ダウンロード済み" : null].filter(Boolean).join(" ・ ") || "再生中"}
          </Text>
          <IconButton icon="ellipsis-horizontal" label="その他の操作" onPress={() => setSheet("more")} color="#FFFFFF" iconSize={22} />
        </View>

        <View style={{ alignItems: "center", marginTop: 16 }}>
          <View style={{ width: art, height: art, borderRadius: 8, backgroundColor: color, shadowColor: "#000", shadowOpacity: 0.35, shadowRadius: 20, shadowOffset: { width: 0, height: 16 }, elevation: 12 }}>
            <Artwork uri={p.current.artworkUrl} size={art} label={`${p.current.title}のジャケット`} seed={p.current.title} style={{ borderRadius: 8 }} />
          </View>
        </View>

        <View style={{ marginTop: 28, gap: 2 }}>
          <Text style={{ color: onArt.text, fontFamily: FONT_JP_BOLD, fontSize: 20, lineHeight: 28 }} accessibilityRole="header" numberOfLines={2}>{ja(p.current.title)}</Text>
          <Text style={{ color: "rgba(255,255,255,0.75)", fontFamily: FONT_JP, fontSize: 16, lineHeight: 22 }} numberOfLines={1}>{ja(p.current.castName)}</Text>
          {chapter ? <Text style={{ color: onArt.sub, fontFamily: FONT_JP, fontSize: 12, lineHeight: 18, marginTop: 2 }} numberOfLines={1} accessibilityLabel={`現在のチャプター：${chapter.label}`}>{ja(chapter.label)}</Text> : null}
        </View>

        {p.error ? <View style={{ marginTop: 10 }}><Banner tone="warn">{p.error}</Banner></View> : null}

        <View style={{ marginTop: 16 }}>{scrubber}{times}</View>

        <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", marginTop: 10, paddingHorizontal: 4 }}>
          <IconButton icon="mci:rewind-15" label="15秒戻る" onPress={() => p.skip(-15)} iconSize={26} color="#FFFFFF" />
          <IconButton icon="play-skip-back" label="前の曲／最初から" onPress={p.prev} iconSize={26} color="#FFFFFF" />
          {play}
          <IconButton icon="play-skip-forward" label="次の曲" onPress={p.next} disabled={isLast} iconSize={26} color="#FFFFFF" />
          <IconButton icon="mci:fast-forward-15" label="15秒進む" onPress={() => p.skip(15)} iconSize={26} color="#FFFFFF" />
        </View>

        <View style={{ marginTop: 18 }}>{tools}</View>
      </ScrollView>
      {sheets}
    </View>
  );
}

/**
 * The progress line (ADR-0048): a 4 px track on the colour (white 25%) with the played part in white and
 * a small round thumb; marks where chapters start, or with `segments` (scenes) the track is cut into one
 * piece per scene. Drag or tap to move; screen readers adjust it by 15 seconds.
 */
function Scrubber({ pos, dur, ticks, segments, onScrub, onSeek, onStep }: {
  pos: number;
  dur: number;
  /** 0–1 */
  ticks: readonly number[];
  segments?: boolean;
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
      <View pointerEvents="none" style={{ height: segments ? 3 : 4, borderRadius: 2, backgroundColor: "rgba(255,255,255,0.25)", overflow: "hidden" }}>
        <View style={{ width: `${frac * 100}%`, height: "100%", backgroundColor: "#FFFFFF" }} />
      </View>
      {ticks.map((t, i) => (
        segments
          ? <View key={i} pointerEvents="none" style={{ position: "absolute", left: `${Math.min(1, t) * 100}%`, marginLeft: -1.5, top: 12, width: 3, height: 4, backgroundColor: "rgba(30,26,22,1)" }} />
          : <View key={i} pointerEvents="none" style={{ position: "absolute", left: `${Math.min(1, t) * 100}%`, top: 11, width: 1, height: 6, backgroundColor: "rgba(255,255,255,0.5)" }} />
      ))}
      <View pointerEvents="none" style={{ position: "absolute", left: frac * w - thumb / 2, top: 14 - thumb / 2, width: thumb, height: thumb, borderRadius: thumb / 2, backgroundColor: "#FFFFFF" }} />
    </View>
  );
}

/** One of the smaller tools (repeat, timer, chapters, the list): icon beside a short word, 44 high, white. */
function Tool({ icon, label, on, a11yLabel, onPress }: { icon: AnyIcon; label: string; on?: boolean; a11yLabel: string; onPress: () => void }) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={a11yLabel}
      {...(on === undefined ? {} : { accessibilityState: { selected: on } })}
      onPress={onPress}
      style={({ pressed }) => ({ minHeight: 44, flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 6, paddingHorizontal: 4, opacity: pressed ? 0.6 : 1 })}
    >
      <Icon name={icon} size={17} color={on ? "#FFFFFF" : onArt.soft} />
      <Text style={{ color: on ? "#FFFFFF" : onArt.soft, fontFamily: on ? FONT_JP_BOLD : FONT_JP, fontSize: 12, lineHeight: 17 }} numberOfLines={1}>{label}</Text>
    </Pressable>
  );
}

function SheetScroll({ maxHeight, children }: { maxHeight: number; children: ReactNode }) {
  return <ScrollView style={{ maxHeight }} contentContainerStyle={{ gap: 2 }}>{children}</ScrollView>;
}

/** Position / remaining time: 11, white 72%, tabular figures. */
const timeText = { color: onArt.sub, fontFamily: FONT_JP, fontSize: 11, lineHeight: 16, fontVariant: ["tabular-nums" as const] };
const sheetTime = { color: theme.sub, fontFamily: FONT_JP, fontSize: 12, lineHeight: 16, fontVariant: ["tabular-nums" as const] };
/** Play / pause: the glyph alone (no disc), a 64 target. */
const playBox = { width: 64, height: 64, alignItems: "center" as const, justifyContent: "center" as const };
