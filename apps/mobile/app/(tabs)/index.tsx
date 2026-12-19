import { type CastSummary, type CatalogItem, formatClock, formatDuration, itemLengthLabel, type LibraryItem, type ProductKind } from "@mimii/domain";
import Constants from "expo-constants";
import { router, useFocusEffect } from "expo-router";
import { useCallback, useState } from "react";
import { FlatList, Image, Pressable, RefreshControl, ScrollView, Text, useWindowDimensions, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
// The wordmark is an image asset (like the app icon); the name read out comes from configuration.
import WORDMARK from "../../assets/brand/wordmark.png";
import { api } from "../../src/api";
import { useAuth } from "../../src/auth";
import { useAsync } from "../../src/hooks";
import { Glass, Glow } from "../../src/glass";
import { usePlayer } from "../../src/player";
import { FONT_JP_BOLD, TAB_SCREEN_BOTTOM, theme } from "../../src/theme";
import { Artwork, Chip, Eyebrow, GlassIconButton, ja, PhotoCard, ProductRow, productA11y, ProductTile, s, SectionHead, StateView } from "../../src/ui";

/**
 * H01 ホーム (A+ 夜×すりガラス, ADR-0042): ワードマーク＋検索 / キャッチコピー（1行） / 種類チップ /
 * 今夜のおすすめ（すりガラスのカード） / 続きから聴く（ログイン時） / 新着（140 の正方形の横並び） /
 * 10分以内で聴ける / セット・眠る前に（48 の正方形の一覧） / 写真集 / キャスト. 「今夜のおすすめ」is the
 * newest work until the CMS curates one. 写真集 (写真集＋ボイス・写真集のみ) appears only when the server
 * lists them (FEATURE_PHOTOBOOK_VIEWER). Sections only render when they have works. On the ground: a
 * soft accent glow top left and a blue-green one lower right, under the text.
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
  // 今夜のおすすめ and 新着 (latest[0..6]) are already on screen: the shelves below start with other works (A04).
  const above = new Set((d?.latest ?? []).slice(0, 7).map((i) => i.id));

  return (
    <ScrollView
      style={s.screen}
      contentContainerStyle={{ paddingTop: insets.top + theme.space(1), paddingBottom: TAB_SCREEN_BOTTOM, gap: theme.space(4) }}
      refreshControl={<RefreshControl refreshing={data.loading && Boolean(d)} onRefresh={data.reload} tintColor={theme.accent} />}
    >
      <Glow color={theme.accent} x={-110} y={-80 + insets.top} width={Math.max(520, width * 1.3)} height={560} opacity={0.42} />
      <Glow color={theme.teal} x={width - 240} y={420 + insets.top} width={360} opacity={0.32} />
      <View style={{ paddingHorizontal: PAD, gap: theme.space(1.5) }}>
        <View style={{ flexDirection: "row", alignItems: "center", gap: theme.space(1.5), minHeight: 48 }}>
          {/* Wordmark artwork (312×84 @3x), drawn in the text colour on night; the name itself comes from config for screen readers. */}
          <Image
            source={WORDMARK}
            style={{ width: 82, height: 22, tintColor: theme.text }}
            tintColor={theme.text}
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
        {tagline ? <Text style={[s.sub, { color: theme.soft }]} numberOfLines={1}>{tagline}</Text> : null}
        <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 6, paddingVertical: 6, paddingHorizontal: PAD }} style={{ marginHorizontal: -PAD }} accessibilityLabel="種類">
          {FILTERS.map((f) => <Chip key={f.label} label={f.label} selected={filter === f.value} onPress={() => setFilter(f.value)} />)}
        </ScrollView>
      </View>
      {!d ? <StateView loading={data.loading} error={data.error} onRetry={data.reload} /> : null}
      {nothing ? <StateView empty="公開中の作品はまだありません。" /> : null}
      {filtered ? (
        filtered.length ? <Grid items={filtered} inner={inner} /> : <StateView empty="この種類の作品はまだありません。" />
      ) : d ? (
        <>
          {d.latest[0] ? <Feature item={d.latest[0]} /> : null}
          <ContinueRow />
          {d.latest.length > 1 ? <Shelf title="新着" items={d.latest.slice(1, 7)} /> : null}
          <Shelf title="10分以内で聴ける" items={shownLast(d.short, above)} />
          <List title="まとめて聴けるセット" items={shownLast(d.story, above)} />
          <List title="眠る前に" items={shownLast(d.sleep, above)} />
          <Shelf title="写真集" items={shownLast(d.photobooks, above)} />
          {d.casts.length ? <Casts casts={d.casts} /> : null}
        </>
      ) : null}
    </ScrollView>
  );
}

/**
 * 今夜のおすすめ (ADR-0042 見本): a glass card with a 120 square, the accent label, the title (17 / 700),
 * 「キャスト ・ 種類 ・ 長さ」 and a small accent pill to the work.
 */
function Feature({ item }: { item: CatalogItem }) {
  return (
    <View style={{ paddingHorizontal: PAD }}>
      <Pressable accessibilityRole="button" accessibilityLabel={`今夜のおすすめ、${productA11y(item)}。作品を見る`} onPress={() => open(item)} style={({ pressed }) => ({ opacity: pressed ? 0.85 : 1 })}>
        <Glass radius={22} style={{ padding: 12, flexDirection: "row", gap: 14, alignItems: "center" }}>
          <Artwork uri={item.artworkUrl} size={120} label="" seed={item.title} kind={item.kind === "photobook" ? "photobook" : "voice"} style={{ borderRadius: 14 }} />
          <View style={{ flex: 1, gap: 6 }} accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
            <Eyebrow>今夜のおすすめ</Eyebrow>
            <Text style={{ fontFamily: FONT_JP_BOLD, fontSize: 17, lineHeight: 22, color: theme.text }} numberOfLines={3}>{ja(item.title)}</Text>
            <Text style={s.sub} numberOfLines={1}>{`${ja(item.cast.name)} ・ ${itemLengthLabel(item)}`}</Text>
            <View style={{ alignSelf: "flex-start", marginTop: 2, height: 34, paddingHorizontal: 14, borderRadius: 17, backgroundColor: theme.accent, flexDirection: "row", alignItems: "center", gap: 6 }}>
              <Text style={{ fontFamily: FONT_JP_BOLD, fontSize: 12, color: theme.onAccent }}>作品を見る</Text>
            </View>
          </View>
        </Glass>
      </Pressable>
    </View>
  );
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
function Shelf({ title, items }: { title: string; items: CatalogItem[] }) {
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
        renderItem={({ item }) => <ProductTile item={item} onPress={() => open(item)} />}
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
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={`${item.name}、作品${item.productCount}件`}
            onPress={() => router.push(`/cast/${item.slug}`)}
            style={({ pressed }) => ({ width: 80, alignItems: "center", gap: 8, opacity: pressed ? 0.7 : 1 })}
          >
            <Artwork uri={item.imageUrl} size={72} label="" seed={item.name} round />
            <Text style={[s.tileTitle, { fontSize: 12, lineHeight: 17, textAlign: "center" }]} numberOfLines={2}>{ja(item.name)}</Text>
          </Pressable>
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
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`${item.title}、${item.cast.name}、残り${left}、${formatClock(pos / 1000)}から再生`}
      onPress={onPress}
      style={({ pressed }) => ({ width, gap: 6, opacity: pressed ? 0.8 : 1, transform: [{ scale: pressed ? 0.985 : 1 }] })}
    >
      <Artwork uri={item.artworkUrl} size={width} label="" seed={item.title} />
      <View style={{ height: 3, borderRadius: 2, backgroundColor: "rgba(255,255,255,0.14)", overflow: "hidden" }} accessibilityElementsHidden importantForAccessibility="no">
        <View style={{ width: `${Math.round(Math.min(1, pos / item.durationMs) * 100)}%`, height: 3, backgroundColor: theme.accent }} />
      </View>
      <View style={{ gap: 2 }} accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
        <Text style={s.tileTitle} numberOfLines={2}>{ja(item.title)}</Text>
        <Text style={s.meta} numberOfLines={1}>{`残り${left} ・ ${ja(item.cast.name)}`}</Text>
      </View>
    </Pressable>
  );
}
