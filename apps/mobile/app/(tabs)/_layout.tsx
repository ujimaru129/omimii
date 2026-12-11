import { Tabs } from "expo-router";
import { type ColorValue, Text } from "react-native";
import { theme } from "../../src/theme";

/**
 * Bottom tabs (SPEC 4): ホーム / 探す / 推し / ライブラリ / マイページ.
 * The mini player above the tab bar is added with the player in sprint 3.
 */
const icon = (glyph: string) =>
  function TabIcon({ color }: { color: ColorValue }) {
    return <Text style={{ color, fontSize: 18 }} accessibilityElementsHidden importantForAccessibility="no">{glyph}</Text>;
  };

export default function TabsLayout() {
  return (
    <Tabs
      screenOptions={{
        headerStyle: { backgroundColor: theme.bg },
        headerTintColor: theme.text,
        sceneStyle: { backgroundColor: theme.bg },
        tabBarStyle: { backgroundColor: theme.bg, borderTopColor: theme.border },
        tabBarActiveTintColor: theme.accent,
        tabBarInactiveTintColor: theme.sub,
      }}
    >
      <Tabs.Screen name="index" options={{ title: "ホーム", tabBarIcon: icon("⌂") }} />
      <Tabs.Screen name="search" options={{ title: "探す", tabBarIcon: icon("⌕") }} />
      <Tabs.Screen name="follows" options={{ title: "推し", tabBarIcon: icon("♡") }} />
      <Tabs.Screen name="library" options={{ title: "ライブラリ", tabBarIcon: icon("♪") }} />
      <Tabs.Screen name="me" options={{ title: "マイページ", tabBarIcon: icon("☺") }} />
    </Tabs>
  );
}
