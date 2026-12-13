import { router, Stack, useFocusEffect } from "expo-router";
import { useCallback } from "react";
import { FlatList, Pressable, Text, View } from "react-native";
import { useAuth } from "../../src/auth";
import { Banner, Icon } from "../../src/components";
import { usePhotobooks } from "../../src/photobooks";
import { useConnectivity } from "../../src/prefs";
import { theme } from "../../src/theme";
import { Artwork, s, StateView, Sub } from "../../src/ui";

/** L01 → 写真集 (PREMIUM, ADR-0018): the account's photobooks. Opened from the library tab. */
export default function Photobooks() {
  const { signedIn } = useAuth();
  const books = usePhotobooks(signedIn);
  const net = useConnectivity();
  useFocusEffect(useCallback(() => void books.reload(), [books.reload]));
  return (
    <>
      <Stack.Screen options={{ title: "写真集" }} />
      <FlatList
        style={s.screen}
        contentContainerStyle={{ padding: theme.space(2), gap: theme.space(1), paddingBottom: 140 }}
        data={books.items}
        keyExtractor={(b) => b.productId}
        ListHeaderComponent={!net.online ? <Banner tone="warn">写真集はオンラインのときに表示できます（端末には保存しません）。</Banner> : undefined}
        ListEmptyComponent={<StateView loading={books.loading} error={books.error} empty={books.enabled ? "購入した写真集はまだありません。" : "写真集は現在利用できません。"} onRetry={() => void books.reload()} />}
        renderItem={({ item }) => (
          <Pressable
            style={({ pressed }) => [s.card, { flexDirection: "row", alignItems: "center", gap: theme.space(1.5), opacity: pressed ? 0.75 : 1 }]}
            onPress={() => router.push({ pathname: "/photobooks/[id]", params: { id: item.productId } })}
            accessibilityRole="button"
            accessibilityLabel={`${item.title}、${item.cast.name}、${item.photoCount}枚`}
            accessibilityHint="写真集を開きます"
            disabled={!net.online}
          >
            <Artwork uri={item.coverUrl} size={72} label="" seed={item.title} />
            <View style={{ flex: 1, gap: 2 }}>
              <Text style={[s.body, { fontWeight: "700" }]} numberOfLines={2}>{item.title}</Text>
              <Sub>{`${item.cast.name}・${item.photoCount}枚`}</Sub>
            </View>
            <Icon name="chevron-forward" size={20} color={theme.sub} />
          </Pressable>
        )}
      />
    </>
  );
}
