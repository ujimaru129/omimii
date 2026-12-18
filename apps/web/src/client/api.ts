"use client";
import { fetchWithTimeout, NETWORK_ERROR_TEXT, RequestTimeoutError, TIMEOUT_ERROR_TEXT } from "@mimii/domain";
import { accessToken } from "./auth";

export class ApiError extends Error {
  constructor(readonly status: number, readonly code: string, message: string, readonly reason?: string) {
    super(message);
  }
}

/** fetch with a deadline; network failures and timeouts become retryable ApiErrors (status 0). */
async function send(url: string, init: RequestInit, ms?: number): Promise<Response> {
  try {
    return await fetchWithTimeout(fetch, url, init, ms);
  } catch (e) {
    if (e instanceof RequestTimeoutError) throw new ApiError(0, "timeout", TIMEOUT_ERROR_TEXT);
    throw new ApiError(0, "network", NETWORK_ERROR_TEXT);
  }
}

/**
 * Ids from the page URL end up in API paths. A segment such as ".." or one with an encoded slash would
 * send the user's token to another endpoint than the one meant: refused here as "not found".
 */
export function safeApiPath(path: string): boolean {
  const [p = ""] = path.split("?", 1);
  if (!p.startsWith("/v1/") || /[\\#]/.test(p)) return false;
  return p.split("/").slice(1).every((seg) => seg !== "" && seg !== "." && seg !== ".." && !/%2f|%5c|%2e/i.test(seg));
}

/** Browser → our API (same origin). Adds the user's JWT; never sends prices or grants. */
export async function api<T>(method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE", path: string, body?: unknown): Promise<T> {
  if (!safeApiPath(path)) throw new ApiError(404, "not_found", "not found");
  const token = await accessToken();
  const res = await send(`/api${path}`, {
    method,
    headers: { ...(body === undefined ? {} : { "content-type": "application/json" }), ...(token ? { authorization: `Bearer ${token}` } : {}) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    cache: "no-store",
  });
  if (!res.ok) {
    const j = (await res.json().catch(() => ({}))) as { error?: { code?: string; message?: string; reason?: string } };
    throw new ApiError(res.status, j.error?.code ?? "error", j.error?.message ?? res.statusText, j.error?.reason);
  }
  return (res.status === 204 ? undefined : await res.json()) as T;
}

/** Authenticated download (CSV): fetches with the JWT and saves the response as a file. */
export async function apiDownload(path: string, fallbackName: string): Promise<void> {
  if (!safeApiPath(path)) throw new ApiError(404, "not_found", "not found");
  const token = await accessToken();
  const res = await send(`/api${path}`, { headers: token ? { authorization: `Bearer ${token}` } : {}, cache: "no-store" }, 60_000);
  if (!res.ok) {
    const j = (await res.json().catch(() => ({}))) as { error?: { code?: string; message?: string } };
    throw new ApiError(res.status, j.error?.code ?? "error", j.error?.message ?? res.statusText);
  }
  const name = /filename="([^"]+)"/.exec(res.headers.get("content-disposition") ?? "")?.[1] ?? fallbackName;
  const url = URL.createObjectURL(await res.blob());
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function errorText(e: unknown): string {
  if (e instanceof ApiError) {
    if (e.status === 0) return e.message;
    if (e.status === 401) return "ログインの有効期限が切れました。もう一度ログインしてください。";
    if (e.code === "already_owned" || e.status === 409) return "この作品はすでに購入済みです。";
    if (e.code === "not_for_sale") return "この作品は現在販売していません。";
    if (e.status === 429) return "混み合っています。少し待ってから再試行してください。";
    if (e.status >= 500) return "サーバーで問題が発生しました。時間をおいて再試行してください。";
    return "処理できませんでした。時間をおいて再試行してください。";
  }
  return "通信できませんでした。接続を確認して再試行してください。";
}
