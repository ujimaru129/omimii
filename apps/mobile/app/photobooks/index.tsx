import { Stack, useFocusEffect } from "expo-router";
import { useCallback } from "react";
import { FlatList } from "react-native";
import { useAuth } from "../../src/auth";
import { Banner } from "../../src/components";
import { PhotobookRow, usePhotobookRows } from "../../src/photobook-rows";
import { theme } from "../../src/theme";
import { goBack, s, StateView } from "../../src/ui";

/**
 * 写真集 (PREMIUM, ADR-0018): the account's photobooks as rows (A 白). Library shows the same list
 * under its 「写真集」 segment; this screen stays for links into it.
 * Offline, only the photobooks saved on this device are listed (ADR-0026).
 */
export default function Photobooks() {
  const { signedIn } = useAuth();
  const { books, offline, online, rows } = usePhotobookRows(signedIn);
  useFocusEffect(useCallback(() => void books.reload(), [books.reload]));
  const banner = !online
    ? offline.supported ? "オフラインです。この端末に保存した写真集だけ表示しています。" : "写真集はオンラインのときに表示できます。"
    : undefined;
  return (
    <>
      <Stack.Screen options={{ title: "写真集" }} />
      <FlatList
        style={s.screen}
        contentContainerStyle={{ paddingHorizontal: theme.space(2.5), paddingTop: theme.space(1), paddingBottom: 140 }}
        data={rows}
        keyExtractor={(b) => b.productId}
        ListHeaderComponent={banner ? <Banner tone="warn">{banner}</Banner> : undefined}
        ListEmptyComponent={
          !online
            ? <StateView empty={offline.supported ? "この端末に保存した写真集はありません。\nオンラインのときに写真集を開いて「この端末に保存」を押すと、オフラインでも見られます。" : undefined} />
            // Feature off: the same grey notice with 「戻る」 as the viewer and the bonus screen (A68).
            : <StateView loading={books.loading} error={books.error} empty={books.enabled ? "購入した写真集はまだありません。" : "写真集は現在利用できません。"} onRetry={() => void books.reload()} action={books.enabled ? undefined : { label: "戻る", onPress: goBack }} />
        }
        renderItem={({ item }) => <PhotobookRow item={item} />}
      />
    </>
  );
}
