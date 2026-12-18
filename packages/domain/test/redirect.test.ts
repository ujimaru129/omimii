import { describe, expect, it } from "vitest";
import { safeRedirectPath } from "../src/index";

describe("post-login redirect (audit)", () => {
  it("keeps same-site paths", () => {
    expect(safeRedirectPath("/shop/orders?x=1#a")).toBe("/shop/orders?x=1#a");
    expect(safeRedirectPath("/library")).toBe("/library");
  });
  it("refuses anything that a browser could turn into another site", () => {
    for (const bad of [null, "", "https://evil.example", "//evil.example", "/\\evil.example", "/\t/evil.example", "/\n/evil.example", "/\r/evil.example", "\\\\evil", "javascript:alert(1)", "/%09/x\\"]) {
      expect(safeRedirectPath(bad)).toBe("/");
    }
  });
});
