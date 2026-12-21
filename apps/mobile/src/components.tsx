import { Ionicons, MaterialCommunityIcons } from "@expo/vector-icons";
import type { ReactNode } from "react";
import { Alert, Modal, Platform, Pressable, type StyleProp, Switch, Text, View, type ViewStyle } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { glassStyle } from "./glass";
import { FONT_JP, FONT_NUM_BOLD, glass, theme } from "./theme";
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
 * `primary` = accent disc (dark glyph), `light` = white disc (dark glyph; the big play buttons),
 * `glass` = a glass circle (ADR-0042 5 丸いアイコンボタン).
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
  /** glass circle behind the glyph */
  glass?: boolean;
  /** disc colour for primary/light */
  fill?: string;
  style?: StyleProp<ViewStyle>;
}) {
  const size = props.size ?? theme.minTap;
  const filled = props.primary || props.light;
  const color = props.color ?? (props.primary ? theme.onAccent : props.light ? theme.bg : props.selected ? theme.accent : theme.text);
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={props.label}
      accessibilityState={{ disabled: Boolean(props.disabled), ...(props.selected === undefined ? {} : { selected: props.selected }) }}
      disabled={props.disabled}
      onPress={props.onPress}
      hitSlop={Math.max(0, (theme.minTap - size) / 2)}
      style={({ pressed }) => [
        {
          width: size, height: size, borderRadius: size / 2, alignItems: "center", justifyContent: "center",
          backgroundColor: filled ? (props.fill ?? (props.primary ? theme.accent : theme.text)) : "transparent",
          ...(props.glass && !filled ? glassStyle : null),
          opacity: props.disabled ? 0.35 : pressed ? 0.65 : 1,
          transform: [{ scale: pressed && filled ? 0.96 : 1 }],
        },
        props.style,
      ]}
    >
      <Icon name={props.icon} size={props.iconSize ?? Math.round(size * (filled ? 0.46 : 0.5))} color={color} />
    </Pressable>
  );
}

export function withAlpha(hex: string, a: number): string {
  const n = Number.parseInt(hex.slice(1), 16);
  return `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${Math.max(0, Math.min(1, a))})`;
}

export function ProgressBar({ value, height = 3, label }: { value: number; height?: number; label?: string }) {
  const pct = Math.round(Math.min(1, Math.max(0, value)) * 100);
  return (
    <View
      style={{ height, backgroundColor: "rgba(255,255,255,0.14)", borderRadius: height, overflow: "hidden" }}
      accessible={Boolean(label)}
      accessibilityRole="progressbar"
      accessibilityLabel={label}
      accessibilityValue={{ min: 0, max: 100, now: pct }}
    >
      <View style={{ width: `${pct}%`, height, backgroundColor: theme.accent }} />
    </View>
  );
}

/**
 * Inline message. `info` (grey) for notices, `caution` (yellow) for things to be aware of,
 * `warn` (red) only for errors — red is for errors and destructive actions (UI rule 4).
 */
const BANNER_TONE = {
  info: { bg: "rgba(255,255,255,0.06)", line: theme.muted, fg: theme.text },
  caution: { bg: "rgba(245,200,76,0.1)", line: theme.caution, fg: "#F7DC8E" },
  warn: { bg: "rgba(255,92,108,0.1)", line: theme.error, fg: "#FF8A95" },
} as const;
export function Banner({ tone = "info", children }: { tone?: "info" | "caution" | "warn"; children: ReactNode }) {
  const c = BANNER_TONE[tone];
  return (
    <View
      style={{ backgroundColor: c.bg, borderLeftWidth: 3, borderLeftColor: c.line, paddingHorizontal: theme.space(2), paddingVertical: theme.space(1), borderRadius: 10 }}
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
      <Pressable style={{ flex: 1, backgroundColor: "rgba(0,0,0,0.6)" }} onPress={onClose} accessibilityLabel="閉じる" accessibilityRole="button" />
      <View
        style={{ backgroundColor: theme.surface, borderTopLeftRadius: 24, borderTopRightRadius: 24, borderWidth: 1, borderBottomWidth: 0, borderColor: glass.line, padding: theme.space(2.5), paddingBottom: theme.space(2) + insets.bottom, gap: theme.space(1) }}
        accessibilityViewIsModal
      >
        <View style={{ alignSelf: "center", width: 40, height: 4, borderRadius: 2, backgroundColor: "rgba(255,255,255,0.2)", marginBottom: theme.space(1) }} />
        <Text style={s.h2} accessibilityRole="header">{title}</Text>
        {children}
      </View>
    </Modal>
  );
}

/** Settings/list row: label + optional detail, chevron or trailing control. */
export function Row(props: { label: string; detail?: string; icon?: IconName; onPress?: () => void; trailing?: ReactNode; danger?: boolean; disabled?: boolean }) {
  const body = (
    <View style={{ flexDirection: "row", alignItems: "center", minHeight: 52, gap: theme.space(1.5), opacity: props.disabled ? 0.45 : 1 }}>
      {props.icon ? <Ionicons name={props.icon} size={20} color={props.danger ? theme.error : theme.sub} accessibilityElementsHidden importantForAccessibility="no" /> : null}
      <View style={{ flex: 1 }}>
        <Text style={[s.body, props.danger ? { color: theme.error } : null]}>{ja(props.label)}</Text>
        {props.detail ? <Text style={s.sub}>{ja(props.detail)}</Text> : null}
      </View>
      {props.trailing ?? (props.onPress ? <Ionicons name="chevron-forward" size={18} color={theme.muted} accessibilityElementsHidden importantForAccessibility="no" /> : null)}
    </View>
  );
  if (!props.onPress) return body;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={props.detail ? `${props.label}、${props.detail}` : props.label}
      accessibilityState={{ disabled: Boolean(props.disabled) }}
      disabled={props.disabled}
      onPress={props.onPress}
    >
      {body}
    </Pressable>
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
        trailing={<Switch value={value} onValueChange={onChange} disabled={disabled === true} accessibilityLabel={label} trackColor={{ true: theme.accent, false: "#3A3A40" }} thumbColor={theme.text} {...({ activeThumbColor: theme.text } as object)} />}
      />
    </View>
  );
}

export function Divider() {
  return <View style={{ height: 1, backgroundColor: glass.rule }} />;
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

/** Left-aligned screen heading (20 / 700, ADR-0042 4) for tab screens (they have no navigation header). */
export function TabHeader({ title, right, children }: { title: string; right?: ReactNode; children?: ReactNode }) {
  const insets = useSafeAreaInsets();
  return (
    <View style={{ paddingTop: insets.top + theme.space(1.5), gap: theme.space(1.5) }}>
      <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", minHeight: theme.minTap }}>
        <Text style={[s.h1, /^[\x20-\x7E]+$/.test(title) && { fontFamily: FONT_NUM_BOLD, fontSize: 22, letterSpacing: -0.2 }]} accessibilityRole="header">{title}</Text>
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
