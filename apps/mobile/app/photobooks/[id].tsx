import { PHOTOBOOK_PREPARING_POLL_MS, type PhotobookDetail, photoPositionLabel } from "@mimii/domain";
import { Image } from "expo-image";
import { Stack, useFocusEffect, useLocalSearchParams } from "expo-router";
import { useCallback, useEffect, useRef, useState } from "react";
import { AccessibilityInfo, FlatList, Text, useWindowDimensions, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { api, ApiError } from "../../src/api";
import { useAuth } from "../../src/auth";
import { Banner, IconButton } from "../../src/components";
import { errorMessage } from "../../src/hooks";
import { useConnectivity } from "../../src/prefs";
import { theme } from "../../src/theme";
import { s, StateView, Sub } from "../../src/ui";

/** Tickets are renewed this long before they expire (the photobook is fetched again). */
const RENEW_BEFORE_MS = 30_000;

/**
 * 写真集ビューア (PREMIUM, ADR-0018). Photos come from the media Worker with a short-lived ticket in
 * the Authorization header; they are kept in memory only (never written to the device), so the
 * viewer works online only. Screenshots cannot be prevented and are not claimed to be.
 */
export default function PhotobookViewer() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const { width, height } = useWindowDimensions();
  const { userId } = useAuth();
  const insets = useSafeAreaInsets();
  const net = useConnectivity();
  const [book, setBook] = useState<PhotobookDetail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [index, setIndex] = useState(0);
  const list = useRef<FlatList<PhotobookDetail["photos"][number]>>(null);

  const load = useCallback(async () => {
    try {
      setBook(await api.photobook(String(id)));
      setError(null);
    } catch (e) {
      setError(e instanceof ApiError && e.status === 403 ? "この写真集を表示する権限がありません（未購入、または返金済み）。" : e instanceof ApiError && e.status === 404 ? "写真集は現在表示できません。" : errorMessage(e));
    }
  }, [id]);
  useFocusEffect(useCallback(() => { void load(); }, [load]));

  // Renew tickets shortly before they expire, while the screen is open.
  useEffect(() => {
    if (!book) return;
    const t = setTimeout(() => void load(), Math.max(5_000, Date.parse(book.expiresAt) - Date.now() - RENEW_BEFORE_MS));
    return () => clearTimeout(t);
  }, [book, load]);

  // The buyer's watermarked copies are made after the purchase (ADR-0021): ask again until ready.
  useEffect(() => {
    if (book?.status !== "preparing") return;
    const t = setTimeout(() => void load(), PHOTOBOOK_PREPARING_POLL_MS);
    return () => clearTimeout(t);
  }, [book, load]);

  const total = book?.photos.length ?? 0;
  useEffect(() => {
    if (total) AccessibilityInfo.announceForAccessibility(photoPositionLabel(index, total));
  }, [index, total]);
  const onViewable = useRef(({ viewableItems }: { viewableItems: { index?: number | null }[] }) => {
    const first = viewableItems[0];
    if (first?.index != null) setIndex(first.index);
  }).current;
  const go = (d: number) => {
    const next = Math.min(Math.max(index + d, 0), Math.max(total - 1, 0));
    list.current?.scrollToIndex({ index: next, animated: true });
    setIndex(next);
  };

  if (!net.online && !book) return <View style={s.screen}><Stack.Screen options={{ title: "写真集" }} /><StateView error="写真集はオンラインのときに表示できます。" onRetry={() => void load()} /></View>;
  if (!book) return <View style={s.screen}><Stack.Screen options={{ title: "写真集" }} /><StateView loading={!error} error={error} onRetry={() => void load()} /></View>;

  const stageH = Math.max(240, height - insets.top - insets.bottom - 220);
  const current = book.photos[index];
  return (
    <View style={[s.screen, { paddingBottom: insets.bottom }]}>
      <Stack.Screen options={{ title: book.title }} />
      {!net.online ? <Banner tone="warn">オフラインです。表示済みの写真だけ見られます。</Banner> : null}
      {error ? <Banner tone="warn">{error}</Banner> : null}
      <FlatList
        ref={list}
        data={book.photos}
        keyExtractor={(p) => p.id}
        horizontal
        pagingEnabled
        showsHorizontalScrollIndicator={false}
        onViewableItemsChanged={onViewable}
        viewabilityConfig={{ itemVisiblePercentThreshold: 60 }}
        getItemLayout={(_, i) => ({ length: width, offset: width * i, index: i })}
        initialNumToRender={2}
        windowSize={3}
        renderItem={({ item, index: i }) => (
          <View style={{ width, height: stageH, alignItems: "center", justifyContent: "center", backgroundColor: "#000" }}>
            {item.available && item.view ? (
              <Image
                source={{ uri: item.view.stream.url, headers: item.view.stream.headers, cacheKey: `${item.id}:view:${userId ?? ""}` }}
                cachePolicy="memory"
                style={{ width, height: stageH }}
                contentFit="contain"
                accessibilityLabel={`${photoPositionLabel(i, book.photos.length)}：${item.alt}`}
                accessible
              />
            ) : item.available ? (
              <Text style={[s.sub, { textAlign: "center", padding: theme.space(3) }]} accessibilityLiveRegion="polite">
                {book.status === "failed" ? "写真集の準備に失敗しました。数分おいてから、もう一度開いてください。" : "写真集を準備しています。購入後に初めて開くときだけ、数十秒かかることがあります。"}
              </Text>
            ) : (
              <Text style={[s.sub, { textAlign: "center", padding: theme.space(3) }]} accessibilityLabel={`${photoPositionLabel(i, book.photos.length)}：${item.alt}`}>{item.alt}</Text>
            )}
          </View>
        )}
      />
      <View style={{ padding: theme.space(2), gap: theme.space(1) }}>
        <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between" }}>
          <IconButton icon="chevron-back" label="前の写真" onPress={() => go(-1)} disabled={index === 0} iconSize={28} />
          <Text style={[s.body, { fontWeight: "700", fontVariant: ["tabular-nums"] }]} accessibilityLiveRegion="polite">{total ? photoPositionLabel(index, total) : "写真はありません"}</Text>
          <IconButton icon="chevron-forward" label="次の写真" onPress={() => go(1)} disabled={index >= total - 1} iconSize={28} />
        </View>
        {current?.available ? <Sub numberOfLines={3}>{current.alt}</Sub> : null}
        <Text style={[s.sub, { fontSize: 11 }]}>写真は端末に保存されません。無断転載・複製・AI 学習への利用は禁止されています。</Text>
      </View>
    </View>
  );
}
