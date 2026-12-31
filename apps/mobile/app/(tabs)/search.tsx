import { Ionicons } from "@expo/vector-icons";
import { type CatalogItem, KIND_LABEL, type ProductKind } from "@mimii/domain";
import { Image } from "expo-image";
import { LinearGradient } from "expo-linear-gradient";
import { router, useLocalSearchParams } from "expo-router";
import { type ReactNode, useEffect, useState } from "react";
import { FlatList, Pressable, ScrollView, Text, TextInput, View } from "react-native";
import { api } from "../../src/api";
import { pageColor } from "../../src/art-color";
import { IconButton, TabHeader } from "../../src/components";
import { useAsync, usePaged } from "../../src/hooks";
import { FONT_JP, FONT_JP_BOLD, TAB_SCREEN_BOTTOM, theme } from "../../src/theme";
import { Chip, ProductRow, s, StateView, Sub } from "../../src/ui";

/**
 * H02 Search (ADR-0048 §5): the big title, a search field (fill, radius 10), then 「種類」 as two columns
 * of tiles (an image of a work of that kind, its name over a dark fade), 「音から探す」 and every work.
 * While searching or filtering: the filter rows (種類・ASMR音・出演者・尺) and the results. Cursor paging,
 * explicit 0-result state. Home's 「見出し ›」 opens this tab with `kind` (or `cast`) set.
 * The sound-tag list is fixed for Phase1 (matches the CMS tag vocabulary); make it server-driven
 * when editors start adding tags.
 */
// 種類 is the product line (シングル＝10分以内の買い切り、セット＝シングルのまとめ、ロング); 尺 is the length.
const KINDS: readonly ProductKind[] = ["short", "story", "sleep", "photobook", "premium"];
const AUDIO_KINDS: readonly ProductKind[] = ["short", "story", "sleep"];
const SOUND_TAGS = ["耳かき", "ささやき", "ブラッシング", "寝息", "環境音", "会話"];
const DURATIONS = [
  { value: "lte15", label: "15分以内" },
  { value: "16to60", label: "16〜60分" },
  { value: "gt60", label: "60分超" },
] as const;
type Duration = (typeof DURATIONS)[number]["value"];
const PAD = theme.space(2.5);

export default function Search() {
  const params = useLocalSearchParams<{ kind?: string; cast?: string }>();
  const [text, setText] = useState("");
  const [q, setQ] = useState("");
  const [kind, setKind] = useState<ProductKind | null>(null);
  const [tag, setTag] = useState<string | null>(null);
  const [cast, setCast] = useState<string | null>(null);
  const [duration, setDuration] = useState<Duration | null>(null);
  const casts = useAsync(() => api.casts(), []);
  // One image per kind for the tiles (the newest work of that kind); kinds with no works are left out.
  const covers = useAsync(async () => {
    const r = await Promise.all(KINDS.map((k) => api.catalog({ kind: k, limit: 1 }).then((x) => x.items[0] ?? null, () => null)));
    return KINDS.map((k, i) => ({ kind: k, item: r[i] ?? null })).filter((x) => x.item || AUDIO_KINDS.includes(x.kind));
  }, []);

  // Opened from a Home heading (「眠る前に ›」): start with that filter.
  useEffect(() => {
    if (params.kind && (KINDS as readonly string[]).includes(params.kind)) setKind(params.kind as ProductKind);
    if (params.cast) setCast(params.cast);
  }, [params.kind, params.cast]);

  useEffect(() => {
    const t = setTimeout(() => setQ(text.trim()), 350);
    return () => clearTimeout(t);
  }, [text]);

  const list = usePaged<CatalogItem>(
    (cursor) => api.catalog({ cursor: cursor ?? undefined, q: q || undefined, kind: kind ?? undefined, tags: tag ?? undefined, cast: cast ?? undefined, duration: duration ?? undefined }),
    [q, kind, tag, cast, duration],
  );
  const toggle = <T,>(cur: T | null, v: T, set: (x: T | null) => void) => set(cur === v ? null : v);
  const filtered = Boolean(q || kind || tag || cast || duration);
  const clearAll = () => { setText(""); setQ(""); setKind(null); setTag(null); setCast(null); setDuration(null); router.setParams({ kind: undefined, cast: undefined }); };

  return (
    <FlatList
      style={s.screen}
      contentContainerStyle={{ paddingHorizontal: PAD, paddingBottom: TAB_SCREEN_BOTTOM }}
      data={list.items}
      keyExtractor={(i) => i.id}
      keyboardShouldPersistTaps="handled"
      keyboardDismissMode="on-drag"
      onEndReachedThreshold={0.5}
      onEndReached={list.loadMore}
      ListHeaderComponent={
        <TabHeader title="Search">
          <View style={{ flexDirection: "row", alignItems: "center", backgroundColor: theme.fill, borderRadius: 10, paddingLeft: 12, paddingRight: 2, minHeight: 44, gap: 8 }}>
            <Ionicons name="search" size={18} color={theme.sub} accessibilityElementsHidden importantForAccessibility="no" />
            <TextInput
              value={text}
              onChangeText={setText}
              placeholder="作品名・キャスト名"
              placeholderTextColor={theme.sub}
              accessibilityLabel="検索"
              returnKeyType="search"
              onSubmitEditing={() => setQ(text.trim())}
              style={{ flex: 1, color: theme.text, fontFamily: FONT_JP, fontSize: 15, minHeight: 44 }}
              maxLength={100}
            />
            {text ? <IconButton icon="close-circle" label="検索語を消す" onPress={() => { setText(""); setQ(""); }} color={theme.sub} iconSize={18} size={40} /> : null}
          </View>
          {filtered ? (
            <View style={{ gap: theme.space(1.5), marginTop: theme.space(0.5) }}>
              <ChipRow label="種類">
                {KINDS.map((k) => <Chip key={k} label={KIND_LABEL[k]} selected={kind === k} onPress={() => toggle(kind, k, setKind)} />)}
              </ChipRow>
              <ChipRow label="ASMR音">
                {SOUND_TAGS.map((t) => <Chip key={t} label={t} selected={tag === t} onPress={() => toggle(tag, t, setTag)} />)}
              </ChipRow>
              {casts.data?.items.length ? (
                <ChipRow label="出演者">
                  {casts.data.items.map((c) => <Chip key={c.slug} label={c.name} selected={cast === c.slug} onPress={() => toggle(cast, c.slug, setCast)} />)}
                </ChipRow>
              ) : null}
              <ChipRow label="尺">
                {DURATIONS.map((d) => <Chip key={d.value} label={d.label} selected={duration === d.value} onPress={() => toggle(duration, d.value, setDuration)} />)}
              </ChipRow>
              <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", marginTop: theme.space(1) }}>
                <Text style={s.h2} accessibilityRole="header">検索結果</Text>
                <Pressable accessibilityRole="button" onPress={clearAll} hitSlop={8} style={{ minHeight: 44, justifyContent: "center" }}>
                  <Text style={{ fontFamily: FONT_JP, fontSize: 13, color: theme.sub, textDecorationLine: "underline" }}>条件をクリア</Text>
                </Pressable>
              </View>
            </View>
          ) : (
            <View style={{ marginTop: theme.space(1.5) }}>
              <Text style={[s.h2, { marginBottom: 12 }]} accessibilityRole="header">種類</Text>
              <View style={{ flexDirection: "row", flexWrap: "wrap", justifyContent: "space-between", rowGap: 10 }}>
                {(covers.data ?? AUDIO_KINDS.map((k) => ({ kind: k, item: null }))).map((c) => (
                  <KindTile key={c.kind} kind={c.kind} item={c.item} onPress={() => setKind(c.kind)} />
                ))}
              </View>
              <Text style={[s.h2, { marginTop: 28, marginBottom: 12 }]} accessibilityRole="header">音から探す</Text>
              <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
                {SOUND_TAGS.map((t) => <Chip key={t} label={t} selected={false} onPress={() => setTag(t)} a11yLabel={`${t}で絞り込む`} />)}
              </View>
              <Text style={[s.h2, { marginTop: 28, marginBottom: 4 }]} accessibilityRole="header">すべての作品</Text>
            </View>
          )}
        </TabHeader>
      }
      renderItem={({ item }) => <ProductRow item={item} onPress={() => router.push(`/product/${item.id}`)} />}
      ListEmptyComponent={
        <StateView
          loading={list.loading}
          error={list.error}
          onRetry={list.refresh}
          empty={filtered ? "条件に合う作品はありません。条件を減らしてください。" : "公開中の作品はまだありません。"}
        />
      }
      ListFooterComponent={list.items.length && (list.loading || list.error) ? <StateView loading={list.loading} error={list.error} onRetry={list.loadMore} /> : undefined}
    />
  );
}

/**
 * Kind tile (ADR-0048 Search): 96 high, radius 8, the image of the newest work of that kind (or the work's
 * colour), and its name in white (14 / 700) over a dark fade at the bottom.
 */
function KindTile({ kind, item, onPress }: { kind: ProductKind; item: CatalogItem | null; onPress: () => void }) {
  const bg = pageColor({ title: item?.title ?? KIND_LABEL[kind], ...(item ? { artColor: (item as { artColor?: string | null }).artColor ?? null } : {}) });
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`${KIND_LABEL[kind]}で絞り込む`}
      onPress={onPress}
      style={({ pressed }) => ({ width: "48.7%", height: 96, borderRadius: 8, overflow: "hidden", backgroundColor: bg, opacity: pressed ? 0.85 : 1 })}
    >
      {item?.artworkUrl ? <Image source={{ uri: item.artworkUrl }} style={{ position: "absolute", left: 0, right: 0, top: 0, bottom: 0 }} contentFit="cover" accessible={false} /> : null}
      <LinearGradient colors={["rgba(0,0,0,0)", "rgba(0,0,0,0.55)"]} style={{ position: "absolute", left: 0, right: 0, bottom: 0, paddingTop: 26, paddingHorizontal: 12, paddingBottom: 10 }}>
        <Text style={{ color: "#FFFFFF", fontFamily: FONT_JP_BOLD, fontSize: 14, lineHeight: 20 }} numberOfLines={1}>{KIND_LABEL[kind]}</Text>
      </LinearGradient>
    </Pressable>
  );
}

/** One row of filter chips, running to the screen edges. */
function ChipRow({ label, children }: { label: string; children: ReactNode }) {
  return (
    <View style={{ gap: 6 }} accessibilityRole="radiogroup" accessibilityLabel={label}>
      <Sub>{label}</Sub>
      <View style={{ marginHorizontal: -PAD }}>
        <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: theme.space(1), paddingHorizontal: PAD }}>
          {children}
        </ScrollView>
      </View>
    </View>
  );
}
