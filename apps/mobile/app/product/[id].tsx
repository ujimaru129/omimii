import { formatDuration, KIND_LABEL, type ProductDetail } from "@mimii/domain";
import { useAudioPlayer, useAudioPlayerStatus } from "expo-audio";
import { router, Stack, useFocusEffect, useLocalSearchParams } from "expo-router";
import { useCallback, useEffect } from "react";
import { Pressable, ScrollView, Text, useWindowDimensions, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { api } from "../../src/api";
import { useAuth } from "../../src/auth";
import { Banner, IconButton } from "../../src/components";
import { useAsync } from "../../src/hooks";
import { type QueueItem, usePlayer } from "../../src/player";
import { theme } from "../../src/theme";
import { Artwork, Body, Button, Card, H1, s, StateView, Sub } from "../../src/ui";

/**
 * P01 商品詳細: image, title, cast, total length/tags, free preview, track list, fixed CTA.
 * - The preview is the independent short file from the public bucket; full audio is never used here.
 * - App prices come from the store SDK on B01, never from our API.
 */
function queueOf(p: ProductDetail, owned: Set<string>): QueueItem[] {
  return p.tracks
    .filter((t) => owned.has(t.id))
    .map((t) => ({ trackId: t.id, title: t.title, castName: p.cast.name, artworkUrl: p.artworkUrl, durationMs: t.durationMs }));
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
  useEffect(() => {
    if (status.didJustFinish) void preview.seekTo(0);
  }, [status.didJustFinish, preview]);
  useEffect(() => () => preview.pause(), [preview]);

  function togglePreview() {
    if (!p?.previewUrl) return;
    if (status.playing) return preview.pause();
    if (player.playing) player.toggle(); // never play over the main player
    if (!status.isLoaded) preview.replace({ uri: p.previewUrl });
    preview.play();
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

  return (
    <View style={s.screen}>
      <Stack.Screen options={{ title: "" }} />
      <ScrollView contentContainerStyle={[s.pad, { paddingBottom: 140 + insets.bottom }]}>
        <View style={{ alignItems: "center", paddingVertical: theme.space(1) }}>
          <Artwork uri={p.artworkUrl} size={Math.min(width - theme.space(8), 300)} label={`${p.title}のジャケット`} seed={p.title} />
        </View>
        <View style={{ gap: 6 }}>
          <H1>{p.title}</H1>
          <Pressable accessibilityRole="link" accessibilityLabel={`出演：${p.cast.name}`} onPress={() => router.push(`/cast/${p.cast.slug}`)} style={{ minHeight: 44, justifyContent: "center", alignSelf: "flex-start" }}>
            <Text style={[s.body, { color: theme.accent }]}>{`${p.cast.name} ›`}</Text>
          </Pressable>
          <Sub>{`${KIND_LABEL[p.kind]}・${p.tracks.length}本・合計${formatDuration(p.durationMs)}`}</Sub>
          {tags.length ? (
            <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }} accessibilityLabel={`タグ：${tags.join("、")}`}>
              {tags.map((t) => (
                <View key={t} style={{ backgroundColor: theme.card, borderRadius: 8, paddingHorizontal: 8, paddingVertical: 3 }}>
                  <Text style={s.sub}>{`#${t}`}</Text>
                </View>
              ))}
            </View>
          ) : null}
        </View>

        {p.previewUrl && !allOwned ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={status.playing ? "試聴を停止" : "無料で試聴（約1分）"}
            onPress={togglePreview}
            style={{ flexDirection: "row", alignItems: "center", gap: theme.space(1.5), backgroundColor: theme.card, borderRadius: theme.radius, padding: theme.space(1.5) }}
          >
            <View style={{ width: 44, height: 44, borderRadius: 22, backgroundColor: theme.accent, alignItems: "center", justifyContent: "center" }}>
              <Text style={{ color: theme.onAccent, fontSize: 16, fontWeight: "700" }} importantForAccessibility="no">{status.playing ? "❚❚" : "▶"}</Text>
            </View>
            <View style={{ flex: 1 }}>
              <Text style={s.body}>{status.playing ? "試聴中" : "無料で試聴"}</Text>
              <Sub>{status.playing && status.duration ? `残り${Math.max(0, Math.ceil(status.duration - status.currentTime))}秒` : "作品の一部を約1分お聴きいただけます"}</Sub>
            </View>
          </Pressable>
        ) : null}

        {p.description ? <Body style={{ color: theme.sub, lineHeight: 24 }}>{p.description}</Body> : null}

        <Card>
          <Text style={[s.body, { fontWeight: "700" }]} accessibilityRole="header">収録内容</Text>
          {p.tracks.map((t) => {
            const mine = owned.has(t.id);
            return (
              <View key={t.id} style={{ flexDirection: "row", gap: theme.space(1), minHeight: theme.minTap, alignItems: "center" }}>
                <Text style={[s.sub, { width: 18 }]}>{String(t.position)}</Text>
                <View style={{ flex: 1 }} accessible accessibilityLabel={`${t.position}、${t.title}、${formatDuration(t.durationMs)}${mine ? "、購入済み" : ""}`}>
                  <Text style={s.body} numberOfLines={2}>{t.title}</Text>
                  <Sub>{mine ? `購入済み・${formatDuration(t.durationMs)}` : formatDuration(t.durationMs)}</Sub>
                </View>
                {mine ? <IconButton glyph="▶" label={`${t.title}を再生`} onPress={() => play(t.id)} /> : null}
              </View>
            );
          })}
        </Card>
        {p.kind === "story" ? <Sub>セットの収録内容は発売時に確定し、後から変わりません。</Sub> : null}
      </ScrollView>

      <View style={{ position: "absolute", left: 0, right: 0, bottom: 0, padding: theme.space(2), paddingBottom: theme.space(2) + insets.bottom, backgroundColor: theme.bg, borderTopWidth: 1, borderTopColor: theme.border, gap: theme.space(1) }}>
        {ownedCount > 0 && !allOwned ? <Banner>{`このセットのうち${ownedCount}本は購入済みです。差額の精算はありません。`}</Banner> : null}
        {allOwned ? (
          <Button label="▶ 再生する" onPress={() => play()} />
        ) : !p.purchasable ? (
          <Button label="現在販売していません" disabled onPress={() => undefined} />
        ) : !signedIn ? (
          <Button label="ログインして購入" onPress={() => router.push("/login")} accessibilityHint="購入にはログインが必要です" />
        ) : (
          <Button label="購入へ進む" onPress={() => router.push(`/purchase/${p.id}`)} accessibilityHint="価格を確認してから購入します" />
        )}
      </View>
    </View>
  );
}
