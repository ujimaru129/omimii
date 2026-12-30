import { Ionicons } from "@expo/vector-icons";
import { BONUS_KIND_LABEL, bonusSummary, formatDuration, isPhotobookKind, jacketTone, KIND_LABEL, type ProductDetail } from "@mimii/domain";
import { useAudioPlayer, useAudioPlayerStatus } from "expo-audio";
import { router, Stack, useFocusEffect, useLocalSearchParams } from "expo-router";
import { useCallback, useEffect, useRef, useState } from "react";
import { Image } from "expo-image";
import { Pressable, ScrollView, Text, useWindowDimensions, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { track } from "../../src/analytics";
import { api } from "../../src/api";
import { useAuth } from "../../src/auth";
import { storePriceFor, storeSkuFor } from "../../src/billing";
import { ChapterList } from "../../src/chapters";
import { Banner, IconButton } from "../../src/components";
import { useAsync } from "../../src/hooks";
import { type QueueItem, usePlayer } from "../../src/player";
import { glassStyle, Glow, glowColorFor } from "../../src/glass";
import { FONT_JP, FONT_JP_MEDIUM, FONT_NUM_MEDIUM, glass, theme } from "../../src/theme";
import { Artwork, Body, Button, FloatingHeader, FROSTED_HEADER_H, ja, KeyValueTable, PrimaryCta, s, StateView, Sub } from "../../src/ui";

/**
 * P01 商品詳細 (A+ 夜×すりガラス, ADR-0042): a glow of the work's colour behind the top, the 270 square
 * artwork, the title (21 / 700), the cast (accent, links to the cast page) and 「種類 · 長さ」, then the
 * free preview (white pill) beside the primary action (accent pill), the description, a glass table of
 * what is included, tags as glass pills, photobook / bonuses and the numbered track list on glass.
 * - The preview is the independent short file from the public bucket; full audio is never used here.
 * - App prices come from the store SDK (the same lookup as B01), never from our API: once the store
 *   answers, the price is the purchase button's sub text (A25); until then 「価格は次の画面で確認できます」.
 */
function queueOf(p: ProductDetail, owned: Set<string>): QueueItem[] {
  return p.tracks
    .filter((t) => owned.has(t.id))
    .map((t) => ({ trackId: t.id, title: t.title, castName: p.cast.name, artworkUrl: p.artworkUrl, durationMs: t.durationMs, chapters: t.chapters }));
}

export default function ProductScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const { signedIn, userId } = useAuth();
  const data = useAsync(() => api.product(String(id)), [id, signedIn]);
  useFocusEffect(useCallback(() => data.reload(), [data.reload]));
  const p = data.data;
  const price = useStorePrice(signedIn ? userId : null, p ? storeSkuFor(p.skuIds) : null);
  const insets = useSafeAreaInsets();
  const { width } = useWindowDimensions();
  const player = usePlayer();

  const preview = useAudioPlayer(null);
  const status = useAudioPlayerStatus(preview);
  const productId = p?.id;
  const previewCounted = useRef(false);
  useEffect(() => {
    if (productId) track({ name: "view_product", productId });
  }, [productId]);
  useEffect(() => {
    if (!status.didJustFinish) return;
    void preview.seekTo(0);
    if (productId) track({ name: "preview_complete", productId });
  }, [status.didJustFinish, preview]);
  useEffect(() => () => preview.pause(), [preview]);

  function togglePreview() {
    if (!p?.previewUrl) return;
    if (status.playing) return preview.pause();
    if (player.playing) player.toggle(); // never play over the main player
    if (!status.isLoaded) preview.replace({ uri: p.previewUrl });
    preview.play();
    if (!previewCounted.current) track({ name: "preview_start", productId: p.id });
    previewCounted.current = true;
  }

  if (!p) {
    return (
      <View style={[s.screen, { paddingTop: insets.top + FROSTED_HEADER_H }]}>
        <Stack.Screen options={{ title: "" }} />
        <StateView loading={data.loading} error={data.error} onRetry={data.reload} onHome={() => router.replace("/")} />
        <FloatingHeader />
      </View>
    );
  }

  const owned = new Set(p.ownedTrackIds);
  const ownedCount = p.tracks.filter((t) => owned.has(t.id)).length;
  const premium = isPhotobookKind(p.kind);
  // Photobook-only (ADR-0020): no audio at all, so nothing to preview, play or list.
  const photosOnly = p.kind === "photobook";
  // A photobook product is owned only through its own purchase: singles do not include the photos.
  const allOwned = premium ? p.photobook?.owned === true : p.tracks.length > 0 && ownedCount === p.tracks.length;
  const tags = [...new Set(p.tracks.flatMap((t) => t.tags))];
  const queue = queueOf(p, owned);
  const play = (trackId?: string) => {
    preview.pause();
    const i = Math.max(0, queue.findIndex((q) => q.trackId === trackId));
    player.playQueue(queue, i);
    router.push("/player");
  };

  // The jacket is square; a photobook's cover stands upright (2:3) at the same height (2026-12-30, operator: 「作品ページも2:3にそろえて」).
  const art = Math.min(270, width - theme.space(10));
  const tone = jacketTone(p.title);
  const photo = Boolean(p.artworkUrl);
  const lengthText = photosOnly ? `${p.photobook?.pageCount ?? 0}ページ` : formatDuration(p.durationMs);
  const facts = [KIND_LABEL[p.kind], p.photobook && !photosOnly ? `写真集${p.photobook.pageCount}ページ` : "", !photosOnly && p.tracks.length > 1 ? `${p.tracks.length}本` : "", lengthText].filter(Boolean).join(" ・ ");
  const showPreview = Boolean(p.previewUrl) && !allOwned;
  const table = [
    ...(photosOnly ? [] : [{ k: "収録", v: `${p.tracks.length}本` }]),
    ...(p.photobook ? [{ k: "写真集", v: `${p.photobook.pageCount}ページ` }] : []),
    ...(p.bonuses.length ? [{ k: "購入特典", v: bonusSummary(p.bonuses) }] : []),
  ];
  const buyHint = price ? `${price}、税込。次の画面で確認してから購入します` : "価格を確認してから購入します";
  const buySub = price ? `買い切り · ${price}（税込）` : "買い切り · 価格は次の画面で確認できます";
  const previewButton = showPreview ? (
    <Button
      kind="light"
      label={status.playing ? "試聴中" : "試聴する"}
      detail={status.playing && status.duration ? `残り${Math.max(0, Math.ceil(status.duration - status.currentTime))}秒` : "約1分"}
      icon={status.playing ? "pause" : "play"}
      onPress={togglePreview}
      accessibilityLabel={status.playing ? "試聴を停止" : "無料で試聴（約1分）"}
      style={{ flex: 1, paddingHorizontal: theme.space(1.5) }}
    />
  ) : null;
  // The main action: with the preview beside it, the price line moves under the two pills.
  const buyable = !allOwned && p.purchasable && signedIn;
  const primary = allOwned && photosOnly ? (
    <PrimaryCta label="写真集を見る" onPress={() => router.push({ pathname: "/photobooks/[id]", params: { id: p.id } })} style={{ flex: 1 }} />
  ) : allOwned ? (
    <PrimaryCta label="再生する" sub="購入済み · ライブラリからいつでも聴けます" icon="play" onPress={() => play()} style={{ flex: 1 }} />
  ) : !p.purchasable ? (
    <PrimaryCta label="現在販売していません" disabled onPress={() => undefined} style={{ flex: 1 }} />
  ) : !signedIn ? (
    <PrimaryCta label="ログインして購入" onPress={() => router.push("/login")} accessibilityHint="購入にはログインが必要です" style={{ flex: 1 }} />
  ) : (
    <PrimaryCta label="購入へ進む" {...(showPreview ? {} : { sub: buySub })} onPress={() => router.push(`/purchase/${p.id}`)} accessibilityHint={buyHint} style={{ flex: 1 }} />
  );

  return (
    <View style={s.screen}>
      <Stack.Screen options={{ title: "" }} />
      <ScrollView contentContainerStyle={{ paddingBottom: theme.space(6) + insets.bottom }}>
        <Glow color={glowColorFor(photo, tone.glow)} x={-width * 0.45} y={-140} width={width * 1.9} height={760} opacity={photo ? 0.42 : 0.3} />
        <View style={{ paddingTop: insets.top + FROSTED_HEADER_H + theme.space(1), alignItems: "center" }}>
          <View style={{ shadowColor: photo ? theme.accent : "#000", shadowOpacity: 0.28, shadowRadius: 40, shadowOffset: { width: 0, height: 20 }, elevation: 12, borderRadius: 18 }}>
            <Artwork uri={p.artworkUrl} size={photosOnly ? Math.round((art * 2) / 3) : art} {...(photosOnly ? { height: art } : {})} label={photosOnly ? `${p.title}の表紙（見本の写真）` : `${p.title}のジャケット`} seed={p.title} kind={photosOnly ? "photobook" : "voice"} />
          </View>
        </View>
        <View style={{ paddingHorizontal: theme.space(2.5), paddingTop: theme.space(3), alignItems: "center", gap: 4 }}>
          <Text style={[s.display, { textAlign: "center" }]} accessibilityRole="header" accessibilityLabel={p.title} numberOfLines={3}>{ja(p.title)}</Text>
          <Pressable
            accessibilityRole="link"
            accessibilityLabel={`出演：${p.cast.name}`}
            onPress={() => router.push(`/cast/${p.cast.slug}`)}
            hitSlop={{ left: 12, right: 12 }}
            style={({ pressed }) => ({ minHeight: 32, justifyContent: "center", opacity: pressed ? 0.6 : 1 })}
          >
            {/* No cast photo here: just the name, no placeholder circle (A29). */}
            <Text style={{ fontFamily: FONT_JP_MEDIUM, fontSize: 13, color: theme.accent }}>{ja(p.cast.name)}</Text>
          </Pressable>
          <Text style={[s.sub, { color: theme.muted, textAlign: "center" }]} accessibilityLabel={facts}>{ja(facts)}</Text>
        </View>

        <View style={{ paddingHorizontal: theme.space(2.5), paddingTop: theme.space(2.5), gap: theme.space(1) }}>
          {ownedCount > 0 && !allOwned ? <Banner>{premium ? `音声のうち${ownedCount}本はシングルで購入済みです（写真集は含まれません）。差額の精算はありません。` : `このセットのうち${ownedCount}本は購入済みです。差額の精算はありません。`}</Banner> : null}
          <View style={{ flexDirection: "row", gap: 10 }}>
            {previewButton}
            {primary}
          </View>
          {showPreview && buyable ? <Text style={[s.meta, { textAlign: "center" }]}>{buySub}</Text> : null}
        </View>

        <View style={{ paddingHorizontal: theme.space(2.5), paddingTop: theme.space(2.5), gap: theme.space(2) }}>
          {p.description ? <Body style={{ fontSize: 13, lineHeight: 22, color: theme.soft }}>{p.description}</Body> : null}

          {table.length ? <KeyValueTable rows={table} /> : null}

          {tags.length ? (
            <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }} accessible accessibilityLabel={`タグ：${tags.join("、")}`}>
              {tags.map((t) => (
                <View key={t} style={{ height: 28, paddingHorizontal: 12, borderRadius: 14, ...glassStyle, justifyContent: "center" }}>
                  <Text style={{ fontFamily: FONT_JP, fontSize: 12, color: "#E6E6EA" }}>{t}</Text>
                </View>
              ))}
            </View>
          ) : null}

          {p.photobook ? (
            <View style={{ gap: theme.space(1), marginTop: theme.space(1) }}>
              <SectionTitle title="写真集" />
              <Sub>{photosOnly
                ? `デジタル写真集（${p.photobook.pageCount}ページ）です。音声は含まれません。購入後はライブラリで閲覧できます（端末に保存すると、オフラインでも見られます）。`
                : `デジタル写真集（${p.photobook.pageCount}ページ）と音声のセットです。購入後はライブラリで閲覧できます（端末に保存すると、オフラインでも見られます）。`}</Sub>
              {p.photobook.samples.length ? (
                <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: theme.space(1) }} accessibilityLabel={`見本 ${p.photobook.samples.length}枚`}>
                  {p.photobook.samples.map((x) => (
                    <Image key={x.url} source={{ uri: x.url }} style={{ width: 140, height: 210, borderRadius: theme.radiusArt.card, backgroundColor: theme.surface }} contentFit="cover" accessible accessibilityLabel={`見本：${x.alt}`} />
                  ))}
                </ScrollView>
              ) : null}
              {p.photobook.owned && !photosOnly ? <Button label="写真集を見る" kind="secondary" onPress={() => router.push({ pathname: "/photobooks/[id]", params: { id: p.id } })} /> : null}
            </View>
          ) : null}

          {p.bonuses.length ? (
            <View style={{ gap: theme.space(1), marginTop: theme.space(1) }}>
              <SectionTitle title="購入特典" />
              <Sub>{`この作品を購入した方全員につきます（${bonusSummary(p.bonuses)}）。壁紙は端末の写真に保存できます。ボイス・動画はアプリ内での再生のみです。`}</Sub>
              <View style={[s.card, { gap: 0, paddingVertical: 4 }]}>
                {p.bonuses.map((b, i) => (
                  <View key={i} style={{ flexDirection: "row", gap: theme.space(1.5), alignItems: "center", minHeight: 40, borderTopWidth: i ? 1 : 0, borderTopColor: glass.rule }}>
                    <Text style={[s.sub, { minWidth: 40, color: theme.muted }]}>{BONUS_KIND_LABEL[b.kind]}</Text>
                    <Body style={{ flex: 1, fontSize: 13 }}>{b.title}</Body>
                  </View>
                ))}
              </View>
              {p.bonusAccess ? <Button label="特典を開く" kind="secondary" onPress={() => router.push({ pathname: "/bonuses/[id]", params: { id: p.id } })} /> : null}
            </View>
          ) : null}

          {photosOnly ? null : <View style={{ gap: theme.space(1), marginTop: theme.space(1) }}>
            <SectionTitle title={premium ? "収録音声" : "収録内容"} />
            <View style={[s.card, { gap: 0, paddingVertical: 4 }]}>
              {p.tracks.map((t, i) => {
                const mine = owned.has(t.id);
                return (
                  <View key={t.id} style={{ flexDirection: "row", gap: theme.space(1.5), minHeight: 56, alignItems: "center", borderTopWidth: i ? 1 : 0, borderTopColor: glass.rule }}>
                    <Text style={{ fontFamily: FONT_NUM_MEDIUM, fontVariant: ["tabular-nums"], fontSize: 12, color: theme.muted, width: 20 }}>{String(t.position).padStart(2, "0")}</Text>
                    <View style={{ flex: 1, gap: 2, paddingVertical: 8 }} accessible accessibilityLabel={`${t.position}、${t.title}、${formatDuration(t.durationMs)}${mine ? "、購入済み" : ""}`}>
                      <Text style={s.rowTitle} numberOfLines={2}>{ja(t.title)}</Text>
                      <View style={{ flexDirection: "row", alignItems: "center", gap: 4 }}>
                        {mine ? <Ionicons name="checkmark-circle" size={12} color={theme.done} accessibilityElementsHidden importantForAccessibility="no" /> : null}
                        <Text style={s.meta}>{mine ? `購入済み・${formatDuration(t.durationMs)}` : formatDuration(t.durationMs)}</Text>
                      </View>
                    </View>
                    {mine ? <IconButton icon="play-circle" label={`${t.title}を再生`} onPress={() => play(t.id)} iconSize={28} /> : null}
                  </View>
                );
              })}
            </View>
          </View>}
          {p.kind === "story" ? <Sub>セットの収録内容は発売時に確定し、後から変わりません。</Sub> : null}

          {p.tracks.some((t) => t.chapters) ? (
            <View style={{ gap: theme.space(1), marginTop: theme.space(1) }}>
              <SectionTitle title="内訳" />
              <View style={s.card}>
                {p.tracks.map((t) => (t.chapters ? (
                  <View key={t.id} style={{ gap: 4 }}>
                    {p.tracks.length > 1 ? <Text style={s.rowTitle}>{ja(t.title)}</Text> : null}
                    <ChapterList chapters={t.chapters} durationMs={t.durationMs} />
                  </View>
                ) : null))}
              </View>
              {p.kind === "sleep" ? <Sub>購入後はプレイヤーでチャプターごとに頭出しできます。スリープタイマーと組み合わせて使えます。</Sub> : null}
            </View>
          ) : null}
        </View>
      </ScrollView>
      <FloatingHeader />
    </View>
  );
}

/**
 * The store's localized price for this platform's SKU (signed in only, as on B01), or null while it
 * loads or when the store has none. Never a web price.
 */
function useStorePrice(userId: string | null, sku: string | null): string | null {
  const [price, setPrice] = useState<{ sku: string; text: string | null } | null>(null);
  useEffect(() => {
    if (!userId || !sku) return;
    let alive = true;
    storePriceFor(userId, sku).then(
      (text) => { if (alive) setPrice({ sku, text }); },
      () => { if (alive) setPrice({ sku, text: null }); },
    );
    return () => {
      alive = false;
    };
  }, [userId, sku]);
  return userId && price?.sku === sku ? price.text : null;
}

/** One heading form for the sections of this page (A28): Japanese only (ADR-0042 4). */
function SectionTitle({ title }: { title: string }) {
  return <Text style={s.h2} accessibilityRole="header">{title}</Text>;
}
