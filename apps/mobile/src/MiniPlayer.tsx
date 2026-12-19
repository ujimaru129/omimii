import { Ionicons } from "@expo/vector-icons";
import { router } from "expo-router";
import { ActivityIndicator, Pressable, Text, View } from "react-native";
import { IconButton } from "./components";
import { EqBars } from "./motion";
import { usePlayer } from "./player";
import { FONT_JP, theme } from "./theme";
import { Artwork, ja } from "./ui";

/**
 * Floating mini player above the tab bar while something is loaded (SPEC 4). Tap opens L02.
 * D: an ink card (the listening side is night) with level bars while playing and a paper play disc.
 */
export function MiniPlayer() {
  const p = usePlayer();
  if (!p.current) return null;
  const progress = p.durationSec ? Math.min(1, p.positionSec / p.durationSec) : 0;
  const paper = theme.onAccent;
  return (
    <View style={{ marginHorizontal: theme.space(1.5), marginBottom: theme.space(1.25), borderRadius: 10, overflow: "hidden", backgroundColor: theme.text, shadowColor: "#000", shadowOpacity: 0.22, shadowRadius: 18, shadowOffset: { width: 0, height: 8 }, elevation: 8 }}>
      <View style={{ flexDirection: "row", alignItems: "center", gap: theme.space(1), paddingLeft: 8, paddingRight: 8, paddingVertical: 8 }}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={`再生中：${p.current.title}、${p.current.castName}${p.sleep ? "、スリープタイマー作動中" : ""}。プレイヤーを開く`}
          onPress={() => router.push("/player")}
          style={{ flex: 1, flexDirection: "row", alignItems: "center", gap: theme.space(1.25), minHeight: 44 }}
        >
          <Artwork uri={p.current.artworkUrl} size={42} label="" seed={p.current.title} style={{ borderRadius: 4 }} />
          <View style={{ flex: 1 }}>
            <Text style={{ color: paper, fontFamily: FONT_JP, fontSize: 14 }} numberOfLines={1}>{ja(p.current.title)}</Text>
            {/* A34: a running sleep timer is the moon icon at the end of the line, never cut off with the cast name. */}
            <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
              <Text style={{ flexShrink: 1, color: p.error ? "#F2B8B5" : "rgba(248,246,239,0.76)", fontFamily: FONT_JP, fontSize: 13 }} numberOfLines={1}>
                {p.error ? ja(p.error) : `${ja(p.current.castName)}${p.offline ? "・ダウンロード済み" : ""}`}
              </Text>
              {p.sleep && !p.error ? <Ionicons name="moon-outline" size={13} color="rgba(248,246,239,0.76)" accessibilityElementsHidden importantForAccessibility="no" /> : null}
            </View>
          </View>
          <EqBars color={theme.lime} playing={p.playing} />
        </Pressable>
        <IconButton icon="mci:rewind-15" label="15秒戻る" onPress={() => p.skip(-15)} size={44} iconSize={22} color={paper} />
        {p.loading ? (
          <View style={{ width: 44, height: 44, alignItems: "center", justifyContent: "center" }}><ActivityIndicator color={paper} accessibilityLabel="読み込み中" /></View>
        ) : (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={p.error ? "再試行" : p.playing ? "一時停止" : "再生"}
            onPress={p.toggle}
            hitSlop={4}
            style={({ pressed }) => ({ width: 44, height: 44, borderRadius: 22, backgroundColor: paper, alignItems: "center", justifyContent: "center", transform: [{ scale: pressed ? 0.94 : 1 }] })}
          >
            <Ionicons name={p.error ? "refresh" : p.playing ? "pause" : "play"} size={20} color={theme.text} style={p.playing || p.error ? undefined : { marginLeft: 2 }} accessibilityElementsHidden importantForAccessibility="no" />
          </Pressable>
        )}
      </View>
      <View style={{ height: 2, backgroundColor: "rgba(248,246,239,0.18)" }} accessibilityElementsHidden importantForAccessibility="no">
        <View style={{ height: 2, width: `${progress * 100}%`, backgroundColor: theme.lime }} />
      </View>
    </View>
  );
}
