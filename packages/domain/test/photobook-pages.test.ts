import { describe, expect, it } from "vitest";
import { AdminTrackScenes, clampPageOffset, photoViewBox, pageFillScale, pageFitSize, pageForPhoto, pagePositionLabel, PhotobookDetail, photobookPageCount, photobookPages, photobookPagesLabel, PhotobookPhoto, photoPositionLabel, sceneAt, spreadHalfFraction } from "../src/index";

const photos = [{ spread: false }, { spread: true }, { spread: true, available: false }, {}];

describe("photobook pages (spreads, ADR-0043)", () => {
  it("upright: a spread is two pages, left half then right half; removed or plain photos stay one page", () => {
    expect(photobookPages(photos, true)).toEqual([
      { photo: 0, half: null },
      { photo: 1, half: "left" },
      { photo: 1, half: "right" },
      { photo: 2, half: null },
      { photo: 3, half: null },
    ]);
  });

  it("upright halves of a spread wider than 4:3 are cut to 2:3 pages; 4:3 or narrower is not cut", () => {
    // 3:2 (a camera frame, 4500×3000): each half shows 2000 of 4500 px, a 2:3 page.
    expect(spreadHalfFraction(4500, 3000) * 4500).toBeCloseTo(2000);
    expect((spreadHalfFraction(4500, 3000) * 4500) / 3000).toBeCloseTo(2 / 3);
    expect(spreadHalfFraction(4000, 3000)).toBe(0.5);
    expect(spreadHalfFraction(3000, 3000)).toBe(0.5);
    expect(spreadHalfFraction(0, 3000)).toBe(0.5);
    expect(spreadHalfFraction(4500, 0)).toBe(0.5);
  });

  it("sideways: every photo is one page, spreads whole", () => {
    expect(photobookPages(photos, false).map((p) => p.half)).toEqual([null, null, null, null]);
    expect(photobookPages([], true)).toEqual([]);
  });

  it("turning the device keeps the reader on the same photo (and the same half when still split)", () => {
    const upright = photobookPages(photos, true);
    const sideways = photobookPages(photos, false);
    expect(pageForPhoto(sideways, upright[2]!.photo)).toBe(1); // right half → the whole spread
    expect(pageForPhoto(upright, sideways[1]!.photo)).toBe(1); // whole spread → its left half
    expect(pageForPhoto(upright, 1, "right")).toBe(2);
    expect(pageForPhoto(upright, 3)).toBe(4);
    expect(pageForPhoto(upright, 99)).toBe(0);
  });

  it("viewing copies: pages up to 3000 px, spreads keep the page height (4500 × 3000)", () => {
    expect(photoViewBox(2000, 3000)).toEqual({ width: 3000, height: 3000 });
    expect(photoViewBox(3000, 3000)).toEqual({ width: 3000, height: 3000 });
    expect(photoViewBox(4500, 3000)).toEqual({ width: 4500, height: 3000 });
  });

  it("zoom stops where the page fills that device's screen", () => {
    // A 2:3 page on a 390×720 stage: fitted 390×585, fills at 720/585 (the sides go off screen).
    expect(pageFitSize(2 / 3, 390, 720)).toEqual({ width: 390, height: 585 });
    expect(pageFillScale(390, 585, 390, 720)).toBeCloseTo(720 / 585);
    // A 3:2 spread sideways on 844×340: fitted 510×340, fills at 844/510.
    expect(pageFitSize(1.5, 844, 340)).toEqual({ width: 510, height: 340 });
    expect(pageFillScale(510, 340, 844, 340)).toBeCloseTo(844 / 510);
    // Already filling, or nothing to show: no zoom.
    expect(pageFillScale(390, 720, 390, 720)).toBe(1);
    expect(pageFillScale(0, 0, 390, 720)).toBe(1);
    expect(pageFitSize(0, 390, 720)).toEqual({ width: 390, height: 720 });
    // Panning keeps the page over the screen: 585×1.2308 = 720 tall → no vertical room; width 480 → 45 each side.
    const s = 720 / 585;
    expect(clampPageOffset(100, 585, s, 720)).toBeCloseTo(0);
    expect(clampPageOffset(100, 390, s, 390)).toBeCloseTo(45);
    expect(clampPageOffset(-100, 390, s, 390)).toBeCloseTo(-45);
    expect(clampPageOffset(10, 390, 1, 390)).toBe(0);
  });

  it("counts pages: a spread is 2 pages, and position text uses page numbers", () => {
    // photos: plain, spread, spread (removed for buyers, still 2 pages), plain → 1 + 2 + 2 + 1 = 6 pages
    expect(photobookPageCount(photos)).toBe(6);
    expect(photobookPageCount([])).toBe(0);
    expect(photobookPagesLabel(80)).toBe("80ページ");
    expect(pagePositionLabel({ photo: 0, half: null }, photos)).toBe("1ページ（全6ページ）");
    expect(pagePositionLabel({ photo: 1, half: "left" }, photos)).toBe("2ページ（全6ページ）");
    expect(pagePositionLabel({ photo: 1, half: "right" }, photos)).toBe("3ページ（全6ページ）");
    expect(pagePositionLabel({ photo: 1, half: null }, photos)).toBe("2-3ページ（全6ページ）");
    expect(pagePositionLabel({ photo: 3, half: null }, photos)).toBe("6ページ（全6ページ）");
    expect(photoPositionLabel(2, photos)).toBe("4-5ページ（全6ページ）");
  });

  it("photos saved before spreads existed read as not spread", () => {
    const ph = PhotobookPhoto.parse({ id: "00000000-0000-4000-8000-000000000001", position: 1, width: 2560, height: 1707, alt: "テスト", available: true, view: null, thumb: null });
    expect(ph.spread).toBe(false);
  });
});

describe("scene photos (ADR-0045)", () => {
  const A = "11111111-1111-4111-8111-111111111111";
  const B = "22222222-2222-4222-8222-222222222222";
  it("the photo at a time is the last scene that has started; before the first, none (cover)", () => {
    const scenes = [{ startMs: 60_000, photoId: B }, { startMs: 5_000, photoId: A }];
    expect(sceneAt(scenes, 0)).toBeNull();
    expect(sceneAt(scenes, 5_000)).toBe(A);
    expect(sceneAt(scenes, 59_999)).toBe(A);
    expect(sceneAt(scenes, 60_000)).toBe(B);
    expect(sceneAt([], 10)).toBeNull();
  });
  it("CMS input: different start times, at most 100; detail saved before scenes existed reads as none", () => {
    expect(AdminTrackScenes.safeParse({ scenes: [{ startMs: 0, photoId: A }, { startMs: 0, photoId: B }] }).success).toBe(false);
    expect(AdminTrackScenes.safeParse({ scenes: Array.from({ length: 101 }, (_, i) => ({ startMs: i, photoId: A })) }).success).toBe(false);
    expect(AdminTrackScenes.safeParse({ scenes: [{ startMs: 1.5, photoId: A }] }).success).toBe(false);
    expect(AdminTrackScenes.safeParse({ scenes: [{ startMs: 0, photoId: A }] }).success).toBe(true);
    const old = PhotobookDetail.parse({
      productId: A, slug: "s", title: "t", cast: { slug: "c", name: "n" }, photos: [], status: "ready", expiresAt: "2026-12-20T00:00:00.000Z",
    });
    expect(old.scenes).toEqual([]);
  });
});
