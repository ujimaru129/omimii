import { Image as ExpoImage } from "expo-image";
import { LinearGradient } from "expo-linear-gradient";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { AccessibilityInfo, Animated, Easing, Image, type LayoutChangeEvent, Platform, type StyleProp, StyleSheet, View, type ViewStyle } from "react-native";
import GLOW_LIME from "../assets/night/glow-lime.png";
import GLOW_PAPER from "../assets/night/glow-paper.png";
import GLOW_RED from "../assets/night/glow-red.png";
import { night } from "./theme";

/**
 * Motion for D (ADR-0030): slow photo push-in, a light that runs round the edge of the main
 * buttons, a nudging arrow, level bars while audio plays and the drifting night light behind the
 * player. All of it is decoration: it stops when the OS "reduce motion" setting is on, and nothing
 * here carries information that is not also in text.
 */
const native = Platform.OS !== "web";

export function useReduceMotion(): boolean {
  const [reduce, setReduce] = useState(false);
  useEffect(() => {
    let alive = true;
    void AccessibilityInfo.isReduceMotionEnabled().then((v) => { if (alive) setReduce(v); });
    const sub = AccessibilityInfo.addEventListener("reduceMotionChanged", setReduce);
    return () => { alive = false; sub.remove(); };
  }, []);
  return reduce;
}

/** 0→1→0… forever (or held at `rest` when motion is reduced / `run` is false). */
function useLoop(ms: number, opts: { run?: boolean; pingPong?: boolean; rest?: number; delay?: number } = {}) {
  const reduce = useReduceMotion();
  const v = useRef(new Animated.Value(opts.rest ?? 0)).current;
  const run = (opts.run ?? true) && !reduce;
  useEffect(() => {
    if (!run) { v.stopAnimation(); v.setValue(opts.rest ?? 0); return; }
    v.setValue(0);
    const step = Animated.timing(v, { toValue: 1, duration: ms, easing: opts.pingPong ? Easing.inOut(Easing.sin) : Easing.linear, useNativeDriver: native, delay: opts.delay ?? 0 });
    const anim = opts.pingPong
      ? Animated.loop(Animated.sequence([step, Animated.timing(v, { toValue: 0, duration: ms, easing: Easing.inOut(Easing.sin), useNativeDriver: native })]))
      : Animated.loop(step);
    anim.start();
    return () => anim.stop();
  }, [run, ms, v, opts.pingPong, opts.rest, opts.delay]);
  return v;
}

/** A photo that slowly pushes in and drifts (Ken Burns). Fills its parent. */
export function KenBurns({ uri, label }: { uri: string; label?: string }) {
  const t = useLoop(16000, { pingPong: true });
  const scale = t.interpolate({ inputRange: [0, 1], outputRange: [1.02, 1.12] });
  const tx = t.interpolate({ inputRange: [0, 1], outputRange: [0, -8] });
  return (
    <Animated.View style={[StyleSheet.absoluteFill, { transform: [{ scale }, { translateX: tx }] }]}>
      <ExpoImage source={{ uri }} style={StyleSheet.absoluteFill} contentFit="cover" accessible={Boolean(label)} accessibilityLabel={label} />
    </Animated.View>
  );
}

/** Level bars next to "now playing" (decorative). */
export function EqBars({ color, playing, bars = 4, height = 16 }: { color: string; playing: boolean; bars?: number; height?: number }) {
  const t = useLoop(1100, { run: playing, rest: 0.4 });
  return (
    <View style={{ flexDirection: "row", alignItems: "flex-end", gap: 3, height }} accessibilityElementsHidden importantForAccessibility="no">
      {Array.from({ length: bars }, (_, i) => {
        const phase = [0, 0.35, 0.7, 0.15, 0.55, 0.85][i % 6] ?? 0;
        const scaleY = t.interpolate({ inputRange: [0, 0.5, 1], outputRange: [0.3 + phase * 0.5, 1 - phase * 0.4, 0.3 + phase * 0.5] });
        return <Animated.View key={i} style={{ width: 3, height, borderRadius: 2, backgroundColor: color, transform: [{ translateY: height / 2 }, { scaleY }, { translateY: -height / 2 }] }} />;
      })}
    </View>
  );
}

/** The arrow disc that nudges right every few seconds (primary buttons). */
export function NudgeDisc({ children, color, size = 40, run = true }: { children: ReactNode; color: string; size?: number; run?: boolean }) {
  const t = useLoop(4400, { run });
  const translateX = t.interpolate({ inputRange: [0, 0.06, 0.12, 1], outputRange: [0, 5, 0, 0] });
  return (
    <Animated.View style={{ width: size, height: size, borderRadius: size / 2, backgroundColor: color, alignItems: "center", justifyContent: "center", transform: [{ translateX }] }}>
      {children}
    </Animated.View>
  );
}

/**
 * Pill whose 1.5pt edge has a light running round it (MARUMIE CAMERA's "beam" buttons).
 * `ring` is the edge colour; children sit on `fill`. Height is fixed, width follows the parent.
 */
export function BeamEdge({ height, ring, fill, children, style }: { height: number; ring: string; fill: string; children: ReactNode; style?: StyleProp<ViewStyle> }) {
  const [w, setW] = useState(0);
  const t = useLoop(4500);
  const rotate = t.interpolate({ inputRange: [0, 1], outputRange: ["0deg", "360deg"] });
  const d = Math.ceil(Math.hypot(w, height)) + 4;
  const onLayout = (e: LayoutChangeEvent) => setW(e.nativeEvent.layout.width);
  return (
    <View onLayout={onLayout} style={[{ height, borderRadius: height / 2, overflow: "hidden", padding: 1.5, backgroundColor: withA(ring, 0.22) }, style]}>
      {w ? (
        <Animated.View pointerEvents="none" style={{ position: "absolute", width: d, height: d, left: (w - d) / 2, top: (height - d) / 2, transform: [{ rotate }] }}>
          <LinearGradient
            colors={["transparent", "transparent", ring, "transparent", "transparent", withA(ring, 0.55), "transparent"]}
            locations={[0, 0.36, 0.42, 0.48, 0.86, 0.9, 0.94]}
            start={{ x: 0, y: 0.5 }}
            end={{ x: 1, y: 0.5 }}
            style={StyleSheet.absoluteFill}
          />
        </Animated.View>
      ) : null}
      <View style={{ flex: 1, borderRadius: (height - 3) / 2, backgroundColor: fill, overflow: "hidden" }}>{children}</View>
    </View>
  );
}

/** Slow red / lime / cream light on the night ground (behind the player). */
export function NightGlow() {
  const a = useLoop(14000, { pingPong: true });
  const b = useLoop(17000, { pingPong: true, delay: 600 });
  const move = (v: Animated.Value, dx: number, dy: number) => [
    { translateX: v.interpolate({ inputRange: [0, 1], outputRange: [0, dx] }) },
    { translateY: v.interpolate({ inputRange: [0, 1], outputRange: [0, dy] }) },
    { scale: v.interpolate({ inputRange: [0, 1], outputRange: [1, 1.15] }) },
  ];
  return (
    <View style={[StyleSheet.absoluteFill, { backgroundColor: night.bg, overflow: "hidden" }]} pointerEvents="none" accessibilityElementsHidden importantForAccessibility="no">
      <Animated.View style={{ position: "absolute", left: -150, top: -120, width: 420, height: 420, opacity: 0.75, transform: move(a, 40, 30) }}>
        <Image source={GLOW_RED} style={{ width: "100%", height: "100%" }} />
      </Animated.View>
      <Animated.View style={{ position: "absolute", right: -170, bottom: 60, width: 440, height: 440, opacity: 0.45, transform: move(b, -30, -40) }}>
        <Image source={GLOW_LIME} style={{ width: "100%", height: "100%" }} />
      </Animated.View>
      <Animated.View style={{ position: "absolute", left: -80, bottom: -140, width: 380, height: 380, opacity: 0.16, transform: move(a, 30, -20) }}>
        <Image source={GLOW_PAPER} style={{ width: "100%", height: "100%" }} />
      </Animated.View>
    </View>
  );
}

function withA(hex: string, a: number): string {
  if (!hex.startsWith("#") || hex.length !== 7) return hex;
  const n = Number.parseInt(hex.slice(1), 16);
  return `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${a})`;
}
