import { describe, expect, it } from "vitest";
import { isPlayable, moveItem, PlaylistCreate, PlaylistUpdate, playlistCountText } from "../src/index";

const A = "00000000-0000-4000-8000-00000000000a";
const B = "00000000-0000-4000-8000-00000000000b";

describe("playlists (ADR-0016)", () => {
  it("names are trimmed, 1-40 chars, without control characters", () => {
    expect(PlaylistCreate.parse({ name: "  寝る前  " })).toEqual({ name: "寝る前", trackIds: [] });
    for (const name of ["", "   ", "a".repeat(41), "a\nb", "a\u0085b"]) expect(PlaylistCreate.safeParse({ name }).success, name).toBe(false);
    expect(PlaylistCreate.safeParse({ name: "あ".repeat(40) }).success).toBe(true);
  });

  it("track lists: unique, at most 200, strict body", () => {
    expect(PlaylistUpdate.safeParse({ name: "x", trackIds: [A, B], expectedVersion: 1 }).success).toBe(true);
    expect(PlaylistUpdate.safeParse({ name: "x", trackIds: [A, A], expectedVersion: 1 }).success).toBe(false);
    expect(PlaylistUpdate.safeParse({ name: "x", trackIds: [A], expectedVersion: 0 }).success).toBe(false);
    expect(PlaylistUpdate.safeParse({ name: "x", trackIds: [A] }).success).toBe(false);
    expect(PlaylistCreate.safeParse({ name: "x", userId: A }).success).toBe(false);
  });

  it("moveItem moves one entry and ignores out-of-range moves", () => {
    expect(moveItem([1, 2, 3, 4], 0, 2)).toEqual([2, 3, 1, 4]);
    expect(moveItem([1, 2, 3, 4], 3, 0)).toEqual([4, 1, 2, 3]);
    expect(moveItem([1, 2, 3], 0, 3)).toEqual([1, 2, 3]);
    expect(moveItem([1, 2, 3], -1, 0)).toEqual([1, 2, 3]);
  });

  it("playable rows and the count text", () => {
    expect(isPlayable({ grant: "active", assetVersion: 1 })).toBe(true);
    expect(isPlayable({ grant: "active", assetVersion: null })).toBe(false);
    expect(isPlayable({ grant: "revoked", assetVersion: null })).toBe(false);
    expect(playlistCountText({ trackCount: 3, playableCount: 3 })).toBe("3本");
    expect(playlistCountText({ trackCount: 3, playableCount: 2 })).toBe("3本（再生できない 1本）");
  });
});
