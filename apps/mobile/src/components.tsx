import { Ionicons, MaterialCommunityIcons } from "@expo/vector-icons";
import type { ReactNode } from "react";
import { Alert, Modal, Platform, Pressable, type StyleProp, Switch, Text, View, type ViewStyle } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { fillStyle } from "./glass";
import { PressScale } from "./motion";
import { FONT_JP, FONT_JP_BOLD, LIGHT, ON_LIGHT, theme } from "./theme";
import { ja, s } from "./ui";

export type IconName = keyof typeof Ionicons.glyphMap;
/** Ionicons, plus the few glyphs that only MaterialCommunityIcons has (15-second skips, add to playlist). */
export type AnyIcon = IconName | "mci:rewind-15" | "mci:fast-forward-15" | "mci:playlist-plus";

export function Icon({ name, size, color }: { name: AnyIcon; size: number; color: string }) {
  if (name.startsWith("mci:")) {
    return <MaterialCommunityIcons name={name.slice(4) as "rewind-15" | "playlist-plus"} size={size} color={color} accessibilityElementsHidden importantForAccessibility="no" />;
  }
  return <Ionicons name={name as IconName} size={size} color={color} accessibilityElementsHidden importantForAccessibility="no" />;
}

/**
 * Round icon button (Ionicons). Always ≥ 44pt hit area and labelled.
 * `primary` = ink disc (white glyph), `light` = white disc (ink glyph),
 * `glass` = a fill circle on paper (ADR-0048 §4 副ボタン).
 */
export function IconButton(props: {
  icon: AnyIcon;
  label: string;
  onPress: () => void;
  size?: number;
  iconSize?: number;
  primary?: boolean;
  light?: boolean;
  color?: string;
  disabled?: boolean;
  selected?: boolean;
  /** fill circle behind the glyph */
  glass?: boolean;
  /** disc colour for primary/light */
  fill?: string;
  style?: StyleProp<ViewStyle>;
}) {
  const size = props.size ?? theme.minTap;
  const filled = props.primary || props.light;
  const color = props.color ?? (props.primary ? theme.onAccent : props.light ? ON_LIGHT : props.selected ? theme.accent : theme.text);
  return (
    <PressScale
      accessibilityRole="button"
      accessibilityLabel={props.label}
      accessibilityState={{ disabled: Boolean(props.disabled), ...(props.selected === undefined ? {} : { selected: props.selected }) }}
      disabled={props.disabled}
      onPress={props.onPress}
      hitSlop={Math.max(0, (theme.minTap - size) / 2)}
      style={({ pressed }) => [
        {
          width: size, height: size, borderRadius: size / 2, alignItems: "center", justifyContent: "center",
          backgroundColor: filled ? (props.fill ?? (props.primary ? theme.accent : LIGHT)) : "transparent",
          ...(props.glass && !filled ? fillStyle : null),
          opacity: props.disabled ? 0.35 : pressed ? 0.7 : 1,
        },
        props.style,
      ]}
    >
      <Icon name={props.icon} size={props.iconSize ?? Math.round(size * (filled ? 0.46 : 0.5))} color={color} />
    </PressScale>
  );
}

export function withAlpha(hex: string, a: number): string {
  const n = Number.parseInt(hex.slice(1), 16);
  return `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${Math.max(0, Math.min(1, a))})`;
}

export function ProgressBar({ value, height = 3, label, onDark }: { value: number; height?: number; label?: string; onDark?: boolean }) {
  const pct = Math.round(Math.min(1, Math.max(0, value)) * 100);
  return (
    <View
      style={{ height, backgroundColor: onDark ? "rgba(255,255,255,0.25)" : "rgba(0,0,0,0.1)", borderRadius: height, overflow: "hidden" }}
      accessible={Boolean(label)}
      accessibilityRole="progressbar"
      accessibilityLabel={label}
      accessibilityValue={{ min: 0, max: 100, now: pct }}
    >
      <View style={{ width: `${pct}%`, height, backgroundColor: onDark ? "#FFFFFF" : theme.text }} />
    </View>
  );
}

/**
 * Inline message. `info` (grey) for notices, `caution` (yellow) for things to be aware of,
 * `warn` (red) only for errors — red is for errors and destructive actions (UI rule 4).
 */
const BANNER_TONE = {
  info: { bg: theme.fill, line: theme.sub, fg: theme.text },
  caution: { bg: "#F6EEDB", line: "#B08A2E", fg: "#5C4300" },
  warn: { bg: "#F9E9E7", line: theme.danger, fg: "#8C1D18" },
} as const;
export function Banner({ tone = "info", children }: { tone?: "info" | "caution" | "warn"; children: ReactNode }) {
  const c = BANNER_TONE[tone];
  return (
    <View
      style={{ backgroundColor: c.bg, borderLeftWidth: 3, borderLeftColor: c.line, paddingHorizontal: theme.space(2), paddingVertical: theme.space(1), borderRadius: 8 }}
      accessibilityLiveRegion="polite"
    >
      <Text style={{ color: c.fg, fontFamily: FONT_JP, fontSize: theme.font.small, lineHeight: 18 }}>{typeof children === "string" ? ja(children) : children}</Text>
    </View>
  );
}

/** Bottom sheet built on Modal (accessible: focus moves into it, back/escape closes). */
export function Sheet({ visible, title, onClose, children }: { visible: boolean; title: string; onClose: () => void; children: ReactNode }) {
  const insets = useSafeAreaInsets();
  return (
    <Modal visible={visible} transparent animationType="slide" onRequestClose={onClose} statusBarTranslucent>
      <Pressable style={{ flex: 1, backgroundColor: "rgba(0,0,0,0.4)" }} onPress={onClose} accessibilityLabel="閉じる" accessibilityRole="button" />
      <View
        style={{ backgroundColor: theme.surface, borderTopLeftRadius: 16, borderTopRightRadius: 16, padding: theme.space(2.5), paddingBottom: theme.space(2) + insets.bottom, gap: theme.space(1) }}
        accessibilityViewIsModal
      >
        <View style={{ alignSelf: "center", width: 40, height: 4, borderRadius: 2, backgroundColor: theme.line, marginBottom: theme.space(1) }} />
        <Text style={s.h2} accessibilityRole="header">{title}</Text>
        {children}
      </View>
    </Modal>
  );
}

/**
 * Settings/list row (ADR-0048 Me): label 15 + optional detail, chevron or trailing control, a rule
 * under it. Put rows in a `RowGroup` (rule on top) or leave them bare in a sheet.
 */
export function Row(props: { label: string; detail?: string; value?: string; icon?: IconName; onPress?: () => void; trailing?: ReactNode; danger?: boolean; disabled?: boolean; bare?: boolean }) {
  const body = (
    <View style={{ flexDirection: "row", alignItems: "center", minHeight: 50, paddingVertical: 8, gap: theme.space(1.5), opacity: props.disabled ? 0.45 : 1, ...(props.bare ? null : { borderBottomWidth: 1, borderBottomColor: theme.line }) }}>
      {props.icon ? <Ionicons name={props.icon} size={20} color={props.danger ? theme.danger : theme.sub} accessibilityElementsHidden importantForAccessibility="no" /> : null}
      <View style={{ flex: 1, gap: 1 }}>
        <Text style={[s.body, { fontSize: 15 }, props.danger ? { color: theme.danger } : null]}>{ja(props.label)}</Text>
        {props.detail ? <Text style={s.sub}>{ja(props.detail)}</Text> : null}
      </View>
      {props.value ? <Text style={[s.sub, { fontSize: 13 }]} numberOfLines={1}>{props.value}</Text> : null}
      {props.trailing ?? (props.onPress ? <Ionicons name="chevron-forward" size={16} color={theme.sub} accessibilityElementsHidden importantForAccessibility="no" /> : null)}
    </View>
  );
  if (!props.onPress) return body;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={[props.label, props.value, props.detail].filter(Boolean).join("、")}
      accessibilityState={{ disabled: Boolean(props.disabled) }}
      disabled={props.disabled}
      onPress={props.onPress}
      style={({ pressed }) => (pressed ? { backgroundColor: theme.hover } : null)}
    >
      {body}
    </Pressable>
  );
}

/** A group of rows (ADR-0048 Me): an optional small sub-coloured label (12) above, a rule on top. */
export function RowGroup({ label, children, style }: { label?: string; children: ReactNode; style?: StyleProp<ViewStyle> }) {
  return (
    <View style={style}>
      {label ? <Text style={[s.sub, { paddingBottom: 4 }]} accessibilityRole="header">{label}</Text> : null}
      <View style={{ borderTopWidth: 1, borderTopColor: theme.line }}>{children}</View>
    </View>
  );
}

/**
 * `disabled`: shown dimmed and cannot be changed (e.g. a sub-setting while its main switch is off).
 * `icon`: give one when the rows around it have icons, so the labels share one left edge (A41).
 */
export function SwitchRow({ label, detail, value, onChange, disabled, icon }: { label: string; detail?: string; value: boolean; onChange: (v: boolean) => void; disabled?: boolean; icon?: IconName }) {
  return (
    <View style={disabled ? { opacity: 0.45 } : undefined}>
      <Row
        label={label}
        {...(detail ? { detail } : {})}
        {...(icon ? { icon } : {})}
        trailing={<Switch value={value} onValueChange={onChange} disabled={disabled === true} accessibilityLabel={label} trackColor={{ true: theme.text, false: "#D6D3CD" }} thumbColor="#FFFFFF" {...({ activeThumbColor: "#FFFFFF" } as object)} />}
      />
    </View>
  );
}

export function Divider() {
  return <View style={{ height: 1, backgroundColor: theme.line }} />;
}

export function formatBytes(n: number): string {
  if (n <= 0) return "0 KB"; // nothing stored (A45); any real file still shows at least 1 KB
  if (n >= 1e9) return `${(n / 1e9).toFixed(1)} GB`;
  if (n >= 1e6) return `${Math.round(n / 1e6)} MB`;
  return `${Math.max(1, Math.round(n / 1e3))} KB`;
}

export function formatRemaining(ms: number): string {
  const min = Math.ceil(ms / 60_000);
  if (min >= 60 * 24) return `残り${Math.floor(min / 1440)}日`;
  if (min >= 60) return `残り${Math.floor(min / 60)}時間${min % 60 ? `${min % 60}分` : ""}`;
  return `残り${min}分`;
}

/** The big title at the top left of a tab screen (ADR-0048 §5: 30 / 700, the English tab name), on paper. */
export function TabHeader({ title, right, children }: { title: string; right?: ReactNode; children?: ReactNode }) {
  const insets = useSafeAreaInsets();
  return (
    <View style={{ paddingTop: insets.top + theme.space(1.5), gap: theme.space(2) }}>
      <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", minHeight: theme.minTap }}>
        <Text style={{ color: theme.text, fontFamily: FONT_JP_BOLD, fontSize: theme.font.title, lineHeight: 40 }} accessibilityRole="header">{title}</Text>
        {right}
      </View>
      {children}
    </View>
  );
}

/** Destructive confirmation (delete, remove): a native alert, or the browser's confirm in the web preview. */
export function confirmDestructive(title: string, message: string, ok: string, run: () => void) {
  if (Platform.OS === "web") {
    if (globalThis.confirm?.(`${title}\n${message}`) ?? true) run();
    return;
  }
  Alert.alert(title, message, [{ text: "キャンセル", style: "cancel" }, { text: ok, style: "destructive", onPress: run }]);
}
