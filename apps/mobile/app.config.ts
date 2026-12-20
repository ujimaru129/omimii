import type { ExpoConfig } from "expo/config";

/**
 * App config. The brand is configuration (BRAND_NAME); bundle ids are neutral placeholders until the
 * operator registers the real ones (docs/operator-setup.md, docs/store/README.md).
 * Expo Go is NOT supported: in-app purchases and background audio need a development build.
 * APP_VARIANT (eas.json): development | preview (internal testing) | production (the stores).
 */
const brand = process.env.BRAND_NAME ?? "memimi";
const variant = process.env.APP_VARIANT ?? "development";
// 見本アプリ (ADR-0044): sample data and media inside, no server. It must never become a store build,
// and it installs beside the real app under its own id.
const sample = process.env.EXPO_PUBLIC_SAMPLE_BUILD === "1";
if (sample && variant !== "sample") throw new Error("EXPO_PUBLIC_SAMPLE_BUILD is only for the sample profile (APP_VARIANT=sample)");
if (variant === "production" && (sample || process.env.EXPO_PUBLIC_PREVIEW === "1")) throw new Error("a production build cannot use preview mode");
const bundleId = `${process.env.APP_BUNDLE_ID ?? "jp.example.audio.dev"}${variant === "sample" ? ".sample" : ""}`;
// The store name is the brand alone; test builds say which they are on the home screen.
const appName = variant === "production" ? brand : `${brand} ${variant === "preview" ? "β" : variant === "sample" ? "見本" : "dev"}`;
const paper = "#F6F4EF";
// A+ (ADR-0042): every screen is on the night ground, so the root view and system UI are dark too.
// The splash and icon artwork stay on paper until the operator supplies night versions.
const night = "#0C0C0E";

const config: ExpoConfig = {
  name: appName,
  slug: "audio-platform-poc",
  // Must match APP_SCHEME on the server (gift / Android intent links).
  scheme: process.env.APP_SCHEME ?? "audiopoc",
  // Marketing version; build numbers are counted by EAS (eas.json "autoIncrement").
  version: process.env.APP_VERSION ?? "1.0.0",
  // Upright everywhere, except the photobook viewer, which unlocks rotation so spreads can be seen
  // whole sideways (ADR-0043). "default" lets iOS / Android rotate at all; the app locks itself to
  // portrait at launch (the plugin below on iOS, src/orientation.ts on both).
  orientation: "default",
  userInterfaceStyle: "dark",
  backgroundColor: night,
  icon: "./assets/app/icon.png",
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
    adaptiveIcon: {
      foregroundImage: "./assets/app/adaptive-icon.png",
      monochromeImage: "./assets/app/adaptive-icon-mono.png",
      backgroundColor: paper,
    },
  },
  // Web is used only for the dev-only preview mode (UI review / screenshots); it is not shipped.
  web: { bundler: "metro", output: "single" },
  plugins: [
    "expo-router",
    "expo-secure-store",
    ["expo-screen-orientation", { initialOrientation: "PORTRAIT_UP" }],
    // Phase2 P2-3 push (ADR-0019). Push credentials (APNs key / FCM) are set up in EAS by the operator;
    // until then getExpoPushTokenAsync fails and the settings screen says the device cannot receive.
    ["expo-notifications", { defaultChannel: "new-releases", icon: "./assets/app/notification-icon.png", color: "#1F1D24" }],
    ["expo-splash-screen", { image: "./assets/app/splash-mark.png", imageWidth: 160, resizeMode: "contain", backgroundColor: paper }],
    [
      "expo-audio",
      {
        enableBackgroundPlayback: true,
        // The app never records. Keep microphone permission out of the binary (store review).
        microphonePermission: false,
        recordAudioAndroid: false,
      },
    ],
    // Phase2 P2-8 purchase bonuses (ADR-0022): wallpapers are saved to Photos (add-only access, asked
    // when the buyer taps 保存); the app never reads the library. Video plays in the app only.
    [
      "expo-media-library",
      {
        photosPermission: "購入特典の壁紙を写真に保存するために使います。",
        savePhotosPermission: "購入特典の壁紙を写真に保存するために使います。",
        isAccessMediaLocationEnabled: false,
        granularPermissions: ["photo"],
      },
    ],
    ["expo-video", { supportsBackgroundPlayback: false, supportsPictureInPicture: false }],
  ],
  experiments: { typedRoutes: false },
  extra: {
    // Expo push tokens are issued per EAS project (operator-setup §13). Not a secret.
    ...(process.env.EAS_PROJECT_ID ? { eas: { projectId: process.env.EAS_PROJECT_ID } } : {}),
    brandName: brand,
    brandNameKana: process.env.BRAND_NAME_KANA ?? "メミミ",
    tagline: process.env.BRAND_TAGLINE ?? "見るたび、聴くたび、好きになる。",
    // 利用規約・特商法の事業者の情報 (ADR-0025). Public facts, not secrets; unset = 運営者確認待ち.
    legal: Object.fromEntries(
      ["LEGAL_SELLER", "LEGAL_MANAGER", "LEGAL_REPRESENTATIVE", "LEGAL_ADDRESS", "LEGAL_PHONE", "LEGAL_PHONE_HOURS", "LEGAL_EMAIL",
        "LEGAL_CONTACT_URL", "LEGAL_COURT", "LEGAL_EFFECTIVE_DATE", "LEGAL_APPROVED"]
        .filter((k) => process.env[k]?.trim())
        .map((k) => [k, process.env[k]?.trim()]),
    ),
  },
};

export default config;
