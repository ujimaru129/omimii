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
