import { useAudioPlayer, useAudioPlayerStatus } from "expo-audio";
import { router, Stack, useLocalSearchParams } from "expo-router";
import { useEffect } from "react";
import { Pressable, ScrollView, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { api } from "../../src/api";
import { useAuth } from "../../src/auth";
import { formatDuration, KIND_LABEL } from "../../src/format";
import { useAsync } from "../../src/hooks";
import { theme } from "../../src/theme";
import { Artwork, Body, Button, Card, H1, s, StateView, Sub } from "../../src/ui";

/**
 * P01 商品詳細: image, title, cast, total length/tags, free preview, track list, fixed purchase CTA.
 * - The preview is the independent short file from the public bucket; full audio is never used here.
 * - App prices must come from the store SDK, so no price is shown until store billing is wired up
 *   (sprint 4). Purchase availability uses the server state (purchasable/owned).
 */
export default function ProductScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const { signedIn } = useAuth();
  const data = useAsync(() => api.product(String(id)), [id, signedIn]);
  const p = data.data;
  const insets = useSafeAreaInsets();

  const preview = useAudioPlayer(null);
  const status = useAudioPlayerStatus(preview);
  useEffect(() => {
    if (status.didJustFinish) void preview.seekTo(0);
  }, [status.didJustFinish, preview]);
  function togglePreview() {
    if (!p?.previewUrl) return;
    if (status.playing) return preview.pause();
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
  const allOwned = p.tracks.length > 0 && p.tracks.every((t) => owned.has(t.id));
  const someOwned = !allOwned && owned.size > 0;
  const tags = [...new Set(p.tracks.flatMap((t) => t.tags))];

  return (
    <View style={s.screen}>
      <Stack.Screen options={{ title: p.title }} />
      <ScrollView contentContainerStyle={[s.pad, { paddingBottom: 120 + insets.bottom }]}>
        <View style={{ alignItems: "center" }}>
          <Artwork uri={p.artworkUrl} size={280} label={`${p.title}のジャケット`} />
        </View>
        <H1>{p.title}</H1>
        <Pressable accessibilityRole="link" accessibilityLabel={`出演：${p.cast.name}`} onPress={() => router.push(`/cast/${p.cast.slug}`)} style={{ minHeight: 44, justifyContent: "center" }}>
          <Text style={[s.body, { color: theme.accent }]}>{p.cast.name}</Text>
        </Pressable>
        <Sub>{`${KIND_LABEL[p.kind]}・${p.tracks.length}本・合計${formatDuration(p.durationMs)}`}</Sub>
        {tags.length ? <Sub>{tags.map((t) => `#${t}`).join(" ")}</Sub> : null}
        {p.description ? <Body>{p.description}</Body> : null}

        {p.previewUrl ? (
          <Button
            label={status.playing ? "試聴を停止" : "無料で試聴"}
            kind="secondary"
            busy={status.isBuffering && !status.playing}
            accessibilityHint="作品の一部を再生します"
            onPress={togglePreview}
          />
        ) : null}

        <Card>
          <Text style={[s.body, { fontWeight: "700" }]} accessibilityRole="header">収録内容</Text>
          {p.tracks.map((t) => (
            <View key={t.id} style={{ flexDirection: "row", gap: theme.space(1), minHeight: 40, alignItems: "center" }}
              accessible accessibilityLabel={`${t.position}、${t.title}、${formatDuration(t.durationMs)}${owned.has(t.id) ? "、購入済み" : ""}`}>
              <Sub>{String(t.position)}</Sub>
              <Text style={[s.body, { flex: 1 }]} numberOfLines={2}>{t.title}</Text>
              <Sub>{owned.has(t.id) ? `購入済み・${formatDuration(t.durationMs)}` : formatDuration(t.durationMs)}</Sub>
            </View>
          ))}
        </Card>
        {p.kind === "story" ? <Sub>セットの収録内容は発売時に確定し、後から変わりません。</Sub> : null}
      </ScrollView>

      <View style={{ position: "absolute", left: 0, right: 0, bottom: 0, padding: theme.space(2), paddingBottom: theme.space(2) + insets.bottom, backgroundColor: theme.bg, borderTopWidth: 1, borderTopColor: theme.border, gap: theme.space(1) }}>
        {someOwned ? (
          <Text style={[s.sub, { color: theme.text }]} accessibilityLiveRegion="polite">
            {`このセットのうち${owned.size}本は購入済みです。差額の精算はなく、セット価格での購入になります。`}
          </Text>
        ) : null}
        <PurchaseCta allOwned={allOwned} purchasable={p.purchasable} signedIn={signedIn} />
      </View>
    </View>
  );
}

function PurchaseCta({ allOwned, purchasable, signedIn }: { allOwned: boolean; purchasable: boolean; signedIn: boolean }) {
  if (allOwned) return <Button label="購入済み・ライブラリで聴く" onPress={() => router.push("/library")} />;
  if (!purchasable) return <Button label="現在販売していません" disabled onPress={() => undefined} />;
  if (!signedIn) return <Button label="ログインして購入" onPress={() => router.push("/login")} />;
  return (
    <>
      <Button label="購入（準備中）" disabled onPress={() => undefined} />
      <Sub>価格はストアから取得して表示します。ストア決済の連携後に購入できるようになります。</Sub>
    </>
  );
}
