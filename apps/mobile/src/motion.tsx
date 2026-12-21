import { type ReactNode, useCallback, useEffect, useRef, useState } from "react";
import { AccessibilityInfo, Animated, Easing, type GestureResponderEvent, Platform, Pressable, type PressableProps, type StyleProp, View, type ViewStyle } from "react-native";

/**
 * Motion (A+, ADR-0042 / ADR-0046): level bars while audio plays, the press-sink of buttons and cards,
 * the player's slow zoom. Decoration only: it stops when the OS "reduce motion" setting is on, and
 * carries nothing that is not also in text.
 */
const native = Platform.OS !== "web";

// One watcher of the OS "reduce motion" setting for the whole app (many pressables read it).
let reduceMotion = false;
const motionListeners = new Set<(v: boolean) => void>();
let watchingMotion = false;
function watchReduceMotion() {
  if (watchingMotion) return;
  watchingMotion = true;
  const set = (v: boolean) => {
    reduceMotion = v;
    for (const l of motionListeners) l(v);
  };
  void AccessibilityInfo.isReduceMotionEnabled?.().then(set, () => undefined);
  AccessibilityInfo.addEventListener?.("reduceMotionChanged", set);
}

export function useReduceMotion(): boolean {
  const [reduce, setReduce] = useState(reduceMotion);
  useEffect(() => {
    watchReduceMotion();
    motionListeners.add(setReduce);
    setReduce(reduceMotion);
    return () => { motionListeners.delete(setReduce); };
  }, []);
  return reduce;
}

const AnimatedPressable = Animated.createAnimatedComponent(Pressable);
const PRESS_EASE = Easing.bezier(0.2, 0.7, 0.2, 1);

/**
 * A Pressable that sinks a little while held (ADR-0046 1: scale 0.97 over 180ms). Nothing moves with
 * "reduce motion" on. `style` may be a function of `pressed`, as with Pressable.
 */
export function PressScale({ style, onPressIn, onPressOut, children, scaleTo = 0.97, ...rest }: Omit<PressableProps, "style" | "children"> & {
  style?: StyleProp<ViewStyle> | ((state: { pressed: boolean }) => StyleProp<ViewStyle>);
  children?: ReactNode;
  scaleTo?: number;
}) {
  const reduce = useReduceMotion();
  const scale = useRef(new Animated.Value(1)).current;
  const [pressed, setPressed] = useState(false);
  const to = useCallback((v: number) => {
    if (reduce) { scale.setValue(1); return; }
    Animated.timing(scale, { toValue: v, duration: 180, easing: PRESS_EASE, useNativeDriver: native }).start();
  }, [reduce, scale]);
  const resolved = typeof style === "function" ? style({ pressed }) : style;
  return (
    <AnimatedPressable
      {...rest}
      onPressIn={(e: GestureResponderEvent) => { setPressed(true); to(scaleTo); onPressIn?.(e); }}
      onPressOut={(e: GestureResponderEvent) => { setPressed(false); to(1); onPressOut?.(e); }}
      style={[resolved, { transform: [{ scale }] }]}
    >
      {children}
    </AnimatedPressable>
  );
}

/**
 * The player's slow zoom on the cover / scene photo (ADR-0046 3): 1 → 1.06 over 16s and back, for as
 * long as it is shown. Held at 1 with "reduce motion" on.
 */
export function useSlowZoom(): Animated.AnimatedInterpolation<number> {
  const t = useLoop(16_000, { pingPong: true, rest: 0 });
  return t.interpolate({ inputRange: [0, 1], outputRange: [1, 1.06] });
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
