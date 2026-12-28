"use client";
import { clampPageOffset, pageFillScale } from "@mimii/domain";
import { type CSSProperties, type PointerEvent as ReactPointerEvent, type RefObject, useCallback, useEffect, useRef, useState } from "react";

/** Two taps / clicks within this many ms (and close together) zoom in or out. */
export const DOUBLE_TAP_MS = 260;
const TAP_SLOP = 10;

type Zoom = { s: number; x: number; y: number };
const WHOLE: Zoom = { s: 1, x: 0, y: 0 };

/**
 * Zoom for the Web photobook viewer, the same rule as the app (2026-12-28, operator: 「各端末合わせの
 * 画面いっぱいまでの拡大で止める」): the page starts whole and zooms (pinch, double tap / double click)
 * up to filling the stage of this screen (`pageFillScale`), no further.
 * Zoomed, dragging moves the page within the stage. `stage` is the box, `content` the fitted page
 * (its layout size is the fitted size; the zoom is a CSS transform on it). `resetKey` changes → whole.
 */
export function useViewerZoom(stage: RefObject<HTMLElement | null>, content: RefObject<HTMLElement | null>, resetKey: string) {
  const [z, setZ] = useState<Zoom>(WHOLE);
  const zr = useRef(z);
  zr.current = z;
  const pointers = useRef(new Map<number, { x: number; y: number; x0: number; y0: number }>());
  const g = useRef({ d0: 0, s0: 1, x0: 0, y0: 0, moved: false, pinched: false });
  const lastTap = useRef<{ t: number; x: number; y: number } | null>(null);

  const sizes = useCallback(() => {
    const st = stage.current;
    const ct = content.current;
    if (!st || !ct) return null;
    // offsetWidth / offsetHeight ignore the transform: the fitted size.
    return { bw: st.clientWidth, bh: st.clientHeight, fw: ct.offsetWidth, fh: ct.offsetHeight };
  }, [stage, content]);

  const apply = useCallback((s: number, x: number, y: number) => {
    const m = sizes();
    if (!m) return;
    const max = pageFillScale(m.fw, m.fh, m.bw, m.bh);
    const sc = Math.min(max, Math.max(1, s));
    const next = sc <= 1.01 ? WHOLE : { s: sc, x: clampPageOffset(x, m.fw, sc, m.bw), y: clampPageOffset(y, m.fh, sc, m.bh) };
    zr.current = next;
    setZ(next);
  }, [sizes]);

  useEffect(() => { zr.current = WHOLE; setZ(WHOLE); }, [resetKey]);
  useEffect(() => {
    const reset = () => { zr.current = WHOLE; setZ(WHOLE); };
    window.addEventListener("resize", reset);
    return () => window.removeEventListener("resize", reset);
  }, []);

  const zoomable = useCallback(() => {
    const m = sizes();
    return m ? pageFillScale(m.fw, m.fh, m.bw, m.bh) > 1.01 : false;
  }, [sizes]);

  /** Double tap / click at a point of the stage: whole ↔ filling, keeping that point in place. */
  const toggleAt = useCallback((clientX: number, clientY: number) => {
    const m = sizes();
    const st = stage.current;
    if (!m || !st) return;
    if (zr.current.s > 1.01) { apply(1, 0, 0); return; }
    const r = st.getBoundingClientRect();
    const max = pageFillScale(m.fw, m.fh, m.bw, m.bh);
    const px = clientX - (r.left + r.width / 2);
    const py = clientY - (r.top + r.height / 2);
    apply(max, px * (1 - max), py * (1 - max));
  }, [apply, sizes, stage]);

  /**
   * Called by the stage's click handler. Returns "double" when this click made a double tap (zoom
   * handled), "zoomed" while zoomed (the click turns no page), else "single".
   */
  const onClickTap = useCallback((clientX: number, clientY: number): "double" | "zoomed" | "single" => {
    const now = Date.now();
    const prev = lastTap.current;
    if (prev && now - prev.t < DOUBLE_TAP_MS && Math.hypot(clientX - prev.x, clientY - prev.y) < 40 && (zr.current.s > 1.01 || zoomable())) {
      lastTap.current = null;
      toggleAt(clientX, clientY);
      return "double";
    }
    lastTap.current = { t: now, x: clientX, y: clientY };
    return zr.current.s > 1.01 ? "zoomed" : "single";
  }, [toggleAt, zoomable]);

  const onPointerDown = useCallback((e: ReactPointerEvent<HTMLElement>) => {
    // The ⤢ / ✕ button and links keep their own clicks.
    if ((e.target as HTMLElement).closest("button, a")) return;
    pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY, x0: e.clientX, y0: e.clientY });
    const ps = [...pointers.current.values()];
    if (ps.length === 2 && ps[0] && ps[1]) {
      g.current = { d0: Math.hypot(ps[0].x - ps[1].x, ps[0].y - ps[1].y), s0: zr.current.s, x0: zr.current.x, y0: zr.current.y, moved: true, pinched: true };
    } else if (ps.length === 1) {
      g.current = { d0: 0, s0: zr.current.s, x0: zr.current.x, y0: zr.current.y, moved: false, pinched: false };
    }
    if (zr.current.s > 1.01 || ps.length >= 2) e.currentTarget.setPointerCapture?.(e.pointerId);
  }, []);

  const onPointerMove = useCallback((e: ReactPointerEvent<HTMLElement>) => {
    const p = pointers.current.get(e.pointerId);
    if (!p) return;
    p.x = e.clientX;
    p.y = e.clientY;
    const ps = [...pointers.current.values()];
    if (ps.length >= 2 && ps[0] && ps[1] && g.current.d0 > 0) {
      const d = Math.hypot(ps[0].x - ps[1].x, ps[0].y - ps[1].y);
      const s = (g.current.s0 * d) / g.current.d0;
      const k = Math.max(1, s) / g.current.s0;
      apply(s, g.current.x0 * k, g.current.y0 * k);
      return;
    }
    if (Math.hypot(e.clientX - p.x0, e.clientY - p.y0) > TAP_SLOP) g.current.moved = true;
    if (zr.current.s > 1.01 && ps.length === 1) apply(zr.current.s, g.current.x0 + (e.clientX - p.x0), g.current.y0 + (e.clientY - p.y0));
  }, [apply]);

  const onPointerUp = useCallback((e: ReactPointerEvent<HTMLElement>) => {
    pointers.current.delete(e.pointerId);
    const rest = [...pointers.current.values()];
    // One finger left after a pinch: carry on dragging from where it is.
    if (rest.length === 1 && rest[0]) {
      rest[0].x0 = rest[0].x;
      rest[0].y0 = rest[0].y;
      g.current = { ...g.current, d0: 0, x0: zr.current.x, y0: zr.current.y };
    }
  }, []);

  const zoomed = z.s > 1.01;
  const style: CSSProperties = { transform: zoomed ? `translate(${z.x}px, ${z.y}px) scale(${z.s})` : undefined, transition: g.current.d0 > 0 || pointers.current.size ? "none" : "transform .2s ease" };
  return {
    zoomed,
    /** The last touch was a pinch (it turns no page). */
    pinched: () => g.current.pinched,
    style,
    onClickTap,
    handlers: { onPointerDown, onPointerMove, onPointerUp, onPointerCancel: onPointerUp },
  };
}
