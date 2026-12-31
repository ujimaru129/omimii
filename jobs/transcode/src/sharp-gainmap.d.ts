/**
 * sharp 0.35 has `keepGainMap()` and `withGainMap()` (experimental, see dist/output.mjs) but its type
 * declarations do not list them yet. Remove this when they do.
 */
import "sharp";

declare module "sharp" {
  interface Sharp {
    /** Keeps the input's gain map (JPEG in and out only): scaled, turned and cropped with the picture. */
    keepGainMap(): Sharp;
    /** Decodes the input's gain map into an HDR (scRGB) image; JPEG output gets a gain map again. */
    withGainMap(): Sharp;
  }
}
