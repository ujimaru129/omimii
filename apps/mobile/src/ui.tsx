import { Ionicons, MaterialCommunityIcons } from "@expo/vector-icons";
import { type CatalogItem, formatDuration, itemLengthLabel, jacketTone, jaKeepPhrases, KIND_LABEL } from "@mimii/domain";
import { router } from "expo-router";
import { Image } from "expo-image";
import type { ReactNode } from "react";
import { ActivityIndicator, Pressable, ScrollView, type StyleProp, StyleSheet, Text, type TextStyle, View, type ViewStyle } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { Glass, glassStyle, Glow } from "./glass";
import { PressScale } from "./motion";
import { FONT_JP, FONT_JP_BOLD, FONT_JP_MEDIUM, FONT_NUM_MEDIUM, glass, glassStrong, LIGHT, ON_LIGHT, theme } from "./theme";

/**
 * Shared UI (SPEC 3) in A+ 夜×すりガラス (ADR-0042): night ground, frosted glass where something is
 * framed, square artwork, Noto Sans JP 400/500/700 (+ Inter for numbers). Text scales with the OS
 * setting (allowFontScaling is left on); every pressable is at least 44 high (or has hitSlop to 44)
 * and has an accessibility role/label (T28).
 */

/**
 * Japanese line breaks (UI rule 1): React Native breaks Japanese anywhere, so titles, cast names,
 * headings and descriptions go through `ja()`, which joins the characters of each phrase with
 * U+2060 WORD JOINER (`jaKeepPhrases`) — lines then break only between phrases, and short brackets
 * 「（テスト05）」 or 「10分×5」 stay whole. Display only: never pass the result to search, storage,
 * comparisons or accessibility labels.
 */
const JA_CACHE = new Map<string, string>();
const JA_CACHE_MAX = 600;
export function ja(text: string): string {
  if (!text) return text;
  const hit = JA_CACHE.get(text);
  if (hit !== undefined) return hit;
  const out = jaKeepPhrases(text);
  if (JA_CACHE.size >= JA_CACHE_MAX) {
    const oldest = JA_CACHE.keys().next().value;
    if (oldest !== undefined) JA_CACHE.delete(oldest);
  }
  JA_CACHE.set(text, out);
  return out;
}
/** `ja()` for plain-string children; anything else is passed through. */
const jaNode = (children: ReactNode): ReactNode => (typeof children === "string" ? ja(children) : children);

export function H1({ children }: { children: ReactNode }) {
  return <Text accessibilityRole="header" style={s.h1}>{jaNode(children)}</Text>;
}
export function H2({ children }: { children: ReactNode }) {
  return <Text accessibilityRole="header" style={s.h2}>{jaNode(children)}</Text>;
}
export function Body({ children, style }: { children: ReactNode; style?: StyleProp<TextStyle> }) {
  return <Text style={[s.body, style]}>{jaNode(children)}</Text>;
}
export function Sub({ children, numberOfLines, style }: { children: ReactNode; numberOfLines?: number; style?: StyleProp<TextStyle> }) {
  return <Text style={[s.sub, style]} numberOfLines={numberOfLines}>{jaNode(children)}</Text>;
}

/**
 * Buttons (UI rule 2, ADR-0042 5): primary = accent pill (onAccent text; one per screen),
 * `kind="secondary"` = glass pill, `kind="light"` = white pill (「試聴する」), `danger` = red outline and
 * red text (delete, stop, refund — place it apart, below, and confirm after the tap). Purchase / play
 * flows use `PrimaryCta`; small actions (再送, メールアドレスを変更) use `TextButton`.
 * A disabled button dims as a whole.
 */
export function Button(props: {
  label: string;
  onPress: () => void;
  kind?: "primary" | "secondary" | "light";
  /** destructive action (削除・退会など): red outline and red text */
  danger?: boolean;
  disabled?: boolean;
  busy?: boolean;
  /** small glyph before the label (e.g. the check on a state that is on) */
  icon?: keyof typeof Ionicons.glyphMap;
  /** quieter text after the label (「約1分」) */
  detail?: string;
  accessibilityLabel?: string;
  accessibilityHint?: string;
  accessibilityState?: { selected?: boolean; checked?: boolean };
  style?: StyleProp<ViewStyle>;
}) {
  const kind = props.kind ?? "primary";
  const fg = props.danger ? theme.error : kind === "primary" ? theme.onAccent : kind === "light" ? ON_LIGHT : theme.text;
  const disabled = props.disabled || props.busy;
  return (
    <PressScale
      accessibilityRole="button"
      accessibilityLabel={props.accessibilityLabel ?? props.label}
      accessibilityHint={props.accessibilityHint}
      accessibilityState={{ disabled: Boolean(disabled), busy: Boolean(props.busy), ...props.accessibilityState }}
      disabled={disabled}
      onPress={props.onPress}
      style={({ pressed }) => [
        s.btn,
        props.danger ? s.btnDanger : kind === "primary" ? s.btnPrimary : kind === "light" ? s.btnLight : s.btnSecondary,
        disabled ? { opacity: 0.45 } : pressed ? { opacity: 0.88 } : null,
        props.style,
      ]}
    >
      {props.busy ? (
        <ActivityIndicator color={fg} />
      ) : (
        <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
          {props.icon ? <Ionicons name={props.icon} size={16} color={fg} accessibilityElementsHidden importantForAccessibility="no" /> : null}
          <Text style={[s.btnText, { color: fg }]} numberOfLines={1}>{props.label}</Text>
          {props.detail ? <Text style={{ fontFamily: FONT_JP, fontSize: 12, color: fg, opacity: 0.72 }} numberOfLines={1}>{props.detail}</Text> : null}
        </View>
      )}
    </PressScale>
  );
}

/** Small action as accent text (「再送」「メールアドレスを変更」). 44pt tall hit area. Disabled text stays readable (sub grey). */
export function TextButton({ label, onPress, disabled, danger, accessibilityLabel, accessibilityHint, style }: {
  label: string;
  onPress: () => void;
  disabled?: boolean;
  danger?: boolean;
  accessibilityLabel?: string;
  accessibilityHint?: string;
  style?: StyleProp<ViewStyle>;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel ?? label}
      accessibilityHint={accessibilityHint}
      accessibilityState={{ disabled: Boolean(disabled) }}
      disabled={disabled}
      onPress={onPress}
      hitSlop={4}
      style={({ pressed }) => [{ minHeight: 44, justifyContent: "center", alignSelf: "flex-start", opacity: pressed ? 0.6 : 1 }, style]}
    >
      <Text style={{ fontFamily: FONT_JP_MEDIUM, fontSize: 13, lineHeight: 20, color: disabled ? theme.sub : danger ? theme.error : theme.accent }}>{label}</Text>
    </Pressable>
  );
}

/** Pill for small choices (ADR-0042 5 / ADR-0046 1): 32 high (44 to touch), glass; the selected one is the light pill with dark text. */
export function Chip({ label, selected, onPress, a11yLabel }: { label: string; selected: boolean; onPress: () => void; a11yLabel?: string }) {
  return (
    <PressScale
      accessibilityRole="button"
      accessibilityLabel={a11yLabel ?? label}
      accessibilityState={{ selected }}
      onPress={onPress}
      hitSlop={{ top: 6, bottom: 6, left: 2, right: 2 }}
      style={({ pressed }) => [selected ? s.chipOn : s.chip, pressed && { opacity: 0.85 }]}
    >
      <Text style={[s.chipText, selected && { color: ON_LIGHT, fontFamily: FONT_JP_BOLD }]} numberOfLines={1}>{label}</Text>
    </PressScale>
  );
}

/** Text tabs with an accent underline (H01 種類). Sits on a hairline that runs the full width. */
export function TabStrip<T>({ items, value, onChange, label }: { items: readonly { label: string; value: T }[]; value: T; onChange: (v: T) => void; label: string }) {
  return (
    <View style={{ borderBottomWidth: 1, borderBottomColor: theme.line }}>
      <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: theme.space(3), paddingHorizontal: theme.space(2.5) }} accessibilityRole="tablist" accessibilityLabel={label}>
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
              <Text style={{ fontFamily: on ? FONT_JP_BOLD : FONT_JP_MEDIUM, fontSize: 13, color: on ? theme.text : theme.muted }}>{it.label}</Text>
            </Pressable>
          );
        })}
      </ScrollView>
    </View>
  );
}

/** Small accent label above a title (「キャスト」「今夜のおすすめ」). Japanese only (UI rule 5). */
export function Eyebrow({ children }: { children: ReactNode }) {
  return <Text style={s.eyebrow}>{children}</Text>;
}

/** Section heading (17 / 700) with an optional accent link on the right. Japanese only (ADR-0042 4). */
export function SectionHead({ title, more, onMore, inset = true }: { title: string; more?: string; onMore?: () => void; inset?: boolean }) {
  return (
    <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: theme.space(1), paddingHorizontal: inset ? theme.space(2.5) : 0 }}>
      <Text style={[s.h2, { flexShrink: 1 }]} accessibilityRole="header">{ja(title)}</Text>
      {more && onMore ? (
        <Pressable onPress={onMore} accessibilityRole="button" accessibilityLabel={`${title}を${more}`} hitSlop={12} style={{ minHeight: 44, justifyContent: "center" }}>
          <Text style={{ fontFamily: FONT_JP_MEDIUM, fontSize: 12, color: theme.accent }}>{more}</Text>
        </Pressable>
      ) : null}
    </View>
  );
}

/** 「戻る」 / 「閉じる」: back to the previous screen, or home when the screen was opened directly. */
export function goBack() {
  if (router.canGoBack()) router.back();
  else router.replace("/");
}

/** Height of the floating header row (glass round buttons) over the work and cast pages, without the status bar. */
export const FROSTED_HEADER_H = 56;

/** Round glass icon button (ADR-0046 1: a 44 glass circle). 44 to touch. */
export function GlassIconButton({ icon, label, onPress, size = 44, iconSize = 18, strong, accessibilityHint }: {
  icon: keyof typeof Ionicons.glyphMap;
  label: string;
  onPress: () => void;
  size?: number;
  iconSize?: number;
  strong?: boolean;
  accessibilityHint?: string;
}) {
  return (
    <PressScale accessibilityRole="button" accessibilityLabel={label} accessibilityHint={accessibilityHint} onPress={onPress} hitSlop={Math.max(0, (44 - size) / 2)} style={({ pressed }) => ({ opacity: pressed ? 0.8 : 1 })}>
      <Glass strong={strong} radius={size / 2} style={{ width: size, height: size, alignItems: "center", justifyContent: "center" }}>
        <Ionicons name={icon} size={iconSize} color={theme.text} accessibilityElementsHidden importantForAccessibility="no" />
      </Glass>
    </PressScale>
  );
}

/**
 * The work and cast pages have no navigation bar: a glass round back button floats over the glow
 * (ADR-0042 見本), with a strip of strong glass behind the status bar so the clock stays readable when
 * the page scrolls under it.
 */
export function FloatingHeader({ right }: { right?: ReactNode }) {
  const insets = useSafeAreaInsets();
  return (
    <>
      {insets.top ? <Glass strong flat radius={0} pointerEvents="none" style={{ position: "absolute", top: 0, left: 0, right: 0, height: insets.top }} /> : null}
      <View pointerEvents="box-none" style={{ position: "absolute", top: insets.top + 8, left: theme.space(2), right: theme.space(2), flexDirection: "row", justifyContent: "space-between" }}>
        <GlassIconButton icon="chevron-back" label="戻る" onPress={goBack} />
        {right ?? null}
      </View>
    </>
  );
}

/**
 * Loading / error / empty. An empty state says what is missing in one line and, with `action`,
 * offers the one next step (「キャストを探す」「作品を探す」).
 */
export function StateView({ loading, error, empty, onRetry, onHome, action }: {
  loading?: boolean;
  error?: string | null;
  empty?: string;
  onRetry?: () => void;
  onHome?: () => void;
  action?: { label: string; onPress: () => void };
}) {
  if (error) {
    return (
      <View style={s.state} accessibilityLiveRegion="polite">
        <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
          <Ionicons name="alert-circle-outline" size={16} color={theme.error} accessibilityElementsHidden importantForAccessibility="no" />
          <Text style={[s.body, { color: theme.error, textAlign: "center", flexShrink: 1 }]}>{ja(error)}</Text>
        </View>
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
        <Text style={[s.sub, { textAlign: "center" }]}>{ja(empty)}</Text>
        {action ? <Button label={action.label} kind="secondary" onPress={action.onPress} style={{ alignSelf: "stretch" }} /> : null}
      </View>
    );
  }
  return null;
}

/** Corner radius of square artwork by size (ADR-0042 3): large 18, card 12, list 8. */
export function artRadius(size: number): number {
  return size >= 200 ? theme.radiusArt.large : size >= 72 ? theme.radiusArt.card : theme.radiusArt.small;
}

/**
 * Artwork: always a 1:1 square (ADR-0042 3). Without an approved image, the night ground with a glow of
 * the work's jacketTone colour and a small kind icon — never the title in type. Casts (round) without a
 * photo show a person silhouette (`NoImage kind="cast"`), never the first letter. Labelled as a whole
 * (or hidden when label is empty).
 */
export function Artwork({ uri, size, height, label, seed, round, style, kind = "voice" }: {
  uri: string | null;
  /** width (and height, unless `height` is given) */
  size: number;
  /** for a non-square frame, e.g. 2:3 photobook covers in the library */
  height?: number;
  label: string;
  seed?: string;
  round?: boolean;
  style?: StyleProp<ViewStyle>;
  /** icon on the placeholder */
  kind?: NoImageKind;
}) {
  const h = height ?? size;
  const radius = round ? size / 2 : artRadius(Math.min(size, h));
  if (uri) {
    return <Image source={{ uri }} style={[{ width: size, height: h, borderRadius: radius, backgroundColor: theme.surface }, style as object]} accessibilityLabel={label} accessible={Boolean(label)} contentFit="cover" />;
  }
  if (round) return <NoImage kind="cast" size={size} round label={label} style={style} />;
  return <NoImage kind={kind} width={size} height={h} label={label} seed={seed ?? label} style={[{ borderRadius: radius }, style]} />;
}

/** Spoken summary of a work. */
export function productA11y(p: CatalogItem) {
  if (p.kind === "photobook") return `${p.title}、${p.cast.name}、${KIND_LABEL[p.kind]}、${itemLengthLabel(p)}`;
  return `${p.title}、${p.cast.name}、${KIND_LABEL[p.kind]}、${p.trackCount}本、${formatDuration(p.durationMs)}`;
}

const noImageKindOf = (item: CatalogItem): NoImageKind => (item.kind === "photobook" ? "photobook" : "voice");

/**
 * Square card for horizontal shelves and grids (ADR-0042 3: 新着 140): the artwork (radius 12), then
 * the title (13 / 500, up to two lines) and 「キャスト ・ 長さ」. One button with a spoken summary.
 * Store prices are not shown here: they come from the SDK on P01.
 */
export function PhotoCard({ item, width, onPress, badge, a11yPrefix, tall }: {
  item: CatalogItem;
  width: number;
  onPress: () => void;
  badge?: "new" | "photobook" | null;
  a11yPrefix?: string;
  /** 2:3 upright frame (the home 写真集 shelf, ADR-0042 §3 例外) instead of the square. */
  tall?: boolean;
}) {
  return (
    <PressScale
      accessibilityRole="button"
      accessibilityLabel={`${a11yPrefix ? `${a11yPrefix}、` : ""}${badge === "new" ? "新着、" : ""}${productA11y(item)}`}
      onPress={onPress}
      style={({ pressed }) => ({ width, gap: 6, opacity: pressed ? 0.9 : 1 })}
    >
      <View>
        <Artwork uri={item.artworkUrl} size={width} {...(tall ? { height: Math.round(width * 1.5) } : {})} label="" seed={item.title} kind={noImageKindOf(item)} style={{ borderRadius: theme.radiusArt.card }} />
        {badge === "photobook" ? (
          <View style={{ position: "absolute", left: 8, top: 8, height: 22, paddingHorizontal: 8, borderRadius: 11, justifyContent: "center", backgroundColor: glassStrong.solid, borderWidth: 1, borderColor: glass.line }} accessibilityElementsHidden importantForAccessibility="no">
            <Text style={{ fontFamily: FONT_JP_MEDIUM, fontSize: 10, color: theme.text }}>写真集</Text>
          </View>
        ) : null}
      </View>
      <View style={{ gap: 2 }} accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
        <Text style={s.tileTitle} numberOfLines={2}>{ja(item.title)}</Text>
        <Text style={s.meta} numberOfLines={1}>{`${ja(item.cast.name)} ・ ${itemLengthLabel(item)}`}</Text>
      </View>
    </PressScale>
  );
}

/**
 * Primary action of the purchase / play flows (ADR-0042 5): the accent pill, 48 high, onAccent text.
 * `sub` is a quieter second line inside the pill (「買い切り · ¥480（税込）」).
 */
export function PrimaryCta({ label, sub, onPress, disabled, busy, accessibilityHint, icon, style }: {
  label: string;
  sub?: string;
  onPress: () => void;
  disabled?: boolean;
  busy?: boolean;
  accessibilityHint?: string;
  icon?: keyof typeof Ionicons.glyphMap;
  style?: StyleProp<ViewStyle>;
}) {
  const off = Boolean(disabled || busy);
  return (
    <PressScale
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityHint={accessibilityHint}
      accessibilityState={{ disabled: off, busy: Boolean(busy) }}
      disabled={off}
      onPress={onPress}
      style={({ pressed }) => [{ minHeight: sub ? 56 : 48, borderRadius: 999, backgroundColor: theme.accent, alignItems: "center", justifyContent: "center", paddingHorizontal: theme.space(3), paddingVertical: 6, opacity: disabled ? 0.45 : pressed ? 0.88 : 1 }, style]}
    >
      {busy ? (
        <ActivityIndicator color={theme.onAccent} />
      ) : (
        <>
          <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
            {icon ? <Ionicons name={icon} size={16} color={theme.onAccent} accessibilityElementsHidden importantForAccessibility="no" /> : null}
            <Text style={{ fontFamily: FONT_JP_BOLD, fontSize: 14, lineHeight: 20, color: theme.onAccent }} numberOfLines={1}>{label}</Text>
          </View>
          {sub ? <Text style={{ fontFamily: FONT_JP, fontSize: 11, lineHeight: 15, color: "rgba(20,6,2,0.78)" }} numberOfLines={1}>{sub}</Text> : null}
        </>
      )}
    </PressScale>
  );
}

/** Card for horizontal shelves (H01): a 140 square card. */
export function ProductTile({ item, onPress, width = 140, tall }: { item: CatalogItem; onPress: () => void; width?: number; tall?: boolean }) {
  return <PhotoCard item={item} width={width} tall={tall} onPress={onPress} badge={item.kind === "photobook" || item.kind === "premium" ? "photobook" : null} />;
}

/** Row for lists (H02, C01): a 48 square (radius 8), title 13 / 500 and 「種類・キャスト・長さ」. */
export function ProductRow({ item, onPress, leading }: { item: CatalogItem; onPress: () => void; leading?: ReactNode }) {
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={productA11y(item)} onPress={onPress} style={({ pressed }) => [s.row, pressed && { opacity: 0.7 }]}>
      {leading}
      <Artwork uri={item.artworkUrl} size={48} label="" seed={item.title} kind={noImageKindOf(item)} />
      <View style={{ flex: 1, gap: 2 }}>
        <Text style={s.rowTitle} numberOfLines={2}>{ja(item.title)}</Text>
        <Text style={s.meta} numberOfLines={1}>{`${KIND_LABEL[item.kind]} ・ ${ja(item.cast.name)} ・ ${itemLengthLabel(item)}`}</Text>
      </View>
    </Pressable>
  );
}

/** Glass card (ADR-0046 1): radius 28, padding 16. */
export function Card({ children, style }: { children: ReactNode; style?: StyleProp<ViewStyle> }) {
  return <View style={[s.card, style]}>{children}</View>;
}

/** Key / value table on a glass panel (ADR-0042 5 表). */
export function KeyValueTable({ rows, style }: { rows: readonly { k: string; v: string }[]; style?: StyleProp<ViewStyle> }) {
  return (
    <View style={[s.card, { paddingVertical: 2, gap: 0 }, style]}>
      {rows.map((r, i) => (
        <View key={r.k} accessible accessibilityLabel={`${r.k}、${r.v}`} style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center", gap: theme.space(2), minHeight: 42, paddingVertical: 8, borderTopWidth: i ? 1 : 0, borderTopColor: glass.rule }}>
          <Text style={[s.sub, { color: theme.muted, fontSize: 13 }]}>{r.k}</Text>
          <Text style={[s.body, { fontSize: 13, flexShrink: 1, textAlign: "right" }]}>{ja(r.v)}</Text>
        </View>
      ))}
    </View>
  );
}

export const s = StyleSheet.create({
  screen: { flex: 1, backgroundColor: theme.bg },
  pad: { padding: theme.space(2.5), gap: theme.space(2) },
  display: { color: theme.text, fontFamily: FONT_JP_BOLD, fontSize: theme.font.display, lineHeight: 28 },
  h1: { color: theme.text, fontFamily: FONT_JP_BOLD, fontSize: theme.font.h1, lineHeight: 27 },
  h2: { color: theme.text, fontFamily: FONT_JP_BOLD, fontSize: theme.font.h2, lineHeight: 24 },
  body: { color: theme.text, fontFamily: FONT_JP, fontSize: theme.font.body, lineHeight: 22 },
  sub: { color: theme.sub, fontFamily: FONT_JP, fontSize: theme.font.small, lineHeight: 18 },
  /** times, counts (11, muted) */
  meta: { color: theme.muted, fontFamily: FONT_JP, fontSize: theme.font.tiny, lineHeight: 16 },
  /** numbers set in Inter with tabular figures */
  num: { fontFamily: FONT_NUM_MEDIUM, fontVariant: ["tabular-nums"] },
  eyebrow: { color: theme.accent, fontFamily: FONT_JP_BOLD, fontSize: theme.font.tiny, lineHeight: 16 },
  tileTitle: { color: theme.text, fontFamily: FONT_JP_MEDIUM, fontSize: 13, lineHeight: 18 },
  rowTitle: { color: theme.text, fontFamily: FONT_JP_MEDIUM, fontSize: 13, lineHeight: 19 },
  btn: { minHeight: 48, borderRadius: 999, paddingHorizontal: theme.space(3), alignItems: "center", justifyContent: "center" },
  btnPrimary: { backgroundColor: theme.accent },
  btnLight: { backgroundColor: LIGHT },
  btnSecondary: { ...glassStyle },
  btnDanger: { backgroundColor: "transparent", borderWidth: 1, borderColor: theme.error },
  btnText: { fontFamily: FONT_JP_BOLD, fontSize: 14, lineHeight: 20 },
  chip: { minHeight: 32, paddingHorizontal: 14, borderRadius: 999, ...glassStyle, justifyContent: "center" },
  chipOn: { minHeight: 32, paddingHorizontal: 14, borderRadius: 999, justifyContent: "center", backgroundColor: LIGHT, borderWidth: 1, borderColor: LIGHT },
  chipText: { color: "#E6E6EA", fontFamily: FONT_JP_MEDIUM, fontSize: 12 },
  state: { padding: theme.space(4), alignItems: "center", gap: theme.space(2) },
  row: { flexDirection: "row", gap: theme.space(1.5), alignItems: "center", paddingVertical: 6, minHeight: 60 },
  card: { ...glassStyle, borderRadius: theme.radiusLg, padding: theme.space(2), gap: theme.space(1) },
  /** kept for call sites; A+ has no drop shadows on cards */
  shadow: {},
  input: {
    minHeight: 48, borderRadius: theme.radius, backgroundColor: theme.surface2, color: theme.text, paddingHorizontal: theme.space(2),
    fontFamily: FONT_JP, fontSize: 15, borderWidth: 1, borderColor: theme.line,
  },
  rule: { height: 1, backgroundColor: glass.rule },
});

/**
 * Shown instead of account-only content for guests (UI rule 4): left-aligned heading
 * 「ログインが必要です」, one line on why, and a full-width primary 「ログイン」. Never a red error or 再試行.
 */
export function LoginPrompt({ message, onLogin, style }: { message: string; onLogin: () => void; style?: StyleProp<ViewStyle> }) {
  return (
    <View style={[{ paddingVertical: theme.space(2), gap: theme.space(1.5), alignSelf: "stretch" }, style]}>
      <Text style={s.h2} accessibilityRole="header">ログインが必要です</Text>
      <Text style={[s.body, { color: theme.soft }]}>{ja(message)}</Text>
      <Button label="ログイン" onPress={onLogin} style={{ alignSelf: "stretch", marginTop: theme.space(0.5) }} />
    </View>
  );
}

export type NoImageKind = "voice" | "photobook" | "cast" | "playlist" | "goods" | "video" | "wallpaper";

/**
 * Placeholder where there is no photo (UI rule 4, ADR-0042 3): the night ground with a glow of the
 * jacketTone colour (from `seed`) and one small kind icon, no text.
 */
export function NoImage({ kind, size, width, height, round, label, seed, style }: {
  kind: NoImageKind;
  size?: number;
  width?: number;
  height?: number;
  round?: boolean;
  /** spoken label; empty = decorative */
  label?: string;
  /** what the glow colour is derived from (a title or name) */
  seed?: string;
  style?: StyleProp<ViewStyle>;
}) {
  const w = width ?? size ?? 56;
  const h = height ?? size ?? 56;
  const side = Math.min(w, h);
  const cast = kind === "cast";
  // The silhouette fills more of the circle; kind icons stay small.
  const glyph = Math.max(14, Math.min(cast ? 120 : 36, Math.round(side * (cast ? 0.56 : 0.22))));
  const color = cast ? "#5C5C64" : "rgba(242,242,242,0.55)";
  const tone = jacketTone(seed ?? kind);
  const a11y = label ? { accessible: true, accessibilityRole: "image" as const, accessibilityLabel: label } : { accessibilityElementsHidden: true, importantForAccessibility: "no-hide-descendants" as const };
  return (
    <View
      style={[{ width: w, height: h, borderRadius: round ? side / 2 : artRadius(side), backgroundColor: cast ? theme.surface2 : theme.surface, borderWidth: 1, borderColor: glass.line, alignItems: "center", justifyContent: cast ? "flex-end" : "center", overflow: "hidden" }, style]}
      {...a11y}
    >
      {cast ? null : <Glow color={tone.glow} x={-w * 0.35} y={-h * 0.45} width={w * 1.5} height={h * 1.5} opacity={0.34} />}
      {kind === "voice" ? (
        <MaterialCommunityIcons name="waveform" size={glyph} color={color} />
      ) : kind === "playlist" ? (
        <MaterialCommunityIcons name="playlist-music-outline" size={glyph} color={color} />
      ) : (
        <Ionicons name={NO_IMAGE_ICON[kind]} size={glyph} color={color} style={cast ? { marginBottom: -Math.round(glyph * 0.08) } : undefined} />
      )}
    </View>
  );
}
const NO_IMAGE_ICON: Record<Exclude<NoImageKind, "voice" | "playlist">, keyof typeof Ionicons.glyphMap> = {
  photobook: "book-outline",
  cast: "person",
  goods: "bag-handle-outline",
  video: "videocam-outline",
  wallpaper: "image-outline",
};

/**
 * Playlist cover (A21): up to four jackets of its tracks in a 2×2 grid (one jacket fills the square);
 * with none, the playlist placeholder. The same on the list and on the playlist screen.
 */
export function PlaylistArt({ urls, size, label = "" }: { urls: readonly string[]; size: number; label?: string }) {
  const list = [...new Set(urls)].slice(0, 4);
  const radius = artRadius(size);
  if (!list.length) return <NoImage kind="playlist" size={size} label={label} seed="playlist" />;
  const a11y = label ? { accessible: true, accessibilityRole: "image" as const, accessibilityLabel: label } : { accessibilityElementsHidden: true, importantForAccessibility: "no-hide-descendants" as const };
  if (list.length === 1) {
    return <Image source={{ uri: list[0] }} style={{ width: size, height: size, borderRadius: radius, backgroundColor: theme.surface }} contentFit="cover" {...a11y} />;
  }
  const cells = list.length === 2 ? [0, 1, 1, 0] : list.length === 3 ? [0, 1, 2, 0] : [0, 1, 2, 3];
  const half = size / 2;
  return (
    <View style={{ width: size, height: size, borderRadius: radius, overflow: "hidden", flexDirection: "row", flexWrap: "wrap", backgroundColor: theme.surface }} {...a11y}>
      {cells.map((i, k) => <Image key={k} source={{ uri: list[i] }} style={{ width: half, height: half }} contentFit="cover" />)}
    </View>
  );
}

export type TagTone = "neutral" | "done" | "caution" | "error";
const TAG_TONE: Record<TagTone, { bg: string; fg: string; line: string }> = {
  neutral: { bg: "rgba(255,255,255,0.08)", fg: "#D2D2D8", line: "rgba(255,255,255,0.13)" },
  done: { bg: "rgba(127,214,176,0.12)", fg: theme.done, line: "rgba(127,214,176,0.3)" },
  caution: { bg: "rgba(245,200,76,0.12)", fg: theme.caution, line: "rgba(245,200,76,0.3)" },
  error: { bg: "rgba(255,92,108,0.12)", fg: theme.error, line: "rgba(255,92,108,0.32)" },
};

/** Status as a small coloured tag, kept apart from dates (UI rule 4): neutral grey / done mint (check) / caution yellow / error red. */
export function Tag({ label, tone = "neutral", style }: { label: string; tone?: TagTone; style?: StyleProp<ViewStyle> }) {
  const c = TAG_TONE[tone];
  return (
    <View style={[{ flexDirection: "row", alignItems: "center", gap: 3, alignSelf: "flex-start", paddingHorizontal: 8, minHeight: 22, borderRadius: 11, backgroundColor: c.bg, borderWidth: 1, borderColor: c.line }, style]}>
      {tone === "done" ? <Ionicons name="checkmark" size={12} color={c.fg} accessibilityElementsHidden importantForAccessibility="no" /> : tone === "error" ? <Ionicons name="alert-circle" size={12} color={c.fg} accessibilityElementsHidden importantForAccessibility="no" /> : null}
      <Text style={{ fontFamily: FONT_JP_MEDIUM, fontSize: 11, lineHeight: 16, color: c.fg }} numberOfLines={1}>{label}</Text>
    </View>
  );
}
