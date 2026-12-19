import { BlurView } from "expo-blur";
import { type ReactNode, useEffect, useState } from "react";
import { AccessibilityInfo, Image, Platform, type StyleProp, StyleSheet, View, type ViewStyle } from "react-native";
import GLOW from "../assets/glow/glow.png";
import { glass, glassStrong, theme } from "./theme";

/**
 * Frosted glass (ADR-0042 2). `glass` for cards, tables, chips and round buttons; `strong` for what
 * floats over the page (mini player, tab bar, player panel, the header over the work page).
 *
 * Blur: on the web preview `backdrop-filter`, on iOS expo-blur's BlurView. Android gets no live blur
 * (expo-blur needs a blur target there, which these floating bars cannot have), so it uses the solid
 * fallback of the same shape — as does any device with "reduce transparency" on (iOS).
 * Unverified on real devices: how heavy the blur is and how it looks (ADR-0042 未確認).
 */

let reduceTransparency = false;
const listeners = new Set<(v: boolean) => void>();
let watching = false;
function watchReduceTransparency() {
  if (watching) return;
  watching = true;
  void AccessibilityInfo.isReduceTransparencyEnabled?.().then((v) => {
    reduceTransparency = v;
    for (const l of listeners) l(v);
  }, () => undefined);
  AccessibilityInfo.addEventListener?.("reduceTransparencyChanged", (v: boolean) => {
    reduceTransparency = v;
    for (const l of listeners) l(v);
  });
}

/** True when live blur is used: not on Android, and not with "reduce transparency" on. */
export function useGlassBlur(): boolean {
  const [reduce, setReduce] = useState(reduceTransparency);
  useEffect(() => {
    watchReduceTransparency();
    listeners.add(setReduce);
    setReduce(reduceTransparency);
    return () => { listeners.delete(setReduce); };
  }, []);
  return Platform.OS !== "android" && !reduce;
}

/** The static glass look as a style (for Pressables that are cards). Same shape as `Glass`, no blur. */
export const glassStyle: ViewStyle = { backgroundColor: glass.bg, borderWidth: 1, borderColor: glass.line };

export function Glass({ strong, radius = theme.radiusLg, style, children, pointerEvents }: {
  strong?: boolean;
  radius?: number;
  style?: StyleProp<ViewStyle>;
  children?: ReactNode;
  pointerEvents?: "auto" | "none" | "box-none" | "box-only";
}) {
  const blur = useGlassBlur();
  const g = strong ? glassStrong : glass;
  const fill = blur ? g.bg : g.solid;
  const web = Platform.OS === "web" && blur
    ? ({ backdropFilter: strong ? "blur(30px) saturate(170%)" : "blur(24px) saturate(160%)" } as ViewStyle)
    : null;
  return (
    <View pointerEvents={pointerEvents} style={[{ borderRadius: radius, borderWidth: 1, borderColor: g.line, overflow: "hidden" }, Platform.OS === "web" ? { backgroundColor: fill } : null, web, style]}>
      {Platform.OS !== "web" && blur ? (
        <BlurView intensity={strong ? 40 : 30} tint={strong ? "systemUltraThinMaterialDark" : "dark"} style={StyleSheet.absoluteFill} pointerEvents="none" />
      ) : null}
      {Platform.OS !== "web" ? <View pointerEvents="none" style={[StyleSheet.absoluteFill, { backgroundColor: fill }]} /> : null}
      <View pointerEvents="none" style={{ position: "absolute", top: 0, left: radius * 0.6, right: radius * 0.6, height: 1, backgroundColor: g.top }} />
      {children}
    </View>
  );
}

/**
 * A soft radial glow of colour on the ground (ADR-0042 2: 表紙の色のにじみ), under the text. A white
 * radial-gradient image tinted with the colour, so it needs no SVG or gradient library.
 */
export function Glow({ color, x, y, width, height, opacity = 0.42 }: { color: string; x: number; y: number; width: number; height?: number; opacity?: number }) {
  return (
    <Image
      source={GLOW}
      pointerEvents="none"
      accessibilityElementsHidden
      importantForAccessibility="no"
      resizeMode="stretch"
      tintColor={color}
      style={{ position: "absolute", left: x, top: y, width, height: height ?? width, opacity, tintColor: color }}
    />
  );
}

/** Glow colour of a work page / the player: accent when the work has an image, else its jacketTone colour. */
export function glowColorFor(hasImage: boolean, toneBg: string): string {
  return hasImage ? theme.accent : toneBg;
}
