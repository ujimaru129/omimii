import { Platform } from "react-native";

/**
 * Only PUBLIC values may appear here (EXPO_PUBLIC_* is inlined into the app bundle).
 * Secrets (service role, Stripe secret, RevenueCat secret, R2 keys) never belong in the app.
 */
export const config = {
  apiBaseUrl: process.env.EXPO_PUBLIC_API_BASE_URL ?? "http://localhost:3000/api",
  revenueCatKey:
    Platform.OS === "ios"
      ? (process.env.EXPO_PUBLIC_REVENUECAT_IOS_KEY ?? "")
      : (process.env.EXPO_PUBLIC_REVENUECAT_ANDROID_KEY ?? ""),
  /**
   * PoC only: direct stream URLs from the local media server for 10 / 180 minute test tones,
   * used before auth/billing are wired up. Leave empty to use /v1/media/ticket.
   */
  pocUrl10: process.env.EXPO_PUBLIC_POC_URL_10 ?? "",
  pocUrl180: process.env.EXPO_PUBLIC_POC_URL_180 ?? "",
  /** Store SKU ids to load in the billing PoC (sandbox products). */
  pocSkus: (process.env.EXPO_PUBLIC_POC_SKUS ?? "").split(",").map((s) => s.trim()).filter(Boolean),
};

export const theme = {
  bg: "#14131C",
  card: "#211F2C",
  text: "#F4F1FA",
  sub: "#BBB5C8",
  accent: "#D9C4F1",
  error: "#FFB4AB",
  radius: 16,
  minTap: 48,
} as const;
