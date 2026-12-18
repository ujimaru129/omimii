import { type ErrorCode, ErrorReason, HTTP_STATUS } from "@mimii/domain";

export class AppError extends Error {
  constructor(
    readonly code: ErrorCode,
    message: string,
    readonly detail?: unknown,
    readonly reason?: ErrorReason,
  ) {
    super(message);
  }
  get status(): number {
    return HTTP_STATUS[this.code];
  }
}

/** Maps the "code: detail" convention of our plpgsql functions (SQLSTATE P0001) to API errors. */
const DB_CODE_MAP: Record<string, ErrorCode> = {
  invalid_input: "invalid_input",
  forbidden: "forbidden",
  not_found: "not_found",
  product_not_found: "not_found",
  not_for_sale: "conflict",
  already_owned: "conflict",
  conflict: "conflict",
  version_conflict: "conflict",
  publish_blocked: "conflict",
  stale_asset: "conflict",
  not_ready: "conflict",
  device_limit: "conflict",
  age_required: "conflict",
  minor_limit: "conflict",
  age_locked: "conflict",
  unknown_sku: "invalid_input",
  unknown_user: "invalid_input",
  environment_mismatch: "invalid_input",
  order_mismatch: "conflict",
  empty_composition: "conflict",
  playlist_limit: "conflict",
  report_duplicate: "conflict",
  report_overlap: "conflict",
  report_locked: "conflict",
  month_closed: "conflict",
  photos_frozen: "conflict",
  bonus_released: "conflict",
  sold_out: "conflict",
  too_many_open_orders: "conflict",
  unknown_order: "invalid_input",
  gift_limit: "conflict",
};

const INPUT_SQLSTATES: Record<string, string> = {
  "22003": "number out of range",
  "22P02": "malformed value",
  "22007": "malformed date",
  "22008": "date out of range",
  "23514": "value not allowed",
  "23503": "unknown reference",
};

export function fromDbError(err: unknown): AppError | null {
  if (typeof err !== "object" || err === null) return null;
  const e = err as { code?: string; message?: string };
  // Input the database refused on its own (a number out of range, malformed text, a check or a
  // reference that does not hold): the request was bad, not the server. No database text to the client.
  const input = e.code ? INPUT_SQLSTATES[e.code] : undefined;
  if (input) return new AppError("invalid_input", input);
  if (e.code !== "P0001" || !e.message) return null;
  const [prefix] = e.message.split(":", 1);
  const code = prefix ? DB_CODE_MAP[prefix.trim()] : undefined;
  if (!code) return null;
  // The reason is the prefix (`month_closed: …`) or, for a generic conflict, its first word
  // (`conflict: nothing_to_flag (…)`), when that is a documented ErrorReason.
  const word = prefix?.trim() === "conflict" ? /^conflict:\s*([a-z_]+)/.exec(e.message)?.[1] : prefix?.trim();
  const reason = ErrorReason.safeParse(word);
  return new AppError(code, e.message, undefined, reason.success ? reason.data : undefined);
}

export function dbErrorKey(err: unknown): string | null {
  if (typeof err !== "object" || err === null) return null;
  const e = err as { code?: string; message?: string };
  if (e.code !== "P0001" || !e.message) return null;
  return e.message.split(":", 1)[0]?.trim() ?? null;
}
