import { Ionicons } from "@expo/vector-icons";
import { formatDuration, photobookPageCount } from "@mimii/domain";
import { router, Stack } from "expo-router";
import { useEffect, useState } from "react";
import { FlatList, Pressable, Text, View } from "react-native";
import { type BonusSource, type SavedBonus, sourceOf, useBonusOffline } from "../src/bonus-offline";
import { Banner, confirmDestructive, Divider, formatBytes, formatRemaining, IconButton, ProgressBar, SwitchRow } from "../src/components";
import { type DownloadEntry, type LicenseState, useDownloads } from "../src/downloads";
import { type SavedBook, usePhotobookOffline } from "../src/photobook-offline";
import { usePlayer } from "../src/player";
import { useConnectivity, usePrefs } from "../src/prefs";
import { theme } from "../src/theme";
import { Artwork, Button, Card, ja, s, Sub } from "../src/ui";

/**
 * L03 ダウンロード管理: progress / cancel / delete, storage used and free, Wi-Fi-only setting,
 * remaining offline license time. A license is renewed automatically when online; an expired one
 * means the file stays but cannot play until the app is online again.
 */
export default function Downloads() {
  const downloads = useDownloads();
  const photobooks = usePhotobookOffline();
  const bonuses = useBonusOffline();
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
                <Text style={s.body}>{formatBytes(downloads.usedBytes + photobooks.usedBytes + bonuses.usedBytes)}</Text>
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
            <SavedPhotobooks />
            <SavedBonuses />
            {(photobooks.books.length || bonuses.entries.length) && entries.length ? <Text style={[s.h2, { marginTop: theme.space(1) }]} accessibilityRole="header">音声</Text> : null}
          </View>
        }
        ListEmptyComponent={photobooks.books.length || bonuses.entries.length ? undefined : <EmptyDownloads />}
        renderItem={({ item }) => <EntryRow entry={item} />}
        ListFooterComponent={
          entries.length ? (
            <View style={{ marginTop: theme.space(3) }}>
              <Button
                label="すべて削除"
                kind="secondary"
                onPress={() => confirmDestructive("すべて削除しますか？", "ダウンロードしたファイルを端末から削除します。購入した作品はライブラリから引き続き再生できます。", "削除", () => void downloads.removeAll())}
              />
            </View>
          ) : undefined
        }
      />
    </View>
  );
}

/** Nothing downloaded: the hint shows the same icon as the button on each library row (A46). */
function EmptyDownloads() {
  return (
    <View style={s.state}>
      <Text style={[s.sub, { textAlign: "center" }]}>{ja("ダウンロードした作品はありません。")}</Text>
      <Text style={[s.sub, { textAlign: "center" }]} accessibilityLabel="ライブラリの各作品のダウンロードボタンからダウンロードできます。">
        {"ライブラリの "}
        <Ionicons name="arrow-down-circle-outline" size={18} color={theme.text} />
        {` ${ja("からダウンロードできます。")}`}
      </Text>
      <Button label="ライブラリを開く" kind="secondary" onPress={() => router.navigate("/library")} style={{ alignSelf: "stretch" }} />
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
      <Artwork uri={entry.artworkUrl ?? null} size={48} label="" seed={entry.title} />
      <View style={{ flex: 1, gap: 3 }} accessible accessibilityLabel={`${entry.title}、${entry.castName}、${detail}`}>
        <Text style={s.body} numberOfLines={1}>{entry.title}</Text>
        <Sub numberOfLines={1}>{`${entry.castName}・${formatDuration(entry.durationMs)}`}</Sub>
        {entry.status === "downloading" ? <ProgressBar value={entry.progress} /> : null}
        {/* one fact per line, so "残り7日" never breaks before 日 */}
        {(entry.status === "done" ? detail.split("・") : [detail]).map((part) => (
          <Text key={part} style={[s.sub, warn ? { color: theme.error } : null]} numberOfLines={2}>{part}</Text>
        ))}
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
          onPress={() => confirmDestructive("削除しますか？", `「${entry.title}」を端末から削除します。`, "削除", () => void downloads.remove(entry.trackId))}
        />
      ) : null}
    </View>
  );
}

/** 写真集の保存データ (ADR-0026): size, offline time left, open, delete. */
function SavedPhotobooks() {
  const photobooks = usePhotobookOffline();
  const books = [...photobooks.books].sort((a, b) => b.savedAt - a.savedAt);
  if (!photobooks.supported || !books.length) return null;
  return (
    <View style={{ gap: theme.space(1) }}>
      <Text style={s.h2} accessibilityRole="header">写真集</Text>
      {photobooks.lastError ? (
        <Pressable onPress={photobooks.clearError} accessibilityRole="button" accessibilityHint="タップで閉じます">
          <Banner tone="warn">{photobooks.lastError}</Banner>
        </Pressable>
      ) : null}
      {books.map((b, i) => (
        <View key={b.productId}>
          {i ? <Divider /> : null}
          <SavedPhotobookRow book={b} />
        </View>
      ))}
      <Sub>保存した写真集は暗号化され、この端末のこのアカウントでのみ表示できます（7日ごとにオンラインで自動更新）。</Sub>
    </View>
  );
}

function SavedPhotobookRow({ book }: { book: SavedBook }) {
  const photobooks = usePhotobookOffline();
  const { licenseState } = photobooks;
  const [license, setLicense] = useState<LicenseState | null>(null);
  useEffect(() => {
    if (book.status !== "done") return;
    let live = true;
    void licenseState(book.productId).then((l) => live && setLicense(l));
    return () => { live = false; };
  }, [book.status, book.productId, book.licenseExpiresAt, licenseState]);
  const pages = photobookPageCount(book.photos.filter((p) => p.available));
  const detail = book.status === "saving"
    ? `保存中 ${Math.round(book.progress * 100)}%`
    : [formatBytes(book.bytes), license ? (license.ok ? `オフライン表示 ${formatRemaining(license.remainingMs)}` : "期限切れ（オンラインで開くと更新）") : null].filter(Boolean).join("・");
  return (
    <View style={{ flexDirection: "row", alignItems: "center", gap: theme.space(1.5), paddingVertical: theme.space(1.5) }}>
      <Artwork uri={null} size={48} height={72} label="" seed={book.title} kind="photobook" />
      <View style={{ flex: 1, gap: 3 }} accessible accessibilityLabel={`${book.title}、${book.castName}、${pages}ページ、${detail}`}>
        <Text style={s.body} numberOfLines={1}>{book.title}</Text>
        <Sub numberOfLines={1}>{`${book.castName}・${pages}ページ`}</Sub>
        {book.status === "saving" ? <ProgressBar value={book.progress} /> : null}
        <Text style={[s.sub, license && !license.ok ? { color: theme.error } : null]} numberOfLines={2}>{detail}</Text>
      </View>
      {book.status === "saving" ? (
        <IconButton icon="close" label={`${book.title}の保存を中止`} onPress={() => photobooks.cancel(book.productId)} />
      ) : (
        <>
          <IconButton icon="images-outline" label={`${book.title}を開く`} onPress={() => router.push({ pathname: "/photobooks/[id]", params: { id: book.productId } })} />
          <IconButton
            icon="trash-outline"
            label={`${book.title}を削除`}
            onPress={() => confirmDestructive("削除しますか？", `「${book.title}」の保存データを端末から削除します。購入した写真集はオンラインで引き続き見られます。`, "削除", () => void photobooks.remove(book.productId))}
          />
        </>
      )}
    </View>
  );
}

/** Voice / video bonuses (ADR-0027) and lottery prizes (ADR-0031 §6) kept for offline play, grouped by product / lottery. */
function SavedBonuses() {
  const bonuses = useBonusOffline();
  if (!bonuses.supported || !bonuses.entries.length) return null;
  const byProduct = new Map<string, { productId: string; source: BonusSource; list: SavedBonus[] }>();
  for (const e of [...bonuses.entries].sort((a, b) => b.savedAt - a.savedAt)) {
    const k = `${sourceOf(e)}/${e.productId}`;
    const g = byProduct.get(k) ?? { productId: e.productId, source: sourceOf(e), list: [] };
    byProduct.set(k, { ...g, list: [...g.list, e] });
  }
  return (
    <View style={{ gap: theme.space(1) }}>
      <Text style={s.h2} accessibilityRole="header">{bonuses.entries.some((e) => sourceOf(e) === "lottery") ? "特典" : "購入特典"}</Text>
      {bonuses.lastError ? (
        <Pressable onPress={bonuses.clearError} accessibilityRole="button" accessibilityHint="タップで閉じます">
          <Banner tone="warn">{bonuses.lastError}</Banner>
        </Pressable>
      ) : null}
      {[...byProduct.entries()].map(([k, g], i) => (
        <View key={k}>
          {i ? <Divider /> : null}
          <SavedBonusRow productId={g.productId} source={g.source} list={g.list} />
        </View>
      ))}
      <Sub>保存した特典は、アプリの中でだけ、この端末のこのアカウントで再生できます（7日ごとにオンラインで自動更新）。</Sub>
    </View>
  );
}

function SavedBonusRow({ productId, source, list }: { productId: string; source: BonusSource; list: SavedBonus[] }) {
  const bonuses = useBonusOffline();
  const { licenseState } = bonuses;
  const [license, setLicense] = useState<LicenseState | null>(null);
  const done = list.filter((e) => e.status === "done");
  const saving = list.find((e) => e.status === "saving");
  const title = list[0]?.productTitle ?? "";
  const expires = done[0]?.licenseExpiresAt ?? null;
  useEffect(() => {
    if (!done.length) return;
    let live = true;
    void licenseState(productId, source).then((l) => live && setLicense(l));
    return () => { live = false; };
  }, [done.length, productId, source, expires, licenseState]);
  const what = source === "lottery" ? "くじの特典" : "購入特典";
  const bytes = done.reduce((n, e) => n + e.bytes, 0);
  const names = list.map((e) => e.title).join("・");
  const detail = saving
    ? `保存中 ${Math.round(saving.progress * 100)}%`
    : [`${done.length}点`, formatBytes(bytes), license ? (license.ok ? `オフライン再生 ${formatRemaining(license.remainingMs)}` : "期限切れ（オンラインで開くと更新）") : null].filter(Boolean).join("・");
  return (
    <View style={{ flexDirection: "row", alignItems: "center", gap: theme.space(1.5), paddingVertical: theme.space(1.5) }}>
      <Artwork uri={null} size={48} label="" seed={title} />
      <View style={{ flex: 1, gap: 3 }} accessible accessibilityLabel={`${title}の${what}、${names}、${detail}`}>
        <Text style={s.body} numberOfLines={1}>{title}</Text>
        <Sub numberOfLines={1}>{names}</Sub>
        {saving ? <ProgressBar value={saving.progress} /> : null}
        <Text style={[s.sub, license && !license.ok ? { color: theme.error } : null]} numberOfLines={2}>{detail}</Text>
      </View>
      {saving ? (
        <IconButton icon="close" label={`${saving.title}の保存を中止`} onPress={() => bonuses.cancel(saving.bonusId)} />
      ) : (
        <>
          <IconButton
            icon="gift-outline"
            label={`${title}の${what}を開く`}
            onPress={() => (source === "lottery" ? router.push("/shop/prizes") : router.push({ pathname: "/bonuses/[id]", params: { id: productId } }))}
          />
          <IconButton
            icon="trash-outline"
            label={`${title}の${what}を削除`}
            onPress={() => confirmDestructive("削除しますか？", `「${title}」の${what}の保存データを端末から削除します。特典はオンラインで引き続き再生できます。`, "削除", () => void bonuses.removeProduct(productId, source))}
          />
        </>
      )}
    </View>
  );
}
