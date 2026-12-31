import { Ionicons } from "@expo/vector-icons";
import { BONUS_KIND_LABEL, bonusSummary, formatClock, formatDuration, isPhotobookKind, KIND_LABEL, type ProductDetail } from "@mimii/domain";
import { useAudioPlayer, useAudioPlayerStatus } from "expo-audio";
import { Image } from "expo-image";
import { LinearGradient } from "expo-linear-gradient";
import { router, Stack, useFocusEffect, useLocalSearchParams } from "expo-router";
import { StatusBar } from "expo-status-bar";
import { type ReactNode, useCallback, useEffect, useRef, useState } from "react";
import { FlatList, Pressable, ScrollView, type ScrollViewInstance, Text, useWindowDimensions, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { track } from "../../src/analytics";
import { api } from "../../src/api";
import { alpha, pageColor, shade } from "../../src/art-color";
import { useAuth } from "../../src/auth";
import { storePriceFor, storeSkuFor } from "../../src/billing";
import { ChapterList } from "../../src/chapters";
import { useAsync } from "../../src/hooks";
import { type QueueItem, usePlayer } from "../../src/player";
import { FONT_JP, FONT_JP_BOLD, FONT_JP_MEDIUM, onArt, theme } from "../../src/theme";
import { Artwork, Button, FloatingHeader, FROSTED_HEADER_H, ja, KeyValueTable, PrimaryCta, ProductTile, s, StateView } from "../../src/ui";

/**
 * P01 作品ページ (A 白, ADR-0048 §2 / §5), like Apple Music: the image at the full width of the screen
 * (audio square, photobook cover 2:3) melting into the work's colour (the last 140 / 160 px), which is
 * the ground of the whole page, with white text. The title (22 / 700), the cast (16, to the cast page)
 * and 「種類 ・ 長さ」 centred; the free preview (secondary) beside the main action (white pill in the
 * work's colour); the description; for photobooks the samples and a table (pages, size, saving); the
 * numbered tracks; bonuses; the breakdown; and 「キャストの作品 ›」.
 * - The preview is the independent short file from the public bucket; full audio is never used here.
 * - App prices come from the store SDK (the same lookup as B01), never from our API: once the store
 *   answers, the button says 「¥550 で購入」; until then 「購入へ進む」 and the price is on the next screen.
 */
function queueOf(p: ProductDetail, owned: Set<string>): QueueItem[] {
  return p.tracks
    .filter((t) => owned.has(t.id))
    .map((t) => ({ trackId: t.id, title: t.title, castName: p.cast.name, artworkUrl: p.artworkUrl, artColor: p.artColor, durationMs: t.durationMs, chapters: t.chapters }));
}

export default function ProductScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const { signedIn, userId } = useAuth();
  const data = useAsync(() => api.product(String(id)), [id, signedIn]);
  useFocusEffect(useCallback(() => data.reload(), [data.reload]));
  const p = data.data;
  const price = useStorePrice(signedIn ? userId : null, p ? storeSkuFor(p.skuIds) : null);
  const castSlug = p?.cast.slug ?? null;
  const more = useAsync(() => (castSlug ? api.cast(castSlug) : Promise.resolve(null)), [castSlug]);
  const insets = useSafeAreaInsets();
  const { width } = useWindowDimensions();
  const player = usePlayer();
  const scroll = useRef<ScrollViewInstance>(null);
  const [samplesY, setSamplesY] = useState(0);
  const [pastImage, setPastImage] = useState(false);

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
        <FloatingHeader solid />
      </View>
    );
  }

  const color = pageColor(p);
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
  const openBook = () => router.push({ pathname: "/photobooks/[id]", params: { id: p.id } });

  // Full width: the jacket square, a photobook's cover upright 2:3 (2026-12-30, operator: 「作品ページも2:3にそろえて」).
  const artW = Math.min(width, 600);
  const artH = premium ? Math.round(artW * 1.5) : artW;
  const fade = premium ? 160 : 140;
  const pages = p.photobook?.pageCount ?? 0;
  const facts = [
    KIND_LABEL[p.kind],
    p.photobook ? `${pages}ページ` : "",
    !photosOnly && p.tracks.length > 1 ? `${p.tracks.length}本` : "",
    photosOnly ? "" : formatDuration(p.durationMs),
  ].filter(Boolean).join(" ・ ");
  const showPreview = Boolean(p.previewUrl) && !allOwned;
  const samples = p.photobook?.samples ?? [];
  const buyHint = price ? `${price}、税込。次の画面で確認してから購入します` : "価格を確認してから購入します";

  const secondary = showPreview ? (
    <Button
      kind="secondary"
      art={color}
      label={status.playing ? "試聴中" : "試聴する"}
      {...(status.playing && status.duration ? { detail: `残り${Math.max(0, Math.ceil(status.duration - status.currentTime))}秒` } : {})}
      onPress={togglePreview}
      accessibilityLabel={status.playing ? "試聴を停止" : "無料で試聴（約1分）"}
      style={{ flex: 1, paddingHorizontal: theme.space(1.5) }}
    />
  ) : premium && samples.length && !allOwned ? (
    <Button kind="secondary" art={color} label="サンプルを見る" onPress={() => scroll.current?.scrollTo({ y: Math.max(0, samplesY - insets.top - 60), animated: true })} style={{ flex: 1, paddingHorizontal: theme.space(1.5) }} />
  ) : allOwned && p.photobook && !photosOnly ? (
    <Button kind="secondary" art={color} label="写真集を見る" onPress={openBook} style={{ flex: 1, paddingHorizontal: theme.space(1.5) }} />
  ) : null;
  const primary = allOwned && photosOnly ? (
    <PrimaryCta art={color} label="写真集を見る" onPress={openBook} style={{ flex: 1 }} />
  ) : allOwned ? (
    <PrimaryCta art={color} label="再生する" icon="play" onPress={() => play()} accessibilityHint="購入済みです" style={{ flex: 1 }} />
  ) : !p.purchasable ? (
    <PrimaryCta art={color} label="現在販売していません" disabled onPress={() => undefined} style={{ flex: 1 }} />
  ) : !signedIn ? (
    <PrimaryCta art={color} label="ログインして購入" onPress={() => router.push("/login")} accessibilityHint="購入にはログインが必要です" style={{ flex: 1 }} />
  ) : (
    <PrimaryCta art={color} label={price ? `${price} で購入` : "購入へ進む"} onPress={() => router.push(`/purchase/${p.id}`)} accessibilityHint={buyHint} style={{ flex: 1 }} />
  );
  const bookRows = p.photobook ? [
    { k: "ページ", v: `${pages}ページ（見開きは2ページで数えます）` },
    { k: "写真の大きさ", v: "長辺3000px" },
    ...(photosOnly ? [] : [{ k: "音声", v: `${p.tracks.length}本 ・ ${formatDuration(p.durationMs)}` }]),
    { k: "端末に保存", v: "できます（アプリ内だけで表示）" },
  ] : [];
  const others = (more.data?.products ?? []).filter((x) => x.id !== p.id);

  return (
    <View style={{ flex: 1, backgroundColor: color }}>
      <Stack.Screen options={{ title: "" }} />
      <StatusBar style="light" />
      <ScrollView
        ref={scroll}
        contentContainerStyle={{ paddingBottom: theme.space(6) + insets.bottom }}
        onScroll={(e) => {
          const past = e.nativeEvent.contentOffset.y > artH - insets.top - 40;
          if (past !== pastImage) setPastImage(past);
        }}
        scrollEventThrottle={64}
      >
        <View style={{ width: artW, height: artH, alignSelf: "center" }}>
          <Artwork uri={p.artworkUrl} size={artW} height={artH} label={premium ? `${p.title}の表紙` : `${p.title}のジャケット`} seed={p.title} kind={premium ? "photobook" : "voice"} style={{ borderRadius: 0 }} />
          <LinearGradient pointerEvents="none" colors={[alpha(color, 0), color]} style={{ position: "absolute", left: 0, right: 0, bottom: 0, height: fade }} />
        </View>

        <View style={{ paddingHorizontal: theme.space(2.5), paddingTop: 4, alignItems: "center" }}>
          <Text style={[s.display, { color: onArt.text, textAlign: "center" }]} accessibilityRole="header" accessibilityLabel={p.title} numberOfLines={3}>{ja(p.title)}</Text>
          <Pressable
            accessibilityRole="link"
            accessibilityLabel={`出演：${p.cast.name}`}
            onPress={() => router.push(`/cast/${p.cast.slug}`)}
            hitSlop={{ left: 12, right: 12, top: 4, bottom: 4 }}
            style={({ pressed }) => ({ minHeight: 36, justifyContent: "center", opacity: pressed ? 0.6 : 1 })}
          >
            <Text style={{ fontFamily: FONT_JP, fontSize: 16, lineHeight: 22, color: onArt.soft }}>{ja(p.cast.name)}</Text>
          </Pressable>
          <Text style={{ fontFamily: FONT_JP, fontSize: 11, lineHeight: 16, color: onArt.sub, textAlign: "center" }} accessibilityLabel={facts}>{ja(facts)}</Text>
        </View>

        <View style={{ paddingHorizontal: theme.space(2.5), paddingTop: 20, gap: theme.space(1) }}>
          {ownedCount > 0 && !allOwned ? (
            <View style={{ borderRadius: 10, backgroundColor: "rgba(255,255,255,0.12)", paddingHorizontal: 14, paddingVertical: 10 }} accessibilityLiveRegion="polite">
              <Text style={{ fontFamily: FONT_JP, fontSize: 12, lineHeight: 18, color: onArt.soft }}>
                {ja(premium ? `音声のうち${ownedCount}本はシングルで購入済みです（写真集は含まれません）。差額の精算はありません。` : `このセットのうち${ownedCount}本は購入済みです。差額の精算はありません。`)}
              </Text>
            </View>
          ) : null}
          <View style={{ flexDirection: "row", gap: 10 }}>
            {secondary}
            {primary}
          </View>
          {allOwned ? <Text style={{ fontFamily: FONT_JP, fontSize: 11, lineHeight: 16, color: onArt.sub, textAlign: "center" }}>購入済み</Text> : null}
        </View>

        {p.description ? <Text style={{ marginTop: 22, marginHorizontal: theme.space(2.5), fontFamily: FONT_JP, fontSize: 13, lineHeight: 25, color: onArt.soft }}>{ja(p.description)}</Text> : null}

        {tags.length ? (
          <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6, marginTop: 16, marginHorizontal: theme.space(2.5) }} accessible accessibilityLabel={`タグ：${tags.join("、")}`}>
            {tags.map((t) => (
              <View key={t} style={{ height: 26, paddingHorizontal: 10, borderRadius: 13, backgroundColor: "rgba(255,255,255,0.14)", justifyContent: "center" }}>
                <Text style={{ fontFamily: FONT_JP, fontSize: 12, color: onArt.soft }}>{t}</Text>
              </View>
            ))}
          </View>
        ) : null}

        {p.photobook ? (
          <View style={{ marginTop: 30 }} onLayout={(e) => setSamplesY(e.nativeEvent.layout.y)}>
            {samples.length ? (
              <>
                <Heading title="サンプル" />
                <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 10, paddingHorizontal: theme.space(2.5) }} accessibilityLabel={`サンプル ${samples.length}枚`}>
                  {samples.map((x) => (
                    <Image key={x.url} source={{ uri: x.url }} style={{ width: 110, height: 165, borderRadius: 2, backgroundColor: shade(color, 0.8) }} contentFit="cover" accessible accessibilityLabel={`サンプル：${x.alt}`} />
                  ))}
                </ScrollView>
              </>
            ) : null}
            <KeyValueTable art rows={bookRows} style={{ marginTop: samples.length ? 30 : 0, marginHorizontal: theme.space(2.5) }} />
          </View>
        ) : null}

        {photosOnly ? null : (
          <View style={{ marginTop: 24, marginHorizontal: theme.space(2.5), borderTopWidth: 1, borderTopColor: onArt.rule }} accessibilityLabel={premium ? "収録音声" : "収録内容"}>
            {p.tracks.map((t) => {
              const mine = owned.has(t.id);
              const label = `${t.position}、${t.title}、${formatDuration(t.durationMs)}${mine ? "、購入済み" : ""}`;
              const row = (
                <View style={{ flexDirection: "row", gap: 16, alignItems: "center", minHeight: 48, paddingVertical: 12, borderBottomWidth: 1, borderBottomColor: onArt.rule }}>
                  <Text style={{ width: 16, fontFamily: FONT_JP, fontSize: 12, color: onArt.sub, fontVariant: ["tabular-nums"] }}>{String(t.position)}</Text>
                  <Text style={{ flex: 1, fontFamily: FONT_JP, fontSize: 14, lineHeight: 20, color: onArt.text }} numberOfLines={2}>{ja(t.title)}</Text>
                  {mine ? <Ionicons name="play" size={14} color={onArt.text} accessibilityElementsHidden importantForAccessibility="no" /> : null}
                  <Text style={{ fontFamily: FONT_JP, fontSize: 12, color: onArt.sub, fontVariant: ["tabular-nums"] }}>{formatClock(t.durationMs / 1000)}</Text>
                </View>
              );
              return mine ? (
                <Pressable key={t.id} accessibilityRole="button" accessibilityLabel={`${label}。再生`} onPress={() => play(t.id)} style={({ pressed }) => ({ opacity: pressed ? 0.7 : 1 })}>{row}</Pressable>
              ) : (
                <View key={t.id} accessible accessibilityLabel={label}>{row}</View>
              );
            })}
          </View>
        )}
        {p.kind === "story" ? <Note>セットの収録内容は発売時に確定し、後から変わりません。</Note> : null}

        {p.bonuses.length ? (
          <View style={{ marginTop: 32 }}>
            <Heading title="購入特典" />
            <Note top={0}>{`この作品を購入した方全員につきます（${bonusSummary(p.bonuses)}）。壁紙は端末の写真に保存できます。ボイス・動画はアプリ内での再生のみです。`}</Note>
            <View style={{ marginTop: 8, marginHorizontal: theme.space(2.5), borderTopWidth: 1, borderTopColor: onArt.rule }}>
              {p.bonuses.map((b, i) => (
                <View key={i} style={{ flexDirection: "row", gap: 16, alignItems: "center", minHeight: 46, paddingVertical: 10, borderBottomWidth: 1, borderBottomColor: onArt.rule }}>
                  <Text style={{ minWidth: 40, fontFamily: FONT_JP, fontSize: 12, color: onArt.sub }}>{BONUS_KIND_LABEL[b.kind]}</Text>
                  <Text style={{ flex: 1, fontFamily: FONT_JP, fontSize: 14, lineHeight: 20, color: onArt.text }}>{ja(b.title)}</Text>
                </View>
              ))}
            </View>
            {p.bonusAccess ? <Button kind="secondary" art={color} label="特典を開く" onPress={() => router.push({ pathname: "/bonuses/[id]", params: { id: p.id } })} style={{ marginTop: 16, marginHorizontal: theme.space(2.5) }} /> : null}
          </View>
        ) : null}

        {p.tracks.some((t) => t.chapters) ? (
          <View style={{ marginTop: 32 }}>
            <Heading title="内訳" />
            <View style={{ marginHorizontal: theme.space(2.5) }}>
              {p.tracks.map((t) => (t.chapters ? (
                <View key={t.id} style={{ gap: 4 }}>
                  {p.tracks.length > 1 ? <Text style={{ fontFamily: FONT_JP_MEDIUM, fontSize: 14, color: onArt.text }}>{ja(t.title)}</Text> : null}
                  <ChapterList art chapters={t.chapters} durationMs={t.durationMs} />
                </View>
              ) : null))}
            </View>
            {p.kind === "sleep" ? <Note>購入後はプレイヤーでチャプターごとに頭出しできます。おやすみタイマーと組み合わせて使えます。</Note> : null}
          </View>
        ) : null}

        {others.length ? (
          <View style={{ marginTop: 36 }}>
            <Heading title={`${p.cast.name}の作品`} onPress={() => router.push(`/cast/${p.cast.slug}`)} />
            <FlatList
              horizontal
              data={others}
              keyExtractor={(x) => x.id}
              showsHorizontalScrollIndicator={false}
              contentContainerStyle={{ gap: 12, paddingHorizontal: theme.space(2.5), alignItems: "flex-start" }}
              renderItem={({ item }) => <ProductTile item={item} color={onArt.text} onPress={() => router.push(`/product/${item.id}`)} />}
            />
          </View>
        ) : null}
      </ScrollView>
      <FloatingHeader solid={pastImage} color={color} />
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

/** A section heading on the work's colour (17 / 700, white); with `onPress` it reads 「… ›」 and links. */
function Heading({ title, onPress }: { title: string; onPress?: () => void }) {
  const text = <Text style={{ fontFamily: FONT_JP_BOLD, fontSize: 17, lineHeight: 24, color: onArt.text }} accessibilityRole="header">{`${ja(title)}${onPress ? " ›" : ""}`}</Text>;
  return (
    <View style={{ paddingHorizontal: theme.space(2.5), paddingBottom: 8 }}>
      {onPress ? (
        <Pressable accessibilityRole="link" accessibilityLabel={title} onPress={onPress} hitSlop={8} style={({ pressed }) => ({ minHeight: 44, justifyContent: "center", alignSelf: "flex-start", opacity: pressed ? 0.6 : 1 })}>{text}</Pressable>
      ) : text}
    </View>
  );
}

/** A quiet note on the work's colour (12, white 72%). */
function Note({ children, top = 10 }: { children: ReactNode; top?: number }) {
  return <Text style={{ marginTop: top, marginHorizontal: theme.space(2.5), fontFamily: FONT_JP, fontSize: 12, lineHeight: 19, color: onArt.sub }}>{typeof children === "string" ? ja(children) : children}</Text>;
}
