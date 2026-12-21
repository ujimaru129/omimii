import { jacketTone } from "@mimii/domain";
import { router, Stack, useLocalSearchParams } from "expo-router";
import { useState } from "react";
import { FlatList, Share, Text, useWindowDimensions, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { api } from "../../src/api";
import { useAuth } from "../../src/auth";
import { IconButton } from "../../src/components";
import { config } from "../../src/config";
import { errorMessage, useAsync } from "../../src/hooks";
import { Glow, glowColorFor } from "../../src/glass";
import { theme } from "../../src/theme";
import { Artwork, Body, Button, Eyebrow, FloatingHeader, FROSTED_HEADER_H, ja, ProductRow, s, StateView } from "../../src/ui";

/**
 * C01 キャスト: photo, name, profile, follow, on-sale works (delisted ones are excluded by the API), share URL.
 * A+ (ADR-0042): the glow behind the top, the round photo, the name centred, glass round buttons.
 */
export default function CastScreen() {
  const { slug } = useLocalSearchParams<{ slug: string }>();
  const { signedIn } = useAuth();
  const data = useAsync(() => api.cast(String(slug)), [slug, signedIn]);
  const [following, setFollowing] = useState<boolean | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const c = data.data;
  const insets = useSafeAreaInsets();
  const { width } = useWindowDimensions();

  if (!c) {
    return (
      <View style={[s.screen, { paddingTop: insets.top + FROSTED_HEADER_H }]}>
        <Stack.Screen options={{ title: "" }} />
        <StateView loading={data.loading} error={data.error} onRetry={data.reload} onHome={() => router.replace("/")} />
        <FloatingHeader />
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
    <View style={s.screen}>
    <FlatList
      style={s.screen}
      contentContainerStyle={{ paddingBottom: theme.space(6) + insets.bottom }}
      data={c.products}
      keyExtractor={(p) => p.id}
      ListHeaderComponent={
        <View>
          <Glow color={glowColorFor(Boolean(c.imageUrl), jacketTone(c.name).glow)} x={-width * 0.45} y={-160} width={width * 1.9} height={640} opacity={0.36} />
          <View style={{ paddingTop: headerTop, paddingHorizontal: theme.space(2.5), gap: theme.space(2), paddingBottom: theme.space(1) }}>
            <View style={{ alignItems: "center" }}>
              <Artwork uri={c.imageUrl} size={152} label={`${c.name}の写真`} seed={c.name} round />
            </View>
            <View style={{ gap: 4, alignItems: "center" }}>
              <Eyebrow>キャスト</Eyebrow>
              <Text style={[s.display, { textAlign: "center" }]} accessibilityRole="header" accessibilityLabel={c.name}>{ja(c.name)}</Text>
              <Text style={[s.sub, { color: theme.muted }]}>{`販売中の作品 ${c.products.length}件`}</Text>
            </View>
            <View style={{ flexDirection: "row", gap: theme.space(1), alignItems: "center", justifyContent: "center" }}>
              {/* Liked = accent fill with a filled heart; not yet = glass with an outline heart (A15). */}
              <Button
                label={!signedIn ? "ログインして Like" : isFollowing ? "Liked" : "Like"}
                kind={signedIn && isFollowing ? "primary" : "secondary"}
                icon={signedIn && isFollowing ? "heart" : "heart-outline"}
                {...(signedIn && isFollowing ? { accessibilityHint: "タップで Like を取り消します" } : {})}
                {...(signedIn ? { accessibilityState: { selected: isFollowing } } : {})}
                busy={busy}
                onPress={() => void toggleFollow()}
              />
              <IconButton icon="share-outline" label="共有" onPress={() => void Share.share({ message: `${c.name} ${url}`, url })} iconSize={20} size={48} glass />
            </View>
            {error ? <Text style={[s.sub, { color: theme.error, textAlign: "center" }]} accessibilityLiveRegion="polite">{error}</Text> : null}
            {c.bio ? <Body style={{ fontSize: 13, lineHeight: 22, color: theme.soft }}>{c.bio}</Body> : null}
            <Text style={[s.h2, { marginTop: theme.space(2) }]} accessibilityRole="header">作品</Text>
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
    <FloatingHeader />
    </View>
  );
}
