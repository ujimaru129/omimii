import { BlurView } from "expo-blur";
import { useFonts } from "expo-font";
import { router, Stack } from "expo-router";
import { StatusBar } from "expo-status-bar";
import { useEffect } from "react";
import { Text, View } from "react-native";
import JOST from "../assets/fonts/Jost-400.ttf";
import NOTO_SANS_JP from "../assets/fonts/NotoSansJP-400.ttf";
import { SafeAreaProvider, useSafeAreaInsets } from "react-native-safe-area-context";
import { AuthProvider } from "../src/auth";
import { BonusOfflineProvider } from "../src/bonus-offline";
import { DownloadsProvider } from "../src/downloads";
import { PhotobookOfflineProvider } from "../src/photobook-offline";
import { ensureNoBackupAll } from "../src/no-backup";
import { useNotificationRuntime } from "../src/notifications";
import { PlayerProvider } from "../src/player";
import { PlaylistsProvider } from "../src/playlists";
import { PrefsProvider } from "../src/prefs";
import { previewMode } from "../src/preview/mode";
import { FONT_JP, FONT_LATIN, theme } from "../src/theme";

// Preview on web only: lets the screenshot script navigate without a reload (state is in memory).
if (previewMode && typeof window !== "undefined") (window as unknown as { __previewRouter?: typeof router }).__previewRouter = router;

function PreviewBanner() {
  const insets = useSafeAreaInsets();
  if (!previewMode) return null;
  return (
    <View style={{ backgroundColor: "#4A3B12", paddingTop: insets.top, paddingBottom: 2 }} accessibilityRole="alert">
      <Text style={{ color: "#FFE7A8", fontFamily: FONT_JP, fontSize: 11, textAlign: "center" }}>プレビューモード（サンプルデータ・決済なし）</Text>
    </View>
  );
}

/** Inside AuthProvider: push token refresh on sign-in and routing of tapped notifications. */
function NotificationRuntime() {
  useNotificationRuntime();
  return null;
}

export default function RootLayout() {
  // Bundled faces (OFL): Noto Sans JP for text, Jost for short English labels. On a load error the
  // app still opens with the system font rather than a blank screen.
  const [fontsReady, fontError] = useFonts({
    [FONT_JP]: NOTO_SANS_JP,
    [FONT_LATIN]: JOST,
  });
  // Offline folders made by earlier builds are excluded from device backups too (ADR-0028).
  useEffect(() => { if (!previewMode) void ensureNoBackupAll(); }, []);
  if (!fontsReady && !fontError) return <View style={{ flex: 1, backgroundColor: theme.bg }} />;
  return (
    <SafeAreaProvider>
      <AuthProvider>
        <PrefsProvider>
          <DownloadsProvider>
          <PhotobookOfflineProvider>
          <BonusOfflineProvider>
            <PlaylistsProvider>
            <PlayerProvider>
              <StatusBar style="dark" />
              <NotificationRuntime />
              <View style={{ flex: 1, backgroundColor: theme.bg }}>
              <PreviewBanner />
              <Stack
                screenOptions={{
                  headerStyle: { backgroundColor: theme.bg },
                  headerTintColor: theme.text,
                  headerShadowVisible: false,
                  contentStyle: { backgroundColor: theme.bg },
                  headerBackButtonDisplayMode: "minimal",
                }}
              >
                <Stack.Screen name="(tabs)" options={{ headerShown: false }} />
                <Stack.Screen name="product/[id]" options={{ title: "", headerTransparent: true, headerStyle: { backgroundColor: "transparent" }, headerBackground: FrostedHeader }} />
                <Stack.Screen name="cast/[slug]" options={{ title: "", headerTransparent: true, headerStyle: { backgroundColor: "transparent" }, headerBackground: FrostedHeader }} />
                <Stack.Screen name="player" options={{ presentation: "modal", headerShown: false }} />
                <Stack.Screen name="purchase/[id]" options={{ presentation: "modal", title: "購入の確認" }} />
                <Stack.Screen name="login" options={{ title: "ログイン", presentation: "modal" }} />
                <Stack.Screen name="downloads" options={{ title: "ダウンロード" }} />
                <Stack.Screen name="playlists/index" options={{ title: "プレイリスト" }} />
                <Stack.Screen name="playlists/[id]" options={{ title: "" }} />
                <Stack.Screen name="photobooks/index" options={{ title: "写真集" }} />
                <Stack.Screen name="photobooks/[id]" options={{ title: "" }} />
                <Stack.Screen name="bonuses/[id]" options={{ title: "購入特典" }} />
                <Stack.Screen name="shop/index" options={{ title: "ショップ" }} />
                <Stack.Screen name="shop/[id]" options={{ title: "" }} />
                <Stack.Screen name="shop/order/[id]" options={{ title: "ご注文" }} />
                <Stack.Screen name="shop/orders" options={{ title: "ショップのご注文" }} />
                <Stack.Screen name="shop/prizes" options={{ title: "くじの特典" }} />
                <Stack.Screen name="notifications" options={{ title: "お知らせ設定" }} />
                <Stack.Screen name="account/delete" options={{ title: "退会" }} />
                <Stack.Screen name="legal/[doc]" options={{ title: "" }} />
                <Stack.Screen name="poc" options={{ title: "Phase0 PoC" }} />
              </Stack>
              </View>
            </PlayerProvider>
            </PlaylistsProvider>
          </BonusOfflineProvider>
          </PhotobookOfflineProvider>
          </DownloadsProvider>
        </PrefsProvider>
      </AuthProvider>
    </SafeAreaProvider>
  );
}

/**
 * Header over a page that scrolls under it (product, cast): frosted paper, so the back arrow never
 * sits on top of the jacket or the text. At the top of the page it reads as plain paper.
 */
function FrostedHeader() {
  return (
    <View style={{ flex: 1, overflow: "hidden" }}>
      <BlurView intensity={30} tint="light" style={{ position: "absolute", top: 0, left: 0, right: 0, bottom: 0 }} />
      <View style={{ position: "absolute", top: 0, left: 0, right: 0, bottom: 0, backgroundColor: "rgba(248,246,239,0.86)" }} />
    </View>
  );
}

