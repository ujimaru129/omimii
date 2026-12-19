import { router, Stack } from "expo-router";
import { View } from "react-native";
import { theme } from "../src/theme";
import { Body, Button, H1, s } from "../src/ui";

/**
 * Unknown route (A67): instead of Expo's English 「Unmatched Route」, the app's own paper page — a
 * left-aligned heading, one line on what may have happened, and one way back (UI rule 4).
 */
export default function NotFound() {
  const home = () => {
    if (router.canDismiss()) router.dismissAll();
    router.replace("/");
  };
  return (
    <View style={[s.screen, { padding: theme.space(2), paddingTop: theme.space(4), gap: theme.space(2) }]}>
      <Stack.Screen options={{ title: "" }} />
      <H1>ページが見つかりません</H1>
      <Body style={{ color: theme.sub }}>URLが変わったか、ページが削除された可能性があります。</Body>
      <Button label="ホームへ" onPress={home} style={{ alignSelf: "stretch", marginTop: theme.space(1) }} />
    </View>
  );
}
