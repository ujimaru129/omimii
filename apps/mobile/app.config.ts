import type { ExpoConfig } from "expo/config";

/**
 * Phase0 PoC development build. The brand is configuration (BRAND_NAME); bundle ids are neutral
 * placeholders until the operator registers the real ones (docs/operator-setup.md).
 * Expo Go is NOT supported: in-app purchases and background audio need a development build.
 */
const brand = process.env.BRAND_NAME ?? "omimii";
const bundleId = process.env.APP_BUNDLE_ID ?? "jp.example.audio.dev";

const config: ExpoConfig = {
  name: `${brand} PoC`,
  slug: "audio-platform-poc",
  scheme: "audiopoc",
  version: "0.0.1",
  orientation: "portrait",
  userInterfaceStyle: "dark",
  backgroundColor: "#14131C",
  ios: {
    bundleIdentifier: bundleId,
    supportsTablet: false,
    // UIBackgroundModes "audio" is added by the expo-audio config plugin (enableBackgroundPlayback).
  },
  android: {
    package: bundleId.replace(/-/g, "_"),
  },
  // Web is used only for the dev-only preview mode (UI review / screenshots); it is not shipped.
  web: { bundler: "metro", output: "single" },
  plugins: [
    "expo-router",
    "expo-secure-store",
    [
      "expo-audio",
      {
        enableBackgroundPlayback: true,
        // The app never records. Keep microphone permission out of the binary (store review).
        microphonePermission: false,
        recordAudioAndroid: false,
      },
    ],
  ],
  experiments: { typedRoutes: false },
  extra: {
    brandName: brand,
    brandNameKana: process.env.BRAND_NAME_KANA ?? "オミミィ",
    tagline: process.env.BRAND_TAGLINE ?? "好きな声と、好きな時間を。",
  },
};

export default config;
