import { Ionicons, MaterialCommunityIcons } from "@expo/vector-icons";
import { type CatalogItem, formatDuration, itemLengthLabel, jacketTone, jaKeepPhrases, KIND_LABEL } from "@mimii/domain";
import { router } from "expo-router";
import { Image } from "expo-image";
import type { ReactNode } from "react";
import { ActivityIndicator, Pressable, ScrollView, type StyleProp, StyleSheet, Text, type TextStyle, View, type ViewStyle } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { Glass } from "./glass";
import { PressScale } from "./motion";
import { FONT_JP, FONT_JP_BOLD, FONT_JP_MEDIUM, FONT_NUM_MEDIUM, type GlassKind, onArt, theme } from "./theme";

/**
 * Shared UI (SPEC 3) in A 白 (ADR-0048): paper ground, ink text, Noto Sans JP 400/500/700 only, images
 * at full width or on shelves with small corners, no accent colour. Pages in the work's colour (work
 * page, player, photobook work page) pass `art` (the colour) to the buttons and cards that sit on it.
 * Text scales with the OS setting (allowFontScaling is left on); every pressable is at least 44 high (or
 * has hitSlop to 44) and has an accessibility role/label (T28).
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
 * Buttons (UI rule 2, ADR-0048 §4), a pill 46–48 high:
 * - primary: ink with white text on paper; on the work's colour (`art`), white with text in that colour.
 *   One per screen. Purchase / play flows use `PrimaryCta` (the same shape).
 * - `kind="secondary"`: fill (#E9E7E2) with ink text on paper; on the work's colour, white 18% with white text.
 * - `kind="light"`: a white pill with ink text.
 * - `danger`: white with red text and a hairline (delete, stop, refund — place it apart, below, and
 *   confirm after the tap). Small actions (再送, メールアドレスを変更) use `TextButton`.
 * A disabled button dims as a whole.
 */
export function Button(props: {
  label: string;
  onPress: () => void;
  kind?: "primary" | "secondary" | "light";
  /** destructive action (削除・退会など): red text on white, with a hairline */
  danger?: boolean;
  disabled?: boolean;
  busy?: boolean;
  /** the work's colour, when the button sits on it */
  art?: string;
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
  const { bg, fg, border } = buttonColors(kind, props.danger, props.art);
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
        { backgroundColor: bg },
        border ? { borderWidth: 1, borderColor: border } : null,
        disabled ? { opacity: 0.45 } : pressed ? { opacity: 0.85 } : null,
        props.style,
      ]}
    >
      {props.busy ? (
        <ActivityIndicator color={fg} />
      ) : (
        <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
          {props.icon ? <Ionicons name={props.icon} size={16} color={fg} accessibilityElementsHidden importantForAccessibility="no" /> : null}
          <Text style={[s.btnText, { color: fg }]} numberOfLines={1}>{props.label}</Text>
          {props.detail ? <Text style={{ fontFamily: FONT_JP, fontSize: 12, color: fg, opacity: 0.78 }} numberOfLines={1}>{props.detail}</Text> : null}
        </View>
      )}
    </PressScale>
  );
}

function buttonColors(kind: "primary" | "secondary" | "light", danger: boolean | undefined, art: string | undefined): { bg: string; fg: string; border?: string } {
  if (danger) return { bg: theme.surface, fg: theme.danger, border: theme.line };
  if (kind === "light") return { bg: "#FFFFFF", fg: art ?? theme.text };
  if (art) return kind === "primary" ? { bg: "#FFFFFF", fg: art } : { bg: onArt.fill, fg: onArt.text };
  return kind === "primary" ? { bg: theme.text, fg: "#FFFFFF" } : { bg: theme.fill, fg: theme.text };
}

/** Small action as ink text (「再送」「メールアドレスを変更」), underlined. 44pt tall hit area. */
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
      <Text style={{ fontFamily: FONT_JP_MEDIUM, fontSize: 13, lineHeight: 20, color: disabled ? theme.sub : danger ? theme.danger : theme.text, textDecorationLine: disabled ? "none" : "underline" }}>{label}</Text>
    </Pressable>
  );
}

/** Pill for small choices: 32 high (44 to touch), fill; the selected one is ink with white text. */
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
      <Text style={[s.chipText, selected && { color: "#FFFFFF", fontFamily: FONT_JP_BOLD }]} numberOfLines={1}>{label}</Text>
    </PressScale>
  );
}

/**
 * Segment (ADR-0048 §5 タブの画面): a fill ground (radius 9, 2 inside); the chosen side is a white board
 * with a small shadow. Each side is 32 high and 44 to touch.
 */
export function Segment<T>({ items, value, onChange, label, style }: { items: readonly { label: string; value: T }[]; value: T; onChange: (v: T) => void; label: string; style?: StyleProp<ViewStyle> }) {
  return (
    <View style={[{ flexDirection: "row", gap: 2, padding: 2, borderRadius: 9, backgroundColor: theme.fill }, style]} accessibilityRole="tablist" accessibilityLabel={label}>
      {items.map((it) => {
        const on = it.value === value;
        return (
          <Pressable
            key={it.label}
            accessibilityRole="tab"
            accessibilityLabel={it.label}
            accessibilityState={{ selected: on }}
            onPress={() => onChange(it.value)}
            hitSlop={{ top: 6, bottom: 6 }}
            style={{ flex: 1, height: 32, borderRadius: 7, alignItems: "center", justifyContent: "center", backgroundColor: on ? theme.surface : "transparent", boxShadow: on ? "0px 1px 3px rgba(0,0,0,0.12)" : undefined }}
          >
            <Text style={{ fontFamily: on ? FONT_JP_BOLD : FONT_JP_MEDIUM, fontSize: 13, color: theme.text }} numberOfLines={1}>{it.label}</Text>
          </Pressable>
        );
      })}
    </View>
  );
}

/** Text tabs with an ink underline. Sits on a hairline that runs the full width. */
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
              style={{ minHeight: 44, justifyContent: "center", borderBottomWidth: 2, borderBottomColor: on ? theme.text : "transparent", marginBottom: -1 }}
            >
              <Text style={{ fontFamily: on ? FONT_JP_BOLD : FONT_JP_MEDIUM, fontSize: 13, color: on ? theme.text : theme.sub }}>{it.label}</Text>
            </Pressable>
          );
        })}
      </ScrollView>
    </View>
  );
}

/** Small quiet label above a title. Japanese only (UI rule 5). */
export function Eyebrow({ children, color }: { children: ReactNode; color?: string }) {
  return <Text style={[s.eyebrow, color ? { color } : null]}>{children}</Text>;
}

/**
 * Section heading (17 / 700, ADR-0048 §5). With `onPress` the heading itself is the link to the list,
 * written 「見出し ›」. `color`: on the work's colour, white.
 */
export function SectionHead({ title, onPress, inset = true, color }: { title: string; onPress?: () => void; inset?: boolean; color?: string }) {
  const text = <Text style={[s.h2, { flexShrink: 1 }, color ? { color } : null]} accessibilityRole="header">{`${ja(title)}${onPress ? " ›" : ""}`}</Text>;
  return (
    <View style={{ flexDirection: "row", alignItems: "center", paddingHorizontal: inset ? theme.space(2.5) : 0 }}>
      {onPress ? (
        <Pressable onPress={onPress} accessibilityRole="link" accessibilityLabel={`${title}の一覧`} hitSlop={{ top: 8, bottom: 8, right: 16 }} style={({ pressed }) => ({ minHeight: 44, justifyContent: "center", opacity: pressed ? 0.6 : 1 })}>
          {text}
        </Pressable>
      ) : text}
    </View>
  );
}

/** 「戻る」 / 「閉じる」: back to the previous screen, or home when the screen was opened directly. */
export function goBack() {
  if (router.canGoBack()) router.back();
  else router.replace("/");
}

/** Height of the floating header row (round buttons) over the work and cast pages, without the status bar. */
export const FROSTED_HEADER_H = 52;

/**
 * Round button over a photo or the work's colour (ADR-0048 §3): a 44 circle of `rgba(0,0,0,0.28)` (0.5
 * over a bright photo) with blur 12 and a white glyph; opaque without blur.
 */
export function GlassIconButton({ icon, label, onPress, size = 44, iconSize = 20, bright, accessibilityHint }: {
  icon: keyof typeof Ionicons.glyphMap;
  label: string;
  onPress: () => void;
  size?: number;
  iconSize?: number;
  /** over a bright photo: the darker glass */
  bright?: boolean;
  accessibilityHint?: string;
}) {
  const kind: GlassKind = bright ? "photoBright" : "photo";
  return (
    <PressScale accessibilityRole="button" accessibilityLabel={label} accessibilityHint={accessibilityHint} onPress={onPress} hitSlop={Math.max(0, (44 - size) / 2)} style={({ pressed }) => ({ opacity: pressed ? 0.8 : 1 })}>
      <Glass kind={kind} radius={size / 2} style={{ width: size, height: size, alignItems: "center", justifyContent: "center" }}>
        <Ionicons name={icon} size={iconSize} color="#FFFFFF" accessibilityElementsHidden importantForAccessibility="no" />
      </Glass>
    </PressScale>
  );
}

/**
 * The work and cast pages have no navigation bar: a round back button floats over the full-width
 * image. Once the image has scrolled away (`solid`), a band of the page's colour sits behind the
 * status bar so the clock stays readable.
 */
export function FloatingHeader({ right, solid, color = theme.bg }: { right?: ReactNode; solid?: boolean; color?: string }) {
  const insets = useSafeAreaInsets();
  return (
    <>
      {insets.top && solid ? <View pointerEvents="none" style={{ position: "absolute", top: 0, left: 0, right: 0, height: insets.top, backgroundColor: color }} /> : null}
      <View pointerEvents="box-none" style={{ position: "absolute", top: insets.top + 4, left: theme.space(1.5), right: theme.space(1.5), flexDirection: "row", justifyContent: "space-between" }}>
        <GlassIconButton icon="chevron-back" label="戻る" onPress={goBack} />
        {right ?? null}
      </View>
    </>
  );
}

/**
 * Loading / error / empty. An empty state says what is missing in one line and, with `action`,
 * offers the one next step (「キャストを探す」「作品を探す」). `color`: text colour on the work's colour.
 */
export function StateView({ loading, error, empty, onRetry, onHome, action, color }: {
  loading?: boolean;
  error?: string | null;
  empty?: string;
  onRetry?: () => void;
  onHome?: () => void;
  action?: { label: string; onPress: () => void };
  color?: string;
}) {
  if (error) {
    return (
      <View style={s.state} accessibilityLiveRegion="polite">
        <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
          <Ionicons name="alert-circle-outline" size={16} color={color ?? theme.error} accessibilityElementsHidden importantForAccessibility="no" />
          <Text style={[s.body, { color: color ?? theme.error, textAlign: "center", flexShrink: 1, fontSize: 14 }]}>{ja(error)}</Text>
        </View>
        {onRetry ? <Button label="再試行" kind="secondary" onPress={onRetry} /> : null}
        {onHome ? <Button label="ホームへ" kind="secondary" onPress={onHome} /> : null}
      </View>
    );
  }
  if (loading) {
    return (
      <View style={s.state}>
        <ActivityIndicator color={color ?? theme.sub} accessibilityLabel="読み込み中" />
      </View>
    );
  }
  if (empty) {
    return (
      <View style={s.state}>
        <Text style={[s.sub, { textAlign: "center", fontSize: 14, lineHeight: 22 }, color ? { color } : null]}>{ja(empty)}</Text>
        {action ? <Button label={action.label} kind="secondary" onPress={action.onPress} style={{ alignSelf: "stretch" }} /> : null}
      </View>
    );
  }
  return null;
}

/** Corner radius of artwork by size (ADR-0048 見本): shelves and rows 4, the player 8. */
export function artRadius(size: number): number {
  return size >= 200 ? theme.radiusArt.large : theme.radiusArt.card;
}

/**
 * Artwork: a 1:1 square for audio, or the given `height` (2:3 photobook covers). Without an approved
 * image, the work's paper tone with a small kind icon — never the title in type. Casts (round) without
 * a photo show a person silhouette (`NoImage kind="cast"`), never the first letter. Labelled as a whole
 * (or hidden when label is empty).
 */
export function Artwork({ uri, size, height, label, seed, round, style, kind = "voice" }: {
  uri: string | null;
  /** width (and height, unless `height` is given) */
  size: number;
  /** for a non-square frame, e.g. 2:3 photobook covers */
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
    return <Image source={{ uri }} style={[{ width: size, height: h, borderRadius: radius, backgroundColor: theme.fill }, style as object]} accessibilityLabel={label} accessible={Boolean(label)} contentFit="cover" />;
  }
  if (round) return <NoImage kind="cast" size={size} round label={label} style={style} />;
  return <NoImage kind={kind} width={size} height={h} label={label} seed={seed ?? label} style={[{ borderRadius: radius }, style]} />;
}

/** Spoken summary of a work. */
export function productA11y(p: CatalogItem) {
  if (p.kind === "photobook") return `${p.title}、${p.cast.name}、${KIND_LABEL[p.kind]}、${itemLengthLabel(p)}`;
  return `${p.title}、${p.cast.name}、${KIND_LABEL[p.kind]}、${p.trackCount}本、${formatDuration(p.durationMs)}`;
}

/** 「ロング 2時間」「写真集 ・ 48ページ」「写真集＋ボイス」: what kind of work and how long (shelves, rows). */
export function kindLine(item: CatalogItem): string {
  if (item.kind === "photobook") return `${KIND_LABEL.photobook} ・ ${itemLengthLabel(item)}`;
  if (item.kind === "premium") return KIND_LABEL.premium;
  return `${KIND_LABEL[item.kind]} ${itemLengthLabel(item)}`;
}

const noImageKindOf = (item: CatalogItem): NoImageKind => (item.kind === "photobook" || item.kind === "premium" ? "photobook" : "voice");
const uprightOf = (item: CatalogItem) => item.kind === "photobook" || item.kind === "premium";

/**
 * Card for shelves (ADR-0048 §5): audio as a 156 square (radius 4), photobooks upright 2:3 at 124×186
 * (radius 2), then the title (13) and 「種類 長さ」 (12, sub). One button with a spoken summary.
 * `color`: the title colour on the work's colour (the sub line follows at 72%).
 */
export function PhotoCard({ item, width, onPress, a11yPrefix, tall, color, sub }: {
  item: CatalogItem;
  width: number;
  onPress: () => void;
  a11yPrefix?: string;
  /** 2:3 upright frame (photobook covers) instead of the square */
  tall?: boolean;
  color?: string;
  /** the line under the title; default 「種類 長さ」 */
  sub?: string | null;
}) {
  const subText = sub === undefined ? kindLine(item) : sub;
  return (
    <PressScale
      accessibilityRole="button"
      accessibilityLabel={`${a11yPrefix ? `${a11yPrefix}、` : ""}${productA11y(item)}`}
      onPress={onPress}
      style={({ pressed }) => ({ width, opacity: pressed ? 0.88 : 1 })}
    >
      <Artwork uri={item.artworkUrl} size={width} {...(tall ? { height: Math.round(width * 1.5) } : {})} label="" seed={item.title} kind={noImageKindOf(item)} style={{ borderRadius: tall ? 2 : theme.radiusArt.card }} />
      <View style={{ marginTop: 8 }} accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
        <Text style={[s.tileTitle, color ? { color } : null]} numberOfLines={2}>{ja(item.title)}</Text>
        {subText ? <Text style={[s.sub, color ? { color: onArt.sub } : null]} numberOfLines={1}>{subText}</Text> : null}
      </View>
    </PressScale>
  );
}

/**
 * Primary action of the purchase / play flows (ADR-0048 §4): the primary pill, 48 high. On the work's
 * colour (`art`): white with text in that colour. `sub` is a quieter second line inside the pill.
 */
export function PrimaryCta({ label, sub, onPress, disabled, busy, accessibilityHint, icon, style, art }: {
  label: string;
  sub?: string;
  onPress: () => void;
  disabled?: boolean;
  busy?: boolean;
  accessibilityHint?: string;
  icon?: keyof typeof Ionicons.glyphMap;
  style?: StyleProp<ViewStyle>;
  art?: string;
}) {
  const off = Boolean(disabled || busy);
  const bg = art ? "#FFFFFF" : theme.text;
  const fg = art ?? "#FFFFFF";
  return (
    <PressScale
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityHint={accessibilityHint}
      accessibilityState={{ disabled: off, busy: Boolean(busy) }}
      disabled={off}
      onPress={onPress}
      style={({ pressed }) => [{ minHeight: sub ? 56 : 46, borderRadius: 999, backgroundColor: bg, alignItems: "center", justifyContent: "center", paddingHorizontal: theme.space(2), paddingVertical: 6, opacity: disabled ? 0.5 : pressed ? 0.88 : 1 }, style]}
    >
      {busy ? (
        <ActivityIndicator color={fg} />
      ) : (
        <>
          <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
            {icon ? <Ionicons name={icon} size={16} color={fg} accessibilityElementsHidden importantForAccessibility="no" /> : null}
            <Text style={{ fontFamily: FONT_JP_BOLD, fontSize: 14, lineHeight: 20, color: fg }} numberOfLines={1}>{label}</Text>
          </View>
          {sub ? <Text style={{ fontFamily: FONT_JP, fontSize: 11, lineHeight: 15, color: fg, opacity: 0.8 }} numberOfLines={1}>{sub}</Text> : null}
        </>
      )}
    </PressScale>
  );
}

/** Card for horizontal shelves: a 156 square, or a 124 wide upright 2:3 cover for photobooks. */
export function ProductTile({ item, onPress, width, tall, color }: { item: CatalogItem; onPress: () => void; width?: number; tall?: boolean; color?: string }) {
  const upright = tall ?? uprightOf(item);
  return <PhotoCard item={item} width={width ?? (upright ? 124 : 156)} tall={upright} onPress={onPress} {...(color ? { color } : {})} />;
}

/** Row for lists (ADR-0048 §5): the image 56 (radius 4), the title 15, 「種類 ・ キャスト」 12, a rule below. */
export function ProductRow({ item, onPress, leading, trailing }: { item: CatalogItem; onPress: () => void; leading?: ReactNode; trailing?: ReactNode }) {
  return (
    <View style={s.listRow}>
      <Pressable accessibilityRole="button" accessibilityLabel={productA11y(item)} onPress={onPress} style={({ pressed }) => [{ flex: 1, flexDirection: "row", alignItems: "center", gap: 14, minHeight: 56 }, pressed && { opacity: 0.7 }]}>
        {leading}
        <Artwork uri={item.artworkUrl} size={56} label="" seed={item.title} kind={noImageKindOf(item)} />
        <View style={{ flex: 1, gap: 1 }}>
          <Text style={s.rowTitle} numberOfLines={2}>{ja(item.title)}</Text>
          <Text style={s.sub} numberOfLines={1}>{`${KIND_LABEL[item.kind]} ・ ${ja(item.cast.name)}`}</Text>
        </View>
      </Pressable>
      {trailing}
    </View>
  );
}

/** A white board with a hairline (radius 12, padding 16). */
export function Card({ children, style }: { children: ReactNode; style?: StyleProp<ViewStyle> }) {
  return <View style={[s.card, style]}>{children}</View>;
}

/**
 * Key / value rows between hairlines (the photobook work page's 「ページ」「端末に保存」…). `art`: on the
 * work's colour (white text, white 16% rules).
 */
export function KeyValueTable({ rows, style, art }: { rows: readonly { k: string; v: string }[]; style?: StyleProp<ViewStyle>; art?: boolean }) {
  const rule = art ? onArt.rule : theme.line;
  return (
    <View style={[{ borderTopWidth: 1, borderTopColor: rule }, style]}>
      {rows.map((r) => (
        <View key={r.k} accessible accessibilityLabel={`${r.k}、${r.v}`} style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center", gap: theme.space(2), minHeight: 46, paddingVertical: 12, borderBottomWidth: 1, borderBottomColor: rule }}>
          <Text style={{ fontFamily: FONT_JP, fontSize: 13, lineHeight: 20, color: art ? onArt.sub : theme.sub, flexShrink: 0 }}>{r.k}</Text>
          <Text style={{ fontFamily: FONT_JP, fontSize: 13, lineHeight: 20, color: art ? onArt.text : theme.text, flexShrink: 1, textAlign: "right" }}>{ja(r.v)}</Text>
        </View>
      ))}
    </View>
  );
}

export const s = StyleSheet.create({
  screen: { flex: 1, backgroundColor: theme.bg },
  pad: { padding: theme.space(2.5), gap: theme.space(2) },
  /** the work's title (22 / 700) */
  display: { color: theme.text, fontFamily: FONT_JP_BOLD, fontSize: theme.font.display, lineHeight: 30 },
  /** the tab screen title (30 / 700) */
  title: { color: theme.text, fontFamily: FONT_JP_BOLD, fontSize: theme.font.title, lineHeight: 40 },
  h1: { color: theme.text, fontFamily: FONT_JP_BOLD, fontSize: theme.font.h1, lineHeight: 28 },
  h2: { color: theme.text, fontFamily: FONT_JP_BOLD, fontSize: theme.font.h2, lineHeight: 24 },
  body: { color: theme.text, fontFamily: FONT_JP, fontSize: 14, lineHeight: 22 },
  sub: { color: theme.sub, fontFamily: FONT_JP, fontSize: theme.font.small, lineHeight: 18 },
  /** times, counts (11, sub) */
  meta: { color: theme.sub, fontFamily: FONT_JP, fontSize: theme.font.tiny, lineHeight: 16 },
  /** numbers with tabular figures */
  num: { fontFamily: FONT_NUM_MEDIUM, fontVariant: ["tabular-nums"] },
  eyebrow: { color: theme.sub, fontFamily: FONT_JP, fontSize: theme.font.tiny, lineHeight: 16 },
  tileTitle: { color: theme.text, fontFamily: FONT_JP, fontSize: 13, lineHeight: 18 },
  rowTitle: { color: theme.text, fontFamily: FONT_JP, fontSize: 15, lineHeight: 21 },
  btn: { minHeight: 46, borderRadius: 999, paddingHorizontal: theme.space(2.5), alignItems: "center", justifyContent: "center" },
  btnText: { fontFamily: FONT_JP_BOLD, fontSize: 14, lineHeight: 20 },
  chip: { minHeight: 32, paddingHorizontal: 14, borderRadius: 999, backgroundColor: theme.fill, justifyContent: "center" },
  chipOn: { minHeight: 32, paddingHorizontal: 14, borderRadius: 999, justifyContent: "center", backgroundColor: theme.text },
  chipText: { color: theme.text, fontFamily: FONT_JP_MEDIUM, fontSize: 12 },
  state: { padding: theme.space(4), alignItems: "center", gap: theme.space(2) },
  row: { flexDirection: "row", gap: theme.space(1.5), alignItems: "center", paddingVertical: 6, minHeight: 60 },
  /** a list row: 10 above and below, a rule under it */
  listRow: { flexDirection: "row", alignItems: "center", gap: 4, paddingVertical: 10, borderBottomWidth: 1, borderBottomColor: theme.line },
  card: { backgroundColor: theme.surface, borderWidth: 1, borderColor: theme.line, borderRadius: theme.radiusLg, padding: theme.space(2), gap: theme.space(1) },
  /** kept for call sites; A has no drop shadows on cards */
  shadow: {},
  input: {
    minHeight: 46, borderRadius: theme.radius, backgroundColor: theme.fill, color: theme.text, paddingHorizontal: 12,
    fontFamily: FONT_JP, fontSize: 15,
  },
  rule: { height: 1, backgroundColor: theme.line },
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
 * Placeholder where there is no photo (UI rule 4): the work's paper tone (`jacketTone` of `seed`) with
 * one small kind icon, no text. A cast is a person silhouette on a warm grey.
 */
export function NoImage({ kind, size, width, height, round, label, seed, style }: {
  kind: NoImageKind;
  size?: number;
  width?: number;
  height?: number;
  round?: boolean;
  /** spoken label; empty = decorative */
  label?: string;
  /** what the tone is derived from (a title or name) */
  seed?: string;
  style?: StyleProp<ViewStyle>;
}) {
  const w = width ?? size ?? 56;
  const h = height ?? size ?? 56;
  const side = Math.min(w, h);
  const cast = kind === "cast";
  // The silhouette fills more of the frame; kind icons stay small.
  const glyph = Math.max(14, Math.min(cast ? 160 : 36, Math.round(side * (cast ? 0.56 : 0.22))));
  const tone = jacketTone(seed ?? kind);
  const color = cast ? "#F2F0EC" : tone.sub;
  const a11y = label ? { accessible: true, accessibilityRole: "image" as const, accessibilityLabel: label } : { accessibilityElementsHidden: true, importantForAccessibility: "no-hide-descendants" as const };
  return (
    <View
      style={[{ width: w, height: h, borderRadius: round ? side / 2 : artRadius(side), backgroundColor: cast ? "#DAD6CF" : tone.bg, alignItems: "center", justifyContent: cast ? "flex-end" : "center", overflow: "hidden" }, style]}
      {...a11y}
    >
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
    return <Image source={{ uri: list[0] }} style={{ width: size, height: size, borderRadius: radius, backgroundColor: theme.fill }} contentFit="cover" {...a11y} />;
  }
  const cells = list.length === 2 ? [0, 1, 1, 0] : list.length === 3 ? [0, 1, 2, 0] : [0, 1, 2, 3];
  const half = size / 2;
  return (
    <View style={{ width: size, height: size, borderRadius: radius, overflow: "hidden", flexDirection: "row", flexWrap: "wrap", backgroundColor: theme.fill }} {...a11y}>
      {cells.map((i, k) => <Image key={k} source={{ uri: list[i] }} style={{ width: half, height: half }} contentFit="cover" />)}
    </View>
  );
}

export type TagTone = "neutral" | "done" | "caution" | "error";
const TAG_TONE: Record<TagTone, { bg: string; fg: string; line: string }> = {
  neutral: { bg: theme.fill, fg: "#4A4A4A", line: theme.fill },
  done: { bg: "rgba(47,107,79,0.10)", fg: theme.done, line: "rgba(47,107,79,0.28)" },
  caution: { bg: "rgba(122,86,0,0.08)", fg: theme.caution, line: "rgba(122,86,0,0.28)" },
  error: { bg: "rgba(179,38,30,0.07)", fg: theme.danger, line: "rgba(179,38,30,0.28)" },
};

/** Status as a small coloured tag, kept apart from dates (UI rule 4): neutral grey / done green (check) / caution / error red. */
export function Tag({ label, tone = "neutral", style }: { label: string; tone?: TagTone; style?: StyleProp<ViewStyle> }) {
  const c = TAG_TONE[tone];
  return (
    <View style={[{ flexDirection: "row", alignItems: "center", gap: 3, alignSelf: "flex-start", paddingHorizontal: 8, minHeight: 22, borderRadius: 11, backgroundColor: c.bg, borderWidth: 1, borderColor: c.line }, style]}>
      {tone === "done" ? <Ionicons name="checkmark" size={12} color={c.fg} accessibilityElementsHidden importantForAccessibility="no" /> : tone === "error" ? <Ionicons name="alert-circle" size={12} color={c.fg} accessibilityElementsHidden importantForAccessibility="no" /> : null}
      <Text style={{ fontFamily: FONT_JP_MEDIUM, fontSize: 11, lineHeight: 16, color: c.fg }} numberOfLines={1}>{label}</Text>
    </View>
  );
}
