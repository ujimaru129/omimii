import { clampPageOffset, pageFillScale, pageFitSize } from "@mimii/domain";
import { type ReactNode, useEffect, useRef } from "react";
import { Animated, type GestureResponderEvent, PanResponder, View } from "react-native";
import { useReduceMotion } from "./motion";

/** Two taps within this many ms (and close together) zoom in or out. */
const DOUBLE_TAP_MS = 260;
/** A touch that moves less than this is a tap. */
const TAP_SLOP = 10;

type Touch = { pageX: number; pageY: number; locationX: number; locationY: number };

function spread(t: readonly Touch[]): number {
  const a = t[0];
  const b = t[1];
  return a && b ? Math.hypot(a.pageX - b.pageX, a.pageY - b.pageY) : 0;
}

/**
 * The page stage of the photobook viewer with zoom (2026-12-28, operator: 「各端末合わせの画面いっぱい
 * までの拡大で止める」). The page starts whole; pinch or double-tap zooms it, and zoom stops when the
 * page fills this device's stage (`pageFillScale`), so nothing is ever smaller than the screen or
 * blown up past it. Zoomed, one finger moves the page within the screen; a double tap goes back.
 * A single tap is passed on (`onTap`: full screen on and off), a little later so a double tap can win.
 *
 * Only built-in React Native pieces (PanResponder / Animated), no new native module. While zoomed or
 * pinching, `onZoomingChange(true)` lets the viewer stop the page swipe.
 */
export function ZoomStage({ width, height, aspect, active, onTap, onZoomingChange, children }: {
  width: number;
  height: number;
  /** width / height of what is shown (a spread half: its page shape); 0 = not zoomable (a notice). */
  aspect: number;
  /** This is the page on screen; any other page goes back to whole. */
  active: boolean;
  onTap: () => void;
  onZoomingChange: (zooming: boolean) => void;
  children: ReactNode;
}) {
  const reduce = useReduceMotion();
  const fit = pageFitSize(aspect, width, height);
  const maxScale = aspect > 0 ? pageFillScale(fit.width, fit.height, width, height) : 1;
  const zoomable = maxScale > 1.01;

  const scale = useRef(new Animated.Value(1)).current;
  const tx = useRef(new Animated.Value(0)).current;
  const ty = useRef(new Animated.Value(0)).current;
  // The values as JS sees them (Animated values are not read back).
  const now = useRef({ s: 1, x: 0, y: 0 });
  const g = useRef({ s0: 1, x0: 0, y0: 0, d0: 0, pinch: false, moved: false, lastTap: 0, tapTimer: null as ReturnType<typeof setTimeout> | null });
  const props = useRef({ fit, maxScale, width, height, zoomable, onTap, onZoomingChange, reduce });
  props.current = { fit, maxScale, width, height, zoomable, onTap, onZoomingChange, reduce };

  const set = (s: number, x: number, y: number, animate: boolean) => {
    const p = props.current;
    const cx = clampPageOffset(x, p.fit.width, s, p.width);
    const cy = clampPageOffset(y, p.fit.height, s, p.height);
    now.current = { s, x: cx, y: cy };
    if (animate && !p.reduce) {
      Animated.parallel([
        Animated.timing(scale, { toValue: s, duration: 200, useNativeDriver: true }),
        Animated.timing(tx, { toValue: cx, duration: 200, useNativeDriver: true }),
        Animated.timing(ty, { toValue: cy, duration: 200, useNativeDriver: true }),
      ]).start();
    } else {
      scale.setValue(s);
      tx.setValue(cx);
      ty.setValue(cy);
    }
    p.onZoomingChange(s > 1.01);
  };

  // Another page on screen, the device turned, or the page size changed: back to whole.
  useEffect(() => {
    if (!active || now.current.s !== 1) set(1, 0, 0, false);
  }, [active, width, height, aspect]);
  useEffect(() => () => { if (g.current.tapTimer) clearTimeout(g.current.tapTimer); }, []);

  const responder = useRef(PanResponder.create({
    // Taps and pinches start here; a one-finger swipe on a whole page goes to the page list.
    onStartShouldSetPanResponder: () => true,
    onMoveShouldSetPanResponder: (_e, st) => st.numberActiveTouches >= 2 || now.current.s > 1.01,
    onPanResponderTerminationRequest: (_e, st) => !(st.numberActiveTouches >= 2 || now.current.s > 1.01 || g.current.pinch),
    // Android: PanResponder blocks the native scroll view by default once it has the touch, which would
    // stop the page swipe on a whole page (2026-12-29, operator: 「スワイプができなくなってる」). Only a
    // zoomed page keeps the touch (the list is not scrollable then anyway).
    onShouldBlockNativeResponder: () => now.current.s > 1.01,
    onPanResponderGrant: () => {
      g.current = { ...g.current, s0: now.current.s, x0: now.current.x, y0: now.current.y, d0: 0, pinch: false, moved: false };
    },
    onPanResponderMove: (e: GestureResponderEvent, st) => {
      const p = props.current;
      const touches = e.nativeEvent.touches as unknown as Touch[];
      if (Math.abs(st.dx) > TAP_SLOP || Math.abs(st.dy) > TAP_SLOP) g.current.moved = true;
      if (touches.length >= 2 && p.zoomable) {
        const d = spread(touches);
        if (!g.current.pinch || g.current.d0 === 0) {
          g.current = { ...g.current, pinch: true, d0: d, s0: now.current.s, x0: now.current.x, y0: now.current.y, moved: true };
          p.onZoomingChange(true);
          return;
        }
        const s = Math.min(p.maxScale, Math.max(1, (g.current.s0 * d) / g.current.d0));
        const k = s / g.current.s0;
        set(s, g.current.x0 * k, g.current.y0 * k, false);
        return;
      }
      if (g.current.pinch) {
        // One finger left after a pinch: carry on moving from here.
        g.current = { ...g.current, pinch: false, x0: now.current.x - st.dx, y0: now.current.y - st.dy };
      }
      if (now.current.s > 1.01) set(now.current.s, g.current.x0 + st.dx, g.current.y0 + st.dy, false);
    },
    onPanResponderRelease: (e: GestureResponderEvent) => {
      const p = props.current;
      const wasPinch = g.current.pinch;
      g.current.pinch = false;
      if (wasPinch || g.current.moved) {
        p.onZoomingChange(now.current.s > 1.01);
        return;
      }
      const t = Date.now();
      if (p.zoomable && t - g.current.lastTap < DOUBLE_TAP_MS) {
        g.current.lastTap = 0;
        if (g.current.tapTimer) clearTimeout(g.current.tapTimer);
        g.current.tapTimer = null;
        if (now.current.s > 1.01) {
          set(1, 0, 0, true);
        } else {
          // Zoom to fill, keeping the tapped point where it was as far as the edges allow.
          const px = e.nativeEvent.locationX - p.width / 2;
          const py = e.nativeEvent.locationY - p.height / 2;
          set(p.maxScale, px * (1 - p.maxScale), py * (1 - p.maxScale), true);
        }
        return;
      }
      // Nothing to zoom (the page already fills this stage): the tap acts at once, and does not start a
      // double tap that the next tap, on a changed stage (full screen), would complete.
      if (!p.zoomable) { g.current.lastTap = 0; p.onTap(); return; }
      g.current.lastTap = t;
      if (g.current.tapTimer) clearTimeout(g.current.tapTimer);
      g.current.tapTimer = setTimeout(() => { g.current.tapTimer = null; props.current.onTap(); }, DOUBLE_TAP_MS);
    },
    onPanResponderTerminate: () => {
      g.current.pinch = false;
      props.current.onZoomingChange(now.current.s > 1.01);
    },
  })).current;

  return (
    <View
      {...responder.panHandlers}
      // Two fingers down: stop the page swipe at once, before the list can take the move.
      onTouchStart={(e) => { if (zoomable && e.nativeEvent.touches.length >= 2) onZoomingChange(true); }}
      style={{ width, height, overflow: "hidden", alignItems: "center", justifyContent: "center" }}
    >
      <Animated.View style={{ width, height, alignItems: "center", justifyContent: "center", transform: [{ translateX: tx }, { translateY: ty }, { scale }] }}>
        {children}
      </Animated.View>
    </View>
  );
}
