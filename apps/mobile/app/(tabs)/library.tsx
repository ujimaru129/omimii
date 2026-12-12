import { Ionicons } from "@expo/vector-icons";
import { formatClock, formatDuration, type LibraryItem } from "@mimii/domain";
import { router, useFocusEffect } from "expo-router";
import { useCallback, useState } from "react";
import { FlatList, Pressable, Text, View } from "react-native";
import { api } from "../../src/api";
import { useAuth } from "../../src/auth";
import { Banner, IconButton, ProgressBar, TabHeader } from "../../src/components";
import { type DownloadEntry, useDownloads } from "../../src/downloads";
import { usePaged } from "../../src/hooks";
import { type QueueItem, usePlayer } from "../../src/player";
import { useConnectivity } from "../../src/prefs";
import { TAB_SCREEN_BOTTOM, theme } from "../../src/theme";
import { Artwork, Chip, LoginPrompt, s, StateView, Sub } from "../../src/ui";

/**
 * L01 ライブラリ: purchased tracks with grant state, newest purchase or recently played first.
 * Tapping a row plays the playable part of the list from that track (resuming where it stopped).
 * The list never holds media URLs; playback asks for a ticket each time, or uses a licensed download.
 * Offline: only downloaded tracks with a valid license are playable; the rest are greyed out.
 */
const GRANT_LABEL: Record<LibraryItem["grant"], string | null> = {
  active: null,
  revoked: "返金済みのため再生できません",
  blocked: "権利者の都合により再生を停止しています",
};

const toQueue = (i: LibraryItem): QueueItem => ({ trackId: i.trackId, title: i.title, castName: i.cast.name, artworkUrl: i.artworkUrl, durationMs: i.durationMs, chapters: i.chapters });

export default function Library() {
  const { signedIn, ready } = useAuth();
  const [sort, setSort] = useState<"purchased" | "played">("purchased");
  const [filter, setFilter] = useState<"all" | "downloaded">("all");
  const player = usePlayer();
  const downloads = useDownloads();
  const net = useConnectivity();
  const list = usePaged<LibraryItem>(
    (cursor) => (signedIn ? api.library({ cursor, sort }) : Promise.resolve({ items: [], nextCursor: null })),
    [signedIn, sort],
  );
  useFocusEffect(useCallback(() => list.refresh(), [list.refresh]));

  if (!ready) return <StateView loading />;
  if (!signedIn) {
    return (
      <View style={[s.screen, { paddingHorizontal: theme.space(2) }]}>
        <TabHeader title="ライブラリ" />
        <LoginPrompt message="購入した作品はログインすると表示されます。" onLogin={() => router.push("/login")} />
      </View>
    );
  }

  const isDownloaded = (id: string) => downloads.get(id)?.status === "done";
  const playable = (i: LibraryItem) => i.grant === "active" && (net.online || isDownloaded(i.trackId));
  const items = filter === "downloaded" ? list.items.filter((i) => downloads.get(i.trackId)) : list.items;

  function play(item: LibraryItem) {
    const q = items.filter(playable);
    const i = q.findIndex((x) => x.trackId === item.trackId);
    if (i < 0) return;
    const resume = item.positionMs && item.positionMs < item.durationMs - 5000 ? item.positionMs : undefined;
    player.playQueue(q.map(toQueue), i, resume);
  }

  return (
    <FlatList
      style={s.screen}
      contentContainerStyle={{ paddingHorizontal: theme.space(2), paddingBottom: TAB_SCREEN_BOTTOM }}
      data={items}
      keyExtractor={(i) => i.trackId}
      onEndReached={list.loadMore}
      onEndReachedThreshold={0.5}
      ListHeaderComponent={
        <TabHeader
          title="ライブラリ"
          right={<IconButton icon="download-outline" label="ダウンロードの管理" onPress={() => router.push("/downloads")} iconSize={24} />}
        >
          {!net.online ? <Banner tone="warn">オフラインです。ダウンロード済みの作品だけ再生できます。</Banner> : null}
          <View style={{ flexDirection: "row", flexWrap: "wrap", gap: theme.space(1) }}>
            <Chip label="購入順" selected={sort === "purchased"} onPress={() => setSort("purchased")} />
            <Chip label="最近再生" selected={sort === "played"} onPress={() => setSort("played")} />
            <Chip label="ダウンロード済み" selected={filter === "downloaded"} onPress={() => setFilter(filter === "downloaded" ? "all" : "downloaded")} />
          </View>
          {downloads.lastError ? (
            <Pressable onPress={downloads.clearError} accessibilityRole="button" accessibilityHint="タップで閉じます">
              <Banner tone="warn">{downloads.lastError}</Banner>
            </Pressable>
          ) : null}
          <View style={{ height: theme.space(0.5) }} />
        </TabHeader>
      }
      ListEmptyComponent={
        <StateView
          loading={list.loading}
          error={list.error}
          onRetry={list.refresh}
          empty={filter === "downloaded" ? "ダウンロードした作品はありません。" : "購入した作品はまだありません。\nホームや検索から作品を探してみましょう。"}
        />
      }
      ListFooterComponent={
        <View style={{ gap: theme.space(1), paddingTop: theme.space(1) }}>
          {list.items.length && (list.loading || list.error) ? <StateView loading={list.loading} error={list.error} onRetry={list.loadMore} /> : null}
        </View>
      }
      renderItem={({ item }) => {
        const note = GRANT_LABEL[item.grant];
        const can = playable(item);
        const isCurrent = player.current?.trackId === item.trackId;
        const progress = item.positionMs && item.positionMs < item.durationMs - 5000 ? `${formatClock(item.positionMs / 1000)}から` : null;
        const dl = downloads.get(item.trackId);
        const offlineNote = !note && !can ? "オフラインでは再生できません" : null;
        return (
          <View style={[s.row, { alignItems: "center" }]}>
            <Pressable
              style={{ flex: 1, flexDirection: "row", gap: theme.space(1.5), alignItems: "center", opacity: can ? 1 : 0.5 }}
              disabled={!can}
              onPress={() => (isCurrent ? router.push("/player") : play(item))}
              accessibilityRole="button"
              accessibilityState={{ disabled: !can, selected: isCurrent }}
              accessibilityLabel={[item.title, item.cast.name, formatDuration(item.durationMs), progress, dl?.status === "done" ? "ダウンロード済み" : null, note ?? offlineNote, isCurrent ? "再生中" : null].filter(Boolean).join("、")}
              accessibilityHint={can ? (isCurrent ? "プレイヤーを開きます" : "再生します") : undefined}
            >
              <Artwork uri={item.artworkUrl} size={60} label="" seed={item.title} />
              <View style={{ flex: 1, gap: 3 }}>
                <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
                  {isCurrent ? <Ionicons name="volume-medium" size={15} color={theme.accent} accessibilityElementsHidden importantForAccessibility="no" /> : null}
                  <Text style={[s.body, { fontWeight: "700", flex: 1 }, isCurrent ? { color: theme.accent } : null]} numberOfLines={2}>{item.title}</Text>
                </View>
                <Sub numberOfLines={1}>{[item.cast.name, formatDuration(item.durationMs), progress].filter(Boolean).join("・")}</Sub>
                {progress ? <ProgressBar value={(item.positionMs ?? 0) / item.durationMs} height={2} /> : null}
                {note || offlineNote ? <Text style={[s.sub, { color: note ? theme.error : theme.sub }]}>{note ?? offlineNote}</Text> : null}
              </View>
            </Pressable>
            {item.grant === "active" && item.assetVersion ? <DownloadButton item={item} entry={dl} /> : null}
          </View>
        );
      }}
    />
  );
}

function DownloadButton({ item, entry }: { item: LibraryItem; entry: DownloadEntry | undefined }) {
  const downloads = useDownloads();
  if (entry?.status === "downloading") {
    return (
      <Pressable
        onPress={() => downloads.cancel(item.trackId)}
        accessibilityRole="button"
        accessibilityLabel={`${item.title}のダウンロードを中止、${Math.round(entry.progress * 100)}%`}
        style={{ width: theme.minTap, height: theme.minTap, alignItems: "center", justifyContent: "center" }}
      >
        <View style={{ width: 30, height: 30, borderRadius: 15, borderWidth: 3, borderColor: theme.accent, alignItems: "center", justifyContent: "center" }}>
          <Text style={{ color: theme.accent, fontSize: 9, fontWeight: "700" }} allowFontScaling={false}>{`${Math.round(entry.progress * 100)}`}</Text>
        </View>
      </Pressable>
    );
  }
  if (entry?.status === "done") {
    return <IconButton icon="checkmark-circle" label={`${item.title}はダウンロード済み。管理画面を開く`} selected onPress={() => router.push("/downloads")} />;
  }
  return (
    <IconButton
      icon={entry?.status === "failed" ? "refresh" : "arrow-down-circle-outline"}
      label={entry?.status === "failed" ? `${item.title}のダウンロードを再試行` : `${item.title}をダウンロード`}
      onPress={() =>
        void downloads.start({ trackId: item.trackId, title: item.title, castName: item.cast.name, durationMs: item.durationMs, assetVersion: item.assetVersion ?? 1, chapters: item.chapters })
      }
    />
  );
}
