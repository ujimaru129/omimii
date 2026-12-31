import { formatClock, formatDuration, type LibraryItem, PLAYLIST_MAX, PLAYLIST_NAME_MAX } from "@mimii/domain";
import { router, useFocusEffect } from "expo-router";
import { useCallback, useState } from "react";
import { AccessibilityInfo, FlatList, Pressable, Text, TextInput, View } from "react-native";
import { api } from "../../src/api";
import { useAuth } from "../../src/auth";
import { Banner, Icon, IconButton, Sheet, TabHeader } from "../../src/components";
import { PhotobookRow, usePhotobookRows } from "../../src/photobook-rows";
import { type DownloadEntry, useDownloads } from "../../src/downloads";
import { usePaged } from "../../src/hooks";
import { type QueueItem, usePlayer } from "../../src/player";
import { playlistError, usePlaylists } from "../../src/playlists";
import { useConnectivity } from "../../src/prefs";
import { FONT_JP, FONT_JP_BOLD, TAB_SCREEN_BOTTOM, theme } from "../../src/theme";
import { Artwork, Button, ja, LoginPrompt, s, Segment, StateView, Sub } from "../../src/ui";

/**
 * L01 Library (A 白, ADR-0048 §5): the big title, 音声 / 写真集 (a segment, when there are photobooks),
 * the playlists row, 「5 作品」 with the order (最近買った順 / 最近聴いた順) and 「ダウンロード済みだけ」, then
 * rows (art 56, title 15, 「シングル ・ キャスト」 12, the download mark on the right).
 * Purchased tracks with grant state, newest purchase or recently played first.
 * Tapping a row plays the playable part of the list from that track (resuming where it stopped).
 * The list never holds media URLs; playback asks for a ticket each time, or uses a licensed download.
 * Offline: only downloaded tracks with a valid license are playable; the rest are greyed out.
 */
const GRANT_LABEL: Record<LibraryItem["grant"], string | null> = {
  active: null,
  revoked: "返金済みのため再生できません",
  blocked: "権利者の都合により再生を停止しています",
};

const toQueue = (i: LibraryItem): QueueItem => ({ trackId: i.trackId, title: i.title, castName: i.cast.name, artworkUrl: i.artworkUrl, artColor: (i as { artColor?: string | null }).artColor ?? null, durationMs: i.durationMs, chapters: i.chapters });

export default function Library() {
  const { signedIn, ready } = useAuth();
  const [sort, setSort] = useState<"purchased" | "played">("purchased");
  const [filter, setFilter] = useState<"all" | "downloaded">("all");
  const player = usePlayer();
  const downloads = useDownloads();
  const net = useConnectivity();
  const playlists = usePlaylists();
  // Offline, the list API is out of reach: the photobooks saved on this device stand in (ADR-0026).
  const photo = usePhotobookRows(signedIn);
  const photobooks = photo.books;
  const hasBooks = photo.rows.length > 0;
  const [tab, setTab] = useState<"audio" | "books">("audio");
  const showBooks = tab === "books" && hasBooks;
  const [adding, setAdding] = useState<LibraryItem | null>(null);
  const list = usePaged<LibraryItem>(
    (cursor) => (signedIn ? api.library({ cursor, sort }) : Promise.resolve({ items: [], nextCursor: null })),
    [signedIn, sort],
  );
  const reloadPhotobooks = photobooks.reload;
  useFocusEffect(useCallback(() => { list.refresh(); void reloadPhotobooks(); }, [list.refresh, reloadPhotobooks]));

  if (!ready) return <StateView loading />;
  if (!signedIn) {
    return (
      <View style={[s.screen, { paddingHorizontal: theme.space(2.5) }]}>
        <TabHeader title="Library" />
        <LoginPrompt message="購入した作品は、ログインすると表示されます。" onLogin={() => router.push("/login")} />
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
    <>
    <FlatList
      style={s.screen}
      contentContainerStyle={{ paddingHorizontal: theme.space(2.5), paddingBottom: TAB_SCREEN_BOTTOM }}
      data={showBooks ? [] : items}
      keyExtractor={(i) => i.trackId}
      onEndReached={showBooks ? undefined : list.loadMore}
      onEndReachedThreshold={0.5}
      ListHeaderComponent={
        <TabHeader
          title="Library"
          right={<IconButton icon="download-outline" label="ダウンロードの管理" onPress={() => router.push("/downloads")} color={theme.text} iconSize={22} />}
        >
          {hasBooks ? (
            <Segment
              label="表示する種類"
              items={[{ label: "音声", value: "audio" as const }, { label: "写真集", value: "books" as const }]}
              value={showBooks ? "books" : "audio"}
              onChange={setTab}
            />
          ) : null}
          {!net.online ? <Banner tone="caution">オフラインです。ダウンロード済みの作品だけ再生できます。</Banner> : null}
          {showBooks ? null : (
            <View>
              {playlists.enabled ? (
                <Pressable
                  style={({ pressed }) => [s.listRow, { gap: 14, borderTopWidth: 1, borderTopColor: theme.line, backgroundColor: pressed ? theme.hover : "transparent" }]}
                  onPress={() => router.push("/playlists")}
                  accessibilityRole="button"
                  accessibilityLabel={`プレイリスト、${playlists.items.length}件`}
                  accessibilityHint="プレイリストの一覧を開きます"
                >
                  <View style={{ width: 56, height: 56, borderRadius: 4, backgroundColor: theme.fill, alignItems: "center", justifyContent: "center" }}>
                    <Icon name="list" size={22} color={theme.text} />
                  </View>
                  <View style={{ flex: 1, gap: 2 }}>
                    <Text style={s.rowTitle}>プレイリスト</Text>
                    <Sub numberOfLines={1}>{playlists.items.length ? playlists.items.slice(0, 3).map((p) => ja(p.name)).join("・") : "買った作品を好きな順に並べて続けて聴けます"}</Sub>
                  </View>
                  <Icon name="chevron-forward" size={16} color={theme.sub} />
                </Pressable>
              ) : null}
              <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", marginTop: theme.space(2) }}>
                <Text style={[s.sub, { color: theme.text, fontFamily: FONT_JP_BOLD }]}>{`${items.length} 作品`}</Text>
                <View style={{ flexDirection: "row", alignItems: "center" }}>
                  <TextToggle label={filter === "downloaded" ? "ダウンロード済みだけ ✓" : "ダウンロード済みだけ"} on={filter === "downloaded"} onPress={() => setFilter(filter === "downloaded" ? "all" : "downloaded")} />
                  <Text style={s.sub}>{" ・ "}</Text>
                  <TextToggle label={sort === "purchased" ? "最近買った順" : "最近聴いた順"} onPress={() => setSort(sort === "purchased" ? "played" : "purchased")} a11yHint="タップで並べ方を切り替えます" />
                </View>
              </View>
              {downloads.lastError ? (
                <Pressable onPress={downloads.clearError} accessibilityRole="button" accessibilityHint="タップで閉じます">
                  <Banner tone="warn">{downloads.lastError}</Banner>
                </Pressable>
              ) : null}
            </View>
          )}
        </TabHeader>
      }
      ListEmptyComponent={
        showBooks ? (
          <View>{photo.rows.map((b) => <PhotobookRow key={b.productId} item={b} />)}</View>
        ) : (
          <StateView
            loading={list.loading}
            error={list.error}
            onRetry={list.refresh}
            empty={filter === "downloaded" ? "ダウンロードした作品はありません。" : "購入した作品はまだありません。"}
            {...(filter === "downloaded" ? {} : { action: { label: "作品を探す", onPress: () => router.navigate("/search") } })}
          />
        )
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
          <View style={[s.listRow, { gap: theme.space(1) }]}>
            <Pressable
              style={{ flex: 1, flexDirection: "row", gap: 14, alignItems: "center", opacity: can ? 1 : 0.5 }}
              disabled={!can}
              onPress={() => (isCurrent ? router.push("/player") : play(item))}
              accessibilityRole="button"
              accessibilityState={{ disabled: !can, selected: isCurrent }}
              accessibilityLabel={[item.title, item.cast.name, formatDuration(item.durationMs), progress, dl?.status === "done" ? "ダウンロード済み" : null, note ?? offlineNote, isCurrent ? "再生中" : null].filter(Boolean).join("、")}
              accessibilityHint={can ? (isCurrent ? "プレイヤーを開きます" : "再生します") : undefined}
            >
              {/* A19: how far it has been played runs along the bottom edge of the square, not under the text. */}
              <View style={{ width: 56, height: 56, borderRadius: theme.radiusArt.small, overflow: "hidden" }}>
                <Artwork uri={item.artworkUrl} size={56} label="" seed={item.title} />
                {progress ? (
                  <View style={{ position: "absolute", left: 0, right: 0, bottom: 0, height: 3, backgroundColor: "rgba(255,255,255,0.6)" }}>
                    <View style={{ width: `${Math.round(Math.min(1, (item.positionMs ?? 0) / item.durationMs) * 100)}%`, height: 3, backgroundColor: theme.text }} />
                  </View>
                ) : null}
              </View>
              <View style={{ flex: 1, gap: 2 }}>
                <Text style={[s.rowTitle, isCurrent ? { fontFamily: FONT_JP_BOLD } : null]} numberOfLines={2}>{ja(item.title)}</Text>
                {/* The playing mark lives on the sub line, so the title keeps its own left edge (A16). */}
                <Text style={s.sub} numberOfLines={1}>
                  {isCurrent ? <Text style={{ color: theme.text, fontFamily: FONT_JP_BOLD }}>再生中 ・ </Text> : null}
                  {/* Length first, then the cast (A17): on a narrow screen the cast name is what gets cut. */}
                  {[formatDuration(item.durationMs), ja(item.cast.name), progress].filter(Boolean).join(" ・ ")}
                </Text>
                {note || offlineNote ? <Text style={[s.sub, { color: note ? theme.error : theme.sub }]}>{ja(note ?? offlineNote ?? "")}</Text> : null}
              </View>
            </Pressable>
            {/* The two row actions sit side by side with no gap, pulled into the edge padding (A17: more room for the text). */}
            <View style={{ flexDirection: "row", marginRight: -theme.space(1) }}>
              {playlists.enabled && item.grant === "active" ? (
                <IconButton icon="mci:playlist-plus" label={`「${item.title}」をプレイリストに追加`} size={44} iconSize={24} color={theme.sub} onPress={() => setAdding(item)} />
              ) : null}
              {item.grant === "active" && item.assetVersion ? <DownloadButton item={item} entry={dl} /> : null}
            </View>
          </View>
        );
      }}
    />
    <AddToPlaylistSheet item={adding} onClose={() => setAdding(null)} />
    </>
  );
}

/** "＋" on a library row: pick a playlist or create one with this track (server checks the grant). */
function AddToPlaylistSheet({ item, onClose }: { item: LibraryItem | null; onClose: () => void }) {
  const pl = usePlaylists();
  const net = useConnectivity();
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ text: string; ok: boolean } | null>(null);
  const close = () => {
    setMsg(null);
    setName("");
    onClose();
  };
  async function run(fn: () => Promise<string>) {
    setBusy(true);
    setMsg(null);
    try {
      const text = await fn();
      setMsg({ text, ok: true });
      AccessibilityInfo.announceForAccessibility(text);
    } catch (e) {
      setMsg({ text: playlistError(e), ok: false });
    } finally {
      setBusy(false);
    }
  }
  const full = pl.items.length >= PLAYLIST_MAX;
  return (
    <Sheet visible={item !== null} title="プレイリストに追加" onClose={close}>
      {item ? (
        <View style={{ gap: theme.space(1) }}>
          <Sub numberOfLines={2}>{item.title}</Sub>
          {!net.online ? <Banner tone="caution">オフラインのため追加できません。</Banner> : null}
          {pl.items.map((p) => (
            <Pressable
              key={p.id}
              disabled={busy || !net.online}
              onPress={() =>
                void run(async () => {
                  const r = await api.addToPlaylist(p.id, item.trackId);
                  pl.remember(r);
                  return r.version === p.version ? `「${p.name}」にはすでに入っています` : `「${p.name}」に追加しました`;
                })
              }
              style={({ pressed }) => [s.listRow, { minHeight: 52, opacity: busy || !net.online ? 0.45 : pressed ? 0.7 : 1 }]}
              accessibilityRole="button"
              accessibilityLabel={`${p.name}、${p.trackCount}本`}
              accessibilityHint="この作品を追加します"
            >
              <Icon name="list" size={20} color={theme.sub} />
              <Text style={[s.body, { flex: 1 }]} numberOfLines={1}>{ja(p.name)}</Text>
              <Sub>{`${p.trackCount}本`}</Sub>
            </Pressable>
          ))}
          <Text style={s.sub} nativeID="sheet-new-label">新しいプレイリストを作って追加</Text>
          <View style={{ flexDirection: "row", gap: theme.space(1), alignItems: "center" }}>
            <TextInput
              style={[s.input, { flex: 1 }]}
              value={name}
              onChangeText={setName}
              maxLength={PLAYLIST_NAME_MAX}
              placeholder="例：通勤用"
              placeholderTextColor={theme.muted}
              editable={!full && !busy && net.online}
              accessibilityLabel="新しいプレイリストの名前"
            />
            <Button
              label="作成"
              disabled={full || !name.trim() || !net.online}
              busy={busy}
              onPress={() =>
                void run(async () => {
                  const r = await api.createPlaylist(name.trim(), [item.trackId]);
                  pl.remember(r);
                  setName("");
                  return `「${r.name}」を作成して追加しました`;
                })
              }
            />
          </View>
          {full ? <Sub>{`プレイリストは${PLAYLIST_MAX}個まで作れます。`}</Sub> : null}
          {msg ? <Banner tone={msg.ok ? "info" : "warn"}>{msg.text}</Banner> : null}
        </View>
      ) : null}
    </Sheet>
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
        <View style={{ width: 30, height: 30, borderRadius: 15, borderWidth: 2, borderColor: theme.text, alignItems: "center", justifyContent: "center" }}>
          <Text style={{ color: theme.text, fontFamily: FONT_JP_BOLD, fontSize: 9 }} allowFontScaling={false}>{`${Math.round(entry.progress * 100)}`}</Text>
        </View>
      </Pressable>
    );
  }
  if (entry?.status === "done") {
    return <IconButton icon="checkmark-circle" label={`${item.title}はダウンロード済み。管理画面を開く`} color={theme.text} onPress={() => router.push("/downloads")} />;
  }
  return (
    <IconButton
      icon={entry?.status === "failed" ? "refresh" : "arrow-down-circle-outline"}
      color={theme.sub}
      label={entry?.status === "failed" ? `${item.title}のダウンロードを再試行` : `${item.title}をダウンロード`}
      onPress={() =>
        void downloads.start({ trackId: item.trackId, title: item.title, castName: item.cast.name, durationMs: item.durationMs, assetVersion: item.assetVersion ?? 1, chapters: item.chapters, artworkUrl: item.artworkUrl })
      }
    />
  );
}

/** A small text switch in the list's header line (12, ink when on). */
function TextToggle({ label, on, onPress, a11yHint }: { label: string; on?: boolean; onPress: () => void; a11yHint?: string }) {
  return (
    <Pressable
      accessibilityRole="button"
      {...(on === undefined ? {} : { accessibilityState: { selected: on } })}
      {...(a11yHint ? { accessibilityHint: a11yHint } : {})}
      onPress={onPress}
      hitSlop={{ top: 12, bottom: 12, left: 6, right: 6 }}
      style={({ pressed }) => ({ minHeight: 32, justifyContent: "center", opacity: pressed ? 0.6 : 1 })}
    >
      <Text style={{ fontFamily: on ? FONT_JP_BOLD : FONT_JP, fontSize: 12, color: on ? theme.text : theme.sub }}>{label}</Text>
    </Pressable>
  );
}
