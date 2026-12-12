import { Ionicons } from "@expo/vector-icons";
import { type Chapter, CHAPTER_KIND_LABEL, chapterLengths, formatBreakdown, formatClock, formatDuration } from "@mimii/domain";
import { Pressable, Text, View } from "react-native";
import { theme } from "./theme";
import { s, Sub } from "./ui";

const lengthText = (ms: number) => (ms < 60_000 ? "1分未満" : formatDuration(ms));

/**
 * Breakdown of a long track (SPEC 2: ループ/環境音の内訳, ADR-0015). Text only: the kind is a word,
 * not a colour, so it reads the same with VoiceOver / TalkBack. With `onJump`, rows seek the player.
 */
export function ChapterList({ chapters, durationMs, current, onJump }: {
  chapters: Chapter[];
  durationMs: number;
  current?: number;
  onJump?: (ms: number) => void;
}) {
  const lengths = chapterLengths(chapters, durationMs);
  return (
    <View style={{ gap: 2 }}>
      <Text style={[s.body, { fontWeight: "700", marginBottom: 4 }]}>{formatBreakdown(chapters, durationMs)}</Text>
      {chapters.map((c, i) => {
        const active = i === current;
        const label = `${formatClock(c.startMs / 1000)}から、${CHAPTER_KIND_LABEL[c.kind]}、${c.label}、${lengthText(lengths[i] ?? 0)}${active ? "、再生中" : ""}`;
        const row = (
          <View style={{ flexDirection: "row", alignItems: "center", gap: theme.space(1.5), minHeight: theme.minTap }}>
            <Text style={[s.sub, { width: 58, fontVariant: ["tabular-nums"], color: active ? theme.accent : theme.sub }]}>{formatClock(c.startMs / 1000)}</Text>
            <View style={{ flex: 1, gap: 1 }}>
              <Text style={[s.body, { fontWeight: "600", color: active ? theme.accent : theme.text }]} numberOfLines={2}>{c.label}</Text>
              <Sub>{`${CHAPTER_KIND_LABEL[c.kind]}・${lengthText(lengths[i] ?? 0)}`}</Sub>
            </View>
            {active ? <Ionicons name="volume-medium" size={16} color={theme.accent} accessibilityElementsHidden importantForAccessibility="no" /> : null}
          </View>
        );
        return onJump ? (
          <Pressable key={c.startMs} accessibilityRole="button" accessibilityLabel={label} accessibilityHint="この位置から再生します" accessibilityState={{ selected: active }} onPress={() => onJump(c.startMs)}>
            {row}
          </Pressable>
        ) : (
          <View key={c.startMs} accessible accessibilityLabel={label}>{row}</View>
        );
      })}
    </View>
  );
}
