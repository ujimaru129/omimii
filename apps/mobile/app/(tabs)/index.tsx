import { type CastSummary, type CatalogItem, formatClock, type LibraryItem, type ProductKind } from "@mimii/domain";
import Constants from "expo-constants";
import { router, useFocusEffect } from "expo-router";
import { useCallback, useState } from "react";
import { FlatList, Image, Pressable, RefreshControl, ScrollView, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
// The mark is an image asset (like the app icon); the name next to it comes from configuration.
import MARK from "../../assets/brand/mark.png";
import WORDMARK from "../../assets/brand/wordmark.png";
import { api } from "../../src/api";
import { useAuth } from "../../src/auth";
import { ProgressBar } from "../../src/components";
import { useAsync } from "../../src/hooks";
import { usePlayer } from "../../src/player";
import { TAB_SCREEN_BOTTOM, theme } from "../../src/theme";
import { Artwork, Chip, ProductRow, ProductTile, s, StateView, Sub } from "../../src/ui";

/**
 * H01 ホーム: ロゴとキャッチコピー / 種類チップ / 続きから聴く（ログイン時） / 新着 / 10分 / セット / 睡眠 / 写真集 / キャスト.
 * 写真集 (写真集＋ボイス・写真集のみ) appears only when the server lists them (FEATURE_PHOTOBOOK_VIEWER).
 * Shelves only render when they have works. 特集 needs editorial curation from the CMS (sprint 2).
 */
type HomeKind = Exclude<ProductKind, "premium" | "photobook">;
const FILTERS: { value: HomeKind | null; label: string }[] = [
  { value: null, label: "すべて" },
  { value: "short", label: "10分" },
  { value: "story", label: "セット" },
  { value: "sleep", label: "睡眠" },
];

export default function Home() {
  const insets = useSafeAreaInsets();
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

  return (
    <ScrollView
      style={s.screen}
      contentContainerStyle={{ paddingTop: insets.top + theme.space(2), paddingBottom: TAB_SCREEN_BOTTOM, gap: theme.space(3) }}
      refreshControl={<RefreshControl refreshing={data.loading && Boolean(d)} onRefresh={data.reload} tintColor={theme.accent} />}
    >
      <View style={{ paddingHorizontal: theme.space(2), gap: theme.space(1.5) }}>
        <View style={{ gap: theme.space(1) }}>
          <View style={{ flexDirection: "row", alignItems: "center", gap: theme.space(1.25) }}>
            <Image source={MARK} style={{ width: 36, height: 36, borderRadius: 9 }} accessible={false} accessibilityIgnoresInvertColors />
            {/* Wordmark artwork (312×84 @3x); the brand name itself still comes from config for screen readers. */}
            <Image
              source={WORDMARK}
              style={{ width: 104, height: 28 }}
              resizeMode="contain"
              accessible
              accessibilityRole="header"
              accessibilityLabel={brandKana ? `${brand}（${brandKana}）` : brand}
              accessibilityIgnoresInvertColors
            />
          </View>
          {tagline ? <Sub numberOfLines={1}>{tagline}</Sub> : null}
        </View>
        <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: theme.space(1) }} accessibilityRole="radiogroup" accessibilityLabel="種類">
          {FILTERS.map((f) => <Chip key={f.label} label={f.label} selected={filter === f.value} onPress={() => setFilter(f.value)} />)}
        </ScrollView>
      </View>
      {!d ? <StateView loading={data.loading} error={data.error} onRetry={data.reload} /> : null}
      {nothing ? <StateView empty="公開中の作品はまだありません。" /> : null}
      {filtered ? (
        <View style={{ paddingHorizontal: theme.space(2) }}>
          {filtered.length ? filtered.map((item) => <ProductRow key={item.id} item={item} onPress={() => router.push(`/product/${item.id}`)} />) : <StateView empty="この種類の作品はまだありません。" />}
        </View>
      ) : d ? (
        <>
          <ContinueGrid />
          <Shelf title="新着" items={d.latest} />
          <Shelf title="10分で聴ける" items={d.short} />
          <Shelf title="まとめて聴けるセット" items={d.story} />
          <Shelf title="眠る前に" items={d.sleep} />
          <Shelf title="写真集" items={d.photobooks} />
          {d.casts.length ? <Casts casts={d.casts} /> : null}
        </>
      ) : null}
    </ScrollView>
  );
}

function SectionTitle({ title }: { title: string }) {
  return <Text style={[s.h2, { paddingHorizontal: theme.space(2) }]} accessibilityRole="header">{title}</Text>;
}

function Shelf({ title, items }: { title: string; items: CatalogItem[] }) {
  if (!items.length) return null;
  return (
    <View style={{ gap: theme.space(1.5) }}>
      <SectionTitle title={title} />
      <FlatList
        horizontal
        data={items}
        keyExtractor={(i) => i.id}
        showsHorizontalScrollIndicator={false}
        contentContainerStyle={{ gap: theme.space(2), paddingHorizontal: theme.space(2) }}
        renderItem={({ item }) => <ProductTile item={item} onPress={() => router.push(`/product/${item.id}`)} />}
      />
    </View>
  );
}

function Casts({ casts }: { casts: CastSummary[] }) {
  return (
    <View style={{ gap: theme.space(1.5) }}>
      <SectionTitle title="キャスト" />
      <FlatList
        horizontal
        data={casts}
        keyExtractor={(c) => c.slug}
        showsHorizontalScrollIndicator={false}
        contentContainerStyle={{ gap: theme.space(2), paddingHorizontal: theme.space(2) }}
        renderItem={({ item }) => (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={`${item.name}、作品${item.productCount}件`}
            onPress={() => router.push(`/cast/${item.slug}`)}
            style={({ pressed }) => ({ width: 120, alignItems: "center", gap: 8, opacity: pressed ? 0.7 : 1 })}
          >
            <Artwork uri={item.imageUrl} size={120} label="" seed={item.name} round style={s.shadow} />
            <Text style={s.tileTitle} numberOfLines={1}>{item.name}</Text>
            <Text style={[s.sub, { marginTop: -6 }]}>キャスト</Text>
          </Pressable>
        )}
      />
    </View>
  );
}

/** Tracks stopped part-way, most recently played first, as a compact 2-column grid. Tap resumes. */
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
      <SectionTitle title="続きから聴く" />
      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: theme.space(1), paddingHorizontal: theme.space(2) }}>
        {items.map((item) => (
          <Pressable
            key={item.trackId}
            accessibilityRole="button"
            accessibilityLabel={`${item.title}、${item.cast.name}、${formatClock((item.positionMs ?? 0) / 1000)}から再生`}
            onPress={() => play(item)}
            style={({ pressed }) => ({ width: "48.6%", flexGrow: 1, height: 56, flexDirection: "row", alignItems: "center", backgroundColor: theme.elevated, borderRadius: 6, overflow: "hidden", opacity: pressed ? 0.7 : 1 })}
          >
            <Artwork uri={item.artworkUrl} size={56} label="" seed={item.title} style={{ borderRadius: 0 }} />
            <View style={{ flex: 1, paddingHorizontal: 8 }}>
              <Text style={{ color: theme.text, fontSize: 13, fontWeight: "700" }} numberOfLines={2}>{item.title}</Text>
            </View>
            <View style={{ position: "absolute", left: 56, right: 0, bottom: 0 }}>
              <ProgressBar value={(item.positionMs ?? 0) / item.durationMs} height={2} />
            </View>
          </Pressable>
        ))}
      </View>
    </View>
  );
}
