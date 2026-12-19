import { router, Stack, useLocalSearchParams } from "expo-router";
import { useState } from "react";
import { FlatList, Share, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { api } from "../../src/api";
import { useAuth } from "../../src/auth";
import { IconButton } from "../../src/components";
import { config } from "../../src/config";
import { errorMessage, useAsync } from "../../src/hooks";
import { theme } from "../../src/theme";
import { Artwork, Body, Button, Eyebrow, FROSTED_HEADER_H, ja, ProductRow, s, StateView, Sub } from "../../src/ui";

/** C01 キャスト: photo, name, profile, follow, on-sale works (delisted ones are excluded by the API), share URL. */
export default function CastScreen() {
  const { slug } = useLocalSearchParams<{ slug: string }>();
  const { signedIn } = useAuth();
  const data = useAsync(() => api.cast(String(slug)), [slug, signedIn]);
  const [following, setFollowing] = useState<boolean | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const c = data.data;
  const insets = useSafeAreaInsets();

  if (!c) {
    return (
      <View style={[s.screen, { paddingTop: insets.top + FROSTED_HEADER_H }]}>
        <Stack.Screen options={{ title: "" }} />
        <StateView loading={data.loading} error={data.error} onRetry={data.reload} onHome={() => router.replace("/")} />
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

  const headerTop = insets.top + FROSTED_HEADER_H + theme.space(1);

  return (
    <FlatList
      style={s.screen}
      contentContainerStyle={{ paddingBottom: theme.space(6) + insets.bottom }}
      data={c.products}
      keyExtractor={(p) => p.id}
      ListHeaderComponent={
        <View>
          <View style={{ paddingTop: headerTop, paddingHorizontal: theme.space(2.5), gap: theme.space(2), paddingBottom: theme.space(1) }}>
            <View style={{ alignItems: "center" }}>
              <Artwork uri={c.imageUrl} size={152} label={`${c.name}の写真`} seed={c.name} round />
            </View>
            <View style={{ gap: 4 }}>
              <Eyebrow>キャスト</Eyebrow>
              <Text style={s.display} accessibilityRole="header" accessibilityLabel={c.name}>{ja(c.name)}</Text>
              <Sub>{`販売中の作品 ${c.products.length}件`}</Sub>
            </View>
            <View style={{ flexDirection: "row", gap: theme.space(1), alignItems: "center" }}>
              {/* Followed = ink fill with a check; not yet = outline (A15). */}
              <Button
                label={!signedIn ? "ログインして推し登録" : isFollowing ? "推し登録中" : "推し登録"}
                kind={signedIn && isFollowing ? "primary" : "secondary"}
                {...(signedIn && isFollowing ? { icon: "checkmark" as const, accessibilityHint: "タップで推し登録を解除します" } : {})}
                {...(signedIn ? { accessibilityState: { selected: isFollowing } } : {})}
                busy={busy}
                onPress={() => void toggleFollow()}
              />
              <IconButton icon="share-outline" label="共有" onPress={() => void Share.share({ message: `${c.name} ${url}`, url })} iconSize={24} />
            </View>
            {error ? <Text style={{ color: theme.error }} accessibilityLiveRegion="polite">{error}</Text> : null}
            {c.bio ? <Body style={{ lineHeight: 25 }}>{c.bio}</Body> : null}
            <View style={[s.rule, { marginTop: theme.space(1) }]} />
            <Text style={s.h2} accessibilityRole="header">作品</Text>
          </View>
        </View>
      }
      ListEmptyComponent={<StateView empty="販売中の作品はありません。" />}
      renderItem={({ item }) => (
        <View style={{ paddingHorizontal: theme.space(2.5) }}>
          <ProductRow item={item} onPress={() => router.push(`/product/${item.id}`)} />
        </View>
      )}
    />
  );
}
