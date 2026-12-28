import { photobookPageCount } from "@mimii/domain";
import { router, Stack, useFocusEffect } from "expo-router";
import { useCallback } from "react";
import { FlatList, Pressable, Text, View } from "react-native";
import { useAuth } from "../../src/auth";
import { Banner, Icon } from "../../src/components";
import { usePhotobookOffline } from "../../src/photobook-offline";
import { usePhotobooks } from "../../src/photobooks";
import { useConnectivity } from "../../src/prefs";
import { FONT_JP, theme } from "../../src/theme";
import { Artwork, goBack, ja, s, StateView, Sub } from "../../src/ui";

type Row = { productId: string; title: string; castName: string; pageCount: number; coverUrl: string | null; saved: boolean };

/**
 * L01 → 写真集 (PREMIUM, ADR-0018): the account's photobooks. Opened from the library tab.
 * Offline, only the photobooks saved on this device are listed (ADR-0026).
 */
export default function Photobooks() {
  const { signedIn } = useAuth();
  const books = usePhotobooks(signedIn);
  const offline = usePhotobookOffline();
  const net = useConnectivity();
  useFocusEffect(useCallback(() => void books.reload(), [books.reload]));
  const savedIds = new Set(offline.books.filter((b) => b.status === "done").map((b) => b.productId));
  const rows: Row[] = net.online
    ? books.items.map((b) => ({ productId: b.productId, title: b.title, castName: b.cast.name, pageCount: b.pageCount, coverUrl: b.coverUrl, saved: savedIds.has(b.productId) }))
    : offline.books.filter((b) => b.status === "done").map((b) => ({
      productId: b.productId, title: b.title, castName: b.castName, pageCount: photobookPageCount(b.photos.filter((p) => p.available)), coverUrl: null, saved: true,
    }));
  const banner = !net.online
    ? offline.supported ? "オフラインです。この端末に保存した写真集だけ表示しています。" : "写真集はオンラインのときに表示できます。"
    : undefined;
  return (
    <>
      <Stack.Screen options={{ title: "写真集" }} />
      <FlatList
        style={s.screen}
        contentContainerStyle={{ padding: theme.space(2), gap: theme.space(1), paddingBottom: 140 }}
        data={rows}
        keyExtractor={(b) => b.productId}
        ListHeaderComponent={banner ? <Banner tone="warn">{banner}</Banner> : undefined}
        ListEmptyComponent={
          !net.online
            ? <StateView empty={offline.supported ? "この端末に保存した写真集はありません。\nオンラインのときに写真集を開いて「この端末に保存」を押すと、オフラインでも見られます。" : undefined} />
            // Feature off: the same grey notice with 「戻る」 as the viewer and the bonus screen (A68).
            : <StateView loading={books.loading} error={books.error} empty={books.enabled ? "購入した写真集はまだありません。" : "写真集は現在利用できません。"} onRetry={() => void books.reload()} action={books.enabled ? undefined : { label: "戻る", onPress: goBack }} />
        }
        renderItem={({ item }) => (
          <Pressable
            style={({ pressed }) => [s.card, { flexDirection: "row", alignItems: "center", gap: theme.space(1.5), opacity: pressed ? 0.75 : 1 }]}
            onPress={() => router.push({ pathname: "/photobooks/[id]", params: { id: item.productId } })}
            accessibilityRole="button"
            accessibilityLabel={`${item.title}、${item.castName}、${item.pageCount}ページ${item.saved ? "、この端末に保存済み" : ""}`}
            accessibilityHint="写真集を開きます"
          >
            <Artwork uri={item.coverUrl} size={72} height={108} label="" seed={item.title} kind="photobook" />
            <View style={{ flex: 1, gap: 2 }}>
              <Text style={s.rowTitle} numberOfLines={2}>{ja(item.title)}</Text>
              <Sub>{`${item.castName}・${item.pageCount}ページ`}</Sub>
              {item.saved ? (
                <View style={{ flexDirection: "row", alignItems: "center", gap: 4 }}>
                  <Icon name="checkmark-circle" size={14} color={theme.accent} />
                  <Text style={[s.sub, { fontFamily: FONT_JP, fontSize: 12 }]}>保存済み</Text>
                </View>
              ) : null}
            </View>
            <Icon name="chevron-forward" size={20} color={theme.sub} />
          </Pressable>
        )}
      />
    </>
  );
}
