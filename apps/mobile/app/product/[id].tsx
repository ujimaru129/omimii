import { Ionicons } from "@expo/vector-icons";
import { BONUS_KIND_LABEL, bonusSummary, formatDuration, isPhotobookKind, jacketTone, KIND_LABEL, KIND_LABEL_EN, type ProductDetail } from "@mimii/domain";
import { useAudioPlayer, useAudioPlayerStatus } from "expo-audio";
import { BlurView } from "expo-blur";
import { LinearGradient } from "expo-linear-gradient";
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
import { KenBurns } from "../../src/motion";
import { FONT_JP, theme } from "../../src/theme";
import { BeamButton, Body, Button, EnLabel, FROSTED_HEADER_H, ja, PHOTO_SCRIM, PHOTO_SCRIM_AT, PHOTO_TEXT_SHADOW, PrimaryCta, s, StateView, Sub } from "../../src/ui";

/**
 * P01 商品詳細 (D: C 誌面, ADR-0030): a large photo with the kind (English), title and cast / length set on
 * it, cast link, tags, description, photobook / bonuses, numbered track list; a frosted bottom bar holds
 * the primary action (ink pill, lime arrow) and the free preview (running-light edge).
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

  const inner = Math.min(width, 600) - theme.space(5);
  const heroH = Math.round(inner * 0.86);
  const tone = jacketTone(p.title);
  const photo = Boolean(p.artworkUrl);
  const onPhoto = photo ? theme.onAccent : tone.fg;
  const onPhotoSub = photo ? "rgba(248,246,239,0.86)" : tone.sub;
  const lengthText = photosOnly ? `写真${p.photobook?.photoCount ?? 0}枚` : formatDuration(p.durationMs);
  // English on the photo is the kind only (SET / SHORT / SLEEP); the counts are in the Japanese line below (A27).
  const eyebrowEn = KIND_LABEL_EN[p.kind];
  const facts = [KIND_LABEL[p.kind], p.photobook && !photosOnly ? `写真${p.photobook.photoCount}枚` : "", !photosOnly && p.tracks.length > 1 ? `${p.tracks.length}本` : "", lengthText].filter(Boolean).join(" · ");
  const headerTop = insets.top + FROSTED_HEADER_H + theme.space(1);
  const showPreview = Boolean(p.previewUrl) && !allOwned;

  return (
    <View style={s.screen}>
      <Stack.Screen options={{ title: "" }} />
      <ScrollView contentContainerStyle={{ paddingBottom: (showPreview ? 230 : 160) + insets.bottom }}>
        <View style={{ paddingTop: headerTop, paddingHorizontal: theme.space(2.5), gap: theme.space(2) }}>
          <View style={{ height: heroH, borderRadius: theme.radiusPhoto, overflow: "hidden", backgroundColor: photo ? theme.elevated : tone.bg }}>
            {p.artworkUrl ? <KenBurns uri={p.artworkUrl} label={photosOnly ? `${p.title}の表紙（見本の写真）` : `${p.title}のジャケット`} /> : null}
            {photo ? <LinearGradient colors={PHOTO_SCRIM} locations={PHOTO_SCRIM_AT} style={{ position: "absolute", top: 0, left: 0, right: 0, bottom: 0 }} /> : null}
            <View style={{ position: "absolute", left: 18, right: 18, bottom: 16, gap: 4 }}>
              <EnLabel color={onPhotoSub} size={10.5} onPhoto={photo}>{eyebrowEn}</EnLabel>
              <Text style={[s.display, { color: onPhoto }, photo ? PHOTO_TEXT_SHADOW : null]} accessibilityRole="header" accessibilityLabel={p.title} numberOfLines={3}>{ja(p.title)}</Text>
              <Text style={[{ fontFamily: FONT_JP, fontSize: 13, color: onPhotoSub }, photo ? PHOTO_TEXT_SHADOW : null]} accessibilityLabel={facts}>{ja(facts)}</Text>
            </View>
          </View>
          <Pressable
            accessibilityRole="link"
            accessibilityLabel={`出演：${p.cast.name}`}
            onPress={() => router.push(`/cast/${p.cast.slug}`)}
            style={{ minHeight: 44, flexDirection: "row", alignItems: "center", gap: theme.space(0.5), alignSelf: "flex-start" }}
          >
            {/* No cast photo here: just the name, no placeholder circle (A29). */}
            <Text style={s.body}>{ja(p.cast.name)}</Text>
            <Ionicons name="chevron-forward" size={16} color={theme.muted} accessibilityElementsHidden importantForAccessibility="no" />
          </Pressable>

          {tags.length ? (
            <View style={{ flexDirection: "row", flexWrap: "wrap", columnGap: theme.space(1.5), rowGap: 2 }} accessible accessibilityLabel={`タグ：${tags.join("、")}`}>
              {tags.map((t) => <Text key={t} style={s.sub}>{`#${t}`}</Text>)}
            </View>
          ) : null}

          {p.description ? <Body style={{ lineHeight: 25 }}>{p.description}</Body> : null}

          {p.photobook ? (
            <View style={{ gap: theme.space(1) }}>
              <SectionTitle title="写真集" />
              <Sub>{photosOnly
                ? `デジタル写真集（${p.photobook.photoCount}枚）です。音声は含まれません。購入後はライブラリで閲覧できます（オンラインで表示・端末には保存しません）。`
                : `デジタル写真集 ${p.photobook.photoCount}枚と音声のセットです。購入後はライブラリで閲覧できます（オンラインで表示・端末には保存しません）。`}</Sub>
              {p.photobook.samples.length ? (
                <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: theme.space(1) }} accessibilityLabel={`見本 ${p.photobook.samples.length}枚`}>
                  {p.photobook.samples.map((x) => (
                    <Image key={x.url} source={{ uri: x.url }} style={{ width: 180, height: 240, borderRadius: 4, backgroundColor: theme.elevated }} contentFit="cover" accessible accessibilityLabel={`見本：${x.alt}`} />
                  ))}
                </ScrollView>
              ) : null}
              {p.photobook.owned && !photosOnly ? <Button label="写真集を見る" kind="secondary" onPress={() => router.push({ pathname: "/photobooks/[id]", params: { id: p.id } })} /> : null}
            </View>
          ) : null}

          {p.bonuses.length ? (
            <View style={{ gap: theme.space(1) }}>
              <SectionTitle title="購入特典" />
              <Sub>{`この作品を購入した方全員につきます（${bonusSummary(p.bonuses)}）。壁紙は端末の写真に保存できます。ボイス・動画はアプリ内での再生のみです。`}</Sub>
              {p.bonuses.map((b, i) => (
                <View key={i} style={{ flexDirection: "row", gap: theme.space(1), alignItems: "center" }}>
                  <Text style={[s.sub, { minWidth: 48 }]}>{BONUS_KIND_LABEL[b.kind]}</Text>
                  <Body style={{ flex: 1 }}>{b.title}</Body>
                </View>
              ))}
              {p.bonusAccess ? <Button label="特典を開く" kind="secondary" onPress={() => router.push({ pathname: "/bonuses/[id]", params: { id: p.id } })} /> : null}
            </View>
          ) : null}

          {photosOnly ? null : <View style={{ gap: 2, borderTopWidth: 1, borderTopColor: theme.border, paddingTop: theme.space(1.5) }}>
            <SectionTitle title={premium ? "収録音声" : "収録内容"} en="TRACKS" />
            {p.tracks.map((t) => {
              const mine = owned.has(t.id);
              return (
                <View key={t.id} style={{ flexDirection: "row", gap: theme.space(1.5), minHeight: 60, alignItems: "center" }}>
                  <Text style={[s.sub, { width: 22 }]}>{String(t.position).padStart(2, "0")}</Text>
                  <View style={{ flex: 1, gap: 2 }} accessible accessibilityLabel={`${t.position}、${t.title}、${formatDuration(t.durationMs)}${mine ? "、購入済み" : ""}`}>
                    <Text style={s.body} numberOfLines={2}>{ja(t.title)}</Text>
                    <View style={{ flexDirection: "row", alignItems: "center", gap: 4 }}>
                      {mine ? <Ionicons name="checkmark-circle" size={13} color={theme.accent} accessibilityElementsHidden importantForAccessibility="no" /> : null}
                      <Sub>{mine ? `購入済み・${formatDuration(t.durationMs)}` : formatDuration(t.durationMs)}</Sub>
                    </View>
                  </View>
                  {mine ? <IconButton icon="play-circle" label={`${t.title}を再生`} onPress={() => play(t.id)} iconSize={30} /> : null}
                </View>
              );
            })}
          </View>}
          {p.kind === "story" ? <Sub>セットの収録内容は発売時に確定し、後から変わりません。</Sub> : null}

          {p.tracks.some((t) => t.chapters) ? (
            <View style={{ gap: 2, borderTopWidth: 1, borderTopColor: theme.border, paddingTop: theme.space(1.5) }}>
              <SectionTitle title="内訳" en="BREAKDOWN" />
              {p.tracks.map((t) => (t.chapters ? (
                <View key={t.id} style={{ gap: 4 }}>
                  {p.tracks.length > 1 ? <Text style={s.body}>{ja(t.title)}</Text> : null}
                  <ChapterList chapters={t.chapters} durationMs={t.durationMs} />
                </View>
              ) : null))}
              {p.kind === "sleep" ? <Sub>購入後はプレイヤーでチャプターごとに頭出しできます。スリープタイマーと組み合わせて使えます。</Sub> : null}
            </View>
          ) : null}
        </View>
      </ScrollView>

      <View style={{ position: "absolute", left: 0, right: 0, bottom: 0, borderTopWidth: 1, borderTopColor: theme.border, overflow: "hidden" }}>
        <BlurView intensity={40} tint="light" style={{ position: "absolute", top: 0, left: 0, right: 0, bottom: 0 }} />
        <View style={{ position: "absolute", top: 0, left: 0, right: 0, bottom: 0, backgroundColor: "rgba(248,246,239,0.8)" }} />
        <View style={{ paddingHorizontal: theme.space(2.5), paddingTop: theme.space(1.5), paddingBottom: theme.space(1.5) + insets.bottom, gap: theme.space(1.25) }}>
          {ownedCount > 0 && !allOwned ? <Banner>{premium ? `音声のうち${ownedCount}本はシングルで購入済みです（写真集は含まれません）。差額の精算はありません。` : `このセットのうち${ownedCount}本は購入済みです。差額の精算はありません。`}</Banner> : null}
          {allOwned && photosOnly ? (
            <PrimaryCta label="写真集を見る" en="OPEN" onPress={() => router.push({ pathname: "/photobooks/[id]", params: { id: p.id } })} />
          ) : allOwned ? (
            <PrimaryCta label="再生する" en="PLAY" sub="購入済み · ライブラリからいつでも聴けます" icon="play" onPress={() => play()} />
          ) : !p.purchasable ? (
            <PrimaryCta label="現在販売していません" disabled onPress={() => undefined} />
          ) : !signedIn ? (
            <PrimaryCta label="ログインして購入" en="SIGN IN" onPress={() => router.push("/login")} accessibilityHint="購入にはログインが必要です" />
          ) : (
            <PrimaryCta label="購入へ進む" en="PURCHASE" sub={price ? `買い切り · ${price}（税込）` : "買い切り · 価格は次の画面で確認できます"} onPress={() => router.push(`/purchase/${p.id}`)} accessibilityHint={price ? `${price}、税込。次の画面で確認してから購入します` : "価格を確認してから購入します"} />
          )}
          {showPreview ? (
            <BeamButton
              label={status.playing ? "試聴中" : "試聴する"}
              en="PREVIEW"
              detail={status.playing && status.duration ? `残り${Math.max(0, Math.ceil(status.duration - status.currentTime))}秒` : "約1分"}
              icon={status.playing ? "pause" : "play"}
              onPress={togglePreview}
              accessibilityLabel={status.playing ? "試聴を停止" : "無料で試聴（約1分）"}
            />
          ) : null}
        </View>
      </View>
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

/** One heading form for the sections of this page (A28): Japanese title, quiet English label on its right. */
function SectionTitle({ title, en }: { title: string; en?: string }) {
  return (
    <View style={{ flexDirection: "row", alignItems: "baseline", gap: 10, marginBottom: 4 }}>
      <Text style={[s.h2, { fontSize: 17 }]} accessibilityRole="header">{title}</Text>
      {en ? <EnLabel>{en}</EnLabel> : null}
    </View>
  );
}
