import { describe, expect, it } from "vitest";
import { pageForPhoto, pagePositionLabel, photobookPages, PhotobookPhoto } from "../src/index";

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

  it("position text names the half of a spread", () => {
    expect(pagePositionLabel({ photo: 1, half: "left" }, 40)).toBe("2枚目・見開きの左（全40枚）");
    expect(pagePositionLabel({ photo: 1, half: "right" }, 40)).toBe("2枚目・見開きの右（全40枚）");
    expect(pagePositionLabel({ photo: 0, half: null }, 40)).toBe("1枚目（全40枚）");
  });

  it("photos saved before spreads existed read as not spread", () => {
    const ph = PhotobookPhoto.parse({ id: "00000000-0000-4000-8000-000000000001", position: 1, width: 2560, height: 1707, alt: "テスト", available: true, view: null, thumb: null });
    expect(ph.spread).toBe(false);
  });
});
