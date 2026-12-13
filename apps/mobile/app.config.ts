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
    // App privacy manifest (docs/store-checklist.md「App Privacy」). No tracking, no ad identifiers.
    // Required-reason APIs: the ones React Native's own manifest declares; SDK pods (RevenueCat,
    // Expo modules) ship their own. Confirm with Xcode's privacy report on the first EAS build
    // (docs/phase1/verification.md) — unverified until then.
    privacyManifests: {
      NSPrivacyTracking: false,
      NSPrivacyTrackingDomains: [],
      NSPrivacyAccessedAPITypes: [
        { NSPrivacyAccessedAPIType: "NSPrivacyAccessedAPICategoryUserDefaults", NSPrivacyAccessedAPITypeReasons: ["CA92.1"] },
        { NSPrivacyAccessedAPIType: "NSPrivacyAccessedAPICategoryFileTimestamp", NSPrivacyAccessedAPITypeReasons: ["C617.1"] },
      ],
      NSPrivacyCollectedDataTypes: [
        // account (メール OTP ログイン)
        { NSPrivacyCollectedDataType: "NSPrivacyCollectedDataTypeEmailAddress", NSPrivacyCollectedDataTypeLinked: true, NSPrivacyCollectedDataTypeTracking: false, NSPrivacyCollectedDataTypePurposes: ["NSPrivacyCollectedDataTypePurposeAppFunctionality"] },
        { NSPrivacyCollectedDataType: "NSPrivacyCollectedDataTypeUserID", NSPrivacyCollectedDataTypeLinked: true, NSPrivacyCollectedDataTypeTracking: false, NSPrivacyCollectedDataTypePurposes: ["NSPrivacyCollectedDataTypePurposeAppFunctionality"] },
        // purchases and the library (購入・復元・ライブラリ)
        { NSPrivacyCollectedDataType: "NSPrivacyCollectedDataTypePurchaseHistory", NSPrivacyCollectedDataTypeLinked: true, NSPrivacyCollectedDataTypeTracking: false, NSPrivacyCollectedDataTypePurposes: ["NSPrivacyCollectedDataTypePurposeAppFunctionality"] },
        // 推し (follows, linked) and anonymous daily counts of views / previews / plays (not linked, analytics)
        { NSPrivacyCollectedDataType: "NSPrivacyCollectedDataTypeProductInteraction", NSPrivacyCollectedDataTypeLinked: true, NSPrivacyCollectedDataTypeTracking: false, NSPrivacyCollectedDataTypePurposes: ["NSPrivacyCollectedDataTypePurposeAppFunctionality", "NSPrivacyCollectedDataTypePurposeAnalytics"] },
      ],
    },
  },
  android: {
    package: bundleId.replace(/-/g, "_"),
  },
  // Web is used only for the dev-only preview mode (UI review / screenshots); it is not shipped.
  web: { bundler: "metro", output: "single" },
  plugins: [
    "expo-router",
    "expo-secure-store",
    // Phase2 P2-3 push (ADR-0019). Push credentials (APNs key / FCM) are set up in EAS by the operator;
    // until then getExpoPushTokenAsync fails and the settings screen says the device cannot receive.
    ["expo-notifications", { defaultChannel: "new-releases" }],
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
    // Expo push tokens are issued per EAS project (operator-setup §13). Not a secret.
    ...(process.env.EAS_PROJECT_ID ? { eas: { projectId: process.env.EAS_PROJECT_ID } } : {}),
    brandName: brand,
    brandNameKana: process.env.BRAND_NAME_KANA ?? "オミミィ",
    tagline: process.env.BRAND_TAGLINE ?? "好きな声と、好きな時間を。",
  },
};

export default config;
