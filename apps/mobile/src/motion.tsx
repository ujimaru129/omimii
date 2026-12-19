import { useEffect, useRef, useState } from "react";
import { AccessibilityInfo, Animated, Easing, Platform, View } from "react-native";

/**
 * Motion (A+, ADR-0042): level bars while audio plays. Decoration only: it stops when the OS
 * "reduce motion" setting is on, and carries nothing that is not also in text.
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
