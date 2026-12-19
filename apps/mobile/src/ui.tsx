import { Ionicons } from "@expo/vector-icons";
import { type CatalogItem, formatDuration, itemLengthLabel, jacketTone, KIND_LABEL, KIND_LABEL_EN } from "@mimii/domain";
import Constants from "expo-constants";
import { Image } from "expo-image";
import { LinearGradient } from "expo-linear-gradient";
import type { ReactNode } from "react";
import { ActivityIndicator, Platform, Pressable, ScrollView, type StyleProp, StyleSheet, Text, type TextStyle, View, type ViewStyle } from "react-native";
import { BeamEdge, KenBurns, NudgeDisc } from "./motion";
import { FONT_JP, FONT_LATIN, night, theme } from "./theme";

/**
 * Shared UI (SPEC 3, D: C 誌面 + B ナイト, ADR-0030). Text uses the bundled Noto Sans JP at one weight
 * (short English labels: Jost) and scales with the OS setting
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
              <Text style={{ fontFamily: FONT_JP, fontSize: 14, color: on ? theme.text : theme.muted }}>{it.label}</Text>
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
          <Text style={[s.sub, { fontFamily: FONT_JP, fontSize: 12.5 }]}>{more}</Text>
        </Pressable>
      ) : null}
    </View>
  );
}

/** Height of the frosted header over the work and cast pages (native stack: iOS 44, Android 56, web 64), without the status bar. */
export const FROSTED_HEADER_H = Platform.OS === "web" ? 64 : Platform.OS === "android" ? 56 : 44;

export function StateView({ loading, error, empty, onRetry, onHome }: { loading?: boolean; error?: string | null; empty?: string; onRetry?: () => void; onHome?: () => void }) {
  if (error) {
    return (
      <View style={s.state} accessibilityLiveRegion="polite">
        <Text style={[s.body, { color: theme.error, textAlign: "center" }]}>{error}</Text>
        {onRetry ? <Button label="再試行" kind="secondary" onPress={onRetry} /> : null}
        {onHome ? <Button label="ホームへ" kind="secondary" onPress={onHome} /> : null}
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
  const radius = round ? size / 2 : theme.radiusPhoto;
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
        <Text style={{ fontFamily: FONT_JP, fontSize: Math.round(size * 0.36), color: t.fg }} importantForAccessibility="no" accessibilityElementsHidden>{[...text][0] ?? ""}</Text>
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
        <Text style={{ fontFamily: FONT_JP, fontSize: Math.max(9, Math.round(size * 0.17)), lineHeight: Math.max(12, Math.round(size * 0.23)), color: t.fg }} numberOfLines={2} importantForAccessibility="no" accessibilityElementsHidden>{text}</Text>
      </View>
    );
  }
  const small = Math.max(9, Math.round(size * 0.055));
  const titleSize = Math.max(14, Math.round(size * 0.12));
  return (
    <View style={[box, { justifyContent: "space-between" }]} {...a11y}>
      <Text style={{ fontFamily: FONT_JP, fontSize: Math.max(9, Math.round(size * 0.058)), letterSpacing: 1.6, color: t.sub }} importantForAccessibility="no" accessibilityElementsHidden numberOfLines={1}>{BRAND_LABEL}</Text>
      <View style={{ gap: Math.round(size * 0.04) }} importantForAccessibility="no-hide-descendants" accessibilityElementsHidden>
        <Text style={{ fontFamily: FONT_JP, fontSize: titleSize, lineHeight: Math.round(titleSize * 1.32), color: t.fg }} numberOfLines={3}>{text}</Text>
        {caption || meta ? (
          <View style={{ borderTopWidth: 1, borderTopColor: t.rule, paddingTop: Math.round(size * 0.035), flexDirection: "row", justifyContent: "space-between", gap: 6 }}>
            <Text style={{ fontFamily: FONT_JP, fontSize: small, color: t.sub, flexShrink: 1 }} numberOfLines={1}>{caption ?? ""}</Text>
            <Text style={{ fontFamily: FONT_JP, fontSize: small, color: t.sub }} numberOfLines={1}>{meta ?? ""}</Text>
          </View>
        ) : null}
      </View>
    </View>
  );
}


/** Short English label in Latin type, letter-spaced (「NEW RELEASE」「PREVIEW」). Decorative by default. */
export function EnLabel({ children, color, size = 10.5, spacing = 2.6, readable }: { children: string; color?: string; size?: number; spacing?: number; readable?: boolean }) {
  return (
    <Text
      style={{ fontFamily: FONT_LATIN, fontSize: size, letterSpacing: spacing, color: color ?? theme.sub, textTransform: "uppercase" }}
      {...(readable ? {} : { accessibilityElementsHidden: true, importantForAccessibility: "no" as const })}
      numberOfLines={1}
    >
      {children}
    </Text>
  );
}

/** Section heading: Japanese title with a quiet English label beside it, link on the right. */
export function SectionHeadEn({ title, en, more, onMore }: { title: string; en?: string; more?: string; onMore?: () => void }) {
  return (
    <View style={{ flexDirection: "row", alignItems: "baseline", gap: 10, paddingHorizontal: theme.space(2.5) }}>
      <Text style={[s.h2, { fontSize: 18, lineHeight: 24 }]} accessibilityRole="header">{title}</Text>
      {en ? <EnLabel>{en}</EnLabel> : null}
      {more && onMore ? (
        <Pressable onPress={onMore} accessibilityRole="button" accessibilityLabel={`${title}を${more}`} hitSlop={12} style={{ marginLeft: "auto" }}>
          <Text style={[s.sub, { fontSize: 12.5 }]}>{more}</Text>
        </Pressable>
      ) : null}
    </View>
  );
}

/**
 * Photo card (C 誌面): the jacket fills the card, a dark scrim at the bottom carries the English
 * kind label, the title and cast / length. Without an image, the paper tone and the title stand in.
 * `badge`: NEW (lime) or 写真集 (ink). The whole card is one button with a spoken summary.
 */
export function PhotoCard({ item, width, height, onPress, badge, motion, titleSize = 14, a11yPrefix }: {
  item: CatalogItem;
  width: number | `${number}%`;
  height: number;
  onPress: () => void;
  badge?: "new" | "photobook" | null;
  motion?: boolean;
  titleSize?: number;
  a11yPrefix?: string;
}) {
  const tone = jacketTone(item.title);
  const photo = Boolean(item.artworkUrl);
  const fg = photo ? theme.onAccent : tone.fg;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`${a11yPrefix ? `${a11yPrefix}、` : ""}${badge === "new" ? "新着、" : ""}${productA11y(item)}`}
      onPress={onPress}
      style={({ pressed }) => ({ width, height, borderRadius: theme.radiusPhoto, overflow: "hidden", backgroundColor: photo ? theme.elevated : tone.bg, opacity: pressed ? 0.82 : 1, transform: [{ scale: pressed ? 0.985 : 1 }] })}
    >
      {item.artworkUrl ? (motion ? <KenBurns uri={item.artworkUrl} /> : <Image source={{ uri: item.artworkUrl }} style={{ position: "absolute", top: 0, left: 0, right: 0, bottom: 0 }} contentFit="cover" />) : null}
      {photo ? <LinearGradient colors={["rgba(0,0,0,0)", "rgba(0,0,0,0.72)"]} locations={[0.42, 1]} style={{ position: "absolute", top: 0, left: 0, right: 0, bottom: 0 }} /> : null}
      {badge === "new" ? (
        <View style={{ position: "absolute", left: 10, top: 10, height: 22, paddingHorizontal: 8, justifyContent: "center", backgroundColor: theme.lime }}>
          <EnLabel color={theme.text} size={10.5} spacing={1.6}>NEW</EnLabel>
        </View>
      ) : badge === "photobook" ? (
        <View style={{ position: "absolute", right: 10, top: 10, height: 22, paddingHorizontal: 8, justifyContent: "center", backgroundColor: theme.text }}>
          <Text style={{ fontFamily: FONT_JP, fontSize: 10.5, color: theme.onAccent }} accessibilityElementsHidden importantForAccessibility="no">写真集</Text>
        </View>
      ) : null}
      <View style={{ position: "absolute", left: 12, right: 12, bottom: 11, gap: 2 }} accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
        <EnLabel color={photo ? "rgba(248,246,239,0.86)" : tone.sub} size={10} spacing={2.2}>{KIND_LABEL_EN[item.kind]}</EnLabel>
        <Text style={{ fontFamily: FONT_JP, fontSize: titleSize, lineHeight: Math.round(titleSize * 1.36), color: fg }} numberOfLines={2}>{item.title}</Text>
        <Text style={{ fontFamily: FONT_JP, fontSize: 11, lineHeight: 15, color: photo ? "rgba(248,246,239,0.84)" : tone.sub }} numberOfLines={1}>{`${item.cast.name} · ${itemLengthLabel(item)}`}</Text>
      </View>
    </Pressable>
  );
}

/**
 * Primary action (ink pill, lime arrow disc that nudges): 「購入へ進む PURCHASE」.
 * On night the pill is paper with ink text.
 */
export function PrimaryCta({ label, en, sub, onPress, disabled, busy, tone = "paper", accessibilityHint, icon = "arrow-forward" }: {
  label: string;
  en?: string;
  sub?: string;
  onPress: () => void;
  disabled?: boolean;
  busy?: boolean;
  tone?: "paper" | "night";
  accessibilityHint?: string;
  icon?: keyof typeof Ionicons.glyphMap;
}) {
  const bg = tone === "night" ? night.text : theme.text;
  const fg = tone === "night" ? night.bg : theme.onAccent;
  const off = Boolean(disabled || busy);
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityHint={accessibilityHint}
      accessibilityState={{ disabled: off, busy: Boolean(busy) }}
      disabled={off}
      onPress={onPress}
      style={({ pressed }) => ({ minHeight: 60, borderRadius: 30, backgroundColor: bg, flexDirection: "row", alignItems: "center", paddingLeft: 24, paddingRight: 9, opacity: disabled ? 0.45 : 1, transform: [{ scale: pressed ? 0.98 : 1 }] })}
    >
      <View style={{ flex: 1, paddingVertical: 8 }}>
        <View style={{ flexDirection: "row", alignItems: "baseline", gap: 10 }}>
          <Text style={{ fontFamily: FONT_JP, fontSize: 16, letterSpacing: 0.8, color: fg }} numberOfLines={1}>{label}</Text>
          {en ? <EnLabel color={tone === "night" ? "#55534F" : "rgba(248,246,239,0.72)"} size={10.5}>{en}</EnLabel> : null}
        </View>
        {sub ? <Text style={{ fontFamily: FONT_JP, fontSize: 11, color: tone === "night" ? "#55534F" : "rgba(248,246,239,0.74)" }} numberOfLines={1}>{sub}</Text> : null}
      </View>
      {busy ? (
        <View style={{ width: 42, height: 42, alignItems: "center", justifyContent: "center" }}><ActivityIndicator color={fg} /></View>
      ) : (
        <NudgeDisc color={theme.lime} size={42} run={!disabled}>
          <Ionicons name={icon} size={20} color={theme.text} accessibilityElementsHidden importantForAccessibility="no" />
        </NudgeDisc>
      )}
    </Pressable>
  );
}

/**
 * Secondary action with the running-light edge (「試聴する PREVIEW」): outlined arrow (or play/pause)
 * disc on the right, optional detail text before it.
 */
export function BeamButton({ label, en, detail, onPress, tone = "paper", icon = "arrow-forward", accessibilityLabel, accessibilityHint, leading }: {
  label: string;
  en?: string;
  detail?: string;
  onPress: () => void;
  tone?: "paper" | "night";
  icon?: keyof typeof Ionicons.glyphMap;
  accessibilityLabel?: string;
  accessibilityHint?: string;
  leading?: ReactNode;
}) {
  const ink = tone === "night" ? night.text : theme.text;
  const fill = tone === "night" ? "#151517" : theme.bg;
  const subc = tone === "night" ? night.sub : theme.sub;
  return (
    <BeamEdge height={58} ring={ink} fill={fill}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={accessibilityLabel ?? label}
        accessibilityHint={accessibilityHint}
        onPress={onPress}
        style={({ pressed }) => ({ flex: 1, flexDirection: "row", alignItems: "center", paddingLeft: 22, paddingRight: 8, gap: 10, opacity: pressed ? 0.75 : 1 })}
      >
        {leading}
        <Text style={{ fontFamily: FONT_JP, fontSize: 15, letterSpacing: 0.8, color: ink }} numberOfLines={1}>{label}</Text>
        {en ? <EnLabel color={subc}>{en}</EnLabel> : null}
        {detail ? <Text style={{ fontFamily: FONT_JP, fontSize: 12.5, color: subc, marginLeft: "auto" }} numberOfLines={1}>{detail}</Text> : <View style={{ flex: 1 }} />}
        <View style={{ width: 40, height: 40, borderRadius: 20, borderWidth: 1.5, borderColor: ink, alignItems: "center", justifyContent: "center" }}>
          <Ionicons name={icon} size={icon === "arrow-forward" ? 19 : 17} color={ink} accessibilityElementsHidden importantForAccessibility="no" />
        </View>
      </Pressable>
    </BeamEdge>
  );
}

function productA11y(p: CatalogItem) {
  if (p.kind === "photobook") return `${p.title}、${p.cast.name}、${KIND_LABEL[p.kind]}、${itemLengthLabel(p)}`;
  return `${p.title}、${p.cast.name}、${KIND_LABEL[p.kind]}、${p.trackCount}本、${formatDuration(p.durationMs)}`;
}

/** Card for horizontal shelves (H01): a 4:5 photo card. Store prices are not shown here: they come from the SDK on P01. */
export function ProductTile({ item, onPress, width = 150 }: { item: CatalogItem; onPress: () => void; width?: number }) {
  return <PhotoCard item={item} width={width} height={Math.round(width * 1.25)} onPress={onPress} badge={item.kind === "photobook" || item.kind === "premium" ? "photobook" : null} />;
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
  display: { color: theme.text, fontFamily: FONT_JP, fontSize: theme.font.display, lineHeight: Math.round(theme.font.display * 1.3) },
  h1: { color: theme.text, fontFamily: FONT_JP, fontSize: theme.font.h1, lineHeight: Math.round(theme.font.h1 * 1.3) },
  h2: { color: theme.text, fontFamily: FONT_JP, fontSize: theme.font.h2, lineHeight: Math.round(theme.font.h2 * 1.35) },
  body: { color: theme.text, fontFamily: FONT_JP, fontSize: theme.font.body, lineHeight: 22 },
  sub: { color: theme.sub, fontFamily: FONT_JP, fontSize: theme.font.small, lineHeight: 19 },
  eyebrow: { color: theme.sub, fontFamily: FONT_JP, fontSize: 11.5, letterSpacing: 1.6 },
  tileTitle: { color: theme.text, fontFamily: FONT_JP, fontSize: 14, lineHeight: 19 },
  btn: { minHeight: theme.minTap, borderRadius: 999, paddingHorizontal: theme.space(3), alignItems: "center", justifyContent: "center" },
  btnPrimary: { backgroundColor: theme.accent },
  btnLight: { backgroundColor: theme.accent },
  btnSecondary: { backgroundColor: theme.card, borderWidth: 1, borderColor: theme.border },
  btnText: { fontFamily: FONT_JP, fontSize: theme.font.body },
  chip: { minHeight: 36, paddingHorizontal: 14, borderRadius: 999, borderWidth: 1, borderColor: theme.border, backgroundColor: "transparent", justifyContent: "center" },
  chipOn: { backgroundColor: theme.accent, borderColor: theme.accent },
  chipText: { color: theme.text, fontFamily: FONT_JP, fontSize: theme.font.small },
  state: { padding: theme.space(4), alignItems: "center", gap: theme.space(2) },
  row: { flexDirection: "row", gap: theme.space(1.5), alignItems: "center", paddingVertical: 6, minHeight: 64 },
  card: { backgroundColor: theme.card, borderRadius: theme.radiusLg, borderWidth: 1, borderColor: theme.border, padding: theme.space(2), gap: theme.space(1) },
  /** kept for call sites; B has no drop shadows (paper, hairlines) */
  shadow: {},
  input: {
    minHeight: theme.minTap, borderRadius: theme.radius, backgroundColor: theme.card, color: theme.text, paddingHorizontal: theme.space(2),
    fontFamily: FONT_JP, fontSize: 16, borderWidth: 1, borderColor: theme.border,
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
