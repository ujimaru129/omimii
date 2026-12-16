import { Ionicons, MaterialCommunityIcons } from "@expo/vector-icons";
import { LinearGradient } from "expo-linear-gradient";
import type { ReactNode } from "react";
import { Alert, Modal, Platform, Pressable, type StyleProp, Switch, Text, View, type ViewStyle } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { theme } from "./theme";
import { s } from "./ui";

export type IconName = keyof typeof Ionicons.glyphMap;
/** Ionicons, plus the two 15-second skip glyphs that only MaterialCommunityIcons has. */
export type AnyIcon = IconName | "mci:rewind-15" | "mci:fast-forward-15";

export function Icon({ name, size, color }: { name: AnyIcon; size: number; color: string }) {
  if (name.startsWith("mci:")) {
    return <MaterialCommunityIcons name={name.slice(4) as "rewind-15"} size={size} color={color} accessibilityElementsHidden importantForAccessibility="no" />;
  }
  return <Ionicons name={name as IconName} size={size} color={color} accessibilityElementsHidden importantForAccessibility="no" />;
}

/**
 * Round icon button (Ionicons). Always ≥ 48pt hit area and labelled.
 * `primary` = accent disc, `light` = white disc (the big play buttons).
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
  style?: StyleProp<ViewStyle>;
}) {
  const size = props.size ?? theme.minTap;
  const filled = props.primary || props.light;
  const color = props.color ?? (filled ? theme.onAccent : props.selected ? theme.accent : theme.text);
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
          backgroundColor: props.primary ? theme.accent : props.light ? theme.text : "transparent",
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

/** Color wash from the artwork tint down to the background (product / cast / player headers). */
export function Wash({ glow, height, strength = 1 }: { glow: string; height: number; strength?: number }) {
  return (
    <LinearGradient
      pointerEvents="none"
      colors={[withAlpha(glow, 0.95 * strength), withAlpha(glow, 0.45 * strength), theme.bg]}
      locations={[0, 0.55, 1]}
      style={{ position: "absolute", left: 0, right: 0, top: 0, height }}
    />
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
      style={{ height, backgroundColor: theme.border, borderRadius: height, overflow: "hidden" }}
      accessible={Boolean(label)}
      accessibilityRole="progressbar"
      accessibilityLabel={label}
      accessibilityValue={{ min: 0, max: 100, now: pct }}
    >
      <View style={{ width: `${pct}%`, height, backgroundColor: theme.accent }} />
    </View>
  );
}

export function Banner({ tone = "info", children }: { tone?: "info" | "warn"; children: ReactNode }) {
  return (
    <View
      style={{ backgroundColor: tone === "warn" ? theme.warnBg : theme.elevated, borderLeftWidth: 3, borderLeftColor: tone === "warn" ? theme.error : theme.accent, paddingHorizontal: theme.space(2), paddingVertical: theme.space(1), borderRadius: 6 }}
      accessibilityLiveRegion="polite"
    >
      <Text style={{ color: tone === "warn" ? theme.error : theme.text, fontSize: theme.font.small, lineHeight: 19 }}>{children}</Text>
    </View>
  );
}

/** Bottom sheet built on Modal (accessible: focus moves into it, back/escape closes). */
export function Sheet({ visible, title, onClose, children }: { visible: boolean; title: string; onClose: () => void; children: ReactNode }) {
  const insets = useSafeAreaInsets();
  return (
    <Modal visible={visible} transparent animationType="slide" onRequestClose={onClose} statusBarTranslucent>
      <Pressable style={{ flex: 1, backgroundColor: "rgba(0,0,0,0.55)" }} onPress={onClose} accessibilityLabel="閉じる" accessibilityRole="button" />
      <View
        style={{ backgroundColor: theme.elevated, borderTopLeftRadius: 16, borderTopRightRadius: 24, padding: theme.space(2), paddingBottom: theme.space(2) + insets.bottom, gap: theme.space(1) }}
        accessibilityViewIsModal
      >
        <View style={{ alignSelf: "center", width: 40, height: 4, borderRadius: 2, backgroundColor: theme.border, marginBottom: theme.space(1) }} />
        <Text style={s.h2} accessibilityRole="header">{title}</Text>
        {children}
      </View>
    </Modal>
  );
}

/** Settings/list row: label + optional detail, chevron or trailing control. */
export function Row(props: { label: string; detail?: string; icon?: IconName; onPress?: () => void; trailing?: ReactNode; danger?: boolean; disabled?: boolean }) {
  const body = (
    <View style={{ flexDirection: "row", alignItems: "center", minHeight: 56, gap: theme.space(1.5), opacity: props.disabled ? 0.45 : 1 }}>
      {props.icon ? <Ionicons name={props.icon} size={22} color={props.danger ? theme.error : theme.sub} accessibilityElementsHidden importantForAccessibility="no" /> : null}
      <View style={{ flex: 1 }}>
        <Text style={[s.body, { fontWeight: "600" }, props.danger ? { color: theme.error } : null]}>{props.label}</Text>
        {props.detail ? <Text style={s.sub}>{props.detail}</Text> : null}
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

export function SwitchRow({ label, detail, value, onChange }: { label: string; detail?: string; value: boolean; onChange: (v: boolean) => void }) {
  return (
    <Row
      label={label}
      {...(detail ? { detail } : {})}
      trailing={<Switch value={value} onValueChange={onChange} accessibilityLabel={label} trackColor={{ true: theme.accent, false: theme.border }} thumbColor={value ? theme.onAccent : theme.sub} {...({ activeThumbColor: theme.onAccent } as object)} />}
    />
  );
}

export function Divider() {
  return <View style={{ height: 1, backgroundColor: theme.border }} />;
}

export function formatBytes(n: number): string {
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

/** Large left-aligned title for tab screens (they have no navigation header). */
export function TabHeader({ title, right, children }: { title: string; right?: ReactNode; children?: ReactNode }) {
  const insets = useSafeAreaInsets();
  return (
    <View style={{ paddingTop: insets.top + theme.space(2), gap: theme.space(1.5) }}>
      <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", minHeight: theme.minTap }}>
        <Text style={s.h1} accessibilityRole="header">{title}</Text>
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
