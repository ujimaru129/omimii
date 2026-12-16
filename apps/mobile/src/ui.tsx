import { type CatalogItem, formatDuration, itemLengthLabel, jacketTone, KIND_LABEL } from "@mimii/domain";
import Constants from "expo-constants";
import { Image } from "expo-image";
import type { ReactNode } from "react";
import { ActivityIndicator, Pressable, ScrollView, type StyleProp, StyleSheet, Text, type TextStyle, View, type ViewStyle } from "react-native";
import { theme } from "./theme";

/**
 * Shared UI (SPEC 3, B 誌面). Text uses the system gothic at one weight and scales with the OS setting
 * (allowFontScaling is left on); every pressable is at least 48 high and has an accessibility role/label (T28).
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

/** Outlined pill for small choices; the selected one is filled with ink. */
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

/** Text tabs with an ink underline (H01 種類). Sits on a hairline that runs the full width. */
export function TabStrip<T>({ items, value, onChange, label }: { items: readonly { label: string; value: T }[]; value: T; onChange: (v: T) => void; label: string }) {
  return (
    <View style={{ borderBottomWidth: 1, borderBottomColor: theme.border }}>
      <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: theme.space(2.75), paddingHorizontal: theme.space(2.5) }} accessibilityRole="tablist" accessibilityLabel={label}>
        {items.map((it) => {
          const on = it.value === value;
          return (
            <Pressable
              key={it.label}
              accessibilityRole="tab"
              accessibilityLabel={it.label}
              accessibilityState={{ selected: on }}
              onPress={() => onChange(it.value)}
              style={{ minHeight: 44, justifyContent: "center", borderBottomWidth: 2, borderBottomColor: on ? theme.accent : "transparent", marginBottom: -1 }}
            >
              <Text style={{ fontSize: 14, color: on ? theme.text : theme.muted }}>{it.label}</Text>
            </Pressable>
          );
        })}
      </ScrollView>
    </View>
  );
}

/** Small letter-spaced label above a section or a title (「今週の一本」「単品 · 10分」). */
export function Eyebrow({ children }: { children: ReactNode }) {
  return <Text style={s.eyebrow}>{children}</Text>;
}

/** Section heading with an optional quiet link on the right. */
export function SectionHead({ title, more, onMore }: { title: string; more?: string; onMore?: () => void }) {
  return (
    <View style={{ flexDirection: "row", alignItems: "baseline", justifyContent: "space-between", paddingHorizontal: theme.space(2.5) }}>
      <Text style={s.h2} accessibilityRole="header">{title}</Text>
      {more && onMore ? (
        <Pressable onPress={onMore} accessibilityRole="button" accessibilityLabel={`${title}を${more}`} hitSlop={12}>
          <Text style={[s.sub, { fontSize: 12.5 }]}>{more}</Text>
        </Pressable>
      ) : null}
    </View>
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

const BRAND_LABEL = String(Constants.expoConfig?.extra?.brandName ?? "").toLowerCase();

/**
 * Artwork. Until approved images exist, a typographic jacket is shown (B 誌面): a paper tone from
 * the seed (jacketTone, shared with the web), the title set in type, a hairline and the cast /
 * length. Mid sizes keep only the title, list thumbnails (< 72) only the hairline; casts (round)
 * show the first letter of the name.
 * The type inside is decorative: the image is labelled as a whole (or hidden when label is empty).
 */
export function Artwork({ uri, size, label, seed, round, style, title, caption, meta }: {
  uri: string | null;
  size: number;
  label: string;
  seed?: string;
  round?: boolean;
  style?: StyleProp<ViewStyle>;
  /** text set on the placeholder; defaults to the seed */
  title?: string;
  /** cast name, bottom left (large sizes) */
  caption?: string;
  /** length, bottom right (large sizes) */
  meta?: string;
}) {
  const radius = round ? size / 2 : size >= 160 ? 4 : 3;
  if (uri) {
    return <Image source={{ uri }} style={[{ width: size, height: size, borderRadius: radius, backgroundColor: theme.elevated }, style as object]} accessibilityLabel={label} contentFit="cover" />;
  }
  const key = seed ?? title ?? label;
  const t = jacketTone(key);
  const text = title ?? seed ?? "";
  const a11y = { accessibilityLabel: label || undefined, accessibilityRole: label ? ("image" as const) : undefined, accessible: Boolean(label) };
  if (round) {
    return (
      <View style={[{ width: size, height: size, borderRadius: radius, backgroundColor: t.bg, alignItems: "center", justifyContent: "center", borderWidth: 1, borderColor: t.rule }, style]} {...a11y}>
        <Text style={{ fontSize: Math.round(size * 0.36), color: t.fg }} importantForAccessibility="no" accessibilityElementsHidden>{[...text][0] ?? ""}</Text>
      </View>
    );
  }
  const pad = Math.max(4, Math.round(size * 0.08));
  const box = [{ width: size, height: size, borderRadius: radius, backgroundColor: t.bg, padding: pad, overflow: "hidden" as const }, style];
  if (size < 72) {
    return (
      <View style={[box, { justifyContent: "flex-end" }]} {...a11y}>
        <View style={{ height: 1, backgroundColor: t.rule }} />
      </View>
    );
  }
  if (size < 100) {
    return (
      <View style={[box, { justifyContent: "flex-end" }]} {...a11y}>
        <Text style={{ fontSize: Math.max(9, Math.round(size * 0.17)), lineHeight: Math.max(12, Math.round(size * 0.23)), color: t.fg }} numberOfLines={2} importantForAccessibility="no" accessibilityElementsHidden>{text}</Text>
      </View>
    );
  }
  const small = Math.max(9, Math.round(size * 0.055));
  const titleSize = Math.max(14, Math.round(size * 0.12));
  return (
    <View style={[box, { justifyContent: "space-between" }]} {...a11y}>
      <Text style={{ fontSize: Math.max(9, Math.round(size * 0.058)), letterSpacing: 1.6, color: t.sub }} importantForAccessibility="no" accessibilityElementsHidden numberOfLines={1}>{BRAND_LABEL}</Text>
      <View style={{ gap: Math.round(size * 0.04) }} importantForAccessibility="no-hide-descendants" accessibilityElementsHidden>
        <Text style={{ fontSize: titleSize, lineHeight: Math.round(titleSize * 1.32), color: t.fg }} numberOfLines={3}>{text}</Text>
        {caption || meta ? (
          <View style={{ borderTopWidth: 1, borderTopColor: t.rule, paddingTop: Math.round(size * 0.035), flexDirection: "row", justifyContent: "space-between", gap: 6 }}>
            <Text style={{ fontSize: small, color: t.sub, flexShrink: 1 }} numberOfLines={1}>{caption ?? ""}</Text>
            <Text style={{ fontSize: small, color: t.sub }} numberOfLines={1}>{meta ?? ""}</Text>
          </View>
        ) : null}
      </View>
    </View>
  );
}

function productA11y(p: CatalogItem) {
  if (p.kind === "photobook") return `${p.title}、${p.cast.name}、${KIND_LABEL[p.kind]}、${itemLengthLabel(p)}`;
  return `${p.title}、${p.cast.name}、${KIND_LABEL[p.kind]}、${p.trackCount}本、${formatDuration(p.durationMs)}`;
}

/** Card for horizontal shelves (H01). Store prices are not shown here: they come from the SDK on P01. */
export function ProductTile({ item, onPress, width = 150 }: { item: CatalogItem; onPress: () => void; width?: number }) {
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={productA11y(item)} onPress={onPress} style={({ pressed }) => ({ width, gap: 7, opacity: pressed ? 0.7 : 1 })}>
      <Artwork uri={item.artworkUrl} size={width} label="" seed={item.title} caption={item.cast.name} meta={itemLengthLabel(item)} />
      <Text style={s.tileTitle} numberOfLines={2}>{item.title}</Text>
      <Text style={[s.sub, { fontSize: 12 }]} numberOfLines={1}>{`${item.cast.name} · ${KIND_LABEL[item.kind]}`}</Text>
    </Pressable>
  );
}

/** Row for lists (H02, C01). */
export function ProductRow({ item, onPress }: { item: CatalogItem; onPress: () => void }) {
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={productA11y(item)} onPress={onPress} style={({ pressed }) => [s.row, pressed && { opacity: 0.7 }]}>
      <Artwork uri={item.artworkUrl} size={56} label="" seed={item.title} />
      <View style={{ flex: 1, gap: 2 }}>
        <Text style={s.body} numberOfLines={1}>{item.title}</Text>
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
  display: { color: theme.text, fontSize: theme.font.display, lineHeight: Math.round(theme.font.display * 1.3) },
  h1: { color: theme.text, fontSize: theme.font.h1, lineHeight: Math.round(theme.font.h1 * 1.3) },
  h2: { color: theme.text, fontSize: theme.font.h2, lineHeight: Math.round(theme.font.h2 * 1.35) },
  body: { color: theme.text, fontSize: theme.font.body, lineHeight: 22 },
  sub: { color: theme.sub, fontSize: theme.font.small, lineHeight: 19 },
  eyebrow: { color: theme.sub, fontSize: 11.5, letterSpacing: 1.6 },
  tileTitle: { color: theme.text, fontSize: 14, lineHeight: 19 },
  btn: { minHeight: theme.minTap, borderRadius: theme.radius, paddingHorizontal: theme.space(3), alignItems: "center", justifyContent: "center" },
  btnPrimary: { backgroundColor: theme.accent },
  btnLight: { backgroundColor: theme.accent },
  btnSecondary: { backgroundColor: theme.card, borderWidth: 1, borderColor: theme.border },
  btnText: { fontSize: theme.font.body },
  chip: { minHeight: 36, paddingHorizontal: 14, borderRadius: 999, borderWidth: 1, borderColor: theme.border, backgroundColor: "transparent", justifyContent: "center" },
  chipOn: { backgroundColor: theme.accent, borderColor: theme.accent },
  chipText: { color: theme.text, fontSize: theme.font.small },
  state: { padding: theme.space(4), alignItems: "center", gap: theme.space(2) },
  row: { flexDirection: "row", gap: theme.space(1.5), alignItems: "center", paddingVertical: 6, minHeight: 64 },
  card: { backgroundColor: theme.card, borderRadius: theme.radiusLg, borderWidth: 1, borderColor: theme.border, padding: theme.space(2), gap: theme.space(1) },
  /** kept for call sites; B has no drop shadows (paper, hairlines) */
  shadow: {},
  input: {
    minHeight: theme.minTap, borderRadius: theme.radius, backgroundColor: theme.card, color: theme.text, paddingHorizontal: theme.space(2),
    fontSize: 16, borderWidth: 1, borderColor: theme.border,
  },
  rule: { height: 1, backgroundColor: theme.border },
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
