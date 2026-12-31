import { Ionicons } from "@expo/vector-icons";
import { PHOTOBOOK_PREPARING_POLL_MS, type PhotobookDetail, type PhotoSource, photoPositionLabel, sceneAt } from "@mimii/domain";
import { Image } from "expo-image";
import { type ReactNode, useCallback, useEffect, useRef, useState } from "react";
import { ActivityIndicator, Animated, Easing, PanResponder, Platform, Pressable, StyleSheet, Text, View } from "react-native";
import { api, ApiError } from "./api";
import { onSignOut, useAuth } from "./auth";
import { Glass } from "./glass";
import { HDR_IMAGE_PROPS, useHdrWindow } from "./hdr-window";
import { useReduceMotion } from "./motion";
import { usePhotobookOffline } from "./photobook-offline";
import { useConnectivity } from "./prefs";
import { FONT_JP_MEDIUM, FONT_NUM_MEDIUM, theme } from "./theme";
import { Artwork } from "./ui";

/**
 * Scene photos in the player (ADR-0045). In a 写真集＋ボイス work the operator sets, per voice track,
 * "from time X show photo Y". While it plays, the big artwork shows the photo of the current scene
 * (crossfading), and the buyer can swipe through the work's photos by hand while the audio goes on.
 *
 * The server names the work whose scenes cover a track (`api.sceneBook(trackId)`, only one the buyer
 * owns), then only that book is opened (`api.photobook(id)`); both are kept in memory for this account.
 * A photobook saved on this device (ADR-0026) is used from the saved copy while its license is valid;
 * otherwise online only. Without the photobook (not bought, refunded, viewer off) the cover stays.
 * The lock screen keeps the cover: the buyer's own photos never go there (player.tsx).
 */

/** Tickets are renewed this long before they expire (the photobook is fetched again). */
const RENEW_BEFORE_MS = 30_000;
/** Which work a track belongs to is asked again after this long (a purchase or refund changes it). */
const WHICH_TTL_MS = 60_000;
/** A photobook not in use is asked again after this long when a track is not found in any. */
const DETAIL_TTL_MS = 10 * 60_000;
const CROSSFADE_MS = 400;
const native = Platform.OS !== "web";

export interface ScenePhoto {
  id: string;
  alt: string;
  width: number;
  height: number;
  spread: boolean;
  /** Ticketed online copy (view, else the thumbnail while the buyer's copies are being made). */
  online: PhotoSource | null;
  onlineSize: "view" | "thumb";
}
export interface SceneBook {
  productId: string;
  /** Photos come from the encrypted copy saved on this device. */
  local: boolean;
  /** The work's photos that can be shown, in page order (what a swipe goes through). */
  photos: ScenePhoto[];
  /** Scenes of the playing track only, with photos that can be shown. */
  scenes: { startMs: number; photoId: string }[];
}

// ------------------------------------------------------------------------------- cache (memory only)
interface Cache {
  userId: string | null;
  /** trackId → the owned work with scenes for it (null: none). */
  which: Map<string, { productId: string | null; at: number }>;
  details: Map<string, { detail: PhotobookDetail; at: number }>;
  inflight: Map<string, Promise<void>>;
  whichInflight: Map<string, Promise<void>>;
}
const cache: Cache = { userId: null, which: new Map(), details: new Map(), inflight: new Map(), whichInflight: new Map() };
function resetCache(userId: string | null) {
  cache.userId = userId;
  cache.which = new Map();
  cache.details = new Map();
  cache.inflight = new Map();
  cache.whichInflight = new Map();
}
onSignOut(() => resetCache(null));

function refreshWhich(trackId: string, force: boolean): Promise<void> {
  const known = cache.which.get(trackId);
  if (!force && known && Date.now() - known.at < WHICH_TTL_MS) return Promise.resolve();
  const running = cache.whichInflight.get(trackId);
  if (running) return running;
  const user = cache.userId;
  const p = (async () => {
    try {
      const r = await api.sceneBook(trackId);
      if (cache.userId !== user) return;
      // Refunded or moved: the old work's scenes stop at once.
      if (known?.productId && known.productId !== r.productId) cache.details.delete(known.productId);
      cache.which.set(trackId, { productId: r.productId, at: Date.now() });
    } catch (e) {
      // 404 feature_disabled: the viewer is off, so no scenes either.
      if (e instanceof ApiError && e.status === 404 && cache.userId === user) cache.which.set(trackId, { productId: null, at: Date.now() });
    } finally {
      cache.whichInflight.delete(trackId);
    }
  })();
  cache.whichInflight.set(trackId, p);
  return p;
}

/** The work to look in for this track: the saved copy's, else the one the server named. */
function idsFor(trackId: string, hint: string | null): string[] {
  if (hint) return [hint];
  const id = cache.which.get(trackId)?.productId;
  return id ? [id] : [];
}

function fetchDetail(productId: string): Promise<void> {
  const running = cache.inflight.get(productId);
  if (running) return running;
  const user = cache.userId;
  const p = (async () => {
    try {
      const detail = await api.photobook(productId);
      if (cache.userId === user) cache.details.set(productId, { detail, at: Date.now() });
    } catch (e) {
      if (e instanceof ApiError && (e.status === 403 || e.status === 404) && cache.userId === user) cache.details.delete(productId);
    } finally {
      cache.inflight.delete(productId);
    }
  })();
  cache.inflight.set(productId, p);
  return p;
}

function detailFor(trackId: string, ids: readonly string[]): PhotobookDetail | null {
  for (const id of ids) {
    const d = cache.details.get(id)?.detail;
    if (d?.scenes.some((s) => s.trackId === trackId)) return d;
  }
  return null;
}

/** Finds (and renews the tickets of) the owned photobook that has scenes for this track. */
async function discover(trackId: string, hint: string | null, force: boolean): Promise<void> {
  if (!hint) await refreshWhich(trackId, force);
  const ids = idsFor(trackId, hint);
  let d = detailFor(trackId, ids);
  if (!d) {
    const stale = ids.filter((id) => { const e = cache.details.get(id); return !e || Date.now() - e.at > DETAIL_TTL_MS; });
    await Promise.allSettled(stale.map(fetchDetail));
    d = detailFor(trackId, ids);
  }
  if (d && Date.parse(d.expiresAt) - Date.now() < RENEW_BEFORE_MS) await fetchDetail(d.productId);
}

// ------------------------------------------------------------------------------- hook
/**
 * The scene book for the playing track, or null (no scenes for it, or no access): the player then
 * shows the cover exactly as before.
 */
export function useSceneBook(trackId: string | null): SceneBook | null {
  const { userId } = useAuth();
  const net = useConnectivity();
  const offline = usePhotobookOffline();
  const { licenseState, reconcile } = offline;
  const [, setTick] = useState(0);
  const rerender = useCallback(() => setTick((t) => t + 1), []);
  if (cache.userId !== userId) resetCache(userId);

  const saved = trackId
    ? offline.books.find((b) => b.status === "done" && (b.scenes ?? []).some((s) => s.trackId === trackId))
    : undefined;
  const savedId = saved?.productId ?? null;
  const savedExpiry = saved?.licenseExpiresAt ?? null;
  const [license, setLicense] = useState<{ productId: string; ok: boolean } | null>(null);
  useEffect(() => {
    let live = true;
    if (!savedId) { setLicense(null); return; }
    void licenseState(savedId).then((l) => live && setLicense({ productId: savedId, ok: l.ok }), () => live && setLicense({ productId: savedId, ok: false }));
    return () => { live = false; };
  }, [savedId, savedExpiry, licenseState]);

  // Online: find the work (asked again each time the player opens).
  useEffect(() => {
    if (!trackId || !userId || !net.online) return;
    let live = true;
    void discover(trackId, savedId, true).then(() => live && rerender());
    return () => { live = false; };
  }, [trackId, userId, net.online, savedId, rerender]);

  const detail = trackId ? detailFor(trackId, idsFor(trackId, savedId)) : null;

  // Renew tickets shortly before they expire, and ask again while the buyer's copies are being made.
  const detailId = detail?.productId ?? null;
  const detailExpiry = detail?.expiresAt ?? null;
  const detailStatus = detail?.status ?? null;
  useEffect(() => {
    if (!detailId || !detailExpiry || !net.online) return;
    const wait = detailStatus === "preparing" ? PHOTOBOOK_PREPARING_POLL_MS : Math.max(5_000, Date.parse(detailExpiry) - Date.now() - RENEW_BEFORE_MS);
    const t = setTimeout(() => void fetchDetail(detailId).then(rerender), wait);
    return () => clearTimeout(t);
  }, [detailId, detailExpiry, detailStatus, net.online, rerender]);

  // A saved copy follows the server (withdrawn photos, changed scenes), as when the viewer opens it.
  const reconciled = useRef<string | null>(null);
  useEffect(() => {
    if (!detail || detail.productId !== savedId) return;
    const mark = `${detail.productId}:${detail.expiresAt}`;
    if (reconciled.current === mark) return;
    reconciled.current = mark;
    void reconcile(detail);
  }, [detail, savedId, reconcile]);

  if (!trackId) return null;
  const local = Boolean(saved && license?.productId === saved.productId && license.ok);
  let photos: ScenePhoto[];
  let scenes: { trackId: string; startMs: number; photoId: string }[];
  if (local && saved) {
    const online = detail?.productId === saved.productId ? detail : null;
    photos = saved.photos.filter((p) => p.available).map((p) => {
      const o = online?.photos.find((x) => x.id === p.id);
      return { id: p.id, alt: p.alt, width: p.width, height: p.height, spread: p.spread ?? false, online: o?.view ?? o?.thumb ?? null, onlineSize: o?.view ? "view" as const : "thumb" as const };
    });
    scenes = online?.scenes ?? saved.scenes ?? [];
  } else if (detail) {
    photos = detail.photos.filter((p) => p.available).map((p) => ({ id: p.id, alt: p.alt, width: p.width, height: p.height, spread: p.spread, online: p.view ?? p.thumb, onlineSize: p.view ? "view" as const : "thumb" as const }));
    scenes = detail.scenes;
  } else {
    return null;
  }
  const shown = new Set(photos.map((p) => p.id));
  const mine = scenes.filter((s) => s.trackId === trackId && shown.has(s.photoId)).map(({ startMs, photoId }) => ({ startMs, photoId }));
  if (!mine.length) return null;
  return { productId: local && saved ? saved.productId : (detail?.productId ?? ""), local, photos, scenes: mine };
}

// ------------------------------------------------------------------------------- artwork
interface Layer { id: number; key: string; dir: number; instant: boolean }
let layerSeq = 0;

/**
 * The player's full-screen picture for a track with scenes (ADR-0046 3): the scene photo of
 * `positionMs` (or the cover before the first scene), crossfading on change. A horizontal swipe goes
 * through the work's photos by hand and stops following the scenes until 「シーンに合わせる」 is tapped.
 * Screen readers use the adjustable actions (swipe up / down) instead. With "reduce motion" on, nothing
 * moves. `zoom`: the player's slow zoom, applied to the pictures only (not to the pill).
 * `topInset` / `bottomInset`: how much of the frame's top is under the buttons and of its bottom under
 * the player panel. A spread is fitted between them so the whole landscape photo can be seen.
 */
export function SceneArtwork({ book, trackId, positionMs, width, height, coverUri, coverLabel, seed, topInset, bottomInset, zoom }: {
  book: SceneBook;
  trackId: string;
  positionMs: number;
  width: number;
  height: number;
  coverUri: string | null;
  coverLabel: string;
  seed: string;
  topInset: number;
  bottomInset: number;
  zoom?: Animated.AnimatedInterpolation<number>;
}) {
  const reduce = useReduceMotion();
  const { userId } = useAuth();
  const [manual, setManual] = useState<number | null>(null);
  useEffect(() => { setManual(null); }, [trackId, book.productId]);

  const autoId = sceneAt(book.scenes, positionMs);
  const autoIdx = autoId ? book.photos.findIndex((p) => p.id === autoId) : -1;
  const idx = manual !== null && manual < book.photos.length ? manual : autoIdx;
  const photo = idx >= 0 ? book.photos[idx] ?? null : null;
  const key = photo ? photo.id : "cover";

  // Layers: the shown picture, and the next one fading in over it until it has loaded and arrived.
  const nextDir = useRef(0);
  const [layers, setLayers] = useState<Layer[]>(() => [{ id: ++layerSeq, key, dir: 0, instant: true }]);
  const last = layers[layers.length - 1];
  if (last && last.key !== key) {
    const dir = nextDir.current;
    nextDir.current = 0;
    setLayers((prev) => [...prev.filter((l) => l.key !== key).slice(-1), { id: ++layerSeq, key, dir, instant: false }]);
  }
  const onShown = useCallback((id: number) => {
    setLayers((prev) => { const i = prev.findIndex((l) => l.id === id); return i > 0 ? prev.slice(i) : prev; });
  }, []);

  // Swipe: the picture follows the finger a little, then the next / previous photo fades in.
  const drag = useRef(new Animated.Value(0)).current;
  const state = useRef({ idx, count: book.photos.length, reduce });
  state.current = { idx, count: book.photos.length, reduce };
  const step = useCallback((d: number) => {
    const { idx: cur, count } = state.current;
    const next = cur < 0 ? (d > 0 ? 0 : -1) : Math.min(Math.max(cur + d, 0), count - 1);
    if (next < 0 || next === cur) return false;
    nextDir.current = d;
    setManual(next);
    return true;
  }, []);
  const pan = useRef(PanResponder.create({
    onMoveShouldSetPanResponder: (_, g) => Math.abs(g.dx) > 12 && Math.abs(g.dx) > Math.abs(g.dy) * 1.4,
    onPanResponderTerminationRequest: () => false,
    onPanResponderMove: (_, g) => { if (!state.current.reduce) drag.setValue(Math.max(-60, Math.min(60, g.dx * 0.3))); },
    onPanResponderRelease: (_, g) => {
      const d = g.dx < -40 || g.vx < -0.5 ? 1 : g.dx > 40 || g.vx > 0.5 ? -1 : 0;
      if (d) step(d);
      if (state.current.reduce) drag.setValue(0);
      else Animated.spring(drag, { toValue: 0, useNativeDriver: native, speed: 18, bounciness: 4 }).start();
    },
    onPanResponderTerminate: () => { Animated.spring(drag, { toValue: 0, useNativeDriver: native }).start(); },
  })).current;

  const position = photo ? photoPositionLabel(idx, book.photos) : null;
  return (
    <View style={{ width, height, backgroundColor: theme.stage }}>
      <Animated.View
        {...pan.panHandlers}
        accessible
        accessibilityRole="adjustable"
        accessibilityLabel={photo ? photo.alt : coverLabel}
        accessibilityValue={position ? { text: position } : undefined}
        accessibilityHint="上下にスワイプすると写真をめくれます。音声は止まりません"
        accessibilityActions={[{ name: "increment", label: "次の写真" }, { name: "decrement", label: "前の写真" }]}
        onAccessibilityAction={(e) => { step(e.nativeEvent.actionName === "increment" ? 1 : -1); }}
        style={[StyleSheet.absoluteFill, { transform: zoom ? [{ translateX: drag }, { scale: zoom }] : [{ translateX: drag }] }]}
      >
        {layers.map((l) => (
          <FadeLayer key={l.id} layer={l} reduce={reduce} onShown={onShown}>
            {(ready) => l.key === "cover"
              ? <CoverPicture uri={coverUri} width={width} height={height} label={coverLabel} seed={seed} onReady={ready} />
              : <ScenePicture book={book} photo={book.photos.find((p) => p.id === l.key) ?? null} width={width} height={height} area={{ top: topInset, bottom: height - bottomInset - theme.space(1) }} userId={userId} onReady={ready} />}
          </FadeLayer>
        ))}
      </Animated.View>
      {manual !== null ? (
        <View pointerEvents="box-none" style={{ position: "absolute", left: 0, right: 0, bottom: bottomInset + theme.space(1.5), alignItems: "center" }}>
          <FollowPill reduce={reduce} position={position} count={book.photos.length} index={idx} onPress={() => { nextDir.current = 0; setManual(null); }} />
        </View>
      ) : null}
    </View>
  );
}

/** One picture: hidden until it has loaded, then faded in (and slid a little after a swipe). */
function FadeLayer({ layer, reduce, onShown, children }: { layer: Layer; reduce: boolean; onShown: (id: number) => void; children: (ready: () => void) => ReactNode }) {
  const still = layer.instant || reduce;
  const op = useRef(new Animated.Value(still ? 1 : 0)).current;
  const tx = useRef(new Animated.Value(still ? 0 : layer.dir * 18)).current;
  const done = useRef(false);
  const ready = useCallback(() => {
    if (done.current) return;
    done.current = true;
    if (still) { op.setValue(1); tx.setValue(0); onShown(layer.id); return; }
    const ms = layer.dir ? 280 : CROSSFADE_MS;
    Animated.parallel([
      Animated.timing(op, { toValue: 1, duration: ms, easing: Easing.out(Easing.cubic), useNativeDriver: native }),
      Animated.timing(tx, { toValue: 0, duration: ms, easing: Easing.out(Easing.cubic), useNativeDriver: native }),
    ]).start(() => onShown(layer.id));
  }, [still, op, tx, onShown, layer.id, layer.dir]);
  // A picture that never reports loading is shown anyway.
  useEffect(() => { const t = setTimeout(ready, 2500); return () => clearTimeout(t); }, [ready]);
  return (
    <Animated.View pointerEvents="none" style={[StyleSheet.absoluteFill, { opacity: op, transform: [{ translateX: tx }] }]}>
      {children(ready)}
    </Animated.View>
  );
}

function CoverPicture({ uri, width, height, label, seed, onReady }: { uri: string | null; width: number; height: number; label: string; seed: string; onReady: () => void }) {
  useEffect(() => { if (!uri) onReady(); }, [uri, onReady]);
  if (!uri) return <Artwork uri={null} size={width} height={height} label={label} seed={seed} style={{ borderRadius: 0, borderWidth: 0 }} />;
  return <Image source={{ uri }} style={{ width, height }} contentFit="cover" onLoad={onReady} onError={onReady} accessible={false} />;
}

type Src = { uri: string; headers?: Record<string, string>; cacheKey: string };

/**
 * A scene photo: upright photos fill the screen; a spread (landscape) is shown whole (contain), fitted
 * into `area` (the part not under the buttons and the panel), over a blurred copy of itself.
 */
function ScenePicture({ book, photo, width, height, area, userId, onReady }: {
  book: SceneBook; photo: ScenePhoto | null; width: number; height: number; area: { top: number; bottom: number }; userId: string | null; onReady: () => void;
}) {
  const { photo: decrypt } = usePhotobookOffline();
  const online: Src | null = photo?.online ? { uri: photo.online.stream.url, headers: photo.online.stream.headers, cacheKey: `${photo.id}:${photo.onlineSize}:${userId ?? ""}` } : null;
  // Saved copy first (decrypted into memory only, never the disk cache); online when it is not in it.
  const [local, setLocal] = useState<string | null | undefined>(book.local ? undefined : null);
  const photoId = photo?.id ?? null;
  useEffect(() => {
    let live = true;
    if (!book.local || !photoId) { setLocal(null); return; }
    setLocal(undefined);
    void decrypt(book.productId, photoId).then((u) => live && setLocal(u), () => live && setLocal(null));
    return () => { live = false; };
  }, [book.local, book.productId, photoId, decrypt]);
  const src: Src | null = local ? { uri: local, cacheKey: `${photoId ?? ""}:local:${userId ?? ""}` } : local === null ? online : null;
  const nothing = Boolean(photo) && local === null && !online;
  useEffect(() => { if (nothing) onReady(); }, [nothing, onReady]);
  // HDR photos (B53): the Android window shows gain maps while a scene photo is shown.
  useHdrWindow(Boolean(photo && src));
  if (!photo) return null;
  if (local === undefined) return <View style={[StyleSheet.absoluteFill, { alignItems: "center", justifyContent: "center" }]}><ActivityIndicator color={theme.sub} /></View>;
  if (!src) {
    return (
      <View style={[StyleSheet.absoluteFill, { alignItems: "center", justifyContent: "center", padding: theme.space(4) }]}>
        <Text style={{ color: theme.sub, fontFamily: FONT_JP_MEDIUM, fontSize: 12, textAlign: "center" }}>この写真はオンラインのときに表示できます。</Text>
      </View>
    );
  }
  const wide = photo.spread || photo.width > photo.height;
  if (!wide) return <Image source={src} cachePolicy="memory" style={{ width, height }} contentFit="cover" onLoad={onReady} onError={onReady} accessible={false} {...HDR_IMAGE_PROPS} />;
  const boxW = width - theme.space(3);
  const boxH = Math.max(80, area.bottom - area.top);
  const ar = photo.width / photo.height;
  const w = boxW / boxH > ar ? boxH * ar : boxW;
  const h = w / ar;
  return (
    <View style={{ width, height }}>
      <Image source={src} cachePolicy="memory" style={StyleSheet.absoluteFill} contentFit="cover" blurRadius={30} accessible={false} />
      <View style={[StyleSheet.absoluteFill, { backgroundColor: "rgba(12,12,14,0.5)" }]} />
      <View style={{ position: "absolute", left: 0, right: 0, top: area.top, height: boxH, alignItems: "center", justifyContent: "center" }}>
        <View style={{ width: w, height: h, borderRadius: theme.radiusArt.card, overflow: "hidden", borderWidth: StyleSheet.hairlineWidth, borderColor: "rgba(255,255,255,0.16)" }}>
          <Image source={src} cachePolicy="memory" style={{ width: w, height: h }} contentFit="cover" onLoad={onReady} onError={onReady} accessible={false} {...HDR_IMAGE_PROPS} />
        </View>
      </View>
    </View>
  );
}

/** 「シーンに合わせる」: a glass pill with the position, shown over the photo while the buyer browses by hand (ADR-0045, ADR-0046 3). */
function FollowPill({ reduce, position, count, index, onPress }: { reduce: boolean; position: string | null; count: number; index: number; onPress: () => void }) {
  const op = useRef(new Animated.Value(reduce ? 1 : 0)).current;
  useEffect(() => {
    if (reduce) { op.setValue(1); return; }
    Animated.timing(op, { toValue: 1, duration: 220, easing: Easing.out(Easing.cubic), useNativeDriver: native }).start();
  }, [op, reduce]);
  return (
    <Animated.View style={{ opacity: op, transform: [{ translateY: op.interpolate({ inputRange: [0, 1], outputRange: [6, 0] }) }] }}>
      <Glass radius={22} style={{ flexDirection: "row", alignItems: "center" }}>
        {position ? (
          <View style={{ paddingLeft: 14, paddingRight: 10, height: 44, justifyContent: "center", borderRightWidth: StyleSheet.hairlineWidth, borderRightColor: "rgba(255,255,255,0.18)" }} accessible accessibilityLabel={position}>
            <Text style={{ color: theme.soft, fontFamily: FONT_NUM_MEDIUM, fontSize: 11, fontVariant: ["tabular-nums"] }} accessibilityElementsHidden importantForAccessibility="no">{`${index + 1} / ${count}`}</Text>
          </View>
        ) : null}
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="シーンに合わせる"
          accessibilityHint="再生位置に合わせて写真が自動で切り替わるように戻します"
          onPress={onPress}
          hitSlop={4}
          style={({ pressed }) => ({ flexDirection: "row", alignItems: "center", gap: 6, height: 44, paddingLeft: position ? 10 : 14, paddingRight: 16, opacity: pressed ? 0.7 : 1 })}
        >
          <Ionicons name="sync-outline" size={15} color={theme.text} accessibilityElementsHidden importantForAccessibility="no" />
          <Text style={{ color: theme.text, fontFamily: FONT_JP_MEDIUM, fontSize: 12 }} numberOfLines={1}>シーンに合わせる</Text>
        </Pressable>
      </Glass>
    </Animated.View>
  );
}
