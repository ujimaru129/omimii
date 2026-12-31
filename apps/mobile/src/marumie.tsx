import { Ionicons } from "@expo/vector-icons";
import { Image, Linking, Pressable, Text, View } from "react-native";
import CAMERA from "../assets/brand/marumie-camera.png";
import MAGAZINE from "../assets/brand/marumie-magazine.png";
import { Row, RowGroup } from "./components";
import { config } from "./config";
import { FONT_JP_BOLD, theme } from "./theme";
import { s } from "./ui";

/**
 * MARUMIE のアプリとサイト (ADR-0048 §6): links to the operator's own camera app and web magazine,
 * at the bottom of Home (while there are few works) and in Me. The URLs come from configuration
 * (EXPO_PUBLIC_MARUMIE_CAMERA_URL / EXPO_PUBLIC_MARUMIE_MAGAZINE_URL); a row whose URL is empty is not
 * shown, and nothing at all when both are. These are the operator's other app and site, never a way
 * to buy this app's works on the Web (App Store 3.1.1).
 * The descriptions 「カメラアプリ」「ウェブマガジン」 are placeholders for the operator to confirm (B54).
 */
interface Link { name: string; note: string; url: string; icon: number; light: boolean }
export function marumieLinks(): Link[] {
  return [
    { name: "MARUMIE CAMERA", note: "カメラアプリ", url: config.marumieCameraUrl, icon: CAMERA, light: false },
    { name: "MARUMIE MAGAZINE", note: "ウェブマガジン", url: config.marumieMagazineUrl, icon: MAGAZINE, light: true },
  ].filter((l) => l.url);
}

const open = (url: string) => { void Linking.openURL(url).catch(() => undefined); };

/** Home: a heading, then each link as the icon 56 (radius 13), the name, what it is, and 「開く」. */
export function MarumieSection() {
  const links = marumieLinks();
  if (!links.length) return null;
  return (
    <View style={{ paddingHorizontal: theme.space(2.5) }}>
      <Text style={[s.h2, { marginBottom: 4 }]} accessibilityRole="header">MARUMIE のアプリとサイト</Text>
      {links.map((l) => (
        <Pressable
          key={l.name}
          accessibilityRole="link"
          accessibilityLabel={`${l.name}、${l.note}を開く`}
          onPress={() => open(l.url)}
          style={({ pressed }) => ({ flexDirection: "row", alignItems: "center", gap: 14, paddingVertical: 14, borderBottomWidth: 1, borderBottomColor: theme.line, opacity: pressed ? 0.7 : 1 })}
        >
          <Image source={l.icon} accessible={false} style={{ width: 56, height: 56, borderRadius: 13, backgroundColor: l.light ? "#FFFFFF" : "#000000", boxShadow: "0px 0px 0px 1px rgba(0,0,0,0.06)" }} />
          <View style={{ flex: 1, minWidth: 0 }}>
            <Text style={{ fontFamily: FONT_JP_BOLD, fontSize: 15, lineHeight: 21, color: theme.text }} numberOfLines={1}>{l.name}</Text>
            <Text style={[s.sub, { marginTop: 2 }]} numberOfLines={1}>{l.note}</Text>
          </View>
          <View style={{ height: 30, paddingHorizontal: 14, borderRadius: 15, backgroundColor: theme.fill, alignItems: "center", justifyContent: "center" }}>
            <Text style={{ fontFamily: FONT_JP_BOLD, fontSize: 13, color: theme.text }}>開く</Text>
          </View>
        </Pressable>
      ))}
    </View>
  );
}

/** Me: the 「MARUMIE」 group of plain rows. */
export function MarumieRows() {
  const links = marumieLinks();
  if (!links.length) return null;
  return (
    <RowGroup label="MARUMIE">
      {links.map((l) => (
        <Row
          key={l.name}
          label={l.name}
          onPress={() => open(l.url)}
          trailing={<Ionicons name="open-outline" size={16} color={theme.sub} accessibilityElementsHidden importantForAccessibility="no" />}
        />
      ))}
    </RowGroup>
  );
}
