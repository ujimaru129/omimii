/**
 * Offline download preconditions (T27 容量不足・低速通信). Pure so it can be tested without a device.
 * Downloads are 256 kbps AAC; a safety margin keeps the device usable after the download.
 */
export const DOWNLOAD_BYTES_PER_MS = 32; // 256 kbps ≈ 32 bytes / ms
export const DOWNLOAD_SPACE_MARGIN = 200 * 1024 * 1024;

/**
 * A saved photobook photo (a 2000 × 3000 page or a 4500 × 3000 spread, JPEG, encrypted): a generous
 * estimate. 3.5 MB until 2026-12-31; +1 MB for the gain map of an HDR photo (B53, ADR-0047: a
 * synthetic 2000 × 3000 page added under 0.1 MB, a detailed full-size gain map may add up to about
 * 1 MB; not yet measured with real HDR exports).
 */
export const PHOTOBOOK_SAVE_BYTES_PER_PHOTO = 4.5 * 1024 * 1024;
export const photobookSaveBytes = (photos: number) => Math.max(0, photos) * PHOTOBOOK_SAVE_BYTES_PER_PHOTO;

export interface DownloadPreflightInput {
  online: boolean;
  wifi: boolean;
  wifiOnly: boolean;
  /** Started by the app itself (license renewal / new version), not by a tap. */
  auto: boolean;
  /** Audio length; or give `expectedBytes` directly (photobooks, ADR-0026). */
  durationMs?: number;
  expectedBytes?: number;
  /** null where the platform cannot tell (web preview). */
  freeBytes: number | null;
}

export type DownloadPreflight =
  | { kind: "ok"; expectedBytes: number }
  /** Not now, try again later without telling the user (automatic downloads only). */
  | { kind: "postpone" }
  | { kind: "error"; message: string };

export const downloadExpectedBytes = (durationMs: number) => Math.max(0, Math.round(durationMs * DOWNLOAD_BYTES_PER_MS));

export function downloadPreflight(i: DownloadPreflightInput): DownloadPreflight {
  if (!i.online) return i.auto ? { kind: "postpone" } : { kind: "error", message: "オフラインのためダウンロードできません。" };
  if (i.wifiOnly && !i.wifi) {
    return i.auto ? { kind: "postpone" } : { kind: "error", message: "Wi-Fi 接続時のみダウンロードする設定です。設定は「Me」タブで変更できます。" };
  }
  const expectedBytes = i.expectedBytes ?? downloadExpectedBytes(i.durationMs ?? 0);
  const need = expectedBytes + DOWNLOAD_SPACE_MARGIN;
  if (i.freeBytes !== null && i.freeBytes < need) {
    // Shown for automatic downloads too: the user has to free space for renewals to happen.
    return { kind: "error", message: `空き容量が不足しています（必要：約${Math.ceil(need / 1e6)}MB）。既存のダウンロードはそのまま残っています。` };
  }
  return { kind: "ok", expectedBytes };
}
