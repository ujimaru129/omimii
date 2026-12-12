import { formatDuration } from "@mimii/domain";
import { Stack } from "expo-router";
import { useEffect, useState } from "react";
import { Alert, FlatList, Platform, Pressable, Text, View } from "react-native";
import { Banner, Divider, formatBytes, formatRemaining, IconButton, ProgressBar, SwitchRow } from "../src/components";
import { type DownloadEntry, type LicenseState, useDownloads } from "../src/downloads";
import { usePlayer } from "../src/player";
import { useConnectivity, usePrefs } from "../src/prefs";
import { theme } from "../src/theme";
import { Artwork, Button, Card, s, StateView, Sub } from "../src/ui";

/**
 * L03 ダウンロード管理: progress / cancel / delete, storage used and free, Wi-Fi-only setting,
 * remaining offline license time. A license is renewed automatically when online; an expired one
 * means the file stays but cannot play until the app is online again.
 */
function confirm(title: string, message: string, ok: string, run: () => void) {
  if (Platform.OS === "web") {
    if (globalThis.confirm?.(`${title}\n${message}`) ?? true) run();
    return;
  }
  Alert.alert(title, message, [{ text: "キャンセル", style: "cancel" }, { text: ok, style: "destructive", onPress: run }]);
}

export default function Downloads() {
  const downloads = useDownloads();
  const { prefs, setPref } = usePrefs();
  const net = useConnectivity();
  const entries = [...downloads.entries].sort((a, b) => b.createdAt - a.createdAt);

  return (
    <View style={s.screen}>
      <Stack.Screen options={{ title: "ダウンロード" }} />
      <FlatList
        contentContainerStyle={[s.pad, { paddingBottom: theme.space(6) }]}
        data={entries}
        keyExtractor={(e) => e.trackId}
        ItemSeparatorComponent={Divider}
        ListHeaderComponent={
          <View style={{ gap: theme.space(2), marginBottom: theme.space(1) }}>
            <Card>
              <View style={{ flexDirection: "row", justifyContent: "space-between" }}>
                <Text style={s.body}>使用中</Text>
                <Text style={[s.body, { fontWeight: "700" }]}>{formatBytes(downloads.usedBytes)}</Text>
              </View>
              {downloads.freeBytes != null ? <Sub>{`端末の空き容量 ${formatBytes(downloads.freeBytes)}`}</Sub> : null}
              <Divider />
              <SwitchRow
                label="Wi-Fi接続時のみダウンロード"
                detail="モバイルデータ通信量を節約します"
                value={prefs.wifiOnlyDownloads}
                onChange={(v) => setPref("wifiOnlyDownloads", v)}
              />
            </Card>
            {!net.online ? <Banner tone="warn">オフラインです。ライセンスの更新は次にオンラインになった時に行います。</Banner> : null}
            {downloads.lastError ? (
              <Pressable onPress={downloads.clearError} accessibilityRole="button" accessibilityHint="タップで閉じます">
                <Banner tone="warn">{downloads.lastError}</Banner>
              </Pressable>
            ) : null}
            <Sub>ダウンロードした作品は、この端末のこのアカウントでのみ7日間オフライン再生できます。オンラインになると自動で更新されます。返金された作品は自動で削除されます。</Sub>
          </View>
        }
        ListEmptyComponent={<StateView empty={"ダウンロードした作品はありません。\nライブラリの ↓ からダウンロードできます。"} />}
        renderItem={({ item }) => <EntryRow entry={item} />}
        ListFooterComponent={
          entries.length ? (
            <View style={{ marginTop: theme.space(3) }}>
              <Button
                label="すべて削除"
                kind="secondary"
                onPress={() => confirm("すべて削除しますか？", "ダウンロードしたファイルを端末から削除します。購入した作品はライブラリから引き続き再生できます。", "削除", () => void downloads.removeAll())}
              />
            </View>
          ) : undefined
        }
      />
    </View>
  );
}

function EntryRow({ entry }: { entry: DownloadEntry }) {
  const downloads = useDownloads();
  const player = usePlayer();
  const [license, setLicense] = useState<LicenseState | null>(null);
  useEffect(() => {
    if (entry.status !== "done") return;
    let live = true;
    void downloads.licenseState(entry.trackId).then((l) => live && setLicense(l));
    return () => { live = false; };
  }, [entry.status, entry.trackId, entry.licenseExpiresAt, downloads]);

  const detail =
    entry.status === "downloading" ? `ダウンロード中 ${Math.round(entry.progress * 100)}%`
    : entry.status === "failed" ? entry.error ?? "ダウンロードに失敗しました"
    : [formatBytes(entry.bytes), license ? (license.ok ? `オフライン再生 ${formatRemaining(license.remainingMs)}` : license.reason) : null].filter(Boolean).join("・");
  const warn = entry.status === "failed" || (license && !license.ok);

  return (
    <View style={{ flexDirection: "row", alignItems: "center", gap: theme.space(1.5), paddingVertical: theme.space(1.5) }}>
      <Artwork uri={null} size={48} label="" seed={entry.title} />
      <View style={{ flex: 1, gap: 3 }} accessible accessibilityLabel={`${entry.title}、${entry.castName}、${detail}`}>
        <Text style={s.body} numberOfLines={1}>{entry.title}</Text>
        <Sub numberOfLines={1}>{`${entry.castName}・${formatDuration(entry.durationMs)}`}</Sub>
        {entry.status === "downloading" ? <ProgressBar value={entry.progress} /> : null}
        <Text style={[s.sub, warn ? { color: theme.error } : null]} numberOfLines={2}>{detail}</Text>
      </View>
      {entry.status === "downloading" ? (
        <IconButton icon="close" label={`${entry.title}のダウンロードを中止`} onPress={() => downloads.cancel(entry.trackId)} />
      ) : entry.status === "failed" ? (
        <IconButton icon="refresh" label={`${entry.title}を再試行`} onPress={() => void downloads.start(entry)} />
      ) : (
        <IconButton
          icon="play-circle"
          label={`${entry.title}を再生`}
          disabled={Boolean(license && !license.ok)}
          onPress={() => player.playQueue([{ trackId: entry.trackId, title: entry.title, castName: entry.castName, artworkUrl: null, durationMs: entry.durationMs, chapters: entry.chapters }], 0)}
        />
      )}
      {entry.status !== "downloading" ? (
        <IconButton
          icon="trash-outline"
          label={`${entry.title}を削除`}
          onPress={() => confirm("削除しますか？", `「${entry.title}」を端末から削除します。`, "削除", () => void downloads.remove(entry.trackId))}
        />
      ) : null}
    </View>
  );
}
