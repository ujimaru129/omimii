import { photobookPageCount } from "@mimii/domain";
import { router } from "expo-router";
import { Pressable, Text, View } from "react-native";
import { Icon } from "./components";
import { usePhotobookOffline } from "./photobook-offline";
import { usePhotobooks } from "./photobooks";
import { useConnectivity } from "./prefs";
import { theme } from "./theme";
import { Artwork, ja, s } from "./ui";

export type PhotobookRowData = { productId: string; title: string; castName: string; pageCount: number; coverUrl: string | null; saved: boolean };

/**
 * The account's photobooks as rows (Library → 写真集, and /photobooks). Offline, only the photobooks
 * saved on this device (ADR-0026).
 */
export function usePhotobookRows(signedIn: boolean) {
  const books = usePhotobooks(signedIn);
  const offline = usePhotobookOffline();
  const net = useConnectivity();
  const savedIds = new Set(offline.books.filter((b) => b.status === "done").map((b) => b.productId));
  const rows: PhotobookRowData[] = net.online
    ? books.items.map((b) => ({ productId: b.productId, title: b.title, castName: b.cast.name, pageCount: b.pageCount, coverUrl: b.coverUrl, saved: savedIds.has(b.productId) }))
    : offline.books.filter((b) => b.status === "done").map((b) => ({
      productId: b.productId, title: b.title, castName: b.castName, pageCount: photobookPageCount(b.photos.filter((p) => p.available)), coverUrl: null, saved: true,
    }));
  return { books, offline, online: net.online, rows };
}

/** One photobook: the cover upright (48 × 72, radius 2), title 15, 「キャスト ・ 48ページ」, saved mark, a rule. */
export function PhotobookRow({ item }: { item: PhotobookRowData }) {
  return (
    <Pressable
      style={({ pressed }) => [s.listRow, { gap: 14, backgroundColor: pressed ? theme.hover : "transparent" }]}
      onPress={() => router.push({ pathname: "/photobooks/[id]", params: { id: item.productId } })}
      accessibilityRole="button"
      accessibilityLabel={`${item.title}、${item.castName}、${item.pageCount}ページ${item.saved ? "、この端末に保存済み" : ""}`}
      accessibilityHint="写真集を開きます"
    >
      <Artwork uri={item.coverUrl} size={48} height={72} label="" seed={item.title} kind="photobook" style={{ borderRadius: 2 }} />
      <View style={{ flex: 1, gap: 2 }}>
        <Text style={s.rowTitle} numberOfLines={2}>{ja(item.title)}</Text>
        <Text style={s.sub} numberOfLines={1}>{`${ja(item.castName)} ・ ${item.pageCount}ページ${item.saved ? " ・ 保存済み" : ""}`}</Text>
      </View>
      <Icon name="chevron-forward" size={16} color={theme.sub} />
    </Pressable>
  );
}
