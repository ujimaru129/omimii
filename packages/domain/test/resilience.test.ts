import { describe, expect, it } from "vitest";
import { DOWNLOAD_SPACE_MARGIN, downloadExpectedBytes, downloadPreflight, PHOTOBOOK_SAVE_BYTES_PER_PHOTO, photobookSaveBytes, fetchWithTimeout, RequestTimeoutError } from "../src/index";

// T27: slow network / not enough storage → a clear error, a retry path, existing downloads untouched.

/** A fetch that never answers on its own, but stops when its signal aborts (like a stalled network). */
const stalled: typeof fetch = (_url, init) =>
  new Promise((_resolve, reject) => {
    init?.signal?.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")));
  });

describe("request deadline (T27)", () => {
  it("a stalled request fails with a timeout instead of hanging", async () => {
    const t0 = Date.now();
    await expect(fetchWithTimeout(stalled, "https://api.test/x", {}, 50)).rejects.toBeInstanceOf(RequestTimeoutError);
    expect(Date.now() - t0).toBeLessThan(1000);
  });

  it("a fast answer is passed through and the timer does not fire later", async () => {
    const ok: typeof fetch = async () => new Response("ok");
    const res = await fetchWithTimeout(ok, "https://api.test/x", {}, 30);
    expect(await res.text()).toBe("ok");
    await new Promise((r) => setTimeout(r, 60));
  });

  it("a caller's own abort is not reported as a timeout; network errors pass through", async () => {
    const ctrl = new AbortController();
    const p = fetchWithTimeout(stalled, "https://api.test/x", { signal: ctrl.signal }, 5000);
    ctrl.abort();
    await expect(p).rejects.not.toBeInstanceOf(RequestTimeoutError);
    const down: typeof fetch = async () => {
      throw new TypeError("Network request failed");
    };
    await expect(fetchWithTimeout(down, "https://api.test/x", {}, 5000)).rejects.toBeInstanceOf(TypeError);
  });
});

describe("download preflight (T27)", () => {
  const base = { online: true, wifi: true, wifiOnly: false, auto: false, durationMs: 10 * 60_000, freeBytes: 10_000_000_000 };

  it("allows a download with enough space and estimates 256 kbps", () => {
    expect(downloadPreflight(base)).toEqual({ kind: "ok", expectedBytes: 19_200_000 });
    expect(downloadExpectedBytes(180 * 60_000)).toBe(345_600_000);
  });

  it("not enough space: a clear error naming the size, and existing downloads are kept", () => {
    const need = downloadExpectedBytes(base.durationMs) + DOWNLOAD_SPACE_MARGIN;
    const r = downloadPreflight({ ...base, freeBytes: need - 1 });
    expect(r.kind).toBe("error");
    if (r.kind === "error") {
      expect(r.message).toContain(`約${Math.ceil(need / 1e6)}MB`);
      expect(r.message).toContain("既存のダウンロードはそのまま残っています");
    }
    expect(downloadPreflight({ ...base, freeBytes: need }).kind).toBe("ok");
    // automatic renewals also surface it: only the user can free space
    expect(downloadPreflight({ ...base, auto: true, freeBytes: 0 }).kind).toBe("error");
  });

  it("photobooks (ADR-0026): sized by photo count, same Wi-Fi and space rules", () => {
    const pb = { online: true, wifi: true, wifiOnly: true, auto: false, expectedBytes: photobookSaveBytes(40), freeBytes: 10_000_000_000 };
    expect(downloadPreflight(pb)).toEqual({ kind: "ok", expectedBytes: 40 * PHOTOBOOK_SAVE_BYTES_PER_PHOTO });
    expect(downloadPreflight({ ...pb, wifi: false }).kind).toBe("error");
    expect(downloadPreflight({ ...pb, freeBytes: photobookSaveBytes(40) + DOWNLOAD_SPACE_MARGIN - 1 }).kind).toBe("error");
    expect(photobookSaveBytes(-1)).toBe(0);
  });

  it("offline / Wi-Fi only: tapped downloads explain why, automatic ones wait silently", () => {
    expect(downloadPreflight({ ...base, online: false })).toMatchObject({ kind: "error", message: expect.stringContaining("オフライン") });
    expect(downloadPreflight({ ...base, online: false, auto: true })).toEqual({ kind: "postpone" });
    expect(downloadPreflight({ ...base, wifiOnly: true, wifi: false })).toMatchObject({ kind: "error", message: expect.stringContaining("Wi-Fi") });
    expect(downloadPreflight({ ...base, wifiOnly: true, wifi: false, auto: true })).toEqual({ kind: "postpone" });
    expect(downloadPreflight({ ...base, wifiOnly: true, wifi: true }).kind).toBe("ok");
  });

  it("unknown free space (web preview) does not block", () => {
    expect(downloadPreflight({ ...base, freeBytes: null }).kind).toBe("ok");
  });
});
