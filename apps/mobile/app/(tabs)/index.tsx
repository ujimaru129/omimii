import { type CastSummary, type CatalogItem, formatClock, formatDuration, jacketTone, type LibraryItem, type ProductKind } from "@mimii/domain";
import { Image as ExpoImage } from "expo-image";
import { LinearGradient } from "expo-linear-gradient";
import Constants from "expo-constants";
import { router, useFocusEffect } from "expo-router";
import { useCallback, useState } from "react";
import { FlatList, Image, Pressable, RefreshControl, ScrollView, Text, useWindowDimensions, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
// The wordmark is an image asset (like the app icon); the name read out comes from configuration.
import WORDMARK from "../../assets/brand/wordmark.png";
import { api } from "../../src/api";
import { useAuth } from "../../src/auth";
import { IconButton } from "../../src/components";
import { useAsync } from "../../src/hooks";
import { usePlayer } from "../../src/player";
import { FONT_JP, TAB_SCREEN_BOTTOM, theme } from "../../src/theme";
import { Artwork, BeamButton, Chip, EnLabel, ja, PHOTO_SCRIM, PHOTO_SCRIM_AT, PHOTO_TEXT_SHADOW, PhotoCard, ProductTile, s, SectionHeadEn, StateView } from "../../src/ui";

/**
 * H01 ホーム (D: C 誌面, ADR-0030): ワードマーク＋VOICE & PHOTO / キャッチコピー（1行） / 種類チップ /
 * 今週の一本（大きな写真カード＋「作品を見る」） / 続きから聴く（ログイン時） / 新着（写真2列） /
 * 10分以内で聴ける / セット / ロング / 写真集 / キャスト. 「今週の一本」is the newest work until the CMS curates one.
 * 写真集 (写真集＋ボイス・写真集のみ) appears only when the server lists them (FEATURE_PHOTOBOOK_VIEWER).
 * Shelves only render when they have works. 特集 needs editorial curation from the CMS (sprint 2).
 */
type HomeKind = Exclude<ProductKind, "premium" | "photobook">;
const FILTERS: { value: HomeKind | null; label: string }[] = [
  { value: null, label: "すべて" },
  { value: "short", label: "シングル" },
  { value: "story", label: "セット" },
  { value: "sleep", label: "ロング" },
];
const PAD = theme.space(2.5);
const open = (item: CatalogItem) => router.push(`/product/${item.id}`);
const photoBadge = (item: CatalogItem) => (item.kind === "photobook" || item.kind === "premium" ? "photobook" as const : null);

export default function Home() {
  const insets = useSafeAreaInsets();
  const { width } = useWindowDimensions();
  const [filter, setFilter] = useState<HomeKind | null>(null);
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
  // 今週の一本 and 新着 (latest[0..4]) are already on screen: the shelves below start with other works (A04).
  const above = new Set((d?.latest ?? []).slice(0, 5).map((i) => i.id));

  return (
    <ScrollView
      style={s.screen}
      contentContainerStyle={{ paddingTop: insets.top + theme.space(1.5), paddingBottom: TAB_SCREEN_BOTTOM, gap: theme.space(2.5) }}
      refreshControl={<RefreshControl refreshing={data.loading && Boolean(d)} onRefresh={data.reload} tintColor={theme.accent} />}
    >
      <View style={{ paddingHorizontal: PAD, gap: theme.space(1.25) }}>
        <View style={{ flexDirection: "row", alignItems: "center", gap: theme.space(1.25) }}>
          {/* Wordmark artwork (312×84 @3x); the brand name itself still comes from config for screen readers. */}
          <Image
            source={WORDMARK}
            style={{ width: 92, height: 25 }}
            resizeMode="contain"
            accessible
            accessibilityRole="header"
            accessibilityLabel={brandKana ? `${brand}（${brandKana}）` : brand}
            accessibilityIgnoresInvertColors
          />
          <EnLabel color={theme.sub} size={10} spacing={2.6}>{"VOICE & PHOTO"}</EnLabel>
          <IconButton icon="search" label="作品を探す" onPress={() => router.navigate("/search")} size={44} iconSize={20} style={{ marginLeft: "auto", borderWidth: 1, borderColor: theme.border }} />
        </View>
        {tagline ? <Text style={[s.sub, { fontSize: 12.5 }]} numberOfLines={1}>{tagline}</Text> : null}
        <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: theme.space(1), paddingTop: 4 }} accessibilityLabel="種類">
          {FILTERS.map((f) => <Chip key={f.label} label={f.label} selected={filter === f.value} onPress={() => setFilter(f.value)} />)}
        </ScrollView>
      </View>
      {!d ? <StateView loading={data.loading} error={data.error} onRetry={data.reload} /> : null}
      {nothing ? <StateView empty="公開中の作品はまだありません。" /> : null}
      {filtered ? (
        filtered.length ? <Grid items={filtered} inner={inner} /> : <StateView empty="この種類の作品はまだありません。" />
      ) : d ? (
        <>
          {d.latest[0] ? <Feature item={d.latest[0]} inner={inner} /> : null}
          <ContinueGrid />
          {d.latest.length > 1 ? (
            <View style={{ gap: theme.space(1.5) }}>
              <SectionHeadEn title="新着" en="NEW RELEASE" />
              <Grid items={d.latest.slice(1, 5)} inner={inner} />
            </View>
          ) : null}
          <Shelf title="10分以内で聴ける" en="SINGLE" items={shownLast(d.short, above)} inner={inner} />
          <Shelf title="まとめて聴けるセット" en="SETS" items={shownLast(d.story, above)} inner={inner} />
          <Shelf title="眠る前に" en="SLEEP" items={shownLast(d.sleep, above)} inner={inner} />
          <Shelf title="写真集" en="PHOTOBOOK" items={shownLast(d.photobooks, above)} inner={inner} />
          {d.casts.length ? <Casts casts={d.casts} /> : null}
        </>
      ) : null}
    </ScrollView>
  );
}

/** 今週の一本: one large photo card (slow push-in), then a quiet running-light button to the work. */
function Feature({ item, inner }: { item: CatalogItem; inner: number }) {
  return (
    <View style={{ paddingHorizontal: PAD, gap: theme.space(1.5) }}>
      <PhotoCard item={item} width={inner} height={Math.round(inner * 0.72)} onPress={() => open(item)} badge="new" motion titleSize={22} a11yPrefix="今週の一本" />
      <BeamButton label="作品を見る" en="DETAILS" onPress={() => open(item)} accessibilityLabel={`今週の一本、${item.title}を見る`} />
    </View>
  );
}

/** Two columns of 4:5 photo cards. */
function Grid({ items, inner }: { items: CatalogItem[]; inner: number }) {
  const gap = theme.space(1.5);
  const col = Math.floor((inner - gap) / 2);
  return (
    <View style={{ flexDirection: "row", flexWrap: "wrap", gap, paddingHorizontal: PAD }}>
      {items.map((item) => <PhotoCard key={item.id} item={item} width={col} height={Math.round(col * 1.25)} onPress={() => open(item)} badge={photoBadge(item)} />)}
    </View>
  );
}

/** Works already shown higher up (今週の一本・新着) move to the end of a shelf, so the same work does not lead two rows (A04). */
function shownLast(items: CatalogItem[], above: ReadonlySet<string>): CatalogItem[] {
  return [...items.filter((i) => !above.has(i.id)), ...items.filter((i) => above.has(i.id))];
}

/** Horizontal shelf. With a single work it is one wide card across the page instead of a lone tile on the left (A05). */
function Shelf({ title, en, items, inner }: { title: string; en: string; items: CatalogItem[]; inner: number }) {
  if (!items.length) return null;
  const only = items.length === 1 ? items[0] : undefined;
  return (
    <View style={{ gap: theme.space(1.5) }}>
      <SectionHeadEn title={title} en={en} />
      {only ? (
        <View style={{ paddingHorizontal: PAD }}>
          <PhotoCard item={only} width={inner} height={Math.round(inner * 0.56)} onPress={() => open(only)} badge={photoBadge(only)} titleSize={17} />
        </View>
      ) : (
        <FlatList
          horizontal
          data={items}
          keyExtractor={(i) => i.id}
          showsHorizontalScrollIndicator={false}
          contentContainerStyle={{ gap: theme.space(1.5), paddingHorizontal: PAD }}
          renderItem={({ item }) => <ProductTile item={item} onPress={() => open(item)} />}
        />
      )}
    </View>
  );
}

function Casts({ casts }: { casts: CastSummary[] }) {
  return (
    <View style={{ gap: theme.space(1.5) }}>
      <SectionHeadEn title="キャスト" en="CAST" />
      <FlatList
        horizontal
        data={casts}
        keyExtractor={(c) => c.slug}
        showsHorizontalScrollIndicator={false}
        contentContainerStyle={{ gap: theme.space(2), paddingHorizontal: PAD }}
        renderItem={({ item }) => (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={`${item.name}、作品${item.productCount}件`}
            onPress={() => router.push(`/cast/${item.slug}`)}
            style={({ pressed }) => ({ width: 96, alignItems: "center", gap: 8, opacity: pressed ? 0.7 : 1 })}
          >
            <Artwork uri={item.imageUrl} size={88} label="" seed={item.name} round />
            <Text style={[s.tileTitle, { fontSize: 13, lineHeight: 18, textAlign: "center" }]} numberOfLines={2}>{ja(item.name)}</Text>
          </Pressable>
        )}
      />
    </View>
  );
}

/**
 * Tracks stopped part-way, most recently played first (A02): the same 4:5 photo card as the shelves, in
 * one horizontal row, so one card or six keep the same shape. The card says how much is left; tap resumes.
 */
function ContinueGrid() {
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
      <SectionHeadEn title="続きから聴く" en="CONTINUE" />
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

/** One 「続きから聴く」 card: jacket, title, 「残り◯分 · キャスト」 and a thin progress line along the bottom edge. */
function ContinueCard({ item, onPress, width = 150 }: { item: LibraryItem; onPress: () => void; width?: number }) {
  const tone = jacketTone(item.title);
  const photo = Boolean(item.artworkUrl);
  const pos = item.positionMs ?? 0;
  // At least 「残り1分」: the list only holds tracks with more than 5 seconds left.
  const left = formatDuration(Math.max(60_000, item.durationMs - pos));
  const sub = photo ? "rgba(248,246,239,0.88)" : tone.sub;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`${item.title}、${item.cast.name}、残り${left}、${formatClock(pos / 1000)}から再生`}
      onPress={onPress}
      style={({ pressed }) => ({ width, height: Math.round(width * 1.25), borderRadius: theme.radiusPhoto, overflow: "hidden", backgroundColor: photo ? theme.elevated : tone.bg, opacity: pressed ? 0.82 : 1, transform: [{ scale: pressed ? 0.985 : 1 }] })}
    >
      {item.artworkUrl ? <ExpoImage source={{ uri: item.artworkUrl }} style={{ position: "absolute", top: 0, left: 0, right: 0, bottom: 0 }} contentFit="cover" /> : null}
      {photo ? <LinearGradient colors={PHOTO_SCRIM} locations={PHOTO_SCRIM_AT} style={{ position: "absolute", top: 0, left: 0, right: 0, bottom: 0 }} /> : null}
      <View style={{ position: "absolute", left: 12, right: 12, bottom: 14, gap: 2 }} accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
        <Text style={[{ fontFamily: FONT_JP, fontSize: 14, lineHeight: 19, color: photo ? theme.onAccent : tone.fg }, photo ? PHOTO_TEXT_SHADOW : null]} numberOfLines={2}>{ja(item.title)}</Text>
        <Text style={[{ fontFamily: FONT_JP, fontSize: 12, lineHeight: 16, color: sub }, photo ? PHOTO_TEXT_SHADOW : null]} numberOfLines={1}>{`残り${left} · ${ja(item.cast.name)}`}</Text>
      </View>
      <View style={{ position: "absolute", left: 0, right: 0, bottom: 0, height: 3, backgroundColor: photo ? "rgba(248,246,239,0.3)" : tone.rule }}>
        <View style={{ width: `${Math.round(Math.min(1, pos / item.durationMs) * 100)}%`, height: 3, backgroundColor: photo ? theme.lime : theme.text }} />
      </View>
    </Pressable>
  );
}
