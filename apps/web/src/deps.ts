import "server-only";
import { base64Decode, billingEnvironmentFor, featureFlagsFromEnv, OFFLINE_LICENSE_DAYS, parseAppEnv } from "@mimii/domain";
import {
  type AdminDeps,
  type ApiDeps,
  type CatalogReadDeps,
  createDb,
  createExpoPushSender,
  createJwtVerifier,
  createLogEmailSender,
  createLogPushSender,
  createResendEmailSender,
  type EmailSender,
  createRevenueCatRestVerifier,
  createStripeGateway,
  createSupabaseLinkGenerator,
  objectStoreFromEnv,
  type PushSender,
  type ReviewLoginDeps,
  reviewLoginConfigFromEnv,
} from "@mimii/server";

/** Media tickets are short-lived by design (ADR-0005): 60 s to 15 min. */
function ticketTtl(raw: string | undefined): number {
  const n = Number(raw ?? 300);
  if (!Number.isInteger(n) || n < 60 || n > 900) throw new Error("MEDIA_TICKET_TTL_SECONDS must be an integer from 60 to 900");
  return n;
}

/** The Ed25519 seed that signs offline licenses: exactly 32 bytes. */
function signingKey(k: Uint8Array): Uint8Array {
  if (k.length !== 32) throw new Error("LICENSE_SIGNING_KEY must be 32 bytes (base64)");
  return k;
}

/** Gift links are HMAC'd with GIFT_LINK_SECRET (ADR-0032); needed only while FEATURE_GIFTS is on. */
function giftLinkSecret(on: boolean): Uint8Array | undefined {
  if (!on) return undefined;
  const k = base64Decode(required("GIFT_LINK_SECRET"));
  if (k.length < 32) throw new Error("GIFT_LINK_SECRET must be at least 32 bytes (base64)");
  return k;
}

/**
 * Download card codes are derived from CARD_CODE_SECRET (ADR-0040). Required while FEATURE_DOWNLOAD_CARDS is on;
 * also read when only set, so cards can be issued and printed before the feature is switched on.
 */
function cardCodeSecret(on: boolean): Uint8Array | undefined {
  const v = process.env.CARD_CODE_SECRET;
  if (!v) {
    if (on) throw new Error("missing env CARD_CODE_SECRET");
    return undefined;
  }
  const k = base64Decode(v);
  if (k.length < 32) throw new Error("CARD_CODE_SECRET must be at least 32 bytes (base64)");
  return k;
}

function required(name: string): string {
  const v = process.env[name];
  if (!v) throw new Error(`missing env ${name}`);
  return v;
}

let cached: ApiDeps | null = null;
let readCached: CatalogReadDeps | null = null;
let adminCached: AdminDeps | null = null;
let storeCached: ReturnType<typeof objectStoreFromEnv> | null = null;

/** Object storage (R2 in staging/production, file system locally). Server-only credentials. */
export function storage(): ReturnType<typeof objectStoreFromEnv> {
  storeCached ??= objectStoreFromEnv(process.env);
  return storeCached;
}

/**
 * CMS dependencies: database, JWT verification and storage only. Payment secrets are not loaded,
 * so the admin surface cannot reach Stripe or RevenueCat.
 */
export function adminDeps(): AdminDeps {
  adminCached ??= {
    db: cached?.db ?? readCached?.db ?? createDb(required("DATABASE_URL")),
    verifyJwt: createJwtVerifier({
      issuer: required("SUPABASE_JWT_ISSUER"),
      audience: process.env.SUPABASE_JWT_AUDIENCE ?? "authenticated",
      jwksUrl: required("SUPABASE_JWKS_URL"),
    }),
    environment: billingEnvironmentFor(parseAppEnv(process.env.APP_ENV)),
    publicBaseUrl: required("PREVIEW_BASE_URL"),
    store: storage(),
    requireDualApproval: process.env.CMS_SINGLE_APPROVER !== "1" || parseAppEnv(process.env.APP_ENV) === "prod",
    longFormEnabled: featureFlagsFromEnv(process.env).sleepShelf,
    photobookEnabled: featureFlagsFromEnv(process.env).photobookViewer,
    bonusEnabled: featureFlagsFromEnv(process.env).bonusContent,
    fileDownloadEnabled: featureFlagsFromEnv(process.env).fileDownload,
    shopEnabled: featureFlagsFromEnv(process.env).shopGoods || featureFlagsFromEnv(process.env).shopLottery,
    downloadCardsEnabled: featureFlagsFromEnv(process.env).downloadCards,
    cardCodeSecret: cardCodeSecret(featureFlagsFromEnv(process.env).downloadCards),
    ...(process.env.WEB_BASE_URL ? { webBaseUrl: process.env.WEB_BASE_URL } : {}),
    log: (msg, fields) => console.error(JSON.stringify({ msg, ...fields })),
  };
  return adminCached;
}

/**
 * Minimal dependencies for server-rendered public pages (W01, cast pages). Needs only the database
 * and the preview base URL, so storefront pages do not load payment or signing secrets.
 */
export function readDeps(): CatalogReadDeps {
  if (cached) return cached;
  readCached ??= {
    db: createDb(required("DATABASE_URL")),
    environment: billingEnvironmentFor(parseAppEnv(process.env.APP_ENV)),
    previewBaseUrl: required("PREVIEW_BASE_URL"),
    photobookEnabled: featureFlagsFromEnv(process.env).photobookViewer,
    bonusEnabled: featureFlagsFromEnv(process.env).bonusContent,
    fileDownloadEnabled: featureFlagsFromEnv(process.env).fileDownload,
    shopGoodsEnabled: featureFlagsFromEnv(process.env).shopGoods,
    shopLotteryEnabled: featureFlagsFromEnv(process.env).shopLottery,
    shopLotteryInAppEnabled: featureFlagsFromEnv(process.env).shopLotteryInApp,
    giftsEnabled: featureFlagsFromEnv(process.env).gifts,
  };
  return readCached;
}

/** Server-only dependency graph. Every secret is read here and never leaves the server. */
export function deps(): ApiDeps {
  if (cached) return cached;
  const appEnv = parseAppEnv(process.env.APP_ENV);
  const supabaseUrl = required("SUPABASE_URL");
  const serviceKey = required("SUPABASE_SERVICE_ROLE_KEY");
  const log = (msg: string, fields: Record<string, unknown>) => console.error(JSON.stringify({ msg, ...fields }));
  cached = {
    db: createDb(required("DATABASE_URL")),
    revenueCat: createRevenueCatRestVerifier({ secretApiKey: required("REVENUECAT_SECRET_API_KEY") }),
    stripe: createStripeGateway({ secretKey: required("STRIPE_SECRET_KEY"), webhookSecret: required("STRIPE_WEBHOOK_SECRET") }),
    allowedRevenueCatAppIds: (process.env.REVENUECAT_APP_IDS ?? "").split(",").map((s) => s.trim()).filter(Boolean),
    verifyJwt: createJwtVerifier({
      issuer: required("SUPABASE_JWT_ISSUER"),
      audience: process.env.SUPABASE_JWT_AUDIENCE ?? "authenticated",
      jwksUrl: required("SUPABASE_JWKS_URL"),
    }),
    environment: billingEnvironmentFor(appEnv),
    mediaBaseUrl: required("MEDIA_BASE_URL"),
    previewBaseUrl: required("PREVIEW_BASE_URL"),
    mediaTicketSecret: base64Decode(required("MEDIA_TICKET_SECRET")),
    mediaTicketTtlSeconds: ticketTtl(process.env.MEDIA_TICKET_TTL_SECONDS),
    licenseSigningKey: signingKey(base64Decode(required("LICENSE_SIGNING_KEY"))),
    licenseTtlDays: Number(process.env.LICENSE_TTL_DAYS ?? OFFLINE_LICENSE_DAYS),
    revenueCatWebhookAuth: required("REVENUECAT_WEBHOOK_AUTH"),
    webBaseUrl: required("WEB_BASE_URL"),
    processInline: true,
    playlistsEnabled: featureFlagsFromEnv(process.env).playlists,
    photobookEnabled: featureFlagsFromEnv(process.env).photobookViewer,
    bonusEnabled: featureFlagsFromEnv(process.env).bonusContent,
    fileDownloadEnabled: featureFlagsFromEnv(process.env).fileDownload,
    notificationsEnabled: featureFlagsFromEnv(process.env).notifications,
    shopGoodsEnabled: featureFlagsFromEnv(process.env).shopGoods,
    shopLotteryEnabled: featureFlagsFromEnv(process.env).shopLottery,
    shopLotteryInAppEnabled: featureFlagsFromEnv(process.env).shopLotteryInApp,
    giftsEnabled: featureFlagsFromEnv(process.env).gifts,
    giftLinkSecret: giftLinkSecret(featureFlagsFromEnv(process.env).gifts),
    downloadCardsEnabled: featureFlagsFromEnv(process.env).downloadCards,
    cardCodeSecret: cardCodeSecret(featureFlagsFromEnv(process.env).downloadCards),
    emailNoticesEnabled: featureFlagsFromEnv(process.env).emailNotices,
    log,
    async deleteAuthUser(userId) {
      const res = await fetch(`${supabaseUrl}/auth/v1/admin/users/${userId}`, {
        method: "DELETE",
        headers: { apikey: serviceKey, authorization: `Bearer ${serviceKey}` },
        signal: AbortSignal.timeout(10_000),
      });
      if (!res.ok && res.status !== 404) throw new Error(`auth admin delete failed: ${res.status}`);
    },
  };
  return cached;
}

/**
 * Push sender for the notification worker (ADR-0019). `expo` = Expo push service (EXPO_ACCESS_TOKEN
 * optional, server-only); `log` = development only, accepted nowhere near production. Unset = none:
 * the worker then fails loudly while FEATURE_NOTIFICATIONS is on.
 */
export function pushSender(): PushSender | undefined {
  const kind = process.env.PUSH_SENDER ?? "";
  const log = (msg: string, fields: Record<string, unknown>) => console.error(JSON.stringify({ msg, ...fields }));
  if (kind === "expo") {
    const accessToken = process.env.EXPO_ACCESS_TOKEN;
    return createExpoPushSender(accessToken ? { accessToken, log } : { log });
  }
  if (kind === "log") {
    if (parseAppEnv(process.env.APP_ENV) === "prod") throw new Error("PUSH_SENDER=log is not allowed in prod");
    return createLogPushSender(log);
  }
  if (kind) throw new Error(`PUSH_SENDER must be expo|log, got ${JSON.stringify(kind)}`);
  return undefined;
}

/** EMAIL_SENDER=resend|log (ADR-0033). The API key stays on the server; the log sender is refused in prod. */
export function emailSender(): EmailSender | undefined {
  const kind = process.env.EMAIL_SENDER ?? "";
  const log = (msg: string, fields: Record<string, unknown>) => console.error(JSON.stringify({ msg, ...fields }));
  if (kind === "resend") return createResendEmailSender({ apiKey: required("RESEND_API_KEY"), from: required("EMAIL_FROM") });
  if (kind === "log") {
    if (parseAppEnv(process.env.APP_ENV) === "prod") throw new Error("EMAIL_SENDER=log is not allowed in prod");
    return createLogEmailSender(log);
  }
  if (kind) throw new Error(`EMAIL_SENDER must be resend|log, got ${JSON.stringify(kind)}`);
  return undefined;
}

let reviewCached: ReviewLoginDeps | null = null;
/**
 * Store review sign-in (ADR-0035). With the flag off nothing else is required, and the handler answers
 * 404. With it on, a missing or malformed setting fails loudly rather than letting anyone in.
 */
export function reviewLoginDeps(): ReviewLoginDeps {
  if (reviewCached) return reviewCached;
  const config = reviewLoginConfigFromEnv(process.env);
  const log = (msg: string, fields: Record<string, unknown>) => console.error(JSON.stringify({ msg, ...fields }));
  const db = cached?.db ?? readCached?.db ?? createDb(required("DATABASE_URL"));
  const key = process.env.EVENTS_RATE_LIMIT_KEY ?? process.env.MEDIA_TICKET_SECRET;
  if (config && !key) throw new Error("missing env EVENTS_RATE_LIMIT_KEY");
  reviewCached = {
    db,
    config,
    rateLimitKey: new TextEncoder().encode(key ?? "off"),
    generateLink: config
      ? createSupabaseLinkGenerator({ supabaseUrl: required("SUPABASE_URL"), serviceRoleKey: required("SUPABASE_SERVICE_ROLE_KEY") })
      : async () => {
          throw new Error("review sign-in is off");
        },
    log,
  };
  return reviewCached;
}

