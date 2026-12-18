import type { Db } from "./db";
import { AppError } from "./errors";

/**
 * Fixed-window limits for endpoints that cost provider API calls or mutate accounts.
 * The mobile purchase confirmation polls billing/sync up to 6 times, so the sync budget leaves room.
 */
export const LIMITS = {
  billingSync: { windowSeconds: 60, max: 12 },
  checkout: { windowSeconds: 60, max: 10 },
  orderPoll: { windowSeconds: 60, max: 40 },
  accountDelete: { windowSeconds: 3600, max: 5 },
  adminRecheck: { windowSeconds: 60, max: 20 },
  /** Playlist create/update/add; reordering by hand stays far below this. */
  playlistWrite: { windowSeconds: 60, max: 60 },
  /** Opening a photobook signs a ticket per photo; reopening after the tickets expire stays far below this. */
  photobookOpen: { windowSeconds: 60, max: 30 },
  /** Opening a product's bonuses signs a few tickets; players refetch when one expires. */
  bonusOpen: { windowSeconds: 60, max: 30 },
  /** File downloads on the Web (ADR-0023): one call per file or per ZIP of photos. */
  fileDownload: { windowSeconds: 60, max: 30 },
  /** A day's downloads: far above a buyer saving their products again, low enough to slow account sharing. */
  fileDownloadDaily: { windowSeconds: 86_400, max: 500 },
  /** Push token registration: once per app start / sign-in. */
  pushRegister: { windowSeconds: 60, max: 20 },
  notificationSettings: { windowSeconds: 60, max: 30 },
  /** Order e-mail on/off (ADR-0033). */
  emailSettings: { windowSeconds: 60, max: 30 },
  /** Offline licenses (audio, photobooks, bonuses): a whole library renewed at once stays below this. */
  license: { windowSeconds: 60, max: 300 },
  /** Audit rows for refused admin calls, per caller (the refusal itself is never limited). */
  adminDeniedAudit: { windowSeconds: 60, max: 30 },
  /** Gift checkouts (ADR-0032): the database also caps paid and waiting gifts per day. */
  giftCreate: { windowSeconds: 600, max: 10 },
  /** The buyer's gift actions (new link, cancel, keep) and the sent list. */
  giftManage: { windowSeconds: 60, max: 30 },
  /** Opening a gift link, per (HMAC'd) client address: tokens cannot be guessed, this only bounds load. */
  giftOpen: { windowSeconds: 60, max: 30 },
  /** Receiving or sending back a gift, per signed-in user. */
  giftClaim: { windowSeconds: 600, max: 20 },
  /** Checking a download card code, per (HMAC'd) client address (ADR-0040): 80-bit codes cannot be guessed; this bounds load. */
  cardCheck: { windowSeconds: 60, max: 20 },
  /** ...and for everyone together (an event sells many cards at once: generous, but it stops a flood). */
  cardCheckAll: { windowSeconds: 3600, max: 5000 },
  /** Redeeming a download card, per signed-in user. */
  cardRedeem: { windowSeconds: 600, max: 10 },
  /** Anonymous funnel events, per (HMAC'd) client address. A page sends a batch every few seconds. */
  events: { windowSeconds: 60, max: 60 },
  /** Store review sign-in (ADR-0035), per (HMAC'd) client address: a reviewer signs in a few times. */
  reviewLogin: { windowSeconds: 600, max: 10 },
  /** ...and for everyone together, so spreading guesses over many addresses gains nothing. */
  reviewLoginAll: { windowSeconds: 3600, max: 30 },
} as const;
export type LimitName = keyof typeof LIMITS;

/** Throws 429 with `retryAfter` (seconds) when the user exceeded the window. */
export async function rateLimit(db: Db, name: LimitName, subject: string): Promise<void> {
  const l = LIMITS[name];
  const r = await db.query<{ wait: number }>("select public.rate_limit_hit($1,$2,$3) as wait", [`${name}:${subject}`, l.windowSeconds, l.max]);
  const wait = Number(r.rows[0]?.wait ?? 0);
  if (wait > 0) throw new AppError("rate_limited", "too many requests", { retryAfter: wait });
}
