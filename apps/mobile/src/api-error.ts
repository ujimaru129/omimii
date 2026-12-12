export class ApiError extends Error {
  /** `reason` refines `code` where the app must act differently (e.g. 409 stale_asset vs device_limit). */
  constructor(readonly status: number, readonly code: string, message: string, readonly requestId?: string, readonly reason?: string) {
    super(message);
  }
}
