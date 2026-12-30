import { type CastSummary, type CatalogItem, formatClock, formatDuration, itemLengthLabel, jacketTone, KIND_LABEL, type LibraryItem, type ProductKind } from "@mimii/domain";
import { useAudioPlayer, useAudioPlayerStatus } from "expo-audio";
import Constants from "expo-constants";
import { Image as ExpoImage } from "expo-image";
import { LinearGradient } from "expo-linear-gradient";
import { router, useFocusEffect } from "expo-router";
import { useCallback, useEffect, useRef, useState } from "react";
import { ActivityIndicator, Animated, FlatList, Image, type NativeScrollEvent, type NativeSyntheticEvent, Platform, RefreshControl, ScrollView, type ScrollViewInstance, StyleSheet, Text, useWindowDimensions, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
// The wordmark is an image asset (like the app icon); the name read out comes from configuration.
import WORDMARK from "../../assets/brand/wordmark.png";
import { track } from "../../src/analytics";
import { api } from "../../src/api";
import { useAuth } from "../../src/auth";
import { useAsync } from "../../src/hooks";
import { Glass, glassStyle, Glow } from "../../src/glass";
import { PressScale, useReduceMotion } from "../../src/motion";
import { usePlayer } from "../../src/player";
import { FONT_JP, FONT_JP_BOLD, LIGHT, ON_LIGHT, TAB_SCREEN_BOTTOM, theme } from "../../src/theme";
import { Artwork, Chip, GlassIconButton, ja, PhotoCard, ProductRow, productA11y, ProductTile, s, SectionHead, StateView } from "../../src/ui";

/**
 * H01 ホーム — 「ガラスの層」 (ADR-0046 2, on the A+ night ground of ADR-0042):
 * - behind it all, the cover of the featured work, blurred (60) and darkened, filling the screen; it
 *   crossfades when the featured shelf moves and melts into the ground (#0C0C0E) as the page scrolls.
 * - ワードマーク＋検索の丸ボタン（glass） / キャッチコピー（1行、改行しない）.
 * - おすすめの棚: the newest works (up to 5) as squares, the one in the middle large (56% of the width,
 *   radius 22, shadow), its neighbours set back (0.9, 0.55); swipe to move.
 * - a glass card (radius 28) for the work in the middle: 「今夜のおすすめ ・ 種類」, the title, 「キャスト ・
 *   長さ」, the light pill 「作品を見る」 and the glass pill 「試聴」 (the work's free preview file, as on P01).
 * - 種類のチップ (glass) / 続きから聴く（ログイン時） / 新着 / 10分以内で聴ける / セット・眠る前に /
 *   写真集 / キャスト, as before. 「今夜のおすすめ」 is the newest work until the CMS curates one.
 *   写真集 (写真集＋ボイス・写真集のみ) appears only when the server lists them
 *   (FEATURE_PHOTOBOOK_VIEWER). Sections only render when they have works.
 */
type HomeKind = Exclude<ProductKind, "premium" | "photobook">;
const FILTERS: { value: HomeKind | null; label: string }[] = [
  { value: null, label: "すべて" },
  { value: "short", label: "シングル" },
  { value: "story", label: "セット" },
  { value: "sleep", label: "ロング" },
];
const PAD = theme.space(2.5);
const FEATURED = 5;
const open = (item: CatalogItem) => router.push(`/product/${item.id}`);
const photoBadge = (item: CatalogItem) => (item.kind === "photobook" || item.kind === "premium" ? "photobook" as const : null);

export default function Home() {
  const insets = useSafeAreaInsets();
  const { width, height } = useWindowDimensions();
  const [filter, setFilter] = useState<HomeKind | null>(null);
  const [featuredIdx, setFeaturedIdx] = useState(0);
  const scrollY = useRef(new Animated.Value(0)).current;
  const data = useAsync(async () => {
    const [latest, short, story, sleep, withVoice, photosOnly, casts] = await Promise.all([
      api.catalog({ limit: 10 }),
      api.catalog({ kind: "short", limit: 10 }),
      api.catalog({ kind: "story", limit: 10 }),
      api.catalog({ kind: "sleep", limit: 10 }),
      api.catalog({ kind: "premium", limit: 10 }),
      api.catalog({ kind: "photobook", limit: 10 }),
      api.casts(),
    ]);
    const photobooks = [...withVoice.items, ...photosOnly.items].sort((a, b) => b.publishedAt.localeCompare(a.publishedAt)).slice(0, 10);
    return { latest: latest.items, short: short.items, story: story.items, sleep: sleep.items, photobooks, casts: casts.items };
  }, []);
  const brand = String(Constants.expoConfig?.extra?.brandName ?? "");
  const brandKana = String(Constants.expoConfig?.extra?.brandNameKana ?? "");
  const tagline = String(Constants.expoConfig?.extra?.tagline ?? "");
  const d = data.data;
  const nothing = d && !d.latest.length && !d.casts.length;
  const filtered = d && filter ? d[filter] : null;
  const inner = Math.min(width, 600) - PAD * 2;
  const featured = d ? d.latest.slice(0, FEATURED) : [];
  const current = featured[Math.min(featuredIdx, featured.length - 1)] ?? null;
  // The featured shelf and 新着 (all of latest) are already on screen: the shelves below start with other works (A04).
  const above = new Set((d?.latest ?? []).map((i) => i.id));
  const preview = useQuickPreview();
  const { stop: stopPreview } = preview;
  // A preview belongs to the work it was started from: it stops when the shelf moves on.
  useEffect(() => { stopPreview(); }, [featuredIdx, stopPreview]);

  return (
    <View style={s.screen}>
      <Backdrop item={current} scrollY={scrollY} height={height} />
      <Animated.ScrollView
        contentContainerStyle={{ paddingTop: insets.top + theme.space(1), paddingBottom: TAB_SCREEN_BOTTOM, gap: theme.space(4) }}
        refreshControl={<RefreshControl refreshing={data.loading && Boolean(d)} onRefresh={data.reload} tintColor={LIGHT} />}
        onScroll={Animated.event([{ nativeEvent: { contentOffset: { y: scrollY } } }], { useNativeDriver: Platform.OS !== "web" })}
        scrollEventThrottle={16}
      >
        <View style={{ gap: theme.space(2) }}>
          <View style={{ paddingHorizontal: PAD, gap: 2 }}>
            <View style={{ flexDirection: "row", alignItems: "center", gap: theme.space(1.5), minHeight: 48 }}>
              {/* Wordmark artwork (312×84 @3x), drawn in the light colour; the name itself comes from config for screen readers. */}
              <Image
                source={WORDMARK}
                style={{ width: 82, height: 22, tintColor: LIGHT }}
                tintColor={LIGHT}
                resizeMode="contain"
                accessible
                accessibilityRole="header"
                accessibilityLabel={brandKana ? `${brand}（${brandKana}）` : brand}
                accessibilityIgnoresInvertColors
              />
              <View style={{ marginLeft: "auto" }}>
                <GlassIconButton icon="search" label="作品を探す" onPress={() => router.navigate("/search")} />
              </View>
            </View>
            {/* The tagline never wraps (house rule): one line, shrunk a little on narrow screens. */}
            {tagline ? <Text style={[s.sub, { color: "rgba(245,242,238,0.78)" }]} numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.8}>{tagline}</Text> : null}
          </View>
          {featured.length ? (
            <>
              <FeaturedShelf items={featured} width={width} index={featuredIdx} onIndex={setFeaturedIdx} />
              {current ? <FeatureCard item={current} preview={preview} /> : null}
            </>
          ) : null}
          <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 8, paddingVertical: 6, paddingHorizontal: PAD }} accessibilityLabel="種類">
            {FILTERS.map((f) => <Chip key={f.label} label={f.label} selected={filter === f.value} onPress={() => setFilter(f.value)} />)}
          </ScrollView>
        </View>
        {!d ? <StateView loading={data.loading} error={data.error} onRetry={data.reload} /> : null}
        {nothing ? <StateView empty="公開中の作品はまだありません。" /> : null}
        {filtered ? (
          filtered.length ? <Grid items={filtered} inner={inner} /> : <StateView empty="この種類の作品はまだありません。" />
        ) : d ? (
          <>
            <ContinueRow />
            {d.latest.length > FEATURED ? <Shelf title="新着" items={d.latest.slice(FEATURED)} /> : null}
            <Shelf title="10分以内で聴ける" items={shownLast(d.short, above)} />
            <List title="まとめて聴けるセット" items={shownLast(d.story, above)} />
            <List title="眠る前に" items={shownLast(d.sleep, above)} />
            <Shelf title="写真集" items={shownLast(d.photobooks, above)} tall />
            {d.casts.length ? <Casts casts={d.casts} /> : null}
          </>
        ) : null}
      </Animated.ScrollView>
    </View>
  );
}

/**
 * The screen-filling backdrop: the featured cover blurred (60) and darkened (brightness about 55%, then
 * a thin warm veil), crossfading when the work changes (held still with "reduce motion" on), with the
 * night ground rising from the bottom. It fades out as the page scrolls, so the shelves sit on the ground.
 * A work without an approved cover gives a glow of its jacketTone colour instead.
 */
function Backdrop({ item, scrollY, height }: { item: CatalogItem | null; scrollY: Animated.Value; height: number }) {
  const reduce = useReduceMotion();
  const opacity = scrollY.interpolate({ inputRange: [0, height * 0.75], outputRange: [1, 0], extrapolate: "clamp" });
  return (
    <Animated.View pointerEvents="none" accessibilityElementsHidden importantForAccessibility="no-hide-descendants" style={{ position: "absolute", left: 0, right: 0, top: 0, height, overflow: "hidden", opacity }}>
      {item?.artworkUrl ? (
        <ExpoImage
          source={{ uri: item.artworkUrl }}
          style={{ position: "absolute", left: -60, right: -60, top: -60, bottom: -60 }}
          contentFit="cover"
          blurRadius={60}
          transition={reduce ? null : { duration: 700, effect: "cross-dissolve" }}
          accessible={false}
        />
      ) : item ? (
        <Glow color={jacketTone(item.title).glow} x={-120} y={-80} width={height * 0.9} height={height * 0.8} opacity={0.5} />
      ) : null}
      <View style={[StyleSheet.absoluteFill, { backgroundColor: "rgba(0,0,0,0.45)" }]} />
      <View style={[StyleSheet.absoluteFill, { backgroundColor: "rgba(12,10,9,0.25)" }]} />
      <LinearGradient colors={["rgba(12,12,14,0)", theme.bg]} locations={[0.55, 1]} style={StyleSheet.absoluteFill} />
    </Animated.View>
  );
}

/**
 * おすすめの棚: square covers, the middle one large (56% of the width, radius 22, a deep shadow), the
 * ones beside it set back (scale 0.9, opacity 0.55). Swipe to move; tap the middle one to open it, a
 * side one to bring it to the middle.
 */
function FeaturedShelf({ items, width, index, onIndex }: { items: CatalogItem[]; width: number; index: number; onIndex: (i: number) => void }) {
  const cw = Math.round(Math.min(width, 600) * 0.56);
  const side = Math.round((width - cw) / 2);
  const x = useRef(new Animated.Value(0)).current;
  const ref = useRef<ScrollViewInstance>(null);
  const last = useRef(index);
  const settle = useCallback((offset: number) => {
    const i = Math.max(0, Math.min(items.length - 1, Math.round(offset / cw)));
    if (i !== last.current) { last.current = i; onIndex(i); }
  }, [cw, items.length, onIndex]);
  // A refreshed list may be shorter: keep the index inside it.
  useEffect(() => { if (index >= items.length) { last.current = 0; onIndex(0); } }, [index, items.length, onIndex]);
  const onScroll = Animated.event([{ nativeEvent: { contentOffset: { x } } }], {
    useNativeDriver: Platform.OS !== "web",
    listener: (e: NativeSyntheticEvent<NativeScrollEvent>) => settle(e.nativeEvent.contentOffset.x),
  });
  const goTo = (i: number) => ref.current?.scrollTo({ x: i * cw, animated: true });
  return (
    <Animated.ScrollView
      ref={ref}
      horizontal
      showsHorizontalScrollIndicator={false}
      snapToInterval={cw}
      decelerationRate="fast"
      disableIntervalMomentum
      onScroll={onScroll}
      scrollEventThrottle={16}
      contentContainerStyle={{ paddingHorizontal: side, paddingVertical: theme.space(3) }}
      style={{ marginVertical: -theme.space(2) }}
      accessibilityLabel="今夜のおすすめ"
    >
      {items.map((item, i) => {
        const range = [(i - 1) * cw, i * cw, (i + 1) * cw];
        const scale = x.interpolate({ inputRange: range, outputRange: [0.9, 1, 0.9], extrapolate: "clamp" });
        const opacity = x.interpolate({ inputRange: range, outputRange: [0.55, 1, 0.55], extrapolate: "clamp" });
        const centre = i === index;
        // A photobook stands upright (2:3, as on the 写真集 shelf), as tall as the square cards, centred in its slot
        // so the shelf still snaps card by card (2026-12-30, operator: 「サムネが戻ってる」).
        const upright = item.kind === "photobook";
        const w = upright ? Math.round((cw * 2) / 3) : cw;
        return (
          <Animated.View key={item.id} style={{ width: cw, height: cw, alignItems: "center", opacity, transform: [{ scale }], zIndex: centre ? 1 : 0 }}>
            <PressScale
              accessibilityRole="button"
              accessibilityLabel={`今夜のおすすめ ${i + 1}／${items.length}、${productA11y(item)}`}
              accessibilityHint={centre ? "作品を見る" : "この作品を中央に表示します"}
              onPress={() => (centre ? open(item) : goTo(i))}
              style={{ width: w, height: cw, borderRadius: 22, boxShadow: "0px 18px 40px rgba(0,0,0,0.4)" }}
            >
              <Artwork uri={item.artworkUrl} size={w} height={cw} label="" seed={item.title} kind={item.kind === "photobook" ? "photobook" : "voice"} style={{ borderRadius: 22 }} />
            </PressScale>
          </Animated.View>
        );
      })}
    </Animated.ScrollView>
  );
}

/**
 * The glass card under the shelf (radius 28) for the work in the middle: 「今夜のおすすめ ・ 種類」, the
 * title (22 / 700), 「キャスト ・ 長さ」, the light pill to the work and the glass 「試聴」 pill (works with
 * audio only).
 */
function FeatureCard({ item, preview }: { item: CatalogItem; preview: QuickPreview }) {
  const hasAudio = item.kind !== "photobook";
  const playing = preview.playingId === item.id;
  const loading = preview.loadingId === item.id;
  return (
    <View style={{ paddingHorizontal: theme.space(2) }}>
      <Glass radius={theme.radiusLg} style={{ padding: 18, gap: 4 }}>
        <View accessible accessibilityLabel={`今夜のおすすめ、${productA11y(item)}`}>
          <Text style={{ fontFamily: FONT_JP, fontSize: 11, lineHeight: 16, letterSpacing: 1.2, color: "rgba(245,242,238,0.75)" }} numberOfLines={1}>{`今夜のおすすめ ・ ${KIND_LABEL[item.kind]}`}</Text>
          <Text style={{ marginTop: 6, fontFamily: FONT_JP_BOLD, fontSize: 18, lineHeight: 25, color: LIGHT }} numberOfLines={2}>{ja(item.title)}</Text>
          <Text style={{ marginTop: 2, fontFamily: FONT_JP, fontSize: 12, lineHeight: 18, color: "rgba(245,242,238,0.75)" }} numberOfLines={1}>{`${ja(item.cast.name)} ・ ${itemLengthLabel(item)}`}</Text>
        </View>
        <View style={{ flexDirection: "row", gap: 10, marginTop: 14 }}>
          <PressScale
            accessibilityRole="button"
            accessibilityLabel={`${item.title}を見る`}
            onPress={() => open(item)}
            style={({ pressed }) => ({ flex: 1, height: 46, borderRadius: 23, backgroundColor: LIGHT, alignItems: "center", justifyContent: "center", opacity: pressed ? 0.9 : 1 })}
          >
            <Text style={{ fontFamily: FONT_JP_BOLD, fontSize: 14, color: ON_LIGHT }} numberOfLines={1}>作品を見る</Text>
          </PressScale>
          {hasAudio ? (
            <PressScale
              accessibilityRole="button"
              accessibilityLabel={playing ? "試聴を停止" : "無料で試聴（約1分）"}
              accessibilityState={{ busy: loading }}
              onPress={() => preview.toggle(item)}
              style={({ pressed }) => ({ height: 46, minWidth: 96, paddingHorizontal: 18, borderRadius: 23, ...glassStyle, flexDirection: "row", gap: 6, alignItems: "center", justifyContent: "center", opacity: pressed ? 0.85 : 1 })}
            >
              {loading ? <ActivityIndicator color={LIGHT} /> : (
                <Text style={{ fontFamily: FONT_JP_BOLD, fontSize: 14, color: LIGHT }} numberOfLines={1}>{playing ? "試聴中" : "試聴"}</Text>
              )}
            </PressScale>
          ) : null}
        </View>
      </Glass>
    </View>
  );
}

interface QuickPreview {
  toggle: (item: CatalogItem) => void;
  stop: () => void;
  playingId: string | null;
  loadingId: string | null;
}

/**
 * 「試聴」 on the home card: the work's independent short preview file (public bucket, as on P01; never
 * the full audio). The work is looked up when the pill is pressed; without a preview the work page opens
 * instead. Never plays over the main player, and stops when Home loses focus or the shelf moves on.
 */
function useQuickPreview(): QuickPreview {
  const player = usePlayer();
  const audio = useAudioPlayer(null);
  const status = useAudioPlayerStatus(audio);
  const [currentId, setCurrentId] = useState<string | null>(null);
  const [loadingId, setLoadingId] = useState<string | null>(null);
  const seq = useRef(0);
  const stop = useCallback(() => {
    seq.current += 1;
    setLoadingId(null);
    audio.pause();
  }, [audio]);
  useFocusEffect(useCallback(() => stop, [stop]));
  useEffect(() => {
    if (!status.didJustFinish) return;
    audio.pause();
    void audio.seekTo(0);
    if (currentId) track({ name: "preview_complete", productId: currentId });
  }, [status.didJustFinish, audio, currentId]);

  const toggle = useCallback((item: CatalogItem) => {
    if (currentId === item.id && status.playing) { audio.pause(); return; }
    if (player.playing) player.toggle(); // never play over the main player
    if (currentId === item.id && status.isLoaded) { audio.play(); return; }
    const mine = ++seq.current;
    setLoadingId(item.id);
    api.product(item.id).then((p) => {
      if (mine !== seq.current) return;
      setLoadingId(null);
      if (!p.previewUrl) { open(item); return; }
      audio.replace({ uri: p.previewUrl });
      audio.play();
      setCurrentId(item.id);
      track({ name: "preview_start", productId: item.id });
    }, () => {
      if (mine !== seq.current) return;
      setLoadingId(null);
      open(item);
    });
  }, [audio, currentId, player, status.isLoaded, status.playing]);

  return { toggle, stop, playingId: status.playing ? currentId : null, loadingId };
}

/** Two columns of square cards (a chosen kind). */
function Grid({ items, inner }: { items: CatalogItem[]; inner: number }) {
  const gap = theme.space(1.5);
  const col = Math.floor((inner - gap) / 2);
  return (
    <View style={{ flexDirection: "row", flexWrap: "wrap", columnGap: gap, rowGap: theme.space(2), paddingHorizontal: PAD }}>
      {items.map((item) => <PhotoCard key={item.id} item={item} width={col} onPress={() => open(item)} badge={photoBadge(item)} />)}
    </View>
  );
}

/** Works already shown higher up (今夜のおすすめ・新着) move to the end of a shelf, so the same work does not lead two rows (A04). */
function shownLast(items: CatalogItem[], above: ReadonlySet<string>): CatalogItem[] {
  return [...items.filter((i) => !above.has(i.id)), ...items.filter((i) => above.has(i.id))];
}

/** Horizontal row of 140 squares (新着 and the other shelves). */
/** A horizontal shelf of square cards; `tall` = 2:3 upright cards (the 写真集 shelf: photobook covers are upright). */
function Shelf({ title, items, tall }: { title: string; items: CatalogItem[]; tall?: boolean }) {
  if (!items.length) return null;
  return (
    <View style={{ gap: theme.space(1.5) }}>
      <SectionHead title={title} />
      <FlatList
        horizontal
        data={items}
        keyExtractor={(i) => i.id}
        showsHorizontalScrollIndicator={false}
        contentContainerStyle={{ gap: theme.space(1.5), paddingHorizontal: PAD }}
        renderItem={({ item }) => <ProductTile item={item} onPress={() => open(item)} {...(tall ? { tall: true, width: 128 } : {})} />}
      />
    </View>
  );
}

/** A list of up to five works with 48 squares (ADR-0042 見本の一覧). */
function List({ title, items }: { title: string; items: CatalogItem[] }) {
  if (!items.length) return null;
  return (
    <View style={{ gap: theme.space(1) }}>
      <SectionHead title={title} />
      <View style={{ paddingHorizontal: PAD }}>
        {items.slice(0, 5).map((item) => <ProductRow key={item.id} item={item} onPress={() => open(item)} />)}
      </View>
    </View>
  );
}

function Casts({ casts }: { casts: CastSummary[] }) {
  return (
    <View style={{ gap: theme.space(1.5) }}>
      <SectionHead title="キャスト" />
      <FlatList
        horizontal
        data={casts}
        keyExtractor={(c) => c.slug}
        showsHorizontalScrollIndicator={false}
        contentContainerStyle={{ gap: theme.space(2), paddingHorizontal: PAD }}
        renderItem={({ item }) => (
          <PressScale
            accessibilityRole="button"
            accessibilityLabel={`${item.name}、作品${item.productCount}件`}
            onPress={() => router.push(`/cast/${item.slug}`)}
            style={({ pressed }) => ({ width: 80, alignItems: "center", gap: 8, opacity: pressed ? 0.7 : 1 })}
          >
            <Artwork uri={item.imageUrl} size={72} label="" seed={item.name} round />
            <Text style={[s.tileTitle, { fontSize: 12, lineHeight: 17, textAlign: "center" }]} numberOfLines={2}>{ja(item.name)}</Text>
          </PressScale>
        )}
      />
    </View>
  );
}

/**
 * Tracks stopped part-way, most recently played first (A02): 140 squares in one horizontal row, like
 * the shelves. Each says how much is left, with an accent progress line under the art; tap resumes.
 */
function ContinueRow() {
  const { signedIn } = useAuth();
  const player = usePlayer();
  const data = useAsync(async () => {
    if (!signedIn) return [];
    const r = await api.library({ sort: "played", limit: 20 });
    return r.items.filter((i) => i.grant === "active" && i.positionMs && i.positionMs < i.durationMs - 5000).slice(0, 6);
  }, [signedIn]);
  useFocusEffect(useCallback(() => data.reload(), [data.reload]));
  const items = data.data ?? [];
  if (!items.length) return null;

  const play = (i: LibraryItem) =>
    player.playQueue([{ trackId: i.trackId, title: i.title, castName: i.cast.name, artworkUrl: i.artworkUrl, durationMs: i.durationMs, chapters: i.chapters }], 0, i.positionMs ?? undefined);

  return (
    <View style={{ gap: theme.space(1.5) }}>
      <SectionHead title="続きから聴く" />
      <FlatList
        horizontal
        data={items}
        keyExtractor={(i) => i.trackId}
        showsHorizontalScrollIndicator={false}
        contentContainerStyle={{ gap: theme.space(1.5), paddingHorizontal: PAD }}
        renderItem={({ item }) => <ContinueCard item={item} onPress={() => play(item)} />}
      />
    </View>
  );
}

/** One 「続きから聴く」 card: the square, a thin accent progress line, the title and 「残り◯分 ・ キャスト」. */
function ContinueCard({ item, onPress, width = 140 }: { item: LibraryItem; onPress: () => void; width?: number }) {
  const pos = item.positionMs ?? 0;
  // At least 「残り1分」: the list only holds tracks with more than 5 seconds left.
  const left = formatDuration(Math.max(60_000, item.durationMs - pos));
  return (
    <PressScale
      accessibilityRole="button"
      accessibilityLabel={`${item.title}、${item.cast.name}、残り${left}、${formatClock(pos / 1000)}から再生`}
      onPress={onPress}
      style={({ pressed }) => ({ width, gap: 6, opacity: pressed ? 0.9 : 1 })}
    >
      <Artwork uri={item.artworkUrl} size={width} label="" seed={item.title} />
      <View style={{ height: 3, borderRadius: 2, backgroundColor: "rgba(255,255,255,0.14)", overflow: "hidden" }} accessibilityElementsHidden importantForAccessibility="no">
        <View style={{ width: `${Math.round(Math.min(1, pos / item.durationMs) * 100)}%`, height: 3, backgroundColor: theme.accent }} />
      </View>
      <View style={{ gap: 2 }} accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
        <Text style={s.tileTitle} numberOfLines={2}>{ja(item.title)}</Text>
        <Text style={s.meta} numberOfLines={1}>{`残り${left} ・ ${ja(item.cast.name)}`}</Text>
      </View>
    </PressScale>
  );
}
