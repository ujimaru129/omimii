import { Ionicons } from "@expo/vector-icons";
import { type CatalogItem, JACKET_TONES, KIND_LABEL_EN, type ProductKind } from "@mimii/domain";
import { router } from "expo-router";
import { type ReactNode, useEffect, useState } from "react";
import { LinearGradient } from "expo-linear-gradient";
import { FlatList, Pressable, ScrollView, Text, TextInput, View } from "react-native";
import { api } from "../../src/api";
import { IconButton, TabHeader, withAlpha } from "../../src/components";
import { useAsync, usePaged } from "../../src/hooks";
import { FONT_JP, TAB_SCREEN_BOTTOM, theme } from "../../src/theme";
import { Chip, EnLabel, ProductRow, s, StateView, Sub } from "../../src/ui";

/**
 * H02 探す: 検索、種類、ASMR音、出演者、尺. Cursor paging, explicit 0-result state.
 * The sound-tag list is fixed for Phase1 (matches the CMS tag vocabulary); make it server-driven
 * when editors start adding tags.
 */
// 種類 is the product line (シングル＝10分以内の買い切り、セット＝シングルのまとめ、ロング); 尺 is the length.
// The two are separate rows so a 「10分」 genre no longer duplicates the length filter (A07).
const KINDS: { value: "short" | "story" | "sleep"; label: string; note: string }[] = [
  { value: "short", label: "シングル", note: "10分以内" },
  { value: "story", label: "セット", note: "まとめて聴く" },
  { value: "sleep", label: "ロング", note: "60〜120分" },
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
              <ChipRow label="種類">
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
              <Text style={s.h2} accessibilityRole="header">種類・音から探す</Text>
              {/* A08: the 3 kinds as one row of toned tiles, then the 6 sounds in 2 columns (no odd tile left over). */}
              <View style={{ flexDirection: "row", gap: theme.space(1) }}>
                {KINDS.map((k, i) => <KindTile key={k.value} kind={k} tone={i} onPress={() => setKind(k.value)} />)}
              </View>
              <View style={{ flexDirection: "row", flexWrap: "wrap", justifyContent: "space-between", rowGap: theme.space(1.5) }}>
                {SOUND_TAGS.map((t) => <BrowseTile key={t} label={t} onPress={() => setTag(t)} />)}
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

/** Kind tile (A08): paper tone, the English line label, the Japanese name and what it is. */
function KindTile({ kind, tone, onPress }: { kind: (typeof KINDS)[number]; tone: number; onPress: () => void }) {
  const t = JACKET_TONES[[0, 1, 3][tone] ?? 0] ?? JACKET_TONES[0];
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`${kind.label}（${kind.note}）で絞り込む`}
      onPress={onPress}
      style={({ pressed }) => ({ flex: 1, minHeight: 96, borderRadius: theme.radiusPhoto, backgroundColor: t?.bg, padding: 12, justifyContent: "space-between", opacity: pressed ? 0.75 : 1 })}
    >
      <EnLabel color={t?.sub} size={10} spacing={2.2}>{KIND_LABEL_EN[kind.value]}</EnLabel>
      <View style={{ gap: 2 }}>
        <Text style={{ color: t?.fg, fontFamily: FONT_JP, fontSize: 16, lineHeight: 22 }} numberOfLines={1}>{kind.label}</Text>
        <Text style={{ color: t?.sub, fontFamily: FONT_JP, fontSize: 12, lineHeight: 16 }} numberOfLines={1}>{kind.note}</Text>
      </View>
    </Pressable>
  );
}

/**
 * One row of filter chips. The row runs to the screen edges and fades out on the right, so a chip
 * cut at the edge reads as "more this way" (A09).
 */
const ROW_BLEED = theme.space(2);
function ChipRow({ label, children }: { label: string; children: ReactNode }) {
  return (
    <View style={{ gap: 6 }} accessibilityRole="radiogroup" accessibilityLabel={label}>
      <Sub>{label}</Sub>
      <View style={{ marginHorizontal: -ROW_BLEED }}>
        <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: theme.space(1), paddingHorizontal: ROW_BLEED }}>
          {children}
        </ScrollView>
        <LinearGradient
          colors={[withAlpha(theme.bg, 0), theme.bg]}
          start={{ x: 0, y: 0 }}
          end={{ x: 1, y: 0 }}
          pointerEvents="none"
          style={{ position: "absolute", top: 0, bottom: 0, right: 0, width: theme.space(4) }}
        />
      </View>
    </View>
  );
}
