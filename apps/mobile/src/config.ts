import { Platform } from "react-native";

/**
 * Only PUBLIC values may appear here (EXPO_PUBLIC_* is inlined into the app bundle).
 * Secrets (service role, Stripe secret, RevenueCat secret, R2 keys) never belong in the app.
 */
export const config = {
  apiBaseUrl: process.env.EXPO_PUBLIC_API_BASE_URL ?? "http://localhost:3000/api",
  /** Public storefront, used for share links (C01). */
  webBaseUrl: process.env.EXPO_PUBLIC_WEB_BASE_URL ?? "http://localhost:3000",
  /**
   * Supabase Auth only. The publishable (anon) key is public by design; the app never queries the
   * database with it (all tables are default-deny, ADR-0003) and only talks to /auth/v1.
   */
  supabaseUrl: process.env.EXPO_PUBLIC_SUPABASE_URL ?? "",
  supabaseAnonKey: process.env.EXPO_PUBLIC_SUPABASE_ANON_KEY ?? "",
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
  /**
   * The operator's other app and site (ADR-0048 §6): MARUMIE CAMERA and MARUMIE MAGAZINE, linked from
   * the bottom of Home and from Me. Public URLs; empty = that row is not shown.
   */
  marumieCameraUrl: (process.env.EXPO_PUBLIC_MARUMIE_CAMERA_URL ?? "").trim(),
  marumieMagazineUrl: (process.env.EXPO_PUBLIC_MARUMIE_MAGAZINE_URL ?? "").trim(),
  /** Store SKU ids to load in the billing PoC (sandbox products). */
  pocSkus: (process.env.EXPO_PUBLIC_POC_SKUS ?? "").split(",").map((s) => s.trim()).filter(Boolean),
};

export { theme } from "./theme";
