import type { FollowItem } from "@mimii/domain";
import { router, useFocusEffect } from "expo-router";
import { useCallback, useState } from "react";
import { FlatList, Pressable, Switch, Text, View } from "react-native";
import { api } from "../../src/api";
import { useAuth } from "../../src/auth";
import { errorMessage, useAsync } from "../../src/hooks";
import { useNotificationSettings } from "../../src/notifications";
import { TabHeader } from "../../src/components";
import { TAB_SCREEN_BOTTOM, theme } from "../../src/theme";
import { Artwork, Button, ja, LoginPrompt, s, StateView, Sub } from "../../src/ui";

/**
 * F01 Like: followed casts with a per-cast notify switch. Notifications go out only when the account
 * switch in お知らせ設定 is on as well (Phase2 P2-3, ADR-0019). While the server flag is off the
 * switch only stores the preference, and the header says so.
 */
export default function Follows() {
  const { signedIn, ready } = useAuth();
  const data = useAsync(() => (signedIn ? api.follows() : Promise.resolve({ items: [] as FollowItem[] })), [signedIn]);
  // Work counts come from the public cast list (A11); a cast missing there simply shows no count.
  const casts = useAsync(() => (signedIn ? api.casts() : Promise.resolve({ items: [] })), [signedIn]);
  const workCount = new Map((casts.data?.items ?? []).map((c) => [c.slug, c.productCount]));
  const [error, setError] = useState<string | null>(null);
  const [items, setItems] = useState<FollowItem[] | null>(null);
  const list = items ?? data.data?.items ?? [];
  const notifications = useNotificationSettings();
  const reloadNotifications = notifications.reload;

  useFocusEffect(
    useCallback(() => {
      setItems(null);
      data.reload();
      void reloadNotifications();
    }, [data.reload, reloadNotifications]),
  );

  if (!ready) return <StateView loading />;
  if (!signedIn) {
    return (
      <View style={[s.screen, { paddingHorizontal: theme.space(2) }]}>
        <TabHeader title="Like" />
        <LoginPrompt message="ログインすると、好きなキャストを Like できます。" onLogin={() => router.push("/login")} />
      </View>
    );
  }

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
      contentContainerStyle={{ paddingHorizontal: theme.space(2.5), paddingBottom: TAB_SCREEN_BOTTOM, gap: theme.space(0.5) }}
      data={list}
      keyExtractor={(f) => f.castId}
      ListHeaderComponent={
        <TabHeader title="Like">
          {notifications.available === false ? (
            <Sub>新作のお知らせ配信は準備中です。設定だけ先に保存できます。</Sub>
          ) : notifications.available ? (
            <Pressable accessibilityRole="button" onPress={() => router.push("/notifications")} style={{ minHeight: theme.minTap, justifyContent: "center" }}>
              <Sub>
                {notifications.settings?.enabled
                  ? `お知らせはオンです（おやすみ時間 ${notifications.settings.quietStart}〜${notifications.settings.quietEnd}）。お知らせ設定を開く ›`
                  : "お知らせはオフです。届けるには「お知らせ設定」でオンにしてください ›"}
              </Sub>
            </Pressable>
          ) : null}
          {error ? <Text style={[s.sub, { color: theme.error }]} accessibilityLiveRegion="polite">{error}</Text> : null}
          <View style={{ height: theme.space(1) }} />
        </TabHeader>
      }
      ListEmptyComponent={
        <StateView
          loading={data.loading}
          error={data.error}
          onRetry={data.reload}
          empty="Like したキャストはまだいません。"
          action={{ label: "キャストを探す", onPress: () => router.navigate("/search") }}
        />
      }
      ListFooterComponent={
        list.length ? <Button label="キャストを探す" kind="secondary" onPress={() => router.navigate("/search")} style={{ marginTop: theme.space(3) }} /> : undefined
      }
      renderItem={({ item }) => {
        const count = workCount.get(item.slug);
        const works = count === undefined ? "" : `作品${count}件`;
        return (
          <View style={s.row}>
            <Pressable accessibilityRole="button" accessibilityLabel={works ? `${item.name}、${works}` : item.name} onPress={() => router.push(`/cast/${item.slug}`)} style={{ flexDirection: "row", gap: theme.space(2), alignItems: "center", flex: 1, minHeight: theme.minTap }}>
              <Artwork uri={item.imageUrl} size={52} label="" seed={item.name} round />
              <View style={{ flex: 1, gap: 2 }}>
                <Text style={[s.rowTitle, { fontSize: 14 }]} numberOfLines={2}>{ja(item.name)}</Text>
                {/* A11: what the row holds, and what the switch on the right does, in one line. */}
                <Text style={s.meta}>{works ? `${works}・新作のお知らせ` : "新作のお知らせ"}</Text>
              </View>
            </Pressable>
            <Switch
              value={item.notify}
              onValueChange={(v) => void setNotify(item, v)}
              accessibilityLabel={`${item.name}の新作のお知らせ`}
              trackColor={{ true: theme.accent, false: "#3A3A40" }}
              thumbColor={theme.text}
              {...({ activeThumbColor: theme.text } as object)}
            />
          </View>
        );
      }}
    />
  );
}
