import type { CastSummary, CatalogItem } from "@mimii/domain";
import Constants from "expo-constants";
import { router } from "expo-router";
import { FlatList, Pressable, RefreshControl, ScrollView, Text, View } from "react-native";
import { api } from "../../src/api";
import { useAsync } from "../../src/hooks";
import { theme } from "../../src/theme";
import { Artwork, H1, H2, ProductTile, s, StateView, Sub } from "../../src/ui";

/**
 * H01 ホーム: 新着 / 10分 / 睡眠（公開中の作品がある時だけ） / キャスト.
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
            <Artwork uri={item.imageUrl} size={96} label="" />
            <Text style={[s.sub, { color: theme.text }]} numberOfLines={1}>{item.name}</Text>
          </Pressable>
        )}
      />
    </View>
  );
}
