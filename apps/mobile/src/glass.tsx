import { BlurView } from "expo-blur";
import { type ReactNode, useEffect, useState } from "react";
import { AccessibilityInfo, Platform, type StyleProp, StyleSheet, View, type ViewStyle } from "react-native";
import { GLASS, type GlassKind, theme } from "./theme";

/**
 * Glass (ADR-0048 §3), only where the A design uses it: the mini player (`mini`), round buttons over a
 * photo or the work's colour (`photo`, `photoBright`) and the 写真集＋ボイス control panel (`panel`). Each
 * has its own fill and blur; there is no white gradient or top highlight any more (ADR-0046's recipe is
 * gone). `color` makes a glass of any colour (the work's colour at 85%, with `solid` as its fallback).
 *
 * Blur: on the web preview `backdrop-filter`, on iOS expo-blur's BlurView. Android gets no live blur
 * (expo-blur needs a blur target there, which these floating surfaces cannot have), so it uses the solid
 * fill of the same colour — as does any device with "reduce transparency" on (iOS).
 * Unverified on real devices: how heavy the blur looks (ADR-0048 未確認).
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

/** The fill of the secondary buttons, the search field and the segment ground on paper (no blur). */
export const fillStyle: ViewStyle = { backgroundColor: theme.fill };

export function Glass({ kind = "photo", color, radius = 12, style, children, pointerEvents }: {
  kind?: GlassKind;
  /** a glass of this colour instead of a named one: `{ fill, solid }` */
  color?: { fill: string; solid: string; blur?: number };
  radius?: number;
  style?: StyleProp<ViewStyle>;
  children?: ReactNode;
  pointerEvents?: "auto" | "none" | "box-none" | "box-only";
}) {
  const live = useGlassBlur();
  const g = GLASS[kind];
  const fill = color?.fill ?? g.fill;
  const solid = color?.solid ?? g.solid;
  const blur = color?.blur ?? g.blur;
  const shadow = color ? "" : g.shadow;
  if (Platform.OS === "web") {
    return (
      <View
        pointerEvents={pointerEvents}
        style={[{ borderRadius: radius, backgroundColor: live ? fill : solid }, shadow ? { boxShadow: shadow } : null, live ? ({ backdropFilter: `blur(${blur}px)`, WebkitBackdropFilter: `blur(${blur}px)` } as ViewStyle) : null, style]}
      >
        {children}
      </View>
    );
  }
  return (
    <View pointerEvents={pointerEvents} style={[{ borderRadius: radius }, shadow ? { boxShadow: shadow } : null, style]}>
      <View pointerEvents="none" style={[StyleSheet.absoluteFill, { borderRadius: radius, overflow: "hidden" }]}>
        {live ? <BlurView intensity={Math.round(blur * 2.5)} tint={color ? "dark" : g.tint} style={StyleSheet.absoluteFill} /> : null}
        <View style={[StyleSheet.absoluteFill, { backgroundColor: live ? fill : solid }]} />
      </View>
      {children}
    </View>
  );
}
