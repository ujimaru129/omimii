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
};

export function fromDbError(err: unknown): AppError | null {
  if (typeof err !== "object" || err === null) return null;
  const e = err as { code?: string; message?: string };
  if (e.code !== "P0001" || !e.message) return null;
  const [prefix] = e.message.split(":", 1);
  const code = prefix ? DB_CODE_MAP[prefix.trim()] : undefined;
  if (!code) return null;
  const reason = ErrorReason.safeParse(prefix?.trim());
  return new AppError(code, e.message, undefined, reason.success ? reason.data : undefined);
}

export function dbErrorKey(err: unknown): string | null {
  if (typeof err !== "object" || err === null) return null;
  const e = err as { code?: string; message?: string };
  if (e.code !== "P0001" || !e.message) return null;
  return e.message.split(":", 1)[0]?.trim() ?? null;
}
