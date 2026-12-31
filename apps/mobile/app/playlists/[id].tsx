import { formatDuration, isPlayable, type LibraryItem, moveItem, PLAYLIST_NAME_MAX, playlistCountText, type PlaylistDetail } from "@mimii/domain";
import { router, Stack, useLocalSearchParams } from "expo-router";
import { useCallback, useEffect, useState } from "react";
import { AccessibilityInfo, FlatList, Pressable, Text, TextInput, View } from "react-native";
import { api, ApiError } from "../../src/api";
import { Banner, confirmDestructive, IconButton } from "../../src/components";
import { useDownloads } from "../../src/downloads";
import { type QueueItem, usePlayer } from "../../src/player";
import { playlistError, usePlaylists } from "../../src/playlists";
import { useConnectivity } from "../../src/prefs";
import { theme } from "../../src/theme";
import { Artwork, Button, ja, PlaylistArt, s, StateView, Sub } from "../../src/ui";

/**
 * Playlist (P2-2, ADR-0016): play all / from a track, reorder (up/down buttons — also usable with a
 * screen reader), remove, rename, delete. Every edit is one PUT with the version last read; a change
 * from another device answers 409 and the screen reloads. Offline: the cached copy is shown and only
 * downloaded tracks play; editing waits for a connection.
 */
const toQueue = (i: LibraryItem): QueueItem => ({ trackId: i.trackId, title: i.title, castName: i.cast.name, artworkUrl: i.artworkUrl, artColor: (i as { artColor?: string | null }).artColor ?? null, durationMs: i.durationMs, chapters: i.chapters });

export default function PlaylistScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const pl = usePlaylists();
  const player = usePlayer();
  const downloads = useDownloads();
  const net = useConnectivity();
  const [d, setD] = useState<PlaylistDetail | null>(null);
  const [stale, setStale] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [renaming, setRenaming] = useState(false);
  const [name, setName] = useState("");

  const load = useCallback(async () => {
    try {
      const r = await pl.load(String(id));
      setD(r.detail);
      setStale(r.stale);
      setName(r.detail.name);
    } catch (e) {
      setError(playlistError(e));
    }
  }, [id, pl.load]);
  useEffect(() => {
    void load();
  }, [load]);

  if (!d) return <StateView loading={!error} error={error} onRetry={() => { setError(null); void load(); }} />;

  const canEdit = net.online && !stale && !busy;
  const downloaded = (t: string) => downloads.get(t)?.status === "done";
  const playable = (i: LibraryItem) => isPlayable(i) && (net.online || downloaded(i.trackId));
  const queue = d.items.filter(playable);
  const ids = d.items.map((i) => i.trackId);

  function playFrom(item: LibraryItem) {
    const i = queue.findIndex((x) => x.trackId === item.trackId);
    if (i < 0) return;
    const resume = item.positionMs && item.positionMs < item.durationMs - 5000 ? item.positionMs : undefined;
    player.playQueue(queue.map(toQueue), i, resume);
  }

  async function save(next: { name?: string; trackIds?: string[] }, done: string): Promise<boolean> {
    if (!d) return false;
    setBusy(true);
    setError(null);
    try {
      const r = await api.updatePlaylist(d.id, { name: next.name ?? d.name, trackIds: next.trackIds ?? ids, expectedVersion: d.version });
      setD(r);
      setName(r.name);
      pl.remember(r);
      AccessibilityInfo.announceForAccessibility(done);
      return true;
    } catch (e) {
      setError(playlistError(e));
      if (e instanceof ApiError && e.reason === "version_conflict") await load();
      return false;
    } finally {
      setBusy(false);
    }
  }

  function remove() {
    if (!d) return;
    confirmDestructive("プレイリストを削除", `「${d.name}」を削除します。入っている作品の購入やダウンロードはそのまま残ります。`, "削除", () => {
      void (async () => {
        setBusy(true);
        try {
          await api.deletePlaylist(d.id);
          pl.forget(d.id);
          router.back();
        } catch (e) {
          setError(playlistError(e));
          setBusy(false);
        }
      })();
    });
  }

  return (
    <>
      <Stack.Screen options={{ title: "" }} />
      <FlatList
        style={s.screen}
        contentContainerStyle={{ paddingHorizontal: theme.space(2), paddingBottom: 160 }}
        data={d.items}
        keyExtractor={(i) => i.trackId}
        ListHeaderComponent={
          <View style={{ gap: theme.space(1.5), paddingBottom: theme.space(1.5) }}>
            <View style={{ flexDirection: "row", gap: theme.space(2), alignItems: "flex-end" }}>
              <PlaylistArt urls={d.artworkUrls} size={112} />
              <View style={{ flex: 1, gap: 4 }}>
                <Text style={s.sub}>プレイリスト</Text>
                <Text style={s.h1} accessibilityRole="header" accessibilityLabel={d.name}>{ja(d.name)}</Text>
                <Sub>{[playlistCountText(d), d.durationMs ? formatDuration(d.durationMs) : null].filter(Boolean).join("・")}</Sub>
              </View>
            </View>
            {stale || !net.online ? <Banner tone="caution">オフラインです。ダウンロード済みの作品だけ再生できます。並べ替えや追加はオンラインのときにできます。</Banner> : null}
            <View style={{ flexDirection: "row", gap: theme.space(1), alignItems: "center", flexWrap: "wrap" }}>
              <IconButton icon="play" label={`${d.name}をすべて再生`} primary size={56} disabled={!queue.length} onPress={() => queue[0] && playFrom(queue[0])} />
              <Button label="名前を変更" kind="secondary" disabled={!canEdit} onPress={() => setRenaming(!renaming)} />
            </View>
            {renaming ? (
              <View style={{ flexDirection: "row", gap: theme.space(1), alignItems: "center" }}>
                <TextInput
                  style={[s.input, { flex: 1 }]}
                  value={name}
                  onChangeText={setName}
                  maxLength={PLAYLIST_NAME_MAX}
                  accessibilityLabel="プレイリストの名前"
                  autoFocus
                  returnKeyType="done"
                  onSubmitEditing={() => void save({ name: name.trim() }, "名前を変更しました").then((ok) => ok && setRenaming(false))}
                />
                <Button label="保存" disabled={!canEdit || !name.trim()} onPress={() => void save({ name: name.trim() }, "名前を変更しました").then((ok) => ok && setRenaming(false))} />
              </View>
            ) : null}
            {error ? <Banner tone="warn">{error}</Banner> : null}
          </View>
        }
        ListEmptyComponent={<StateView empty="まだ作品が入っていません。ライブラリの作品の追加ボタンから入れられます。" />}
        ListFooterComponent={
          // Destructive: apart from the other buttons, at the bottom, red outline; confirmed before it runs (A22).
          <View style={{ marginTop: theme.space(4) }}>
            <Button label="プレイリストを削除" danger disabled={!canEdit} onPress={remove} accessibilityHint="確認のあと、このプレイリストを削除します" />
          </View>
        }
        renderItem={({ item, index }) => {
          const can = playable(item);
          const isCurrent = player.current?.trackId === item.trackId;
          const note =
            item.grant === "revoked" ? "返金済みのため再生できません"
            : item.grant === "blocked" ? "権利者の都合により再生を停止しています"
            : !isPlayable(item) ? "準備中です"
            : !can ? "オフラインでは再生できません"
            : null;
          return (
            <View style={[s.row, { alignItems: "center", gap: theme.space(0.5) }]}>
              <Pressable
                style={{ flex: 1, flexDirection: "row", gap: theme.space(1.5), alignItems: "center", opacity: can ? 1 : 0.5 }}
                disabled={!can}
                onPress={() => (isCurrent ? router.push("/player") : playFrom(item))}
                accessibilityRole="button"
                accessibilityState={{ disabled: !can, selected: isCurrent }}
                accessibilityLabel={[`${index + 1}曲目`, item.title, item.cast.name, formatDuration(item.durationMs), downloaded(item.trackId) ? "ダウンロード済み" : null, note, isCurrent ? "再生中" : null].filter(Boolean).join("、")}
                accessibilityHint={can ? (isCurrent ? "プレイヤーを開きます" : "ここから続けて再生します") : undefined}
              >
                <Artwork uri={item.artworkUrl} size={48} label="" seed={item.title} />
                <View style={{ flex: 1, gap: 2 }}>
                  <Text style={s.rowTitle} numberOfLines={2}>{ja(item.title)}</Text>
                  <Text style={s.sub} numberOfLines={1}>
                    {isCurrent ? <Text style={{ color: theme.accent }}>再生中・</Text> : null}
                    {[ja(item.cast.name), formatDuration(item.durationMs)].join("・")}
                  </Text>
                  {note ? <Text style={[s.sub, { color: item.grant === "active" ? theme.sub : theme.error }]}>{note}</Text> : null}
                </View>
              </Pressable>
              <IconButton icon="chevron-up" label={`「${item.title}」を上へ`} size={44} disabled={!canEdit || index === 0} onPress={() => void save({ trackIds: moveItem(ids, index, index - 1) }, `${index}曲目に移動しました`)} />
              <IconButton icon="chevron-down" label={`「${item.title}」を下へ`} size={44} disabled={!canEdit || index === d.items.length - 1} onPress={() => void save({ trackIds: moveItem(ids, index, index + 1) }, `${index + 2}曲目に移動しました`)} />
              <IconButton icon="close" label={`「${item.title}」をプレイリストから外す`} size={44} disabled={!canEdit} onPress={() => void save({ trackIds: ids.filter((x) => x !== item.trackId) }, "プレイリストから外しました")} />
            </View>
          );
        }}
      />
    </>
  );
}
