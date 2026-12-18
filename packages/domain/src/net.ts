/**
 * Client network policy (T27 低速通信). A request that has not answered within the limit is aborted
 * and reported as a retryable error instead of leaving the screen waiting forever.
 */
export const REQUEST_TIMEOUT_MS = 20_000;

export class RequestTimeoutError extends Error {
  constructor(readonly ms: number) {
    super(`request timed out after ${ms} ms`);
    this.name = "RequestTimeoutError";
  }
}

/** fetch with a deadline. Honours a caller's own AbortSignal too. */
export async function fetchWithTimeout(
  fetchImpl: typeof fetch,
  input: string,
  init: RequestInit = {},
  ms: number = REQUEST_TIMEOUT_MS,
): Promise<Response> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(new RequestTimeoutError(ms)), ms);
  const outer = init.signal;
  const onOuter = () => ctrl.abort(outer?.reason);
  if (outer) {
    if (outer.aborted) ctrl.abort(outer.reason);
    else outer.addEventListener("abort", onOuter, { once: true });
  }
  try {
    return await fetchImpl(input, { ...init, signal: ctrl.signal });
  } catch (e) {
    if (ctrl.signal.reason instanceof RequestTimeoutError) throw ctrl.signal.reason;
    throw e;
  } finally {
    clearTimeout(timer);
    outer?.removeEventListener("abort", onOuter);
  }
}

export const NETWORK_ERROR_TEXT = "通信できませんでした。接続を確認して再試行してください。";
export const TIMEOUT_ERROR_TEXT = "通信に時間がかかっています。電波の良い場所で再試行してください。";

/**
 * A post-login destination: a path on this site only (no open redirect). Control characters and
 * backslashes are refused because browsers drop or rewrite them (`/\t/evil.example` → `//evil.example`).
 */
export function safeRedirectPath(next: string | null | undefined): string {
  // eslint-disable-next-line no-control-regex -- control characters are exactly what is refused
  if (!next || !next.startsWith("/") || /[\u0000-\u001f\u007f\\]/.test(next)) return "/";
  const base = "https://same-site.invalid";
  try {
    const u = new URL(next, base);
    return u.origin === base ? `${u.pathname}${u.search}${u.hash}` : "/";
  } catch {
    return "/";
  }
}

/** An id from a URL before it goes into an API path (a route segment like ".." would change the path). */
export function isUuid(v: unknown): v is string {
  return typeof v === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v);
}
