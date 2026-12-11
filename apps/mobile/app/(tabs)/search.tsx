import type { CatalogItem, ProductKind } from "@mimii/domain";
import { router } from "expo-router";
import { type ReactNode, useEffect, useState } from "react";
import { FlatList, ScrollView, TextInput, View } from "react-native";
import { api } from "../../src/api";
import { useAsync, usePaged } from "../../src/hooks";
import { theme } from "../../src/theme";
import { Chip, ProductRow, s, StateView, Sub } from "../../src/ui";

/**
 * H02 探す: 検索、ジャンル、ASMR音、出演者、尺. Cursor paging, explicit 0-result state.
 * The sound-tag list is fixed for Phase1 (matches the CMS tag vocabulary); make it server-driven
 * when editors start adding tags.
 */
const KINDS: { value: ProductKind; label: string }[] = [
  { value: "short", label: "10分" },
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

  return (
    <FlatList
      style={s.screen}
      contentContainerStyle={s.pad}
      data={list.items}
      keyExtractor={(i) => i.id}
      keyboardShouldPersistTaps="handled"
      onEndReachedThreshold={0.5}
      onEndReached={list.loadMore}
      ListHeaderComponent={
        <View style={{ gap: theme.space(1.5) }}>
          <TextInput
            value={text}
            onChangeText={setText}
            placeholder="作品名・キャスト名・タグ"
            placeholderTextColor={theme.sub}
            accessibilityLabel="検索"
            returnKeyType="search"
            onSubmitEditing={() => setQ(text.trim())}
            style={s.input}
            maxLength={100}
          />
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
        </View>
      }
      renderItem={({ item }) => <ProductRow item={item} onPress={() => router.push(`/product/${item.id}`)} />}
      ListEmptyComponent={
        <StateView
          loading={list.loading}
          error={list.error}
          onRetry={list.refresh}
          empty={filtered ? "条件に合う作品が見つかりませんでした。条件を減らしてお試しください。" : "公開中の作品はまだありません。"}
        />
      }
      ListFooterComponent={list.items.length && (list.loading || list.error) ? <StateView loading={list.loading} error={list.error} onRetry={list.loadMore} /> : undefined}
    />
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
