import { BottomTabBar, Tabs } from "expo-router/tabs";
import { type ColorValue, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { Banner } from "../../src/components";
import { MiniPlayer } from "../../src/MiniPlayer";
import { useConnectivity } from "../../src/prefs";
import { theme } from "../../src/theme";

/** Bottom tabs (SPEC 4): ホーム / 探す / 推し / ライブラリ / マイページ, with the mini player above the bar. */
const icon = (glyph: string) =>
  function TabIcon({ color }: { color: ColorValue }) {
    return <Text style={{ color, fontSize: 18, lineHeight: 22 }} allowFontScaling={false} accessibilityElementsHidden importantForAccessibility="no">{glyph}</Text>;
  };

export default function TabsLayout() {
  const net = useConnectivity();
  const insets = useSafeAreaInsets();
  return (
    <Tabs
      tabBar={(props) => (
        <View>
          {!net.online ? (
            <View style={{ paddingHorizontal: theme.space(1), paddingBottom: theme.space(1), backgroundColor: theme.bg }}>
              <Banner tone="warn">オフラインです。ダウンロード済みの作品だけ再生できます。</Banner>
            </View>
          ) : null}
          <MiniPlayer />
          <BottomTabBar {...props} />
        </View>
      )}
      screenOptions={{
        headerStyle: { backgroundColor: theme.bg },
        headerTintColor: theme.text,
        headerShadowVisible: false,
        sceneStyle: { backgroundColor: theme.bg },
        tabBarStyle: { backgroundColor: theme.bg, borderTopColor: theme.border, height: 64 + insets.bottom, paddingTop: 4, paddingBottom: Math.max(insets.bottom, 6) },
        tabBarActiveTintColor: theme.accent,
        tabBarInactiveTintColor: theme.sub,
        tabBarLabelStyle: { fontSize: 11, lineHeight: 14, fontWeight: "600" },
      }}
    >
      <Tabs.Screen name="index" options={{ title: "ホーム", headerShown: false, tabBarIcon: icon("⌂") }} />
      <Tabs.Screen name="search" options={{ title: "探す", tabBarIcon: icon("⌕") }} />
      <Tabs.Screen name="follows" options={{ title: "推し", tabBarIcon: icon("♡") }} />
      <Tabs.Screen name="library" options={{ title: "ライブラリ", tabBarIcon: icon("♪") }} />
      <Tabs.Screen name="me" options={{ title: "マイページ", tabBarIcon: icon("☺") }} />
    </Tabs>
  );
}
