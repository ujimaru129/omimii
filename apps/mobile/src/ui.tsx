import { artTint, type CatalogItem, formatDuration, itemLengthLabel, KIND_LABEL } from "@mimii/domain";
import { Image } from "expo-image";
import type { ReactNode } from "react";
import { ActivityIndicator, Pressable, type StyleProp, StyleSheet, Text, type TextStyle, View, type ViewStyle } from "react-native";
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
export function Body({ children, style }: { children: ReactNode; style?: StyleProp<TextStyle> }) {
  return <Text style={[s.body, style]}>{children}</Text>;
}
export function Sub({ children, numberOfLines }: { children: ReactNode; numberOfLines?: number }) {
  return <Text style={s.sub} numberOfLines={numberOfLines}>{children}</Text>;
}

export function Button(props: {
  label: string;
  onPress: () => void;
  kind?: "primary" | "secondary" | "light";
  /** destructive confirm (退会など): red fill */
  danger?: boolean;
  disabled?: boolean;
  busy?: boolean;
  accessibilityHint?: string;
  style?: StyleProp<ViewStyle>;
}) {
  const kind = props.kind ?? "primary";
  const filled = kind !== "secondary" || props.danger;
  const disabled = props.disabled || props.busy;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={props.label}
      accessibilityHint={props.accessibilityHint}
      accessibilityState={{ disabled: Boolean(disabled), busy: Boolean(props.busy) }}
      disabled={disabled}
      onPress={props.onPress}
      style={({ pressed }) => [
        s.btn,
        kind === "primary" ? s.btnPrimary : kind === "light" ? s.btnLight : s.btnSecondary,
        props.danger ? { backgroundColor: theme.error, borderColor: theme.error } : null,
        disabled ? { opacity: 0.45 } : pressed ? { opacity: 0.8, transform: [{ scale: 0.98 }] } : null,
        props.style,
      ]}
    >
      {props.busy ? (
        <ActivityIndicator color={filled ? theme.onAccent : theme.text} />
      ) : (
        <Text style={[s.btnText, { color: filled ? theme.onAccent : theme.text }]}>{props.label}</Text>
      )}
    </Pressable>
  );
}

export function Chip({ label, selected, onPress, a11yLabel }: { label: string; selected: boolean; onPress: () => void; a11yLabel?: string }) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={a11yLabel ?? label}
      accessibilityState={{ selected }}
      onPress={onPress}
      hitSlop={6}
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
 * from the seed with the same palette as the web (artTint), so a work looks the same everywhere.
 */
export function Artwork({ uri, size, label, seed, round, style }: { uri: string | null; size: number; label: string; seed?: string; round?: boolean; style?: StyleProp<ViewStyle> }) {
  const radius = round ? size / 2 : size >= 160 ? 6 : 4;
  if (uri) {
    return <Image source={{ uri }} style={[{ width: size, height: size, borderRadius: radius, backgroundColor: theme.card }, style as object]} accessibilityLabel={label} contentFit="cover" />;
  }
  const t = artTint(seed ?? label);
  const ox = t.ox * size;
  const oy = t.oy * size;
  return (
    <View
      style={[{ width: size, height: size, borderRadius: radius, backgroundColor: t.bg, overflow: "hidden" }, style]}
      accessibilityLabel={label || undefined}
      accessibilityRole={label ? "image" : undefined}
      accessible={Boolean(label)}
    >
      {[0.16, 0.4, 0.66, 0.94, 1.24].map((r, i) => {
        const d = r * size * 1.3;
        return (
          <View
            key={r}
            style={{
              position: "absolute", left: ox - d / 2, top: oy - d / 2, width: d, height: d, borderRadius: d / 2,
              borderWidth: Math.max(1, size / 110), borderColor: t.fg, opacity: 0.62 - i * 0.12,
              backgroundColor: i === 0 ? t.fg : "transparent",
            }}
          />
        );
      })}
    </View>
  );
}

function productA11y(p: CatalogItem) {
  if (p.kind === "photobook") return `${p.title}、${p.cast.name}、${KIND_LABEL[p.kind]}、${itemLengthLabel(p)}`;
  return `${p.title}、${p.cast.name}、${KIND_LABEL[p.kind]}、${p.trackCount}本、${formatDuration(p.durationMs)}`;
}

/** Card for horizontal shelves (H01). Store prices are not shown here: they come from the SDK on P01. */
export function ProductTile({ item, onPress }: { item: CatalogItem; onPress: () => void }) {
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={productA11y(item)} onPress={onPress} style={({ pressed }) => ({ width: 150, gap: 8, opacity: pressed ? 0.7 : 1 })}>
      <Artwork uri={item.artworkUrl} size={150} label="" seed={item.title} style={s.shadow} />
      <Text style={s.tileTitle} numberOfLines={2}>{item.title}</Text>
      <Text style={s.sub} numberOfLines={1}>{`${KIND_LABEL[item.kind]}・${item.cast.name}`}</Text>
    </Pressable>
  );
}

/** Row for lists (H02, C01). */
export function ProductRow({ item, onPress }: { item: CatalogItem; onPress: () => void }) {
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={productA11y(item)} onPress={onPress} style={({ pressed }) => [s.row, pressed && { opacity: 0.7 }]}>
      <Artwork uri={item.artworkUrl} size={56} label="" seed={item.title} />
      <View style={{ flex: 1, gap: 2 }}>
        <Text style={[s.body, { fontWeight: "600" }]} numberOfLines={1}>{item.title}</Text>
        <Text style={s.sub} numberOfLines={1}>{`${KIND_LABEL[item.kind]}・${item.cast.name}・${itemLengthLabel(item)}`}</Text>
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
  display: { color: theme.text, fontSize: theme.font.display, fontWeight: "700" },
  h1: { color: theme.text, fontSize: theme.font.h1, fontWeight: "700" },
  h2: { color: theme.text, fontSize: theme.font.h2, fontWeight: "700" },
  body: { color: theme.text, fontSize: theme.font.body },
  sub: { color: theme.sub, fontSize: theme.font.small },
  tileTitle: { color: theme.text, fontSize: 14, fontWeight: "700", lineHeight: 19 },
  btn: { minHeight: theme.minTap, borderRadius: 999, paddingHorizontal: theme.space(3), alignItems: "center", justifyContent: "center" },
  btnPrimary: { backgroundColor: theme.accent },
  btnLight: { backgroundColor: theme.text },
  btnSecondary: { backgroundColor: "transparent", borderWidth: 1, borderColor: "rgba(255,255,255,0.4)" },
  btnText: { fontSize: theme.font.body, fontWeight: "700" },
  chip: { minHeight: 36, paddingHorizontal: 14, borderRadius: 999, backgroundColor: theme.elevated, justifyContent: "center" },
  chipOn: { backgroundColor: theme.accent },
  chipText: { color: theme.text, fontSize: theme.font.small, fontWeight: "700" },
  state: { padding: theme.space(4), alignItems: "center", gap: theme.space(2) },
  row: { flexDirection: "row", gap: theme.space(1.5), alignItems: "center", paddingVertical: 6, minHeight: 64 },
  card: { backgroundColor: theme.card, borderRadius: theme.radiusLg, padding: theme.space(2), gap: theme.space(1) },
  shadow: { shadowColor: "#000", shadowOpacity: 0.5, shadowRadius: 16, shadowOffset: { width: 0, height: 8 }, elevation: 8 },
  input: {
    minHeight: theme.minTap, borderRadius: 6, backgroundColor: theme.elevated, color: theme.text, paddingHorizontal: theme.space(2),
    fontSize: 16, borderWidth: 1, borderColor: "#4A4A57",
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
