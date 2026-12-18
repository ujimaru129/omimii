import { describe, expect, it } from "vitest";
import { AdminFileDownloadReview, AdminFileDownloadSet, audioFileName, FileDownloadRequest, photoFileName, photosZipName, safeFileName, signMediaTicket } from "../src";

describe("file downloads (ADR-0023)", () => {
  it("file names keep Japanese titles and drop path and control characters", () => {
    expect(audioFileName("夜のささやき", 1, "おやすみ")).toBe("夜のささやき 01 おやすみ.m4a");
    expect(audioFileName("A/B: C?", 12, 'x"y\\z')).toBe("A_B_ C_ 12 x_y_z.m4a");
    expect(photoFileName("写真集", 7)).toBe("写真集 007.jpg");
    expect(photosZipName("写真集")).toBe("写真集 写真.zip");
    expect(safeFileName("..\u0000\u001f..secret", "jpg")).toBe("__..secret.jpg");
    expect(safeFileName("   ", "m4a")).toBe("file.m4a");
    const long = safeFileName("あ".repeat(400), "m4a");
    expect(Array.from(long).length).toBe(150);
    expect(long.endsWith(".m4a")).toBe(true);
  });

  it("every generated name is accepted by a file ticket", async () => {
    const secret = new Uint8Array(32).fill(3);
    const base = { sub: "11111111-1111-4111-8111-111111111111", trk: "22222222-2222-4222-8222-222222222222", ast: "33333333-3333-4333-8333-333333333333", ver: 1, pur: "file" as const };
    for (const fn of [audioFileName("A/B: C?", 1, 'x"y\\z<>|*'), photoFileName("..\u0007", 1), audioFileName("🌙".repeat(200), 1, "x") /* emoji: 2 UTF-16 units each (audit W7) */]) {
      await expect(signMediaTicket({ ...base, key: "delivery/22222222-2222-4222-8222-222222222222/v1/audio.m4a", fn }, secret, { ttlSeconds: 60 })).resolves.toBeTruthy();
    }
  });

  it("request and CMS schemas", () => {
    expect(FileDownloadRequest.safeParse({ kind: "photos" }).success).toBe(true);
    expect(FileDownloadRequest.safeParse({ kind: "audio", trackId: "x" }).success).toBe(false);
    expect(FileDownloadRequest.safeParse({ kind: "photos", photoId: "11111111-1111-4111-8111-111111111111" }).success).toBe(false);
    expect(AdminFileDownloadSet.safeParse({ audio: true, photos: false, rightsRef: "C\n1" }).success).toBe(false);
    expect(AdminFileDownloadSet.safeParse({ audio: true, photos: false, rightsRef: "C-1" }).success).toBe(true);
    expect(AdminFileDownloadReview.safeParse({ approved: false }).success).toBe(false);
    expect(AdminFileDownloadReview.safeParse({ approved: false, note: "契約を確認" }).success).toBe(true);
  });
});
