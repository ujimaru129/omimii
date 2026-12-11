import { type CastSummary, type CatalogItem, formatClock, type LibraryItem } from "@mimii/domain";
import Constants from "expo-constants";
import { router, useFocusEffect } from "expo-router";
import { useCallback } from "react";
import { FlatList, Pressable, RefreshControl, ScrollView, Text, View } from "react-native";
import { api } from "../../src/api";
import { useAuth } from "../../src/auth";
import { ProgressBar } from "../../src/components";
import { useAsync } from "../../src/hooks";
import { usePlayer } from "../../src/player";
import { theme } from "../../src/theme";
import { Artwork, H1, H2, ProductTile, s, StateView, Sub } from "../../src/ui";

/**
 * H01 ホーム: 続きから聴く（ログイン時・途中まで聴いた作品） / 新着 / 10分 / 睡眠（公開中の作品がある時だけ） / キャスト.
 * 特集 needs editorial curation from the CMS and is added with sprint 2.
 */
export default function Home() {
  const data = useAsync(async () => {
    const [latest, short, sleep, casts] = await Promise.all([
      api.catalog({ limit: 10 }),
      api.catalog({ kind: "short", limit: 10 }),
      api.catalog({ kind: "sleep", limit: 10 }),
      api.casts(),
    ]);
    return { latest: latest.items, short: short.items, sleep: sleep.items, casts: casts.items };
  }, []);
  const brand = String(Constants.expoConfig?.extra?.brandName ?? "");
  const tagline = String(Constants.expoConfig?.extra?.tagline ?? "");
  const d = data.data;
  const nothing = d && !d.latest.length && !d.casts.length;

  return (
    <ScrollView
      style={s.screen}
      contentContainerStyle={[s.pad, { gap: theme.space(3) }]}
      refreshControl={<RefreshControl refreshing={data.loading && Boolean(d)} onRefresh={data.reload} tintColor={theme.accent} />}
    >
      <View style={{ gap: 4 }}>
        <H1>{brand}</H1>
        {tagline ? <Sub>{tagline}</Sub> : null}
      </View>
      {!d ? <StateView loading={data.loading} error={data.error} onRetry={data.reload} /> : null}
      {nothing ? <StateView empty="公開中の作品はまだありません。" /> : null}
      {d ? (
        <>
          <ContinueShelf />
          <Shelf title="新着" items={d.latest} />
          <Shelf title="10分で聴ける" items={d.short} />
          {d.sleep.length ? <Shelf title="睡眠" items={d.sleep} /> : null}
          {d.casts.length ? <Casts casts={d.casts} /> : null}
        </>
      ) : null}
    </ScrollView>
  );
}

function Shelf({ title, items }: { title: string; items: CatalogItem[] }) {
  if (!items.length) return null;
  return (
    <View style={{ gap: theme.space(1) }}>
      <H2>{title}</H2>
      <FlatList
        horizontal
        data={items}
        keyExtractor={(i) => i.id}
        showsHorizontalScrollIndicator={false}
        contentContainerStyle={{ gap: theme.space(2) }}
        renderItem={({ item }) => <ProductTile item={item} onPress={() => router.push(`/product/${item.id}`)} />}
      />
    </View>
  );
}

function Casts({ casts }: { casts: CastSummary[] }) {
  return (
    <View style={{ gap: theme.space(1) }}>
      <H2>キャスト</H2>
      <FlatList
        horizontal
        data={casts}
        keyExtractor={(c) => c.slug}
        showsHorizontalScrollIndicator={false}
        contentContainerStyle={{ gap: theme.space(2) }}
        renderItem={({ item }) => (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={`${item.name}、作品${item.productCount}件`}
            onPress={() => router.push(`/cast/${item.slug}`)}
            style={{ width: 96, alignItems: "center", gap: 6 }}
          >
            <Artwork uri={item.imageUrl} size={96} label="" seed={item.name} />
            <Text style={[s.sub, { color: theme.text }]} numberOfLines={1}>{item.name}</Text>
          </Pressable>
        )}
      />
    </View>
  );
}

/** Tracks stopped part-way, most recently played first. Tapping resumes in the mini player. */
function ContinueShelf() {
  const { signedIn } = useAuth();
  const player = usePlayer();
  const data = useAsync(async () => {
    if (!signedIn) return [];
    const r = await api.library({ sort: "played", limit: 20 });
    return r.items.filter((i) => i.grant === "active" && i.positionMs && i.positionMs < i.durationMs - 5000).slice(0, 10);
  }, [signedIn]);
  useFocusEffect(useCallback(() => data.reload(), [data.reload]));
  const items = data.data ?? [];
  if (!items.length) return null;

  const play = (i: LibraryItem) =>
    player.playQueue([{ trackId: i.trackId, title: i.title, castName: i.cast.name, artworkUrl: i.artworkUrl, durationMs: i.durationMs }], 0, i.positionMs ?? undefined);

  return (
    <View style={{ gap: theme.space(1) }}>
      <H2>続きから聴く</H2>
      <FlatList
        horizontal
        data={items}
        keyExtractor={(i) => i.trackId}
        showsHorizontalScrollIndicator={false}
        contentContainerStyle={{ gap: theme.space(1.5) }}
        renderItem={({ item }) => (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={`${item.title}、${item.cast.name}、${formatClock((item.positionMs ?? 0) / 1000)}から再生`}
            onPress={() => play(item)}
            style={({ pressed }) => ({ width: 300, flexDirection: "row", gap: theme.space(1.5), alignItems: "center", backgroundColor: theme.card, borderRadius: theme.radius, padding: theme.space(1.5), opacity: pressed ? 0.7 : 1 })}
          >
            <Artwork uri={item.artworkUrl} size={56} label="" seed={item.title} />
            <View style={{ flex: 1, gap: 4 }}>
              <Text style={s.body} numberOfLines={1}>{item.title}</Text>
              <Sub numberOfLines={1}>{`${item.cast.name}・${formatClock((item.positionMs ?? 0) / 1000)}から`}</Sub>
              <ProgressBar value={(item.positionMs ?? 0) / item.durationMs} height={3} />
            </View>
            <Text style={{ color: theme.accent, fontSize: 18 }} importantForAccessibility="no">▶</Text>
          </Pressable>
        )}
      />
    </View>
  );
}
