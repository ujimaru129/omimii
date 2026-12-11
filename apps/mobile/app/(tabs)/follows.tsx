import type { FollowItem } from "@mimii/domain";
import { router, useFocusEffect } from "expo-router";
import { useCallback, useState } from "react";
import { FlatList, Pressable, Switch, Text, View } from "react-native";
import { api } from "../../src/api";
import { useAuth } from "../../src/auth";
import { errorMessage, useAsync } from "../../src/hooks";
import { theme } from "../../src/theme";
import { Artwork, LoginPrompt, s, StateView, Sub } from "../../src/ui";

/**
 * F01 推し: followed casts with a notify preference. Delivering notifications is Phase2 (SPEC 9);
 * the switch only stores the preference, and the label says so.
 */
export default function Follows() {
  const { signedIn, ready } = useAuth();
  const data = useAsync(() => (signedIn ? api.follows() : Promise.resolve({ items: [] as FollowItem[] })), [signedIn]);
  const [error, setError] = useState<string | null>(null);
  const [items, setItems] = useState<FollowItem[] | null>(null);
  const list = items ?? data.data?.items ?? [];

  useFocusEffect(
    useCallback(() => {
      setItems(null);
      data.reload();
    }, [data.reload]),
  );

  if (!ready) return <StateView loading />;
  if (!signedIn) return <View style={s.screen}><LoginPrompt message="ログインすると好きなキャストを推し登録できます。" onLogin={() => router.push("/login")} /></View>;

  async function setNotify(f: FollowItem, notify: boolean) {
    const prev = list;
    setItems(list.map((x) => (x.castId === f.castId ? { ...x, notify } : x)));
    try {
      await api.follow(f.castId, notify);
      setError(null);
    } catch (e) {
      setItems(prev);
      setError(errorMessage(e));
    }
  }

  return (
    <FlatList
      style={s.screen}
      contentContainerStyle={s.pad}
      data={list}
      keyExtractor={(f) => f.castId}
      ListHeaderComponent={error ? <Text style={{ color: theme.error }} accessibilityLiveRegion="polite">{error}</Text> : undefined}
      ListEmptyComponent={<StateView loading={data.loading} error={data.error} onRetry={data.reload} empty="推し登録したキャストはまだいません。キャストのページから登録できます。" />}
      renderItem={({ item }) => (
        <View style={s.row}>
          <Pressable accessibilityRole="button" accessibilityLabel={item.name} onPress={() => router.push(`/cast/${item.slug}`)} style={{ flexDirection: "row", gap: theme.space(2), alignItems: "center", flex: 1, minHeight: theme.minTap }}>
            <Artwork uri={item.imageUrl} size={56} label="" seed={item.name} />
            <Text style={s.body} numberOfLines={1}>{item.name}</Text>
          </Pressable>
          <View style={{ alignItems: "center" }}>
            <Switch
              value={item.notify}
              onValueChange={(v) => void setNotify(item, v)}
              accessibilityLabel={`${item.name}の新作のお知らせ`}
              trackColor={{ true: theme.accent, false: theme.border }}
            />
            <Sub>お知らせ（準備中）</Sub>
          </View>
        </View>
      )}
    />
  );
}
