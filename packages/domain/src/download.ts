/**
 * Offline download preconditions (T27 容量不足・低速通信). Pure so it can be tested without a device.
 * Downloads are 256 kbps AAC; a safety margin keeps the device usable after the download.
 */
export const DOWNLOAD_BYTES_PER_MS = 32; // 256 kbps ≈ 32 bytes / ms
export const DOWNLOAD_SPACE_MARGIN = 200 * 1024 * 1024;

export interface DownloadPreflightInput {
  online: boolean;
  wifi: boolean;
  wifiOnly: boolean;
  /** Started by the app itself (license renewal / new version), not by a tap. */
  auto: boolean;
  durationMs: number;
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
    return i.auto ? { kind: "postpone" } : { kind: "error", message: "Wi-Fi 接続時のみダウンロードする設定です。設定はマイページで変更できます。" };
  }
  const expectedBytes = downloadExpectedBytes(i.durationMs);
  const need = expectedBytes + DOWNLOAD_SPACE_MARGIN;
  if (i.freeBytes !== null && i.freeBytes < need) {
    // Shown for automatic downloads too: the user has to free space for renewals to happen.
    return { kind: "error", message: `空き容量が不足しています（必要：約${Math.ceil(need / 1e6)}MB）。既存のダウンロードはそのまま残っています。` };
  }
  return { kind: "ok", expectedBytes };
}
