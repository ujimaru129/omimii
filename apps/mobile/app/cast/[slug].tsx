import { Ionicons } from "@expo/vector-icons";
import { type CatalogItem, isPhotobookKind } from "@mimii/domain";
import { router, Stack, useLocalSearchParams } from "expo-router";
import { useState } from "react";
import { ActivityIndicator, FlatList, Pressable, ScrollView, Share, Text, useWindowDimensions, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { api } from "../../src/api";
import { useAuth } from "../../src/auth";
import { config } from "../../src/config";
import { fillStyle } from "../../src/glass";
import { errorMessage, useAsync } from "../../src/hooks";
import { FONT_JP, FONT_JP_BOLD, theme } from "../../src/theme";
import { Artwork, FloatingHeader, FROSTED_HEADER_H, ja, ProductTile, s, SectionHead, StateView } from "../../src/ui";

/**
 * C01 キャスト (A 白, ADR-0048 §5): the photo at the full width (square; without one the paper
 * silhouette), the name (24 / 700), 「作品 12」, Like (ink pill; Liked = fill) and share, the profile
 * (13, #333), then the works as shelves 「音声 ›」 and 「写真集 ›」 (to Search with this cast).
 * On-sale works only (delisted ones are excluded by the API).
 */
export default function CastScreen() {
  const { slug } = useLocalSearchParams<{ slug: string }>();
  const { signedIn } = useAuth();
  const data = useAsync(() => api.cast(String(slug)), [slug, signedIn]);
  const [following, setFollowing] = useState<boolean | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pastPhoto, setPastPhoto] = useState(false);
  const c = data.data;
  const insets = useSafeAreaInsets();
  const { width } = useWindowDimensions();

  if (!c) {
    return (
      <View style={[s.screen, { paddingTop: insets.top + FROSTED_HEADER_H }]}>
        <Stack.Screen options={{ title: "" }} />
        <StateView loading={data.loading} error={data.error} onRetry={data.reload} onHome={() => router.replace("/")} />
        <FloatingHeader solid />
      </View>
    );
  }
  const isFollowing = following ?? c.following;
  const url = `${config.webBaseUrl}/casts/${c.slug}`;
  const photo = Math.min(width, 600);
  const audio = c.products.filter((p) => !isPhotobookKind(p.kind) || p.kind === "premium");
  const books = c.products.filter((p) => isPhotobookKind(p.kind));
  const toSearch = (kind?: string) => router.navigate({ pathname: "/search", params: { cast: c.slug, ...(kind ? { kind } : {}) } });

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

  const likeLabel = !signedIn ? "ログインして Like" : isFollowing ? "Liked" : "Like";
  const liked = signedIn && isFollowing;

  return (
    <View style={s.screen}>
      <Stack.Screen options={{ title: "" }} />
      <ScrollView
        contentContainerStyle={{ paddingBottom: theme.space(6) + insets.bottom }}
        onScroll={(e) => {
          const past = e.nativeEvent.contentOffset.y > photo - insets.top - 40;
          if (past !== pastPhoto) setPastPhoto(past);
        }}
        scrollEventThrottle={64}
      >
        <View style={{ alignSelf: "center" }}>
          <Artwork uri={c.imageUrl} size={photo} label={`${c.name}の写真`} seed={c.name} kind="cast" style={{ borderRadius: 0 }} />
        </View>
        <View style={{ paddingHorizontal: theme.space(2.5), paddingTop: 18, gap: 4 }}>
          <Text style={{ fontFamily: FONT_JP_BOLD, fontSize: 24, lineHeight: 32, color: theme.text }} accessibilityRole="header" accessibilityLabel={c.name}>{ja(c.name)}</Text>
          <Text style={s.sub}>{`作品 ${c.products.length}`}</Text>
          <View style={{ flexDirection: "row", gap: 10, alignItems: "center", marginTop: 12 }}>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={likeLabel}
              {...(liked ? { accessibilityHint: "タップで Like を取り消します" } : {})}
              {...(signedIn ? { accessibilityState: { selected: isFollowing, busy } } : {})}
              disabled={busy}
              onPress={() => void toggleFollow()}
              hitSlop={4}
              style={({ pressed }) => ({
                height: 36, paddingHorizontal: 18, borderRadius: 18, flexDirection: "row", alignItems: "center", gap: 6,
                backgroundColor: liked ? theme.fill : theme.text, opacity: pressed ? 0.8 : 1,
              })}
            >
              {busy ? <ActivityIndicator size="small" color={liked ? theme.text : "#FFFFFF"} /> : (
                <Ionicons name={liked ? "heart" : "heart-outline"} size={15} color={liked ? theme.text : "#FFFFFF"} accessibilityElementsHidden importantForAccessibility="no" />
              )}
              <Text style={{ fontFamily: FONT_JP_BOLD, fontSize: 13, color: liked ? theme.text : "#FFFFFF" }}>{likeLabel}</Text>
            </Pressable>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="共有"
              onPress={() => void Share.share({ message: `${c.name} ${url}`, url })}
              hitSlop={4}
              style={({ pressed }) => ({ width: 36, height: 36, borderRadius: 18, ...fillStyle, alignItems: "center", justifyContent: "center", opacity: pressed ? 0.7 : 1 })}
            >
              <Ionicons name="share-outline" size={17} color={theme.text} accessibilityElementsHidden importantForAccessibility="no" />
            </Pressable>
          </View>
          {error ? <Text style={[s.sub, { color: theme.error }]} accessibilityLiveRegion="polite">{error}</Text> : null}
          {c.bio ? <Text style={{ marginTop: 14, fontFamily: FONT_JP, fontSize: 13, lineHeight: 23, color: theme.soft }}>{ja(c.bio)}</Text> : null}
        </View>

        {c.products.length ? null : <StateView empty="販売中の作品はありません。" />}
        <Shelf title="音声" items={audio} onMore={() => toSearch()} />
        <Shelf title="写真集" items={books} onMore={() => toSearch("photobook")} />
      </ScrollView>
      <FloatingHeader solid={pastPhoto} />
    </View>
  );
}

function Shelf({ title, items, onMore }: { title: string; items: CatalogItem[]; onMore: () => void }) {
  if (!items.length) return null;
  return (
    <View style={{ paddingTop: 32 }}>
      <SectionHead title={title} onPress={onMore} />
      <FlatList
        horizontal
        data={items}
        keyExtractor={(x) => x.id}
        showsHorizontalScrollIndicator={false}
        contentContainerStyle={{ gap: 12, paddingHorizontal: theme.space(2.5), alignItems: "flex-start" }}
        renderItem={({ item }) => <ProductTile item={item} onPress={() => router.push(`/product/${item.id}`)} />}
      />
    </View>
  );
}
