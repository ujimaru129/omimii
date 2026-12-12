import { Ionicons } from "@expo/vector-icons";
import { artTint, formatDuration, KIND_LABEL, type ProductDetail } from "@mimii/domain";
import { useAudioPlayer, useAudioPlayerStatus } from "expo-audio";
import { LinearGradient } from "expo-linear-gradient";
import { router, Stack, useFocusEffect, useLocalSearchParams } from "expo-router";
import { useCallback, useEffect, useRef } from "react";
import { Pressable, ScrollView, Text, useWindowDimensions, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { track } from "../../src/analytics";
import { api } from "../../src/api";
import { useAuth } from "../../src/auth";
import { ChapterList } from "../../src/chapters";
import { Banner, IconButton, Wash } from "../../src/components";
import { useAsync } from "../../src/hooks";
import { type QueueItem, usePlayer } from "../../src/player";
import { theme } from "../../src/theme";
import { Artwork, Body, Button, s, StateView, Sub } from "../../src/ui";

/**
 * P01 商品詳細: image, title, cast, total length/tags, free preview, track list, fixed CTA.
 * - The preview is the independent short file from the public bucket; full audio is never used here.
 * - App prices come from the store SDK on B01, never from our API.
 */
function queueOf(p: ProductDetail, owned: Set<string>): QueueItem[] {
  return p.tracks
    .filter((t) => owned.has(t.id))
    .map((t) => ({ trackId: t.id, title: t.title, castName: p.cast.name, artworkUrl: p.artworkUrl, durationMs: t.durationMs, chapters: t.chapters }));
}

export default function ProductScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const { signedIn } = useAuth();
  const data = useAsync(() => api.product(String(id)), [id, signedIn]);
  useFocusEffect(useCallback(() => data.reload(), [data.reload]));
  const p = data.data;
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
      <View style={s.screen}>
        <Stack.Screen options={{ title: "" }} />
        <StateView loading={data.loading} error={data.error} onRetry={data.reload} />
      </View>
    );
  }

  const owned = new Set(p.ownedTrackIds);
  const ownedCount = p.tracks.filter((t) => owned.has(t.id)).length;
  const allOwned = p.tracks.length > 0 && ownedCount === p.tracks.length;
  const tags = [...new Set(p.tracks.flatMap((t) => t.tags))];
  const queue = queueOf(p, owned);
  const play = (trackId?: string) => {
    preview.pause();
    const i = Math.max(0, queue.findIndex((q) => q.trackId === trackId));
    player.playQueue(queue, i);
    router.push("/player");
  };

  const tint = artTint(p.title);
  const art = Math.min(width - theme.space(10), 260);
  const headerTop = insets.top + 52;

  return (
    <View style={s.screen}>
      <Stack.Screen options={{ title: "" }} />
      <ScrollView contentContainerStyle={{ paddingBottom: 150 + insets.bottom }}>
        <Wash glow={tint.glow} height={headerTop + art + 160} />
        <View style={{ paddingTop: headerTop, paddingHorizontal: theme.space(2), gap: theme.space(2) }}>
          <View style={{ alignItems: "center" }}>
            <Artwork uri={p.artworkUrl} size={art} label={`${p.title}のジャケット`} seed={p.title} style={s.shadow} />
          </View>
          <View style={{ gap: 6 }}>
            <Text style={s.display} accessibilityRole="header">{p.title}</Text>
            <Pressable
              accessibilityRole="link"
              accessibilityLabel={`出演：${p.cast.name}`}
              onPress={() => router.push(`/cast/${p.cast.slug}`)}
              style={{ minHeight: 44, flexDirection: "row", alignItems: "center", gap: theme.space(1), alignSelf: "flex-start" }}
            >
              <Artwork uri={null} size={26} label="" seed={p.cast.name} round />
              <Text style={[s.body, { fontWeight: "700" }]}>{p.cast.name}</Text>
            </Pressable>
            <Sub>{`${KIND_LABEL[p.kind]}・${p.tracks.length}本・合計${formatDuration(p.durationMs)}`}</Sub>
          </View>

          <View style={{ flexDirection: "row", alignItems: "center", gap: theme.space(1.5) }}>
            {p.previewUrl && !allOwned ? (
              <>
                <IconButton
                  icon={status.playing ? "pause" : "play"}
                  label={status.playing ? "試聴を停止" : "無料で試聴（約1分）"}
                  onPress={togglePreview}
                  light
                  size={52}
                  iconSize={24}
                />
                <View style={{ flex: 1 }}>
                  <Text style={[s.body, { fontWeight: "700" }]}>{status.playing ? "試聴中" : "無料で試聴"}</Text>
                  <Sub>{status.playing && status.duration ? `残り${Math.max(0, Math.ceil(status.duration - status.currentTime))}秒` : "作品の一部を約1分"}</Sub>
                </View>
              </>
            ) : allOwned ? (
              <>
                <IconButton icon="play" label="再生する" onPress={() => play()} primary size={56} iconSize={26} />
                <View style={{ flex: 1 }}>
                  <Text style={[s.body, { fontWeight: "700" }]}>購入済み</Text>
                  <Sub>ライブラリからいつでも聴けます</Sub>
                </View>
              </>
            ) : (
              <View style={{ flex: 1 }} />
            )}
          </View>

          {tags.length ? (
            <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }} accessibilityLabel={`タグ：${tags.join("、")}`}>
              {tags.map((t) => (
                <View key={t} style={{ backgroundColor: "rgba(255,255,255,0.1)", borderRadius: 999, paddingHorizontal: 12, paddingVertical: 5 }}>
                  <Text style={[s.sub, { color: theme.text, fontWeight: "600" }]}>{`#${t}`}</Text>
                </View>
              ))}
            </View>
          ) : null}

          {p.description ? <Body style={{ color: theme.sub, lineHeight: 24 }}>{p.description}</Body> : null}

          <View style={{ gap: 2 }}>
            <Text style={[s.h2, { marginBottom: 4 }]} accessibilityRole="header">収録内容</Text>
            {p.tracks.map((t) => {
              const mine = owned.has(t.id);
              return (
                <View key={t.id} style={{ flexDirection: "row", gap: theme.space(1.5), minHeight: 60, alignItems: "center" }}>
                  <Text style={[s.sub, { width: 18, textAlign: "right" }]}>{String(t.position)}</Text>
                  <View style={{ flex: 1, gap: 2 }} accessible accessibilityLabel={`${t.position}、${t.title}、${formatDuration(t.durationMs)}${mine ? "、購入済み" : ""}`}>
                    <Text style={[s.body, { fontWeight: "600" }]} numberOfLines={2}>{t.title}</Text>
                    <View style={{ flexDirection: "row", alignItems: "center", gap: 4 }}>
                      {mine ? <Ionicons name="checkmark-circle" size={13} color={theme.accent} accessibilityElementsHidden importantForAccessibility="no" /> : null}
                      <Sub>{mine ? `購入済み・${formatDuration(t.durationMs)}` : formatDuration(t.durationMs)}</Sub>
                    </View>
                  </View>
                  {mine ? <IconButton icon="play-circle" label={`${t.title}を再生`} onPress={() => play(t.id)} iconSize={30} /> : null}
                </View>
              );
            })}
          </View>
          {p.kind === "story" ? <Sub>セットの収録内容は発売時に確定し、後から変わりません。</Sub> : null}

          {p.tracks.some((t) => t.chapters) ? (
            <View style={{ gap: theme.space(1) }}>
              <Text style={s.h2} accessibilityRole="header">内訳</Text>
              {p.tracks.map((t) => (t.chapters ? (
                <View key={t.id} style={{ gap: 4 }}>
                  {p.tracks.length > 1 ? <Text style={[s.body, { fontWeight: "700" }]}>{t.title}</Text> : null}
                  <ChapterList chapters={t.chapters} durationMs={t.durationMs} />
                </View>
              ) : null))}
              {p.kind === "sleep" ? <Sub>購入後はプレイヤーでチャプターごとに頭出しできます。スリープタイマーと組み合わせて使えます。</Sub> : null}
            </View>
          ) : null}
        </View>
      </ScrollView>

      <LinearGradient
        colors={["rgba(11,11,16,0)", theme.bg]}
        locations={[0, 0.35]}
        style={{ position: "absolute", left: 0, right: 0, bottom: 0, padding: theme.space(2), paddingTop: theme.space(4), paddingBottom: theme.space(2) + insets.bottom, gap: theme.space(1) }}
      >
        {ownedCount > 0 && !allOwned ? <Banner>{`このセットのうち${ownedCount}本は購入済みです。差額の精算はありません。`}</Banner> : null}
        {allOwned ? (
          <Button label="再生する" kind="light" onPress={() => play()} />
        ) : !p.purchasable ? (
          <Button label="現在販売していません" disabled onPress={() => undefined} />
        ) : !signedIn ? (
          <Button label="ログインして購入" onPress={() => router.push("/login")} accessibilityHint="購入にはログインが必要です" />
        ) : (
          <Button label="購入へ進む" onPress={() => router.push(`/purchase/${p.id}`)} accessibilityHint="価格を確認してから購入します" />
        )}
      </LinearGradient>
    </View>
  );
}
