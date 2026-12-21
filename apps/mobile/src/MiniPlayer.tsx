import { Ionicons } from "@expo/vector-icons";
import { router } from "expo-router";
import { ActivityIndicator, Pressable, Text, View } from "react-native";
import { IconButton } from "./components";
import { Glass } from "./glass";
import { EqBars } from "./motion";
import { usePlayer } from "./player";
import { FONT_JP, FONT_JP_MEDIUM, MINI_PLAYER_H, theme } from "./theme";
import { Artwork, ja } from "./ui";

/**
 * Floating mini player above the tab bar while something is loaded (SPEC 4). Tap opens L02.
 * ADR-0046 2: a floating band of `glassStrong` (radius 28, 56 high); level bars while playing, an accent
 * progress line (one of the few accent marks).
 */
export function MiniPlayer() {
  const p = usePlayer();
  if (!p.current) return null;
  const progress = p.durationSec ? Math.min(1, p.positionSec / p.durationSec) : 0;
  return (
    <Glass strong radius={MINI_PLAYER_H / 2} style={{ marginHorizontal: theme.space(1.5), marginBottom: theme.space(1), height: MINI_PLAYER_H, justifyContent: "center" }}>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 4, paddingLeft: 10, paddingRight: 6 }}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={`再生中：${p.current.title}、${p.current.castName}${p.sleep ? "、スリープタイマー作動中" : ""}。プレイヤーを開く`}
          onPress={() => router.push("/player")}
          style={{ flex: 1, flexDirection: "row", alignItems: "center", gap: 10, minHeight: 44 }}
        >
          <Artwork uri={p.current.artworkUrl} size={40} label="" seed={p.current.title} />
          <View style={{ flex: 1 }}>
            <Text style={{ color: theme.text, fontFamily: FONT_JP_MEDIUM, fontSize: 12, lineHeight: 17 }} numberOfLines={1}>{ja(p.current.title)}</Text>
            {/* A34: a running sleep timer is the moon icon at the end of the line, never cut off with the cast name. */}
            <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
              <Text style={{ flexShrink: 1, color: p.error ? theme.error : theme.soft, fontFamily: FONT_JP, fontSize: 11, lineHeight: 15 }} numberOfLines={1}>
                {p.error ? ja(p.error) : `${ja(p.current.castName)}${p.offline ? "・ダウンロード済み" : ""}`}
              </Text>
              {p.sleep && !p.error ? <Ionicons name="moon-outline" size={12} color={theme.soft} accessibilityElementsHidden importantForAccessibility="no" /> : null}
            </View>
          </View>
          <EqBars color={theme.accent} playing={p.playing} height={14} />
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
            <Ionicons name={p.error ? "refresh" : p.playing ? "pause" : "play"} size={20} color={theme.text} style={p.playing || p.error ? undefined : { marginLeft: 2 }} accessibilityElementsHidden importantForAccessibility="no" />
          </Pressable>
        )}
      </View>
      <View style={{ position: "absolute", left: MINI_PLAYER_H / 2, right: MINI_PLAYER_H / 2, bottom: 0, height: 2, backgroundColor: "rgba(255,255,255,0.14)" }} accessibilityElementsHidden importantForAccessibility="no">
        <View style={{ height: 2, width: `${progress * 100}%`, backgroundColor: theme.accent }} />
      </View>
    </Glass>
  );
}
