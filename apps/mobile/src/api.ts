import type { MediaTicketResponse } from "@mimii/domain";
import { config } from "./config";

/**
 * Thin API client. The access token is the Supabase session JWT (A01 login is Phase1; the PoC
 * accepts a pasted dev token). The server derives the user from the token, never from bodies.
 */
let accessToken: string | null = null;
export function setAccessToken(token: string | null) {
  accessToken = token;
}

export class ApiError extends Error {
  constructor(readonly status: number, readonly code: string, message: string, readonly requestId?: string) {
    super(message);
  }
}

async function call<T>(method: string, path: string, body?: unknown): Promise<T> {
  const res = await fetch(`${config.apiBaseUrl}${path}`, {
    method,
    headers: {
      "content-type": "application/json",
      ...(accessToken ? { authorization: `Bearer ${accessToken}` } : {}),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const json = (await res.json().catch(() => ({}))) as { error?: { code: string; message: string; requestId: string } };
  if (!res.ok) throw new ApiError(res.status, json.error?.code ?? "unknown", json.error?.message ?? res.statusText, json.error?.requestId);
  return json as T;
}

export const api = {
  mediaTicket: (trackId: string) => call<MediaTicketResponse>("POST", "/v1/media/ticket", { trackId, purpose: "stream" }),
  saveProgress: (trackId: string, positionMs: number) => call("PUT", `/v1/progress/${trackId}`, { positionMs }),
  billingSync: (provider: "revenuecat" | "stripe") =>
    call<{ status: "verified" | "pending"; grantedTrackIds: string[] }>("POST", "/v1/billing/sync", { provider }),
};
