import { BottomTabBar, Tabs } from "expo-router/tabs";
import { Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { Banner } from "../../src/components";
import { MiniPlayer } from "../../src/MiniPlayer";
import { useConnectivity } from "../../src/prefs";
import { FONT_JP, FONT_JP_BOLD, TAB_BAR_H, theme } from "../../src/theme";

/**
 * Bottom tabs (SPEC 4, named in English since 2026-12-21): Home / Search / Like / Library / Me.
 * ADR-0048 §5: paper with a rule on top, the names as text (11); the chosen one ink and bold, the others
 * sub. The mini player (white glass) floats 12 above it. Pages scroll under both (TAB_SCREEN_BOTTOM).
 */
const label = ({ focused, children }: { focused: boolean; children: string }) => (
  <Text style={{ fontFamily: focused ? FONT_JP_BOLD : FONT_JP, fontSize: 11, lineHeight: 16, color: focused ? theme.text : theme.sub }} numberOfLines={1}>{children}</Text>
);

export default function TabsLayout() {
  const net = useConnectivity();
  const insets = useSafeAreaInsets();
  const bottom = Math.max(8, insets.bottom);
  return (
    <Tabs
      tabBar={(props) => (
        <View pointerEvents="box-none" style={{ position: "absolute", left: 0, right: 0, bottom: 0 }}>
          {!net.online ? (
            <View style={{ paddingHorizontal: theme.space(1.5), paddingBottom: theme.space(1) }}>
              <Banner tone="warn">オフラインです。ダウンロード済みの作品だけ再生できます。</Banner>
            </View>
          ) : null}
          <MiniPlayer />
          <View style={{ backgroundColor: theme.bg, borderTopWidth: 1, borderTopColor: theme.line, paddingBottom: bottom }}>
            <BottomTabBar {...props} insets={{ ...props.insets, bottom: 0, left: 0, right: 0 }} />
          </View>
        </View>
      )}
      screenOptions={{
        headerStyle: { backgroundColor: theme.bg },
        headerTintColor: theme.text,
        headerShadowVisible: false,
        sceneStyle: { backgroundColor: theme.bg },
        tabBarStyle: { backgroundColor: "transparent", borderTopWidth: 0, elevation: 0, height: TAB_BAR_H, paddingTop: 4, paddingBottom: 4 },
        tabBarActiveTintColor: theme.text,
        tabBarInactiveTintColor: theme.sub,
        tabBarIconStyle: { display: "none" },
        tabBarIcon: () => null,
        // Own Text: the default label is width-measured and clipped short labels on the web preview.
        tabBarLabel: ({ focused, children }) => label({ focused, children }),
        tabBarLabelPosition: "below-icon",
        tabBarItemStyle: { justifyContent: "center", minHeight: 44 },
      }}
    >
      <Tabs.Screen name="index" options={{ title: "Home", headerShown: false }} />
      <Tabs.Screen name="search" options={{ title: "Search", headerShown: false }} />
      <Tabs.Screen name="follows" options={{ title: "Like", headerShown: false }} />
      <Tabs.Screen name="library" options={{ title: "Library", headerShown: false }} />
      <Tabs.Screen name="me" options={{ title: "Me", headerShown: false }} />
    </Tabs>
  );
}
