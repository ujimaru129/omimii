import { Ionicons } from "@expo/vector-icons";
import { type Chapter, CHAPTER_KIND_LABEL, chapterBreakdown, chapterLengths, formatBreakdown, formatClock, formatDuration } from "@mimii/domain";
import { Pressable, Text, View } from "react-native";
import { FONT_JP_BOLD, FONT_NUM_MEDIUM, onArt, theme } from "./theme";
import { s } from "./ui";

const lengthText = (ms: number) => (ms < 60_000 ? "1分未満" : formatDuration(ms));

/**
 * Breakdown of a long track (SPEC 2: ループ/環境音の内訳, ADR-0015). Text only: the kind is a word,
 * not a colour, so it reads the same with VoiceOver / TalkBack. With `onJump`, rows seek the player.
 */
export function ChapterList({ chapters, durationMs, current, onJump, art }: {
  chapters: Chapter[];
  durationMs: number;
  current?: number;
  onJump?: (ms: number) => void;
  /** on the work's colour: white text */
  art?: boolean;
}) {
  const lengths = chapterLengths(chapters, durationMs);
  const c = art ? { text: onArt.text, sub: onArt.sub, on: onArt.text, soft: onArt.soft } : { text: theme.text, sub: theme.sub, on: theme.text, soft: theme.soft };
  return (
    <View style={{ gap: 2 }}>
      {/* each kind stays on one line ("環境音 約1時間30分" never splits before 分) */}
      <View style={{ flexDirection: "row", flexWrap: "wrap", columnGap: theme.space(1.5), rowGap: 2, marginBottom: 4 }} accessible accessibilityLabel={formatBreakdown(chapters, durationMs)}>
        {chapterBreakdown(chapters, durationMs).map((b) => (
          <Text key={b.kind} style={[s.sub, { color: c.soft }]}>{`${CHAPTER_KIND_LABEL[b.kind]} 約${lengthText(b.ms)}`}</Text>
        ))}
      </View>
      {chapters.map((ch, i) => {
        const active = i === current;
        const label = `${formatClock(ch.startMs / 1000)}から、${CHAPTER_KIND_LABEL[ch.kind]}、${ch.label}、${lengthText(lengths[i] ?? 0)}${active ? "、再生中" : ""}`;
        const row = (
          <View style={{ flexDirection: "row", alignItems: "center", gap: theme.space(1.5), minHeight: theme.minTap }}>
            <Text style={[s.sub, { width: 52, fontFamily: FONT_NUM_MEDIUM, fontSize: 11, fontVariant: ["tabular-nums"], color: active ? c.on : c.sub }]}>{formatClock(ch.startMs / 1000)}</Text>
            <View style={{ flex: 1, gap: 1 }}>
              <Text style={[s.rowTitle, { fontSize: 14, color: active ? c.on : c.text }, active ? { fontFamily: FONT_JP_BOLD } : null]} numberOfLines={2}>{ch.label}</Text>
              <Text style={[s.meta, { color: c.sub }]}>{`${CHAPTER_KIND_LABEL[ch.kind]}・${lengthText(lengths[i] ?? 0)}`}</Text>
            </View>
            {active ? <Ionicons name="volume-medium" size={16} color={c.on} accessibilityElementsHidden importantForAccessibility="no" /> : null}
          </View>
        );
        return onJump ? (
          <Pressable key={ch.startMs} accessibilityRole="button" accessibilityLabel={label} accessibilityHint="この位置から再生します" accessibilityState={{ selected: active }} onPress={() => onJump(ch.startMs)}>
            {row}
          </Pressable>
        ) : (
          <View key={ch.startMs} accessible accessibilityLabel={label}>{row}</View>
        );
      })}
    </View>
  );
}
