import { artTint } from "@mimii/domain";
import { router } from "expo-router";
import { ActivityIndicator, Pressable, Text, View } from "react-native";
import { IconButton, withAlpha } from "./components";
import { usePlayer } from "./player";
import { theme } from "./theme";
import { Artwork } from "./ui";

/** Floating mini player above the tab bar while something is loaded (SPEC 4). Tap opens L02. */
export function MiniPlayer() {
  const p = usePlayer();
  if (!p.current) return null;
  const progress = p.durationSec ? Math.min(1, p.positionSec / p.durationSec) : 0;
  const tint = artTint(p.current.title);
  return (
    <View style={{ marginHorizontal: theme.space(1), borderRadius: 8, overflow: "hidden", backgroundColor: withAlpha(tint.glow, 1) }}>
      <View style={{ backgroundColor: "rgba(0,0,0,0.38)", flexDirection: "row", alignItems: "center", gap: theme.space(1), paddingLeft: 8, paddingRight: 4, paddingVertical: 8 }}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={`再生中：${p.current.title}、${p.current.castName}。プレイヤーを開く`}
          onPress={() => router.push("/player")}
          style={{ flex: 1, flexDirection: "row", alignItems: "center", gap: theme.space(1.25), minHeight: 44 }}
        >
          <Artwork uri={p.current.artworkUrl} size={40} label="" seed={p.current.title} />
          <View style={{ flex: 1 }}>
            <Text style={{ color: theme.text, fontSize: 14, fontWeight: "700" }} numberOfLines={1}>{p.current.title}</Text>
            <Text style={{ color: p.error ? theme.error : "rgba(255,255,255,0.72)", fontSize: 12 }} numberOfLines={1}>
              {p.error ?? `${p.current.castName}${p.offline ? "・ダウンロード済み" : ""}${p.sleep ? "・タイマー" : ""}`}
            </Text>
          </View>
        </Pressable>
        <IconButton icon="mci:rewind-15" label="15秒戻る" onPress={() => p.skip(-15)} size={44} iconSize={22} />
        {p.loading ? (
          <View style={{ width: 48, height: 48, alignItems: "center", justifyContent: "center" }}><ActivityIndicator color={theme.text} accessibilityLabel="読み込み中" /></View>
        ) : (
          <IconButton icon={p.error ? "refresh" : p.playing ? "pause" : "play"} label={p.error ? "再試行" : p.playing ? "一時停止" : "再生"} onPress={p.toggle} iconSize={28} />
        )}
      </View>
      <View style={{ height: 2, backgroundColor: "rgba(255,255,255,0.2)" }} accessibilityElementsHidden importantForAccessibility="no">
        <View style={{ height: 2, width: `${progress * 100}%`, backgroundColor: theme.text }} />
      </View>
    </View>
  );
}
