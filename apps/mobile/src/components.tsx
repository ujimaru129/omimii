import type { ReactNode } from "react";
import { Modal, Pressable, type StyleProp, Switch, Text, View, type ViewStyle } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { theme } from "./theme";
import { s } from "./ui";

/** Round icon button with a text glyph (no icon font dependency). Always ≥ 48pt and labelled. */
export function IconButton(props: {
  glyph: string;
  label: string;
  onPress: () => void;
  size?: number;
  primary?: boolean;
  disabled?: boolean;
  selected?: boolean;
  style?: StyleProp<ViewStyle>;
}) {
  const size = Math.max(theme.minTap, props.size ?? theme.minTap);
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={props.label}
      accessibilityState={{ disabled: Boolean(props.disabled), ...(props.selected === undefined ? {} : { selected: props.selected }) }}
      disabled={props.disabled}
      onPress={props.onPress}
      hitSlop={4}
      style={({ pressed }) => [
        {
          width: size, height: size, borderRadius: size / 2, alignItems: "center", justifyContent: "center",
          backgroundColor: props.primary ? theme.accent : props.selected ? theme.card : "transparent",
          opacity: props.disabled ? 0.35 : pressed ? 0.6 : 1,
        },
        props.style,
      ]}
    >
      <Text
        style={{ color: props.primary ? theme.onAccent : props.selected ? theme.accent : theme.text, fontSize: size * (props.primary ? 0.42 : 0.4), fontWeight: "600" }}
        allowFontScaling={false}
        importantForAccessibility="no"
        accessibilityElementsHidden
      >
        {props.glyph}
      </Text>
    </Pressable>
  );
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
      style={{ backgroundColor: tone === "warn" ? "#3A2A2C" : "#2B2740", borderLeftWidth: 3, borderLeftColor: tone === "warn" ? theme.error : theme.accent, paddingHorizontal: theme.space(2), paddingVertical: theme.space(1), borderRadius: 12 }}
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
        style={{ backgroundColor: theme.card, borderTopLeftRadius: 24, borderTopRightRadius: 24, padding: theme.space(2), paddingBottom: theme.space(2) + insets.bottom, gap: theme.space(1) }}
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
export function Row(props: { label: string; detail?: string; onPress?: () => void; trailing?: ReactNode; danger?: boolean; disabled?: boolean }) {
  const body = (
    <View style={{ flexDirection: "row", alignItems: "center", minHeight: 52, gap: theme.space(1), opacity: props.disabled ? 0.45 : 1 }}>
      <View style={{ flex: 1 }}>
        <Text style={[s.body, props.danger ? { color: theme.error } : null]}>{props.label}</Text>
        {props.detail ? <Text style={s.sub}>{props.detail}</Text> : null}
      </View>
      {props.trailing ?? (props.onPress ? <Text style={[s.sub, { fontSize: 18 }]} importantForAccessibility="no">›</Text> : null)}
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
