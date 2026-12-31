import { Ionicons } from "@expo/vector-icons";
import { router } from "expo-router";
import { ActivityIndicator, Pressable, Text, View } from "react-native";
import { IconButton } from "./components";
import { Glass } from "./glass";
import { usePlayer } from "./player";
import { FONT_JP, FONT_JP_MEDIUM, MINI_PLAYER_GAP, MINI_PLAYER_H, theme } from "./theme";
import { Artwork, ja } from "./ui";

/**
 * Mini player above the tab bar while something is loaded (SPEC 4). Tap opens L02.
 * ADR-0048 §3: white glass (0.72, blur 20, radius 12, a soft shadow), 12 from the sides; the image 40,
 * the title 13 / 500 and the cast 11 (sub), 15 seconds back and play / pause in ink, and a thin ink
 * line of how far it has played.
 */
export function MiniPlayer() {
  const p = usePlayer();
  if (!p.current) return null;
  const progress = p.durationSec ? Math.min(1, p.positionSec / p.durationSec) : 0;
  return (
    <Glass kind="mini" radius={12} style={{ marginHorizontal: MINI_PLAYER_GAP, marginBottom: MINI_PLAYER_GAP, height: MINI_PLAYER_H, justifyContent: "center", overflow: "hidden" }}>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 2, paddingLeft: 8, paddingRight: 4 }}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={`再生中：${p.current.title}、${p.current.castName}${p.sleep ? "、おやすみタイマー作動中" : ""}。プレイヤーを開く`}
          onPress={() => router.push("/player")}
          style={{ flex: 1, flexDirection: "row", alignItems: "center", gap: 12, minHeight: 44 }}
        >
          <Artwork uri={p.current.artworkUrl} size={40} label="" seed={p.current.title} />
          <View style={{ flex: 1 }}>
            <Text style={{ color: theme.text, fontFamily: FONT_JP_MEDIUM, fontSize: 13, lineHeight: 18 }} numberOfLines={1}>{ja(p.current.title)}</Text>
            {/* A34: a running sleep timer is the moon icon at the end of the line, never cut off with the cast name. */}
            <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
              <Text style={{ flexShrink: 1, color: p.error ? theme.error : theme.sub, fontFamily: FONT_JP, fontSize: 11, lineHeight: 15 }} numberOfLines={1}>
                {p.error ? ja(p.error) : `${ja(p.current.castName)}${p.offline ? "・ダウンロード済み" : ""}`}
              </Text>
              {p.sleep && !p.error ? <Ionicons name="moon-outline" size={12} color={theme.sub} accessibilityElementsHidden importantForAccessibility="no" /> : null}
            </View>
          </View>
        </Pressable>
        <IconButton icon="mci:rewind-15" label="15秒戻る" onPress={() => p.skip(-15)} size={44} iconSize={20} color={theme.text} />
        {p.loading ? (
          <View style={{ width: 44, height: 44, alignItems: "center", justifyContent: "center" }}><ActivityIndicator color={theme.text} accessibilityLabel="読み込み中" /></View>
        ) : (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={p.error ? "再試行" : p.playing ? "一時停止" : "再生"}
            onPress={p.toggle}
            style={({ pressed }) => ({ width: 44, height: 44, borderRadius: 22, alignItems: "center", justifyContent: "center", opacity: pressed ? 0.6 : 1 })}
          >
            <Ionicons name={p.error ? "refresh" : p.playing ? "pause" : "play"} size={22} color={theme.text} style={p.playing || p.error ? undefined : { marginLeft: 2 }} accessibilityElementsHidden importantForAccessibility="no" />
          </Pressable>
        )}
      </View>
      <View style={{ position: "absolute", left: 0, right: 0, bottom: 0, height: 2, backgroundColor: "rgba(0,0,0,0.06)" }} accessibilityElementsHidden importantForAccessibility="no">
        <View style={{ height: 2, width: `${progress * 100}%`, backgroundColor: theme.text }} />
      </View>
    </Glass>
  );
}
