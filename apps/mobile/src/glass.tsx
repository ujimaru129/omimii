import { BlurView } from "expo-blur";
import { type ReactNode, useEffect, useState } from "react";
import { AccessibilityInfo, Image, Platform, type StyleProp, StyleSheet, View, type ViewStyle } from "react-native";
import GLOW from "../assets/glow/glow.png";
import { glass, glassStrong, theme } from "./theme";

/**
 * Glass (ADR-0046 1, one recipe for every framed surface): `Glass` for cards, chips and round buttons on
 * a coloured ground; `strong` for what floats over a clear photo (the player panel, the tab bar, the
 * mini player, the header over the work page). Both: a white top→bottom gradient (0.14→0.05), a 1px
 * border (0.16), an inner 1px top highlight (0.28), blur 30 and a soft drop shadow; `strong` adds a dark
 * base `rgba(20,18,17,0.50)` under the gradient. `glassStyle` is the same look as a plain style (no live
 * blur), for Pressables that are themselves the glass (chips, pills, small round buttons).
 *
 * Blur: on the web preview `backdrop-filter: blur(30px) saturate(130%)`, on iOS expo-blur's BlurView.
 * Android gets no live blur (expo-blur needs a blur target there, which these floating surfaces cannot
 * have), so it uses the solid fallback of the same shape — as does any device with "reduce
 * transparency" on (iOS). The gradient and shadows use React Native's `backgroundImage` / `boxShadow`.
 * Unverified on real devices: how heavy the blur is and how it looks (ADR-0042 / ADR-0046 未確認);
 * native BlurView has no saturation setting.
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

/** The glass look as a style (no live blur): gradient, border, inner top highlight and drop shadow. */
export const glassStyle: ViewStyle = { backgroundImage: glass.gradient, borderWidth: 1, borderColor: glass.line, boxShadow: glass.boxShadow };

const webBlur = `blur(${glass.blur}px) saturate(${Math.round(glass.saturate * 100)}%)`;

export function Glass({ strong, radius = theme.radiusLg, flat, style, children, pointerEvents }: {
  strong?: boolean;
  radius?: number;
  /** no border, highlight or shadow (the strip behind the status bar) */
  flat?: boolean;
  style?: StyleProp<ViewStyle>;
  children?: ReactNode;
  pointerEvents?: "auto" | "none" | "box-none" | "box-only";
}) {
  const blur = useGlassBlur();
  const g = strong ? glassStrong : glass;
  // With blur: the (strong) dark base under the white gradient. Without: the solid fill alone.
  const base = blur ? (strong ? glassStrong.base : "transparent") : g.solid;
  const fill: ViewStyle = {
    backgroundColor: base,
    ...(blur ? { backgroundImage: g.gradient } : null),
    ...(flat ? null : { borderWidth: 1, borderColor: g.line }),
  };
  if (Platform.OS === "web") {
    return (
      <View
        pointerEvents={pointerEvents}
        style={[{ borderRadius: radius }, fill, flat ? null : { boxShadow: g.boxShadow }, blur ? ({ backdropFilter: webBlur } as ViewStyle) : null, style]}
      >
        {children}
      </View>
    );
  }
  return (
    <View pointerEvents={pointerEvents} style={[{ borderRadius: radius }, flat ? null : { boxShadow: g.shadow }, style]}>
      <View pointerEvents="none" style={[StyleSheet.absoluteFill, { borderRadius: radius, overflow: "hidden" }]}>
        {blur ? <BlurView intensity={50} tint="dark" style={StyleSheet.absoluteFill} /> : null}
        <View style={[StyleSheet.absoluteFill, { borderRadius: radius }, fill, flat ? null : { boxShadow: `inset 0px 1px 0px ${g.highlight}` }]} />
      </View>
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
