/** Runtime configuration shared by API, Worker and apps. The brand is configuration, never data. */

export type AppEnv = "dev" | "staging" | "prod";
export type BillingEnvironment = "sandbox" | "production";

export interface Brand {
  /** Latin display name, e.g. "memimi" */
  name: string;
  /** Japanese reading for display, accessibility labels and search snippets, e.g. "メミミ" */
  nameKana: string;
  tagline: string;
  skuPrefix: string;
}

const DEFAULT_BRAND: Brand = {
  name: "memimi",
  nameKana: "メミミ",
  tagline: "見るたび、聴くたび、好きになる。",
  skuPrefix: "jp.example.audio",
};

type EnvLike = Record<string, string | undefined>;

export function brandFromEnv(env: EnvLike): Brand {
  return {
    name: env.BRAND_NAME?.trim() || DEFAULT_BRAND.name,
    nameKana: env.BRAND_NAME_KANA?.trim() || DEFAULT_BRAND.nameKana,
    tagline: env.BRAND_TAGLINE?.trim() || DEFAULT_BRAND.tagline,
    skuPrefix: env.SKU_PREFIX?.trim() || DEFAULT_BRAND.skuPrefix,
  };
}

export function parseAppEnv(value: string | undefined): AppEnv {
  if (value === "dev" || value === "staging" || value === "prod") return value;
  throw new Error(`APP_ENV must be dev|staging|prod, got ${JSON.stringify(value)}`);
}

/**
 * Only the prod deployment honours production purchases; every other deployment only honours
 * sandbox purchases (QA T25: sandbox purchase must never unlock production).
 */
export function billingEnvironmentFor(appEnv: AppEnv): BillingEnvironment {
  return appEnv === "prod" ? "production" : "sandbox";
}

export interface FeatureFlags {
  subscription: boolean;
  photobookViewer: boolean;
  agencyPortal: boolean;
  externalPaymentLink: boolean;
  /** Phase2 long-form (SLEEP): publishing sleep products and the sleep shelf (ADR-0015). */
  sleepShelf: boolean;
  /** Phase2 playlists (ADR-0016): the playlist API answers 404 `feature_disabled` while off. */
  playlists: boolean;
  /** Phase2 new-release notifications (ADR-0019): push API 404 `feature_disabled`, nothing is sent. */
  notifications: boolean;
  /** Phase2 purchase bonuses (ADR-0022): buyers' bonus API 404 `feature_disabled`, product pages list none. */
  bonusContent: boolean;
  /** Phase2 file downloads on the Web (ADR-0023): file API 404 `feature_disabled`, products allow none. */
  fileDownload: boolean;
  /** Goods (physical) sold with Stripe (ADR-0031): shop API 404 `feature_disabled` while off. */
  shopGoods: boolean;
  /** Box lotteries (ADR-0031), physical and digital prizes: hidden and not sold while off. */
  shopLottery: boolean;
  /**
   * Lotteries inside the iOS / Android app (ADR-0031): off keeps them on the Web only until store
   * review has accepted them (App Review 5.3 / Google Play real-money gambling policy). UNVERIFIED.
   */
  shopLotteryInApp: boolean;
  /**
   * Gifts of digital products (ADR-0032): bought and received on the Web only. Off: no gift button,
   * the gift API answers 404 `feature_disabled`.
   */
  gifts: boolean;
  /** ADR-0040: download cards redeemed on the Web. */
  downloadCards: boolean;
  /**
   * Order e-mails (ADR-0033): "your gift was received / sent back" and "your goods have shipped", for
   * people the app's push does not reach. Off: nothing is queued or sent, the settings API answers 404.
   */
  emailNotices: boolean;
  /**
   * Store review sign-in (ADR-0035): one review account may sign in with a fixed code, because the
   * reviewer cannot read the e-mailed code. Off (always, outside a review): the endpoint answers 404.
   */
  reviewLogin: boolean;
}

/** Phase1 exclusions default to OFF; only the literal string "true" enables a flag. */
export function featureFlagsFromEnv(env: EnvLike): FeatureFlags {
  const on = (k: string) => env[k] === "true";
  return {
    subscription: on("FEATURE_SUBSCRIPTION"),
    photobookViewer: on("FEATURE_PHOTOBOOK_VIEWER"),
    agencyPortal: on("FEATURE_AGENCY_PORTAL"),
    externalPaymentLink: on("FEATURE_EXTERNAL_PAYMENT_LINK"),
    sleepShelf: on("FEATURE_SLEEP_SHELF"),
    playlists: on("FEATURE_PLAYLISTS"),
    notifications: on("FEATURE_NOTIFICATIONS"),
    bonusContent: on("FEATURE_BONUS_CONTENT"),
    fileDownload: on("FEATURE_FILE_DOWNLOAD"),
    shopGoods: on("FEATURE_SHOP_GOODS"),
    shopLottery: on("FEATURE_SHOP_LOTTERY"),
    shopLotteryInApp: on("FEATURE_SHOP_LOTTERY_IN_APP"),
    gifts: on("FEATURE_GIFTS"),
    downloadCards: on("FEATURE_DOWNLOAD_CARDS"),
    emailNotices: on("FEATURE_EMAIL_NOTICES"),
    reviewLogin: on("FEATURE_REVIEW_LOGIN"),
  };
}
