import { formatClock } from "@mimii/domain";
import { router } from "expo-router";
import { Pressable, Text, View } from "react-native";
import { IconButton, ProgressBar } from "./components";
import { usePlayer } from "./player";
import { theme } from "./theme";
import { Artwork, s } from "./ui";

/** Mini player shown above the tab bar only while something is loaded (SPEC 4). Tap opens L02. */
export function MiniPlayer() {
  const p = usePlayer();
  if (!p.current) return null;
  const progress = p.durationSec ? p.positionSec / p.durationSec : 0;
  return (
    <View style={{ backgroundColor: theme.card, borderTopWidth: 1, borderTopColor: theme.border }}>
      <ProgressBar value={progress} height={2} />
      <View style={{ flexDirection: "row", alignItems: "center", gap: theme.space(1.5), paddingHorizontal: theme.space(1.5), paddingVertical: theme.space(1) }}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={`再生中：${p.current.title}、${p.current.castName}。プレイヤーを開く`}
          onPress={() => router.push("/player")}
          style={{ flex: 1, flexDirection: "row", alignItems: "center", gap: theme.space(1.5), minHeight: theme.minTap }}
        >
          <Artwork uri={p.current.artworkUrl} size={44} label="" seed={p.current.title} />
          <View style={{ flex: 1 }}>
            <Text style={[s.body, { fontSize: 15 }]} numberOfLines={1}>{p.current.title}</Text>
            <Text style={s.sub} numberOfLines={1}>
              {p.error ? <Text style={{ color: theme.error }}>{p.error}</Text> : `${p.current.castName}・${formatClock(p.positionSec)} / ${formatClock(p.durationSec)}${p.sleep ? "・タイマー" : ""}`}
            </Text>
          </View>
        </Pressable>
        <IconButton glyph="↺" label="15秒戻る" onPress={() => p.skip(-15)} />
        <IconButton glyph={p.loading ? "…" : p.playing ? "❚❚" : "▶"} label={p.error ? "再試行" : p.playing ? "一時停止" : "再生"} onPress={p.toggle} primary size={48} />
      </View>
    </View>
  );
}
