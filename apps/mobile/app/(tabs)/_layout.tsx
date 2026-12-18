import { Ionicons } from "@expo/vector-icons";
import { BlurView } from "expo-blur";
import { BottomTabBar, Tabs } from "expo-router/tabs";
import { type ColorValue, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { Banner, type IconName } from "../../src/components";
import { MiniPlayer } from "../../src/MiniPlayer";
import { useConnectivity } from "../../src/prefs";
import { FONT_JP, theme } from "../../src/theme";

/**
 * Bottom tabs (SPEC 4): ホーム / 探す / 推し / ライブラリ / マイページ. The floating mini player sits
 * above the bar; the bar is frosted paper (blur + 72% paper) with a hairline, so photos scrolling
 * under it stay faintly visible (D, ADR-0030).
 */
const icon = (on: IconName, off: IconName) =>
  function TabIcon({ color, focused }: { color: ColorValue; focused: boolean }) {
    return <Ionicons name={focused ? on : off} size={24} color={color as string} accessibilityElementsHidden importantForAccessibility="no" />;
  };

export default function TabsLayout() {
  const net = useConnectivity();
  const insets = useSafeAreaInsets();
  return (
    <Tabs
      tabBar={(props) => (
        <View style={{ position: "absolute", left: 0, right: 0, bottom: 0 }}>
          {!net.online ? (
            <View style={{ paddingHorizontal: theme.space(1), paddingBottom: theme.space(1) }}>
              <Banner tone="warn">オフラインです。ダウンロード済みの作品だけ再生できます。</Banner>
            </View>
          ) : null}
          <MiniPlayer />
          <View style={{ borderTopWidth: 1, borderTopColor: theme.border, overflow: "hidden" }}>
            <BlurView intensity={40} tint="light" style={{ position: "absolute", top: 0, left: 0, right: 0, bottom: 0 }} />
            <View style={{ position: "absolute", top: 0, left: 0, right: 0, bottom: 0, backgroundColor: "rgba(248,246,239,0.74)" }} />
            <BottomTabBar {...props} />
          </View>
        </View>
      )}
      screenOptions={{
        headerStyle: { backgroundColor: theme.bg },
        headerTintColor: theme.text,
        headerTitleStyle: {},
        headerShadowVisible: false,
        sceneStyle: { backgroundColor: theme.bg },
        tabBarStyle: { backgroundColor: "transparent", borderTopWidth: 0, elevation: 0, height: 60 + insets.bottom, paddingTop: 6, paddingBottom: Math.max(insets.bottom, 6) },
        tabBarActiveTintColor: theme.text,
        tabBarInactiveTintColor: theme.muted,
        tabBarLabelStyle: { fontFamily: FONT_JP, fontSize: 10, lineHeight: 13 },
        // Own Text: the default label is width-measured and clipped "推し" to "推l" on the web preview.
        tabBarLabel: ({ color, children }) => <Text style={{ fontFamily: FONT_JP, fontSize: 10, lineHeight: 13, color }}>{children}</Text>,
      }}
    >
      <Tabs.Screen name="index" options={{ title: "ホーム", headerShown: false, tabBarIcon: icon("home", "home-outline") }} />
      <Tabs.Screen name="search" options={{ title: "探す", headerShown: false, tabBarIcon: icon("search", "search-outline") }} />
      <Tabs.Screen name="follows" options={{ title: "推し", headerShown: false, tabBarIcon: icon("heart", "heart-outline") }} />
      <Tabs.Screen name="library" options={{ title: "ライブラリ", headerShown: false, tabBarIcon: icon("library", "library-outline") }} />
      <Tabs.Screen name="me" options={{ title: "マイページ", headerShown: false, tabBarIcon: icon("person-circle", "person-circle-outline") }} />
    </Tabs>
  );
}

