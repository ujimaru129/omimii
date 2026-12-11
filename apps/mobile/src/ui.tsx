import type { CatalogItem } from "@mimii/domain";
import { Image } from "expo-image";
import type { ReactNode } from "react";
import { ActivityIndicator, Pressable, type StyleProp, StyleSheet, Text, View, type ViewStyle } from "react-native";
import { formatDuration, KIND_LABEL } from "@mimii/domain";
import { theme } from "./theme";

/**
 * Shared UI (SPEC 3). Text uses the system font and scales with the OS setting (allowFontScaling is
 * left on); every pressable is at least 48 high and has an accessibility role/label (T28).
 */

export function H1({ children }: { children: ReactNode }) {
  return <Text accessibilityRole="header" style={s.h1}>{children}</Text>;
}
export function H2({ children }: { children: ReactNode }) {
  return <Text accessibilityRole="header" style={s.h2}>{children}</Text>;
}
export function Body({ children, style }: { children: ReactNode; style?: StyleProp<import("react-native").TextStyle> }) {
  return <Text style={[s.body, style]}>{children}</Text>;
}
export function Sub({ children, numberOfLines }: { children: ReactNode; numberOfLines?: number }) {
  return <Text style={s.sub} numberOfLines={numberOfLines}>{children}</Text>;
}

export function Button(props: {
  label: string;
  onPress: () => void;
  kind?: "primary" | "secondary";
  /** destructive confirm (退会など): red fill */
  danger?: boolean;
  disabled?: boolean;
  busy?: boolean;
  accessibilityHint?: string;
  style?: StyleProp<ViewStyle>;
}) {
  const primary = (props.kind ?? "primary") === "primary";
  const disabled = props.disabled || props.busy;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={props.label}
      accessibilityHint={props.accessibilityHint}
      accessibilityState={{ disabled: Boolean(disabled), busy: Boolean(props.busy) }}
      disabled={disabled}
      onPress={props.onPress}
      style={({ pressed }) => [s.btn, primary ? s.btnPrimary : s.btnSecondary, props.danger ? { backgroundColor: theme.error, borderColor: theme.error } : null, (pressed || disabled) && { opacity: 0.6 }, props.style]}
    >
      {props.busy ? (
        <ActivityIndicator color={primary ? theme.onAccent : theme.text} />
      ) : (
        <Text style={[s.btnText, { color: primary || props.danger ? theme.onAccent : theme.text }]}>{props.label}</Text>
      )}
    </Pressable>
  );
}

export function Chip({ label, selected, onPress }: { label: string; selected: boolean; onPress: () => void }) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ selected }}
      onPress={onPress}
      style={[s.chip, selected && s.chipOn]}
    >
      <Text style={[s.chipText, selected && { color: theme.onAccent }]}>{label}</Text>
    </Pressable>
  );
}

export function StateView({ loading, error, empty, onRetry }: { loading?: boolean; error?: string | null; empty?: string; onRetry?: () => void }) {
  if (error) {
    return (
      <View style={s.state} accessibilityLiveRegion="polite">
        <Text style={[s.body, { color: theme.error, textAlign: "center" }]}>{error}</Text>
        {onRetry ? <Button label="再試行" kind="secondary" onPress={onRetry} /> : null}
      </View>
    );
  }
  if (loading) {
    return (
      <View style={s.state}>
        <ActivityIndicator color={theme.accent} accessibilityLabel="読み込み中" />
      </View>
    );
  }
  if (empty) {
    return (
      <View style={s.state}>
        <Text style={[s.sub, { textAlign: "center" }]}>{empty}</Text>
      </View>
    );
  }
  return null;
}

/**
 * Artwork. Until approved images exist, a placeholder with a sound-ripple motif is shown, tinted
 * deterministically from the seed so neighbouring tiles stay distinguishable.
 */
const TINTS: [string, string][] = [
  ["#2C2640", "#B9A6FF"],
  ["#232C40", "#8FB5FF"],
  ["#243636", "#86D1C0"],
  ["#3A2832", "#F2A6C4"],
  ["#36301F", "#E8C98A"],
];
export function Artwork({ uri, size, label, seed }: { uri: string | null; size: number; label: string; seed?: string }) {
  const radius = size >= 160 ? 20 : 12;
  if (uri) {
    return <Image source={{ uri }} style={{ width: size, height: size, borderRadius: radius, backgroundColor: theme.card }} accessibilityLabel={label} contentFit="cover" />;
  }
  let h = 0;
  for (const ch of seed ?? label) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  const [bg, fg] = TINTS[h % TINTS.length] ?? ["#2C2640", "#B9A6FF"];
  // ripple origin moves with the seed (one of four positions)
  const corner = (h >>> 3) % 4;
  const ox = (corner % 2 ? 0.71 : 0.29) * size;
  const oy = (corner < 2 ? 0.69 : 0.31) * size;
  return (
    <View
      style={{ width: size, height: size, borderRadius: radius, backgroundColor: bg, overflow: "hidden" }}
      accessibilityLabel={label || undefined}
      accessible={Boolean(label)}
    >
      {[0.18, 0.42, 0.7, 1.0].map((r, i) => {
        const d = r * size * 1.3;
        return (
          <View
            key={r}
            style={{
              position: "absolute", left: ox - d / 2, top: oy - d / 2, width: d, height: d, borderRadius: d / 2,
              borderWidth: Math.max(1, size / 90), borderColor: fg, opacity: 0.55 - i * 0.12,
              backgroundColor: i === 0 ? fg : "transparent",
            }}
          />
        );
      })}
    </View>
  );
}

function productA11y(p: CatalogItem) {
  return `${p.title}、${p.cast.name}、${KIND_LABEL[p.kind]}、${p.trackCount}本、${formatDuration(p.durationMs)}`;
}

/** Card for horizontal shelves (H01). Store prices are not shown here: they come from the SDK on P01. */
export function ProductTile({ item, onPress }: { item: CatalogItem; onPress: () => void }) {
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={productA11y(item)} onPress={onPress} style={{ width: 148, gap: 6 }}>
      <Artwork uri={item.artworkUrl} size={148} label="" seed={item.title} />
      <Text style={s.body} numberOfLines={2}>{item.title}</Text>
      <Sub numberOfLines={1}>{`${item.cast.name}・${formatDuration(item.durationMs)}`}</Sub>
    </Pressable>
  );
}

/** Row for lists (H02, C01). */
export function ProductRow({ item, onPress }: { item: CatalogItem; onPress: () => void }) {
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={productA11y(item)} onPress={onPress} style={s.row}>
      <Artwork uri={item.artworkUrl} size={64} label="" seed={item.title} />
      <View style={{ flex: 1, gap: 4 }}>
        <Text style={s.body} numberOfLines={2}>{item.title}</Text>
        <Sub numberOfLines={1}>{`${item.cast.name}・${KIND_LABEL[item.kind]}・${formatDuration(item.durationMs)}`}</Sub>
        {item.tags.length ? <Sub numberOfLines={1}>{item.tags.map((t) => `#${t}`).join(" ")}</Sub> : null}
      </View>
    </Pressable>
  );
}

export function Card({ children, style }: { children: ReactNode; style?: StyleProp<ViewStyle> }) {
  return <View style={[s.card, style]}>{children}</View>;
}

export const s = StyleSheet.create({
  screen: { flex: 1, backgroundColor: theme.bg },
  pad: { padding: theme.space(2), gap: theme.space(2) },
  h1: { color: theme.text, fontSize: theme.font.h1, fontWeight: "700" },
  h2: { color: theme.text, fontSize: theme.font.h2, fontWeight: "700" },
  body: { color: theme.text, fontSize: theme.font.body },
  sub: { color: theme.sub, fontSize: theme.font.small },
  btn: { minHeight: theme.minTap, borderRadius: theme.radius, paddingHorizontal: theme.space(3), alignItems: "center", justifyContent: "center" },
  btnPrimary: { backgroundColor: theme.accent },
  btnSecondary: { backgroundColor: theme.card, borderWidth: 1, borderColor: theme.border },
  btnText: { fontSize: theme.font.body, fontWeight: "600" },
  chip: { minHeight: 44, paddingHorizontal: theme.space(2), borderRadius: 22, backgroundColor: theme.card, justifyContent: "center", borderWidth: 1, borderColor: theme.border },
  chipOn: { backgroundColor: theme.accent, borderColor: theme.accent },
  chipText: { color: theme.text, fontSize: theme.font.small, fontWeight: "600" },
  state: { padding: theme.space(4), alignItems: "center", gap: theme.space(2) },
  row: { flexDirection: "row", gap: theme.space(2), alignItems: "center", paddingVertical: theme.space(1), minHeight: 72 },
  card: { backgroundColor: theme.card, borderRadius: theme.radius, padding: theme.space(2), gap: theme.space(1) },
  input: {
    minHeight: theme.minTap, borderRadius: 12, backgroundColor: theme.card, color: theme.text, paddingHorizontal: theme.space(2),
    fontSize: theme.font.body, borderWidth: 1, borderColor: theme.border,
  },
});

/** Shown instead of account-only content for guests (F01, L01). */
export function LoginPrompt({ message, onLogin }: { message: string; onLogin: () => void }) {
  return (
    <View style={s.state}>
      <Text style={[s.body, { textAlign: "center" }]}>{message}</Text>
      <Button label="ログイン" onPress={onLogin} />
    </View>
  );
}
