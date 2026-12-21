import { Ionicons } from "@expo/vector-icons";
import { BottomTabBar, Tabs } from "expo-router/tabs";
import { type ColorValue, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { Banner, type IconName } from "../../src/components";
import { Glass } from "../../src/glass";
import { MiniPlayer } from "../../src/MiniPlayer";
import { useConnectivity } from "../../src/prefs";
import { FONT_NUM_MEDIUM, TAB_BAR_GAP, TAB_BAR_H, theme } from "../../src/theme";

/**
 * Bottom tabs (SPEC 4, named in English since 2026-12-21): Home / Search / Like / Library / Me. ADR-0046 2: a band of
 * `glassStrong` floating 12 from the sides and 18 from the bottom (radius 32, 64 high); the mini player,
 * the same glass, floats just above it. Pages scroll under both (TAB_SCREEN_BOTTOM).
 */
const icon = (on: IconName, off: IconName) =>
  function TabIcon({ color, focused }: { color: ColorValue; focused: boolean }) {
    return <Ionicons name={focused ? on : off} size={22} color={color as string} accessibilityElementsHidden importantForAccessibility="no" />;
  };

export default function TabsLayout() {
  const net = useConnectivity();
  const insets = useSafeAreaInsets();
  const bottom = Math.max(TAB_BAR_GAP, insets.bottom);
  return (
    <Tabs
      tabBar={(props) => (
        <View pointerEvents="box-none" style={{ position: "absolute", left: 0, right: 0, bottom: 0, paddingBottom: bottom }}>
          {!net.online ? (
            <View style={{ paddingHorizontal: theme.space(1.5), paddingBottom: theme.space(1) }}>
              <Banner tone="warn">オフラインです。ダウンロード済みの作品だけ再生できます。</Banner>
            </View>
          ) : null}
          <MiniPlayer />
          <Glass strong radius={TAB_BAR_H / 2} style={{ marginHorizontal: theme.space(1.5), height: TAB_BAR_H, justifyContent: "center" }}>
            <BottomTabBar {...props} insets={{ ...props.insets, bottom: 0, left: 0, right: 0 }} />
          </Glass>
        </View>
      )}
      screenOptions={{
        headerStyle: { backgroundColor: theme.bg },
        headerTintColor: theme.text,
        headerShadowVisible: false,
        sceneStyle: { backgroundColor: theme.bg },
        tabBarStyle: { backgroundColor: "transparent", borderTopWidth: 0, elevation: 0, height: TAB_BAR_H - 2, paddingTop: 8, paddingBottom: 8 },
        tabBarActiveTintColor: theme.text,
        tabBarInactiveTintColor: theme.soft,
        tabBarLabelStyle: { fontFamily: FONT_NUM_MEDIUM, fontSize: 10.5, lineHeight: 13 },
        // Own Text: the default label is width-measured and clipped short labels on the web preview.
        tabBarLabel: ({ color, children }) => <Text style={{ fontFamily: FONT_NUM_MEDIUM, fontSize: 10.5, lineHeight: 13, letterSpacing: 0.2, color, marginTop: 2 }}>{children}</Text>,
      }}
    >
      <Tabs.Screen name="index" options={{ title: "Home", headerShown: false, tabBarIcon: icon("home", "home-outline") }} />
      <Tabs.Screen name="search" options={{ title: "Search", headerShown: false, tabBarIcon: icon("search", "search-outline") }} />
      <Tabs.Screen name="follows" options={{ title: "Like", headerShown: false, tabBarIcon: icon("heart", "heart-outline") }} />
      <Tabs.Screen name="library" options={{ title: "Library", headerShown: false, tabBarIcon: icon("library", "library-outline") }} />
      <Tabs.Screen name="me" options={{ title: "Me", headerShown: false, tabBarIcon: icon("person-circle", "person-circle-outline") }} />
    </Tabs>
  );
}
