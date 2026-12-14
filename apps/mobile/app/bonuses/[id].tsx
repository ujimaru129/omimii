import { Ionicons } from "@expo/vector-icons";
import { BONUS_KIND_LABEL, type BonusItem, type BonusListResponse, bonusFileName, PHOTOBOOK_PREPARING_POLL_MS } from "@mimii/domain";
import { useAudioPlayer, useAudioPlayerStatus } from "expo-audio";
import { File, Paths } from "expo-file-system";
import { Image } from "expo-image";
import { Asset, requestPermissionsAsync } from "expo-media-library";
import { Stack, useFocusEffect, useLocalSearchParams } from "expo-router";
import { useVideoPlayer, VideoView } from "expo-video";
import { useCallback, useEffect, useRef, useState } from "react";
import { Platform, ScrollView, Text, useWindowDimensions, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { api, ApiError } from "../../src/api";
import { useAuth } from "../../src/auth";
import { Banner, IconButton } from "../../src/components";
import { errorMessage } from "../../src/hooks";
import { usePlayer } from "../../src/player";
import { useConnectivity } from "../../src/prefs";
import { theme } from "../../src/theme";
import { Body, Button, s, StateView, Sub } from "../../src/ui";

/** Tickets are renewed this long before they expire (the list is fetched again). */
const RENEW_BEFORE_MS = 30_000;
const fmtLen = (sec: number) => `${Math.floor(sec / 60)}:${String(Math.floor(sec % 60)).padStart(2, "0")}`;
type Source = NonNullable<BonusItem["media"]>;
const sourceOf = (m: Source) => ({ uri: m.stream.url, headers: m.stream.headers });

/**
 * 購入特典 (ADR-0022, FEATURE_BONUS_CONTENT). Everything comes from the media Worker with a short-lived
 * ticket in the Authorization header. Wallpapers are the buyer's own copy (purchase code marked in)
 * and can be saved to Photos (add-only permission, asked on tap). Voice and video play in the app
 * only, online: nothing is written to the device. Screen recording cannot be prevented and is not
 * claimed to be.
 */
export default function BonusScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const net = useConnectivity();
  const insets = useSafeAreaInsets();
  const [data, setData] = useState<BonusListResponse | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const d = await api.bonuses(String(id));
      setData(d);
      setError(null);
      return d;
    } catch (e) {
      setError(e instanceof ApiError && e.status === 403 ? "この特典を表示する権限がありません（未購入、または返金済み）。" : e instanceof ApiError && e.status === 404 ? "特典は現在表示できません。" : errorMessage(e));
      return null;
    }
  }, [id]);
  useFocusEffect(useCallback(() => { void load(); }, [load]));
  // Renew tickets shortly before they expire, while the screen is open (players keep their position).
  useEffect(() => {
    if (!data) return;
    const t = setTimeout(() => void load(), Math.max(5_000, Date.parse(data.expiresAt) - Date.now() - RENEW_BEFORE_MS));
    return () => clearTimeout(t);
  }, [data, load]);
  // The buyer's wallpaper copies are made after the purchase (ADR-0021): ask again until ready.
  useEffect(() => {
    if (data?.status !== "preparing") return;
    const t = setTimeout(() => void load(), PHOTOBOOK_PREPARING_POLL_MS);
    return () => clearTimeout(t);
  }, [data, load]);

  if (!net.online && !data) return <View style={s.screen}><Stack.Screen options={{ title: "購入特典" }} /><StateView error="特典はオンラインのときに表示できます。" onRetry={() => void load()} /></View>;
  if (!data) return <View style={s.screen}><Stack.Screen options={{ title: "購入特典" }} /><StateView loading={!error} error={error} onRetry={() => void load()} /></View>;
  return (
    <ScrollView style={s.screen} contentContainerStyle={{ padding: theme.space(2), gap: theme.space(3), paddingBottom: insets.bottom + theme.space(4) }}>
      <Stack.Screen options={{ title: "購入特典" }} />
      <View style={{ gap: 4 }}>
        <Sub>{data.title}</Sub>
        <Text style={s.h2} accessibilityRole="header">購入特典</Text>
      </View>
      {!net.online ? <Banner tone="warn">オフラインです。再生や保存はオンラインに戻ってから行えます。</Banner> : null}
      {error ? <Banner tone="warn">{error}</Banner> : null}
      {data.status === "preparing" ? <Banner tone="info">あなた専用の壁紙を用意しています。数秒で表示されます。</Banner> : null}
      {data.status === "failed" ? <Banner tone="warn">壁紙の準備に失敗しました。時間をおいて開き直してください。</Banner> : null}
      {data.items.length === 0 ? <Sub>この作品の特典はまだありません。</Sub> : null}
      {data.items.map((b) => <BonusCard key={b.id} b={b} />)}
      <Text style={[s.sub, { fontSize: 11 }]}>
        壁紙はご本人の端末で使うためのものです。保存した画像にはご購入を識別する情報が含まれます。再配布・転載・AI 学習への利用は禁止されています。ボイスと動画はアプリ内での再生のみです。
      </Text>
    </ScrollView>
  );
}

function BonusCard({ b }: { b: BonusItem }) {
  return (
    <View style={{ gap: theme.space(1), padding: theme.space(2), borderRadius: 16, backgroundColor: theme.card }}>
      <View style={{ flexDirection: "row", alignItems: "center", gap: theme.space(1) }}>
        <Text style={[s.sub, { fontWeight: "700" }]}>{BONUS_KIND_LABEL[b.kind]}</Text>
        <Text style={[s.body, { fontWeight: "700", flex: 1 }]} accessibilityRole="header">{b.title}</Text>
      </View>
      {!b.available ? <Sub>この特典は配信を終了しました。</Sub>
        : b.kind === "wallpaper" ? <Wallpaper b={b} />
        : b.kind === "video" ? <Video b={b} />
        : <Voice b={b} />}
      {b.available && b.kind !== "wallpaper" && b.description ? <Sub>{b.description}</Sub> : null}
    </View>
  );
}

function Wallpaper({ b }: { b: BonusItem }) {
  const { userId } = useAuth();
  const { width } = useWindowDimensions();
  const [saving, setSaving] = useState(false);
  const [note, setNote] = useState<{ tone: "info" | "warn"; text: string } | null>(null);
  const w = Math.min(width - theme.space(8), 320);
  const h = b.width && b.height ? Math.round((w * b.height) / b.width) : Math.round(w * 16 / 9);
  const shown = b.media ?? b.thumb;

  const save = async () => {
    if (!b.media) return;
    setSaving(true);
    setNote(null);
    const tmp = new File(Paths.cache, bonusFileName(b.id));
    try {
      // Add-only access: the app never reads the photo library.
      const perm = await requestPermissionsAsync(true, ["photo"]);
      if (!perm.granted) {
        setNote({ tone: "warn", text: "写真への保存が許可されていません。設定アプリで「写真」へのアクセス（追加のみ）を許可してください。" });
        return;
      }
      if (tmp.exists) tmp.delete();
      const done = await File.createDownloadTask(b.media.stream.url, tmp, { headers: b.media.stream.headers }).downloadAsync();
      if (!done) throw new Error("cancelled");
      await Asset.create(done.uri);
      setNote({ tone: "info", text: "写真に保存しました。「写真」アプリから壁紙に設定できます。" });
    } catch (e) {
      setNote({ tone: "warn", text: `保存できませんでした：${errorMessage(e)}` });
    } finally {
      if (tmp.exists) tmp.delete();
      setSaving(false);
    }
  };

  return (
    <View style={{ gap: theme.space(1), alignItems: "flex-start" }}>
      {shown ? (
        <Image
          source={{ uri: shown.stream.url, headers: shown.stream.headers, cacheKey: `${b.id}:${b.media ? "wall" : "thumb"}:${userId ?? ""}` }}
          cachePolicy="memory"
          style={{ width: w, height: h, borderRadius: 12, backgroundColor: "#000" }}
          contentFit="cover"
          accessible
          accessibilityLabel={b.description}
        />
      ) : null}
      {b.media ? (
        Platform.OS === "web" ? <Sub>保存はアプリで行えます。</Sub> : <Button label="写真に保存" busy={saving} onPress={() => void save()} />
      ) : <Sub>壁紙を準備しています…</Sub>}
      {note ? <Banner tone={note.tone}>{note.text}</Banner> : null}
      {b.width && b.height ? <Text style={[s.sub, { fontSize: 11 }]}>{`${b.width}×${b.height}px`}</Text> : null}
    </View>
  );
}

/** A renewed ticket swaps the source at the same position, as the main player does. */
function useRenewedSource(media: Source | null, swap: (m: Source) => void) {
  const auth = media?.stream.headers.authorization ?? null;
  const first = useRef(true);
  useEffect(() => {
    if (first.current) { first.current = false; return; }
    if (media) swap(media);
    // Only a new ticket matters, not a new object for the same one.
  }, [auth]);
}

function Voice({ b }: { b: BonusItem }) {
  const main = usePlayer();
  const player = useAudioPlayer(b.media ? sourceOf(b.media) : null, { updateInterval: 500 });
  const status = useAudioPlayerStatus(player);
  useRenewedSource(b.media, (m) => {
    const at = player.currentTime;
    const wasPlaying = player.playing;
    player.replace(sourceOf(m));
    void player.seekTo(at).then(() => { if (wasPlaying) player.play(); });
  });
  const total = status.duration || (b.durationMs ?? 0) / 1000;
  const toggle = () => {
    if (status.playing) { player.pause(); return; }
    // One thing at a time: the bonus pauses the main player.
    if (main.playing) main.toggle();
    if (status.didJustFinish || (total > 0 && status.currentTime >= total - 0.5)) void player.seekTo(0);
    player.play();
  };
  return (
    <View style={{ flexDirection: "row", alignItems: "center", gap: theme.space(1.5) }}>
      <IconButton icon={status.playing ? "pause" : "play"} label={status.playing ? `${b.title}を一時停止` : `${b.title}を再生`} onPress={toggle} primary size={48} iconSize={22} disabled={!b.media} />
      <Body style={{ fontVariant: ["tabular-nums"] }}>{`${fmtLen(status.currentTime)} / ${fmtLen(total)}`}</Body>
      {status.isBuffering ? <Ionicons name="hourglass-outline" size={16} color={theme.sub} accessibilityLabel="読み込み中" /> : null}
    </View>
  );
}

function Video({ b }: { b: BonusItem }) {
  const main = usePlayer();
  const { width } = useWindowDimensions();
  const player = useVideoPlayer(b.media ? sourceOf(b.media) : null, (p) => { p.loop = false; });
  useRenewedSource(b.media, (m) => {
    const at = player.currentTime;
    const wasPlaying = player.playing;
    void player.replaceAsync(sourceOf(m)).then(() => { player.currentTime = at; if (wasPlaying) player.play(); });
  });
  useEffect(() => {
    const sub = player.addListener("playingChange", ({ isPlaying }) => { if (isPlaying && main.playing) main.toggle(); });
    return () => sub.remove();
  }, [player, main]);
  const w = width - theme.space(8);
  const h = b.width && b.height ? Math.min(Math.round((w * b.height) / b.width), 560) : Math.round((w * 9) / 16);
  return (
    <VideoView
      player={player}
      style={{ width: w, height: h, borderRadius: 12, backgroundColor: "#000" }}
      nativeControls
      contentFit="contain"
      allowsPictureInPicture={false}
      fullscreenOptions={{ enable: true }}
      accessibilityLabel={b.title}
    />
  );
}
