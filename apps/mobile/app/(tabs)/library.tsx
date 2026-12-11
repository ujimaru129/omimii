import type { LibraryItem } from "@mimii/domain";
import { router, useFocusEffect } from "expo-router";
import { useCallback, useState } from "react";
import { FlatList, Text, View } from "react-native";
import { api } from "../../src/api";
import { useAuth } from "../../src/auth";
import { formatClock, formatDuration } from "../../src/format";
import { usePaged } from "../../src/hooks";
import { theme } from "../../src/theme";
import { Artwork, Chip, LoginPrompt, s, StateView, Sub } from "../../src/ui";

/**
 * L01 ライブラリ: purchased tracks with grant state, newest purchase or recently played first.
 * The list never holds media URLs; playback asks for a ticket each time (sprint 3 player).
 * Offline display and downloads come with the download manager (sprint 5).
 */
const GRANT_LABEL: Record<LibraryItem["grant"], string | null> = {
  active: null,
  revoked: "返金済みのため再生できません",
  blocked: "権利者の都合により再生を停止しています",
};

export default function Library() {
  const { signedIn, ready } = useAuth();
  const [sort, setSort] = useState<"purchased" | "played">("purchased");
  const list = usePaged<LibraryItem>(
    (cursor) => (signedIn ? api.library({ cursor, sort }) : Promise.resolve({ items: [], nextCursor: null })),
    [signedIn, sort],
  );
  useFocusEffect(useCallback(() => list.refresh(), [list.refresh]));

  if (!ready) return <StateView loading />;
  if (!signedIn) return <View style={s.screen}><LoginPrompt message="購入した作品はログインすると表示されます。" onLogin={() => router.push("/login")} /></View>;

  return (
    <FlatList
      style={s.screen}
      contentContainerStyle={s.pad}
      data={list.items}
      keyExtractor={(i) => i.trackId}
      onEndReached={list.loadMore}
      onEndReachedThreshold={0.5}
      ListHeaderComponent={
        <View style={{ flexDirection: "row", gap: theme.space(1) }} accessibilityRole="radiogroup" accessibilityLabel="並び替え">
          <Chip label="購入順" selected={sort === "purchased"} onPress={() => setSort("purchased")} />
          <Chip label="最近再生" selected={sort === "played"} onPress={() => setSort("played")} />
        </View>
      }
      ListEmptyComponent={<StateView loading={list.loading} error={list.error} onRetry={list.refresh} empty="購入した作品はまだありません。" />}
      ListFooterComponent={list.items.length && (list.loading || list.error) ? <StateView loading={list.loading} error={list.error} onRetry={list.loadMore} /> : undefined}
      renderItem={({ item }) => {
        const note = GRANT_LABEL[item.grant];
        const progress = item.positionMs ? `${formatClock(item.positionMs / 1000)}まで再生` : null;
        return (
          <View
            style={[s.row, note ? { opacity: 0.55 } : null]}
            accessible
            accessibilityLabel={[item.title, item.cast.name, formatDuration(item.durationMs), progress, note].filter(Boolean).join("、")}
          >
            <Artwork uri={item.artworkUrl} size={64} label="" />
            <View style={{ flex: 1, gap: 4 }}>
              <Text style={s.body} numberOfLines={2}>{item.title}</Text>
              <Sub>{`${item.cast.name}・${formatDuration(item.durationMs)}${progress ? `・${progress}` : ""}`}</Sub>
              {note ? <Text style={[s.sub, { color: theme.error }]}>{note}</Text> : null}
            </View>
          </View>
        );
      }}
    />
  );
}
