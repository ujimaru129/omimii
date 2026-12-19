import { Ionicons } from "@expo/vector-icons";
import { type CatalogItem, type ProductKind } from "@mimii/domain";
import { router } from "expo-router";
import { type ReactNode, useEffect, useState } from "react";
import { FlatList, Pressable, ScrollView, Text, TextInput, View } from "react-native";
import { api } from "../../src/api";
import { IconButton, TabHeader } from "../../src/components";
import { useAsync, usePaged } from "../../src/hooks";
import { FONT_JP, TAB_SCREEN_BOTTOM, theme } from "../../src/theme";
import { Chip, ProductRow, s, StateView, Sub } from "../../src/ui";

/**
 * H02 探す: 検索、ジャンル、ASMR音、出演者、尺. Cursor paging, explicit 0-result state.
 * The sound-tag list is fixed for Phase1 (matches the CMS tag vocabulary); make it server-driven
 * when editors start adding tags.
 */
// Length is filtered only by 尺 (A07): a 単品 runs about 10 minutes, so 「15分以内」 finds them, and
// ジャンル no longer repeats it as 「10分」.
const KINDS: { value: ProductKind; label: string }[] = [
  { value: "story", label: "セット" },
  { value: "sleep", label: "睡眠" },
];
const SOUND_TAGS = ["耳かき", "ささやき", "ブラッシング", "寝息", "環境音", "会話"];
const DURATIONS = [
  { value: "lte15", label: "15分以内" },
  { value: "16to60", label: "16〜60分" },
  { value: "gt60", label: "60分超" },
] as const;
type Duration = (typeof DURATIONS)[number]["value"];

export default function Search() {
  const [text, setText] = useState("");
  const [q, setQ] = useState("");
  const [kind, setKind] = useState<ProductKind | null>(null);
  const [tag, setTag] = useState<string | null>(null);
  const [cast, setCast] = useState<string | null>(null);
  const [duration, setDuration] = useState<Duration | null>(null);
  const casts = useAsync(() => api.casts(), []);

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

  const browse = [
    // 単品（約10分）opens the 尺 「15分以内」 filter, so the chip that is on matches the tile.
    { key: "d:lte15", label: "単品（約10分）", on: () => setDuration("lte15") },
    ...KINDS.map((k) => ({ key: `k:${k.value}`, label: k.label, on: () => setKind(k.value) })),
    ...SOUND_TAGS.map((t) => ({ key: `t:${t}`, label: t, on: () => setTag(t) })),
  ];

  return (
    <FlatList
      style={s.screen}
      contentContainerStyle={{ paddingHorizontal: theme.space(2), gap: theme.space(0.5), paddingBottom: TAB_SCREEN_BOTTOM }}
      data={list.items}
      keyExtractor={(i) => i.id}
      keyboardShouldPersistTaps="handled"
      keyboardDismissMode="on-drag"
      onEndReachedThreshold={0.5}
      onEndReached={list.loadMore}
      ListHeaderComponent={
        <TabHeader title="探す">
          <View style={{ flexDirection: "row", alignItems: "center", backgroundColor: theme.card, borderWidth: 1, borderColor: theme.border, borderRadius: theme.radius, paddingHorizontal: 12, minHeight: theme.minTap, gap: 8 }}>
            <Ionicons name="search" size={20} color={theme.sub} accessibilityElementsHidden importantForAccessibility="no" />
            <TextInput
              value={text}
              onChangeText={setText}
              placeholder="作品名・キャスト名・タグ"
              placeholderTextColor={theme.muted}
              accessibilityLabel="検索"
              returnKeyType="search"
              onSubmitEditing={() => setQ(text.trim())}
              style={{ flex: 1, color: theme.text, fontFamily: FONT_JP, fontSize: 16, minHeight: theme.minTap }}
              maxLength={100}
            />
            {text ? <IconButton icon="close-circle" label="検索語を消す" onPress={() => { setText(""); setQ(""); }} color={theme.muted} iconSize={20} size={36} /> : null}
          </View>
          {filtered ? (
            <View style={{ gap: theme.space(1.5) }}>
              <ChipRow label="ジャンル">
                {KINDS.map((k) => <Chip key={k.value} label={k.label} selected={kind === k.value} onPress={() => toggle(kind, k.value, setKind)} />)}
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
              <Text style={[s.h2, { marginTop: theme.space(1) }]} accessibilityRole="header">検索結果</Text>
            </View>
          ) : (
            <View style={{ gap: theme.space(1.5), marginTop: theme.space(1) }}>
              <Text style={s.h2} accessibilityRole="header">ジャンル・音から探す</Text>
              <View style={{ flexDirection: "row", flexWrap: "wrap", justifyContent: "space-between", rowGap: theme.space(1.5) }}>
                {browse.map((b) => <BrowseTile key={b.key} label={b.label} onPress={b.on} />)}
              </View>
              <Text style={[s.h2, { marginTop: theme.space(1) }]} accessibilityRole="header">すべての作品</Text>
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
          empty={filtered ? "条件に合う作品はありません。条件を減らしてみてください。" : "公開中の作品はまだありません。"}
        />
      }
      ListFooterComponent={list.items.length && (list.loading || list.error) ? <StateView loading={list.loading} error={list.error} onRetry={list.loadMore} /> : undefined}
    />
  );
}

/** Browse tile (2 columns): paper card, a hairline border and the label — no color coding (B 誌面). */
function BrowseTile({ label, onPress }: { label: string; onPress: () => void }) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`${label}で絞り込む`}
      onPress={onPress}
      style={({ pressed }) => ({ width: "48.4%", minHeight: 64, borderRadius: theme.radius, borderWidth: 1, borderColor: theme.border, backgroundColor: theme.card, paddingHorizontal: 14, flexDirection: "row", alignItems: "center", gap: 8, opacity: pressed ? 0.75 : 1 })}
    >
      <Text style={{ flex: 1, color: theme.text, fontFamily: FONT_JP, fontSize: 15 }} numberOfLines={2}>{label}</Text>
      <Ionicons name="chevron-forward" size={16} color={theme.muted} accessibilityElementsHidden importantForAccessibility="no" />
    </Pressable>
  );
}

function ChipRow({ label, children }: { label: string; children: ReactNode }) {
  return (
    <View style={{ gap: 6 }} accessibilityRole="radiogroup" accessibilityLabel={label}>
      <Sub>{label}</Sub>
      <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: theme.space(1) }}>
        {children}
      </ScrollView>
    </View>
  );
}
