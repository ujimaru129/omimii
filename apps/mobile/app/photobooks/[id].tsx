import { pageForPhoto, pagePositionLabel, PHOTOBOOK_PREPARING_POLL_MS, type PhotobookDetail, type PhotobookPage, photobookPages, spreadHalfFraction } from "@mimii/domain";
import { Image } from "expo-image";
import { Stack, useFocusEffect, useIsFocused, useLocalSearchParams } from "expo-router";
import { StatusBar } from "expo-status-bar";
import { type ComponentRef, type ReactNode, useCallback, useEffect, useRef, useState } from "react";
import { AccessibilityInfo, ActivityIndicator, FlatList, Pressable, ScrollView, Text, useWindowDimensions, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { api, ApiError } from "../../src/api";
import { useAuth } from "../../src/auth";
import { Banner, confirmDestructive, formatBytes, formatRemaining, IconButton, ProgressBar } from "../../src/components";
import type { LicenseState } from "../../src/downloads";
import { HDR_IMAGE_PROPS, useHdrWindow } from "../../src/hdr-window";
import { errorMessage } from "../../src/hooks";
import { usePhotobookOffline } from "../../src/photobook-offline";
import { useRotationWhileFocused } from "../../src/orientation";
import { useConnectivity } from "../../src/prefs";
import { FONT_JP, FONT_JP_MEDIUM, onArt, theme } from "../../src/theme";
import { Button, GlassIconButton, goBack, s, StateView, Sub } from "../../src/ui";
import { ZoomStage } from "../../src/zoom-stage";

/** Tickets are renewed this long before they expire (the photobook is fetched again). */
const RENEW_BEFORE_MS = 30_000;

type Photo = { id: string; alt: string; available: boolean; width: number; height: number; spread: boolean; online: PhotobookDetail["photos"][number] | null };
/** One page: a whole photo, or one half of a spread on an upright screen (ADR-0043). */
type Page = Photo & { photo: number; half: PhotobookPage["half"] };

/**
 * 写真集ビューア (PREMIUM, ADR-0018 / ADR-0026). Online, photos come from the media Worker with a
 * short-lived ticket in the Authorization header and stay in memory. A photobook saved on this
 * device (encrypted, ADR-0026) is shown from the saved copy while its offline license is valid, so
 * it opens without loading again and without a connection. Screenshots cannot be prevented and are
 * not claimed to be.
 *
 * ADR-0043: this screen may turn sideways (the rest of the app stays upright). Upright, a spread is
 * two pages (its left half, then its right half); sideways every photo is one page, spreads whole,
 * with the header and the panel below hidden so the photo gets the screen.
 *
 * Full screen: a tap on the photo (or the ⤢ button) hides the header, the status bar and everything
 * below, upright or sideways; another tap (or ✕) brings them back. Pages turn by swiping.
 *
 * A 白 (ADR-0048 §5): always on black. At the top close (✕, left), 「12 / 48」 in the middle and full
 * screen (right); under the photo a strip of thumbnails (30 × 45, the current one outlined in white),
 * then the page controls, saving and the notes in white on black.
 */
export default function PhotobookViewer() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const productId = String(id);
  const { width, height } = useWindowDimensions();
  useRotationWhileFocused();
  // HDR photos (B53): the Android window shows gain maps only while this screen is in front.
  useHdrWindow(useIsFocused());
  const sideways = width > height;
  const { userId } = useAuth();
  const insets = useSafeAreaInsets();
  const net = useConnectivity();
  const offline = usePhotobookOffline();
  const saved = offline.get(productId);
  const [book, setBook] = useState<PhotobookDetail | null>(null);
  const [error, setError] = useState<string | null>(null);
  // 404: the viewer is off (or this book is not shown now). A grey notice with 「戻る」, not a red error with 再試行 (A68).
  const [unavailable, setUnavailable] = useState(false);
  const [license, setLicense] = useState<LicenseState | null>(null);
  const [index, setIndex] = useState(0);
  const [immersive, setImmersive] = useState(false);
  // A page is zoomed or being pinched: the page swipe stops until it is whole again.
  const [zooming, setZooming] = useState(false);
  // Where this screen really is on the display: anything drawn above it (the preview strip of the
  // 見本アプリ) already covers the status bar, so the photo is sized and centred in what is left.
  const rootRef = useRef<ComponentRef<typeof View>>(null);
  const [area, setArea] = useState<{ top: number; height: number } | null>(null);
  const measure = useCallback(() => rootRef.current?.measureInWindow((_x: number, y: number, _w: number, h: number) => {
    if (h > 0) setArea((a) => (a && a.top === y && a.height === h ? a : { top: y, height: h }));
  }), []);
  const list = useRef<FlatList<Page>>(null);
  const local = saved?.status === "done" && license?.ok === true;
  const savedRef = useRef(saved);
  savedRef.current = saved;
  const { reconcile, remove, licenseState } = offline;

  const load = useCallback(async () => {
    if (!net.online) return;
    try {
      const b = await api.photobook(productId);
      setBook(b);
      setError(null);
      setUnavailable(false);
      void reconcile(b);
    } catch (e) {
      // Refunded: the saved copy goes too (the renewal would do the same).
      if (e instanceof ApiError && e.status === 403 && savedRef.current) void remove(productId);
      if (e instanceof ApiError && e.status === 404) {
        setUnavailable(true);
        return;
      }
      setError(e instanceof ApiError && e.status === 403 ? "この写真集を表示する権限がありません（未購入、または返金済み）。" : errorMessage(e));
    }
  }, [productId, net.online, reconcile, remove]);
  useFocusEffect(useCallback(() => { void load(); }, [load]));

  const savedDone = saved?.status === "done";
  const savedExpiry = saved?.licenseExpiresAt;
  useEffect(() => {
    let live = true;
    if (!savedDone) { setLicense(null); return; }
    void licenseState(productId).then((l) => live && setLicense(l));
    return () => { live = false; };
  }, [savedDone, savedExpiry, productId, licenseState]);

  // Renew tickets shortly before they expire, while the screen is open (not needed for the saved copy).
  useEffect(() => {
    if (!book || local) return;
    const t = setTimeout(() => void load(), Math.max(5_000, Date.parse(book.expiresAt) - Date.now() - RENEW_BEFORE_MS));
    return () => clearTimeout(t);
  }, [book, load, local]);

  // The buyer's watermarked copies are made after the purchase (ADR-0021): ask again until ready.
  useEffect(() => {
    if (book?.status !== "preparing") return;
    const t = setTimeout(() => void load(), PHOTOBOOK_PREPARING_POLL_MS);
    return () => clearTimeout(t);
  }, [book, load]);

  const photos: Photo[] = local && saved
    ? saved.photos.map((p) => ({ id: p.id, alt: p.alt, available: p.available, width: p.width, height: p.height, spread: p.spread ?? false, online: book?.photos.find((o) => o.id === p.id) ?? null }))
    : (book?.photos ?? []).map((p) => ({ id: p.id, alt: p.alt, available: p.available, width: p.width, height: p.height, spread: p.spread, online: p }));
  const total = photos.length;
  const pages: Page[] = photobookPages(photos, !sideways).flatMap((pg) => { const ph = photos[pg.photo]; return ph ? [{ ...ph, photo: pg.photo, half: pg.half }] : []; });
  // Turning the device re-counts the pages: stay on the same photo (its left half when it splits).
  const shown = useRef<{ photo: number; half: PhotobookPage["half"] } | null>(null);
  const layoutKey = `${sideways ? "w" : "u"}:${width}`;
  const prevLayout = useRef(layoutKey);
  if (prevLayout.current !== layoutKey) {
    prevLayout.current = layoutKey;
    const was = shown.current;
    if (was) {
      const next = pageForPhoto(pages, was.photo, was.half ?? (sideways ? null : "left"));
      if (next !== index) setIndex(next);
    }
  }
  const page = pages[Math.min(index, Math.max(pages.length - 1, 0))];
  shown.current = page ? { photo: page.photo, half: page.half } : null;
  const positionText = page && total ? pagePositionLabel(page, photos) : "写真はありません";
  useEffect(() => {
    if (total) AccessibilityInfo.announceForAccessibility(positionText);
  }, [positionText, total]);
  const onViewable = useRef(({ viewableItems }: { viewableItems: { index?: number | null }[] }) => {
    const first = viewableItems[0];
    if (first?.index != null) setIndex(first.index);
  }).current;
  const go = (d: number) => {
    const next = Math.min(Math.max(index + d, 0), Math.max(pages.length - 1, 0));
    list.current?.scrollToIndex({ index: next, animated: true });
    setIndex(next);
  };

  const title = book?.title ?? saved?.title ?? "写真集";
  if (!local && !book) {
    const offlineMessage = savedDone && license && !license.ok
      ? license.reason === "clock_rollback" ? "端末の時刻を確認してください。" : "オフライン表示の期限が切れています。オンラインで開くと更新されます。"
      : "写真集はオンラインのときに表示できます。";
    const frame = (child: ReactNode) => (
      <View style={{ flex: 1, backgroundColor: theme.stage, paddingTop: insets.top }}>
        <Stack.Screen options={{ title }} />
        <StatusBar style="light" />
        <View style={{ paddingHorizontal: 4 }}><IconButton icon="close" label="閉じる" onPress={goBack} color="#FFFFFF" iconSize={24} /></View>
        <View style={{ flex: 1, justifyContent: "center" }}>{child}</View>
      </View>
    );
    if (!net.online) return frame(<StateView color={onArt.soft} loading={savedDone && !license} error={savedDone && !license ? null : offlineMessage} onRetry={() => void load()} />);
    if (unavailable) return frame(<StateView color={onArt.soft} empty="写真集は現在利用できません。" action={{ label: "戻る", onPress: goBack }} />);
    return frame(<StateView color={onArt.soft} loading={!error} error={error} onRetry={() => void load()} />);
  }

  const bare = sideways || immersive;
  // Without a header, keep clear of the status bar / camera cutout only where nothing above covers it.
  const topPad = bare ? Math.max(0, insets.top - (area?.top ?? 0)) : 0;
  const areaH = area?.height ?? height;
  const topBar = bare ? 0 : 52;
  const thumbs = !bare && book ? photos : [];
  const stageH = immersive ? Math.max(200, areaH - topPad - insets.bottom)
    : sideways ? Math.max(200, areaH - topPad - insets.bottom - 56) : Math.max(240, height - insets.top - insets.bottom - topBar - (thumbs.length ? 61 : 0) - 150);
  const current = page;
  const status = book?.status ?? "ready";
  return (
    <View ref={rootRef} onLayout={measure} style={{ flex: 1, backgroundColor: theme.stage, paddingBottom: insets.bottom, paddingTop: bare ? topPad : insets.top }}>
      <Stack.Screen options={{ title }} />
      <StatusBar style="light" hidden={immersive} />
      {bare ? null : (
        <View style={{ height: topBar, flexDirection: "row", alignItems: "center", paddingHorizontal: 4 }}>
          <IconButton icon="close" label="写真集を閉じる" onPress={goBack} color="#FFFFFF" iconSize={24} />
          <Text style={{ flex: 1, textAlign: "center", color: onArt.soft, fontFamily: FONT_JP_MEDIUM, fontSize: 13, fontVariant: ["tabular-nums"] }} accessibilityLiveRegion="polite" numberOfLines={1}>
            {page && total ? `${pages.indexOf(page) + 1} / ${pages.length}` : ""}
          </Text>
          <IconButton icon="expand" label="全画面で見る" onPress={() => setImmersive(true)} color="#FFFFFF" iconSize={20} />
        </View>
      )}
      {!net.online && !local ? <Banner tone="warn">オフラインです。表示済みの写真だけ見られます。</Banner> : null}
      {error && !local ? <Banner tone="warn">{error}</Banner> : null}
      <FlatList
        // A new layout (turned) mounts a new list at the page that shows the same photo.
        key={layoutKey}
        ref={list}
        data={pages}
        keyExtractor={(p) => `${p.id}:${p.half ?? "whole"}`}
        initialScrollIndex={pages.length ? Math.min(index, pages.length - 1) : undefined}
        horizontal
        pagingEnabled
        scrollEnabled={!zooming}
        // The page on screen decides which stage may zoom (`active`).
        extraData={index}
        showsHorizontalScrollIndicator={false}
        onViewableItemsChanged={onViewable}
        viewabilityConfig={{ itemVisiblePercentThreshold: 60 }}
        getItemLayout={(_, i) => ({ length: width, offset: width * i, index: i })}
        initialNumToRender={2}
        windowSize={3}
        renderItem={({ item, index: i }) => {
          const label = `${pagePositionLabel(item, photos)}：${item.alt}`;
          const shows = item.available && (local || item.online?.view);
          // The shape on screen: the photo, or the page shape of a spread half (ADR-0043 §2a).
          const aspect = !shows ? 0 : item.half ? (item.width * spreadHalfFraction(item.width, item.height)) / item.height : item.width / item.height;
          return (
            // A tap (not a swipe) shows or hides everything around the photo; pinch or a double tap zooms,
            // up to filling this screen. Screen readers use the ⤢ / ✕ button.
            <View style={{ width, height: stageH, backgroundColor: theme.stage }}>
            <ZoomStage width={width} height={stageH} aspect={aspect} active={i === index} onTap={() => setImmersive((v) => !v)} onZoomingChange={(z) => { if (i === index || !z) setZooming(z); }}>
              {!item.available ? (
                <Text style={[s.sub, { color: onArt.sub, textAlign: "center", padding: theme.space(3) }]} accessibilityLabel={label}>{item.alt}</Text>
              ) : local ? (
                <LocalPhoto productId={productId} item={item} width={width} height={stageH} label={label} userId={userId} />
              ) : item.online?.view ? (
                <OnlinePhoto item={item} width={width} height={stageH} label={label} userId={userId} />
              ) : (
                <Text style={[s.sub, { color: onArt.sub, textAlign: "center", padding: theme.space(3) }]} accessibilityLiveRegion="polite">
                  {status === "failed" ? "写真集の準備に失敗しました。数分おいてから、もう一度開いてください。" : "写真集を準備しています。購入後に初めて開くときだけ、数十秒かかることがあります。"}
                </Text>
              )}
            </ZoomStage>
            </View>
          );
        }}
      />
      {bare ? (
        <View style={{ position: "absolute", top: topPad + theme.space(1), right: theme.space(1) }}>
          <GlassIconButton
            icon={immersive ? "close" : "expand"}
            label={immersive ? "全画面を閉じる" : "全画面で見る"}
            onPress={() => setImmersive((v) => !v)}
            bright
          />
        </View>
      ) : null}
      {thumbs.length ? (
        <FlatList
          horizontal
          data={thumbs}
          keyExtractor={(p) => p.id}
          showsHorizontalScrollIndicator={false}
          style={{ flexGrow: 0, marginTop: 8 }}
          contentContainerStyle={{ gap: 4, paddingHorizontal: theme.space(2), paddingVertical: 4 }}
          accessibilityLabel="写真の一覧"
          renderItem={({ item, index: pi }) => {
            const on = page?.photo === pi;
            const thumb = item.online?.thumb;
            return (
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={`${pi + 1}枚目を見る`}
                accessibilityState={{ selected: on }}
                hitSlop={{ top: 4, bottom: 4 }}
                onPress={() => {
                  const next = pageForPhoto(pages, pi, sideways ? null : "left");
                  list.current?.scrollToIndex({ index: next, animated: false });
                  setIndex(next);
                }}
                style={{ width: 30, height: 45, borderRadius: 2, overflow: "hidden", backgroundColor: "#1E1E1E", borderWidth: on ? 2 : 0, borderColor: "#FFFFFF", opacity: on ? 1 : 0.7 }}
              >
                {thumb && item.available ? <Image source={{ uri: thumb.stream.url, headers: thumb.stream.headers, cacheKey: `${item.id}:thumb:${userId ?? ""}` }} cachePolicy="memory" style={{ width: "100%", height: "100%" }} contentFit="cover" accessible={false} /> : null}
              </Pressable>
            );
          }}
        />
      ) : null}
      {immersive ? null : <ScrollView style={{ flex: 1 }} contentContainerStyle={{ paddingHorizontal: theme.space(2), paddingVertical: sideways ? theme.space(0.5) : theme.space(1.5), gap: theme.space(1) }}>
        <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between" }}>
          <IconButton icon="chevron-back" label="前の写真" onPress={() => go(-1)} disabled={index === 0} iconSize={26} color="#FFFFFF" />
          <Text style={[s.body, { color: onArt.soft, fontSize: 13, fontVariant: ["tabular-nums"], flexShrink: 1, textAlign: "center" }]} accessibilityLiveRegion="polite">{positionText}</Text>
          <IconButton icon="chevron-forward" label="次の写真" onPress={() => go(1)} disabled={index >= pages.length - 1} iconSize={26} color="#FFFFFF" />
        </View>
        {sideways ? null : <>
        {current?.available ? <Sub style={dark} numberOfLines={2}>{current.alt}</Sub> : null}
        {current?.half ? <Sub style={dark}>見開きの写真です。端末を横向きにすると、見開きで見られます。</Sub> : null}
        <Sub style={dark}>左右にスワイプしてめくれます。写真をタップすると全画面、2回タップか2本指で広げると画面いっぱいまで拡大できます。</Sub>
        <SaveBar productId={productId} title={title} ready={status === "ready" && book != null} license={license} />
        <Text style={[s.sub, dark, { fontFamily: FONT_JP }]}>
          {savedDone
            ? "この端末に暗号化して保存しています（このアカウント・この端末でのみ表示できます）。無断転載・複製・AI 学習への利用は禁止されています。"
            : "保存しない限り、写真は端末に残りません。無断転載・複製・AI 学習への利用は禁止されています。"}
        </Text>
        </>}
      </ScrollView>}
    </View>
  );
}

/**
 * The photo in a box: whole (contain), or one half of a spread — the image scaled so the half fills a
 * frame of the half's shape, shifted for the right half. A spread wider than 4:3 has its halves cut to
 * 2:3 pages, losing the outer edges (`spreadHalfFraction`, ADR-0043 §2a).
 */
function PhotoImage({ source, item, width, height, label }: {
  source: { uri: string; headers?: Record<string, string>; cacheKey: string };
  item: Page; width: number; height: number; label: string;
}) {
  if (!item.half) {
    return <Image source={source} cachePolicy="memory" style={{ width, height }} contentFit="contain" accessibilityLabel={label} accessible {...HDR_IMAGE_PROPS} />;
  }
  const frac = spreadHalfFraction(item.width, item.height);
  const ar = (item.width * frac) / item.height;
  const fw = width / height > ar ? height * ar : width;
  const fh = fw / ar;
  const iw = fw / frac;
  return (
    <View style={{ width: fw, height: fh, overflow: "hidden" }} accessible accessibilityRole="image" accessibilityLabel={`${label}（見開きの${item.half === "left" ? "左" : "右"}）`}>
      <Image source={source} cachePolicy="memory" style={{ width: iw, height: fh, marginLeft: item.half === "right" ? -iw / 2 : fw - iw / 2 }} contentFit="fill" {...HDR_IMAGE_PROPS} />
    </View>
  );
}

function OnlinePhoto({ item, width, height, label, userId }: { item: Page; width: number; height: number; label: string; userId: string | null }) {
  const view = item.online?.view;
  if (!view) return null;
  return <PhotoImage source={{ uri: view.stream.url, headers: view.stream.headers, cacheKey: `${item.id}:view:${userId ?? ""}` }} item={item} width={width} height={height} label={label} />;
}

/** A saved photo, decrypted into memory only while its page is mounted (never the disk cache). */
function LocalPhoto({ productId, item, width, height, label, userId }: { productId: string; item: Page; width: number; height: number; label: string; userId: string | null }) {
  const { photo } = usePhotobookOffline();
  const [uri, setUri] = useState<string | null | undefined>(undefined);
  useEffect(() => {
    let live = true;
    void photo(productId, item.id).then((u) => live && setUri(u), () => live && setUri(null));
    return () => { live = false; };
  }, [photo, productId, item.id]);
  if (uri === undefined) return <ActivityIndicator color={onArt.sub} accessibilityLabel="写真を読み込んでいます" />;
  // Not in the saved copy (added later, or the file did not open): show it online when possible.
  if (uri === null) {
    return item.online?.view
      ? <OnlinePhoto item={item} width={width} height={height} label={label} userId={userId} />
      : <Text style={[s.sub, dark, { textAlign: "center", padding: theme.space(3) }]}>この写真はオンラインのときに表示できます。</Text>;
  }
  return <PhotoImage source={{ uri, cacheKey: `${item.id}:local:${userId ?? ""}` }} item={item} width={width} height={height} label={label} />;
}

/** Save on this device / progress / saved state and delete (native app only). */
function SaveBar({ productId, title, ready, license }: { productId: string; title: string; ready: boolean; license: LicenseState | null }) {
  const offline = usePhotobookOffline();
  const net = useConnectivity();
  const saved = offline.get(productId);
  if (!offline.supported) return null;
  const errorBanner = offline.lastError ? (
    <Pressable onPress={offline.clearError} accessibilityRole="button" accessibilityHint="タップで閉じます">
      <Banner tone="warn">{offline.lastError}</Banner>
    </Pressable>
  ) : null;
  if (saved?.status === "saving") {
    return (
      <View style={{ flexDirection: "row", alignItems: "center", gap: theme.space(1) }}>
        <View style={{ flex: 1, gap: 4 }} accessible accessibilityLabel={`保存中 ${Math.round(saved.progress * 100)}%`}>
          <Sub style={dark}>{`この端末に保存しています… ${Math.round(saved.progress * 100)}%`}</Sub>
          <ProgressBar value={saved.progress} onDark />
        </View>
        <IconButton icon="close" label="保存を中止" onPress={() => offline.cancel(productId)} color="#FFFFFF" />
      </View>
    );
  }
  if (saved?.status === "done") {
    const state = license == null ? "確認中" : license.ok ? `オフライン表示 ${formatRemaining(license.remainingMs)}` : "期限切れ（オンラインで開くと更新）";
    return (
      <View style={{ gap: theme.space(1) }}>
        {errorBanner}
        <View style={{ flexDirection: "row", alignItems: "center", gap: theme.space(1) }}>
          <View style={{ flex: 1 }}><Sub style={dark}>{`保存済み・${formatBytes(saved.bytes)}・${state}`}</Sub></View>
          <IconButton
            color="#FFFFFF"
            icon="trash-outline"
            label={`${title}を端末から削除`}
            onPress={() => confirmDestructive("端末から削除しますか？", `「${title}」の保存データを削除します。購入した写真集はオンラインで引き続き見られます。`, "削除", () => void offline.remove(productId))}
          />
        </View>
      </View>
    );
  }
  return (
    <View style={{ gap: theme.space(1) }}>
      {errorBanner}
      <Button
        label="この端末に保存（オフラインで見る）"
        kind="secondary"
        art="#000000"
        disabled={!net.online || !ready}
        onPress={() => void offline.save(productId)}
        accessibilityHint="写真を暗号化してこの端末に保存します。7日ごとにオンラインで更新されます"
      />
    </View>
  );
}

/** Notes on black: white 72% (≥ 4.5:1). */
const dark = { color: onArt.sub };
