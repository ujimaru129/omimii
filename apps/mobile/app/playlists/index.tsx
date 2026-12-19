import { formatDuration, PLAYLIST_MAX, PLAYLIST_NAME_MAX, playlistCountText } from "@mimii/domain";
import { router, Stack, useFocusEffect } from "expo-router";
import { useCallback, useState } from "react";
import { FlatList, Pressable, Text, TextInput, View } from "react-native";
import { api } from "../../src/api";
import { useAuth } from "../../src/auth";
import { Banner, Icon } from "../../src/components";
import { playlistError, usePlaylists } from "../../src/playlists";
import { useConnectivity } from "../../src/prefs";
import { theme } from "../../src/theme";
import { Button, ja, LoginPrompt, PlaylistArt, s, StateView, Sub } from "../../src/ui";

/** Playlists (P2-2, ADR-0016): the account's playlists and "create". Opened from the library tab. */
export default function Playlists() {
  const { signedIn, ready } = useAuth();
  const pl = usePlaylists();
  const net = useConnectivity();
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useFocusEffect(useCallback(() => void pl.reload(), [pl.reload]));

  if (!ready) return <StateView loading />;
  // Signed out: the shared login prompt only, no create form (A20).
  if (!signedIn) {
    return (
      <View style={[s.screen, { paddingHorizontal: theme.space(2) }]}>
        <Stack.Screen options={{ title: "プレイリスト" }} />
        <LoginPrompt message="ログインすると、購入した作品でプレイリストを作れます。" onLogin={() => router.push("/login")} />
      </View>
    );
  }

  const full = pl.items.length >= PLAYLIST_MAX;
  async function create() {
    if (!name.trim()) return;
    setBusy(true);
    setError(null);
    try {
      const d = await api.createPlaylist(name.trim());
      pl.remember(d);
      setName("");
      router.push({ pathname: "/playlists/[id]", params: { id: d.id } });
    } catch (e) {
      setError(playlistError(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <Stack.Screen options={{ title: "プレイリスト" }} />
      <FlatList
        style={s.screen}
        contentContainerStyle={{ padding: theme.space(2), gap: theme.space(0.5), paddingBottom: 140 }}
        data={pl.items}
        keyExtractor={(p) => p.id}
        ListHeaderComponent={
          <View style={{ gap: theme.space(1.5), marginBottom: theme.space(1.5) }}>
            {pl.stale || !net.online ? <Banner tone="caution">オフラインです。前回読み込んだ内容を表示しています。作成・編集はオンラインのときにできます。</Banner> : null}
            <Text style={s.sub} nativeID="new-playlist-label">新しいプレイリスト</Text>
            <View style={{ flexDirection: "row", gap: theme.space(1), alignItems: "center" }}>
              <TextInput
                style={[s.input, { flex: 1 }]}
                value={name}
                onChangeText={setName}
                maxLength={PLAYLIST_NAME_MAX}
                placeholder="例：寝る前に"
                placeholderTextColor={theme.muted}
                editable={!full && !busy && net.online}
                accessibilityLabel="新しいプレイリストの名前"
                accessibilityLabelledBy="new-playlist-label"
                returnKeyType="done"
                onSubmitEditing={() => void create()}
              />
              <Button label="作成" onPress={() => void create()} disabled={full || !name.trim() || !net.online} busy={busy} />
            </View>
            {full ? <Sub>{`プレイリストは${PLAYLIST_MAX}個まで作れます。使わないものを削除してください。`}</Sub> : null}
            {error || pl.error ? <Banner tone="warn">{error ?? pl.error}</Banner> : null}
          </View>
        }
        ListEmptyComponent={
          <StateView loading={pl.loading && !pl.items.length} empty="プレイリストはまだありません。名前を付けて作成し、ライブラリの作品の追加ボタンから入れます。" />
        }
        renderItem={({ item }) => (
          <Pressable
            style={({ pressed }) => [s.row, { opacity: pressed ? 0.7 : 1 }]}
            onPress={() => router.push({ pathname: "/playlists/[id]", params: { id: item.id } })}
            accessibilityRole="button"
            accessibilityLabel={`${item.name}、${playlistCountText(item)}、${formatDuration(item.durationMs)}`}
            accessibilityHint="プレイリストを開きます"
          >
            <PlaylistArt urls={item.artworkUrls} size={48} />
            <View style={{ flex: 1, gap: 3 }}>
              <Text style={s.rowTitle} numberOfLines={2}>{ja(item.name)}</Text>
              <Sub numberOfLines={1}>{[playlistCountText(item), item.durationMs ? formatDuration(item.durationMs) : null].filter(Boolean).join("・")}</Sub>
            </View>
            <Icon name="chevron-forward" size={20} color={theme.sub} />
          </Pressable>
        )}
      />
    </>
  );
}
