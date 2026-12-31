import { type CastSummary, type CatalogItem, formatClock, formatDuration, KIND_LABEL, type LibraryItem } from "@mimii/domain";
import { useAudioPlayer, useAudioPlayerStatus } from "expo-audio";
import Constants from "expo-constants";
import { router, useFocusEffect } from "expo-router";
import { useCallback, useEffect, useRef, useState } from "react";
import { ActivityIndicator, FlatList, Image, type NativeScrollEvent, type NativeSyntheticEvent, Pressable, RefreshControl, ScrollView, Text, useWindowDimensions, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
// The wordmark is an image asset (like the app icon); the name read out comes from configuration.
import WORDMARK from "../../assets/brand/wordmark.png";
import { track } from "../../src/analytics";
import { api } from "../../src/api";
import { pageColor } from "../../src/art-color";
import { useAuth } from "../../src/auth";
import { useAsync } from "../../src/hooks";
import { MarumieSection } from "../../src/marumie";
import { PressScale } from "../../src/motion";
import { usePlayer } from "../../src/player";
import { FONT_JP, FONT_JP_BOLD, TAB_SCREEN_BOTTOM, theme } from "../../src/theme";
import { Artwork, ja, productA11y, ProductTile, s, SectionHead, StateView } from "../../src/ui";

/**
 * H01 ホーム — A 白 (ADR-0048 §5), on paper:
 * - the wordmark only (no tagline, greeting or time of day).
 * - おすすめ: the newest works (up to 5), each as a full-width square image; swipe left and right, small
 *   dots show where you are. A photobook cover stands upright (2:3) in the middle of the square, on its
 *   own colour. Under it 「新作 ・ 種類 長さ」 (11), the title (19 / 700), the cast (13), and 「試聴」 for
 *   works with audio (the free preview file, as on P01).
 * - shelves, each headed 「見出し ›」 to its list in Search: 続きから聴く（ログイン時） / 新着 / 10分以内で
 *   聴ける / まとめて聴けるセット / 眠る前に / 写真集 / キャスト. Audio as 156 squares, photobooks 2:3 at
 *   124×186. 写真集 (写真集＋ボイス・写真集のみ) appears only when the server lists them
 *   (FEATURE_PHOTOBOOK_VIEWER). Sections only render when they have works.
 * - at the bottom, MARUMIE のアプリとサイト (§6) while the configuration has their URLs.
 */
const PAD = theme.space(2.5);
const FEATURED = 5;
/** 「新作」 on the featured work while it is this new. */
const NEW_FOR_MS = 30 * 86_400_000;
const open = (item: CatalogItem) => router.push(`/product/${item.id}`);
const list = (params: { kind?: string; cast?: string }) => router.navigate({ pathname: "/search", params });

export default function Home() {
  const insets = useSafeAreaInsets();
  const { width } = useWindowDimensions();
  const [featuredIdx, setFeaturedIdx] = useState(0);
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
  const d = data.data;
  const nothing = d && !d.latest.length && !d.casts.length;
  const featured = d ? d.latest.slice(0, FEATURED) : [];
  const current = featured[Math.min(featuredIdx, featured.length - 1)] ?? null;
  // The featured works and 新着 (all of latest) are already on screen: the shelves below start with other works (A04).
  const above = new Set((d?.latest ?? []).map((i) => i.id));
  const preview = useQuickPreview();
  const { stop: stopPreview } = preview;
  // A preview belongs to the work it was started from: it stops when the featured row moves on.
  useEffect(() => { stopPreview(); }, [featuredIdx, stopPreview]);
  const side = Math.min(width, 600);

  return (
    <ScrollView
      style={s.screen}
      contentContainerStyle={{ paddingTop: insets.top + theme.space(1.5), paddingBottom: TAB_SCREEN_BOTTOM, gap: 40 }}
      refreshControl={<RefreshControl refreshing={data.loading && Boolean(d)} onRefresh={data.reload} tintColor={theme.sub} />}
    >
      <View>
        <View style={{ paddingHorizontal: PAD, paddingBottom: 16, minHeight: 24, justifyContent: "center" }}>
          {/* Wordmark artwork (312×84 @3x), in ink; the name itself comes from config for screen readers. */}
          <Image
            source={WORDMARK}
            style={{ width: 67, height: 18, tintColor: theme.text }}
            tintColor={theme.text}
            resizeMode="contain"
            accessible
            accessibilityRole="header"
            accessibilityLabel={brandKana ? `${brand}（${brandKana}）` : brand}
            accessibilityIgnoresInvertColors
          />
        </View>
        {featured.length ? (
          <>
            <Featured items={featured} side={side} index={featuredIdx} onIndex={setFeaturedIdx} />
            {current ? <FeatureText item={current} preview={preview} /> : null}
          </>
        ) : null}
      </View>
      {!d ? <StateView loading={data.loading} error={data.error} onRetry={data.reload} /> : null}
      {nothing ? <StateView empty="公開中の作品はまだありません。" /> : null}
      {d ? (
        <>
          <ContinueRow />
          {d.latest.length > FEATURED ? <Shelf title="新着" items={d.latest.slice(FEATURED)} onMore={() => list({})} /> : null}
          <Shelf title="10分以内で聴ける" items={shownLast(d.short, above)} onMore={() => list({ kind: "short" })} />
          <Shelf title="まとめて聴けるセット" items={shownLast(d.story, above)} onMore={() => list({ kind: "story" })} />
          <Shelf title="眠る前に" items={shownLast(d.sleep, above)} onMore={() => list({ kind: "sleep" })} />
          <Shelf title="写真集" items={shownLast(d.photobooks, above)} onMore={() => list({ kind: "photobook" })} />
          {d.casts.length ? <Casts casts={d.casts} /> : null}
          <MarumieSection />
        </>
      ) : null}
    </ScrollView>
  );
}

/**
 * おすすめ: full-width squares, one per page, swiped sideways (paging), with small dots under them.
 * A photobook cover (2:3) stands upright in the middle of its square, on the work's colour.
 */
function Featured({ items, side, index, onIndex }: { items: CatalogItem[]; side: number; index: number; onIndex: (i: number) => void }) {
  const last = useRef(index);
  // A refreshed list may be shorter: keep the index inside it.
  useEffect(() => { if (index >= items.length) { last.current = 0; onIndex(0); } }, [index, items.length, onIndex]);
  const onScroll = (e: NativeSyntheticEvent<NativeScrollEvent>) => {
    const i = Math.max(0, Math.min(items.length - 1, Math.round(e.nativeEvent.contentOffset.x / side)));
    if (i !== last.current) { last.current = i; onIndex(i); }
  };
  return (
    <View>
      <ScrollView
        horizontal
        pagingEnabled
        showsHorizontalScrollIndicator={false}
        onScroll={onScroll}
        scrollEventThrottle={32}
        style={{ width: side, alignSelf: "center" }}
        accessibilityLabel="おすすめ"
      >
        {items.map((item, i) => {
          const upright = item.kind === "photobook" || item.kind === "premium";
          const w = upright ? Math.round((side * 2) / 3) : side;
          return (
            <Pressable
              key={item.id}
              accessibilityRole="button"
              accessibilityLabel={`おすすめ ${i + 1}／${items.length}、${productA11y(item)}`}
              onPress={() => open(item)}
              style={({ pressed }) => ({ width: side, height: side, alignItems: "center", backgroundColor: upright ? pageColor(item) : theme.fill, opacity: pressed ? 0.92 : 1 })}
            >
              <Artwork uri={item.artworkUrl} size={w} height={side} label="" seed={item.title} kind={upright ? "photobook" : "voice"} style={{ borderRadius: 0 }} />
            </Pressable>
          );
        })}
      </ScrollView>
      {items.length > 1 ? (
        <View style={{ position: "absolute", left: 0, right: 0, bottom: 10, flexDirection: "row", justifyContent: "center", gap: 6 }} accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
          {items.map((it, i) => (
            <View key={it.id} style={{ width: 6, height: 6, borderRadius: 3, backgroundColor: i === index ? "#FFFFFF" : "rgba(255,255,255,0.5)", boxShadow: "0px 0px 2px rgba(0,0,0,0.35)" }} />
          ))}
        </View>
      ) : null}
    </View>
  );
}

/** Under the featured image: 「新作 ・ 種類 長さ」, the title (19 / 700), the cast (13), and 「試聴」 for works with audio. */
function FeatureText({ item, preview }: { item: CatalogItem; preview: QuickPreview }) {
  const hasAudio = item.kind !== "photobook";
  const playing = preview.playingId === item.id;
  const loading = preview.loadingId === item.id;
  const fresh = Date.now() - Date.parse(item.publishedAt) < NEW_FOR_MS;
  const line = [fresh ? "新作" : null, kindText(item)].filter(Boolean).join(" ・ ");
  return (
    <View style={{ flexDirection: "row", alignItems: "center", gap: theme.space(1.5), paddingTop: 14, paddingHorizontal: PAD }}>
      <Pressable accessibilityRole="button" accessibilityLabel={`${fresh ? "新作、" : ""}${productA11y(item)}`} onPress={() => open(item)} style={{ flex: 1 }}>
        <Text style={[s.meta, { color: theme.sub }]} numberOfLines={1}>{line}</Text>
        <Text style={{ marginTop: 4, fontFamily: FONT_JP_BOLD, fontSize: theme.font.featured, lineHeight: 27, color: theme.text }} numberOfLines={2}>{ja(item.title)}</Text>
        <Text style={{ marginTop: 2, fontFamily: FONT_JP, fontSize: 13, lineHeight: 19, color: theme.sub }} numberOfLines={1}>{ja(item.cast.name)}</Text>
      </Pressable>
      {hasAudio ? (
        <PressScale
          accessibilityRole="button"
          accessibilityLabel={playing ? "試聴を停止" : "無料で試聴（約1分）"}
          accessibilityState={{ busy: loading }}
          onPress={() => preview.toggle(item)}
          style={({ pressed }) => ({ height: 36, minWidth: 72, paddingHorizontal: 14, borderRadius: 18, backgroundColor: theme.fill, alignItems: "center", justifyContent: "center", opacity: pressed ? 0.8 : 1 })}
          hitSlop={4}
        >
          {loading ? <ActivityIndicator color={theme.text} /> : <Text style={{ fontFamily: FONT_JP_BOLD, fontSize: 13, color: theme.text }} numberOfLines={1}>{playing ? "停止" : "試聴"}</Text>}
        </PressScale>
      ) : null}
    </View>
  );
}

/** 「シングル 12分」「写真集 10ページ」「写真集＋ボイス」. */
function kindText(item: CatalogItem): string {
  if (item.kind === "photobook") return `${KIND_LABEL.photobook} ${item.pageCount ?? item.photoCount ?? 0}ページ`;
  if (item.kind === "premium") return KIND_LABEL.premium;
  return `${KIND_LABEL[item.kind]} ${formatDuration(item.durationMs)}`;
}

interface QuickPreview {
  toggle: (item: CatalogItem) => void;
  stop: () => void;
  playingId: string | null;
  loadingId: string | null;
}

/**
 * 「試聴」 under the featured work: the work's independent short preview file (public bucket, as on P01; never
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

/** Works already shown higher up (おすすめ・新着) move to the end of a shelf, so the same work does not lead two rows (A04). */
function shownLast(items: CatalogItem[], above: ReadonlySet<string>): CatalogItem[] {
  return [...items.filter((i) => !above.has(i.id)), ...items.filter((i) => above.has(i.id))];
}

/** A horizontal shelf: 156 squares for audio, 124×186 upright covers for photobooks; the heading leads to the list. */
function Shelf({ title, items, onMore }: { title: string; items: CatalogItem[]; onMore?: () => void }) {
  if (!items.length) return null;
  return (
    <View style={{ gap: 4 }}>
      <SectionHead title={title} {...(onMore ? { onPress: onMore } : {})} />
      <FlatList
        horizontal
        data={items}
        keyExtractor={(i) => i.id}
        showsHorizontalScrollIndicator={false}
        contentContainerStyle={{ gap: 12, paddingHorizontal: PAD, alignItems: "flex-start" }}
        renderItem={({ item }) => <ProductTile item={item} onPress={() => open(item)} />}
      />
    </View>
  );
}

function Casts({ casts }: { casts: CastSummary[] }) {
  return (
    <View style={{ gap: 4 }}>
      <SectionHead title="キャスト" />
      <FlatList
        horizontal
        data={casts}
        keyExtractor={(c) => c.slug}
        showsHorizontalScrollIndicator={false}
        contentContainerStyle={{ gap: 16, paddingHorizontal: PAD }}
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
 * Tracks stopped part-way, most recently played first (A02): 156 squares in one horizontal row, like
 * the shelves. Each says how much is left, with an ink progress line under the art; tap resumes.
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
    player.playQueue([{ trackId: i.trackId, title: i.title, castName: i.cast.name, artworkUrl: i.artworkUrl, artColor: (i as { artColor?: string | null }).artColor ?? null, durationMs: i.durationMs, chapters: i.chapters }], 0, i.positionMs ?? undefined);

  return (
    <View style={{ gap: 4 }}>
      <SectionHead title="続きから聴く" />
      <FlatList
        horizontal
        data={items}
        keyExtractor={(i) => i.trackId}
        showsHorizontalScrollIndicator={false}
        contentContainerStyle={{ gap: 12, paddingHorizontal: PAD }}
        renderItem={({ item }) => <ContinueCard item={item} onPress={() => play(item)} />}
      />
    </View>
  );
}

/** One 「続きから聴く」 card: the 156 square, a thin ink progress line, the title and 「残り◯分 ・ キャスト」. */
function ContinueCard({ item, onPress, width = 156 }: { item: LibraryItem; onPress: () => void; width?: number }) {
  const pos = item.positionMs ?? 0;
  // At least 「残り1分」: the list only holds tracks with more than 5 seconds left.
  const left = formatDuration(Math.max(60_000, item.durationMs - pos));
  return (
    <PressScale
      accessibilityRole="button"
      accessibilityLabel={`${item.title}、${item.cast.name}、残り${left}、${formatClock(pos / 1000)}から再生`}
      onPress={onPress}
      style={({ pressed }) => ({ width, gap: 8, opacity: pressed ? 0.88 : 1 })}
    >
      <Artwork uri={item.artworkUrl} size={width} label="" seed={item.title} />
      <View style={{ height: 3, borderRadius: 2, backgroundColor: theme.line, overflow: "hidden" }} accessibilityElementsHidden importantForAccessibility="no">
        <View style={{ width: `${Math.round(Math.min(1, pos / item.durationMs) * 100)}%`, height: 3, backgroundColor: theme.text }} />
      </View>
      <View style={{ gap: 2 }} accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
        <Text style={s.tileTitle} numberOfLines={2}>{ja(item.title)}</Text>
        <Text style={s.sub} numberOfLines={1}>{`残り${left} ・ ${ja(item.cast.name)}`}</Text>
      </View>
    </PressScale>
  );
}
