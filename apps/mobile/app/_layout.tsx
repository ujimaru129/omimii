import { Inter_400Regular } from "@expo-google-fonts/inter/400Regular";
import { Inter_500Medium } from "@expo-google-fonts/inter/500Medium";
import { Inter_600SemiBold } from "@expo-google-fonts/inter/600SemiBold";
import { Inter_700Bold } from "@expo-google-fonts/inter/700Bold";
import { NotoSansJP_400Regular } from "@expo-google-fonts/noto-sans-jp/400Regular";
import { NotoSansJP_500Medium } from "@expo-google-fonts/noto-sans-jp/500Medium";
import { NotoSansJP_700Bold } from "@expo-google-fonts/noto-sans-jp/700Bold";
import { useFonts } from "expo-font";
import { router, Stack } from "expo-router";
import { StatusBar } from "expo-status-bar";
import { useEffect } from "react";
import { Platform, Text, View } from "react-native";
import { SafeAreaProvider, useSafeAreaInsets } from "react-native-safe-area-context";
import { AuthProvider } from "../src/auth";
import { BonusOfflineProvider } from "../src/bonus-offline";
import { DownloadsProvider } from "../src/downloads";
import { PhotobookOfflineProvider } from "../src/photobook-offline";
import { ensureNoBackupAll } from "../src/no-backup";
import { lockPortrait } from "../src/orientation";
import { useNotificationRuntime } from "../src/notifications";
import { PlayerProvider } from "../src/player";
import { PlaylistsProvider } from "../src/playlists";
import { PrefsProvider } from "../src/prefs";
import { previewMode } from "../src/preview/mode";
import { FONT_JP, FONT_JP_BOLD, FONT_JP_MEDIUM, FONT_NUM, FONT_NUM_BOLD, FONT_NUM_MEDIUM, FONT_NUM_SEMIBOLD, theme } from "../src/theme";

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
  // Bundled faces (OFL, ADR-0042 4): Noto Sans JP 400/500/700 for text, Inter for numbers. On a load
  // error the app still opens with the system font rather than a blank screen.
  const [fontsReady, fontError] = useFonts({
    [FONT_JP]: NotoSansJP_400Regular,
    [FONT_JP_MEDIUM]: NotoSansJP_500Medium,
    [FONT_JP_BOLD]: NotoSansJP_700Bold,
    [FONT_NUM]: Inter_400Regular,
    [FONT_NUM_MEDIUM]: Inter_500Medium,
    [FONT_NUM_SEMIBOLD]: Inter_600SemiBold,
    [FONT_NUM_BOLD]: Inter_700Bold,
  });
  // Offline folders made by earlier builds are excluded from device backups too (ADR-0028).
  useEffect(() => { if (!previewMode) void ensureNoBackupAll(); }, []);
  // Upright everywhere; the photobook viewer unlocks rotation while it is open (ADR-0043). On phones
  // this holds in preview mode too (the 見本アプリ, ADR-0044); the browser preview is left alone.
  useEffect(() => { if (Platform.OS !== "web") lockPortrait(); }, []);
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
              <StatusBar style="light" />
              <NotificationRuntime />
              <View style={{ flex: 1, backgroundColor: theme.bg }}>
              <PreviewBanner />
              <Stack
                screenOptions={{
                  headerStyle: { backgroundColor: theme.bg },
                  headerTintColor: theme.text,
                  headerTitleStyle: { fontFamily: FONT_JP_BOLD, fontSize: 16, color: theme.text },
                  headerShadowVisible: false,
                  contentStyle: { backgroundColor: theme.bg },
                  headerBackButtonDisplayMode: "minimal",
                }}
              >
                <Stack.Screen name="(tabs)" options={{ headerShown: false }} />
                {/* Work and cast pages draw their own floating glass back button over the glow (FloatingHeader). */}
                <Stack.Screen name="product/[id]" options={{ title: "", headerShown: false }} />
                <Stack.Screen name="cast/[slug]" options={{ title: "", headerShown: false }} />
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
