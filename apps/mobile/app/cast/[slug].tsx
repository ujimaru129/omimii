import { router, Stack, useLocalSearchParams } from "expo-router";
import { useState } from "react";
import { FlatList, Share, Text, View } from "react-native";
import { api } from "../../src/api";
import { useAuth } from "../../src/auth";
import { config } from "../../src/config";
import { errorMessage, useAsync } from "../../src/hooks";
import { theme } from "../../src/theme";
import { Artwork, Body, Button, H1, ProductRow, s, StateView, Sub } from "../../src/ui";

/** C01 キャスト: photo, name, profile, follow, on-sale works (delisted ones are excluded by the API), share URL. */
export default function CastScreen() {
  const { slug } = useLocalSearchParams<{ slug: string }>();
  const { signedIn } = useAuth();
  const data = useAsync(() => api.cast(String(slug)), [slug, signedIn]);
  const [following, setFollowing] = useState<boolean | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const c = data.data;

  if (!c) {
    return (
      <View style={s.screen}>
        <Stack.Screen options={{ title: "" }} />
        <StateView loading={data.loading} error={data.error} onRetry={data.reload} />
      </View>
    );
  }
  const isFollowing = following ?? c.following;
  const url = `${config.webBaseUrl}/casts/${c.slug}`;

  async function toggleFollow() {
    if (!signedIn || !c) return router.push("/login");
    setBusy(true);
    setError(null);
    try {
      if (isFollowing) await api.unfollow(c.id);
      else await api.follow(c.id, false);
      setFollowing(!isFollowing);
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <FlatList
      style={s.screen}
      contentContainerStyle={s.pad}
      data={c.products}
      keyExtractor={(p) => p.id}
      ListHeaderComponent={
        <View style={{ gap: theme.space(2) }}>
          <Stack.Screen options={{ title: c.name }} />
          <View style={{ alignItems: "center" }}>
            <Artwork uri={c.imageUrl} size={200} label={`${c.name}の写真`} seed={c.name} />
          </View>
          <H1>{c.name}</H1>
          {c.bio ? <Body>{c.bio}</Body> : null}
          <View style={{ flexDirection: "row", gap: theme.space(1) }}>
            <Button
              style={{ flex: 1 }}
              label={!signedIn ? "ログインして推し登録" : isFollowing ? "✓ 推し登録中" : "推し登録"}
              kind={isFollowing ? "secondary" : "primary"}
              {...(isFollowing ? { accessibilityHint: "タップで推し登録を解除します" } : {})}
              busy={busy}
              onPress={() => void toggleFollow()}
            />
            <Button label="共有" kind="secondary" onPress={() => void Share.share({ message: `${c.name} ${url}`, url })} />
          </View>
          {error ? <Text style={{ color: theme.error }} accessibilityLiveRegion="polite">{error}</Text> : null}
          <Sub>作品</Sub>
        </View>
      }
      ListEmptyComponent={<StateView empty="販売中の作品はありません。" />}
      renderItem={({ item }) => <ProductRow item={item} onPress={() => router.push(`/product/${item.id}`)} />}
    />
  );
}
