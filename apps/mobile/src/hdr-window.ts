import { requireOptionalNativeModule } from "expo";
import { useEffect } from "react";
import { Platform } from "react-native";

/**
 * HDR photos (B53, ADR-0047). Photobook photos may be JPEGs with a gain map: an SDR picture plus how
 * much brighter each area is on an HDR screen.
 *
 * - iOS 17+: expo-image's `preferHighDynamicRange` (`HDR_IMAGE_PROPS`) decodes the gain map.
 * - Android 14+: the window must be in HDR colour mode for the system to draw a gain map. The local
 *   module `modules/hdr-window` switches it; `useHdrWindow` keeps it on only while a photobook photo
 *   is on screen (the viewer, the scene photos in the player) and back to the default after, since
 *   ordinary screens can look dimmer in an HDR window.
 * - Web: the browser shows the gain map by itself in an <img>, where it supports it.
 * UNVERIFIED on devices (verification.md C70), in particular whether expo-image's Android decoder
 * (Glide) keeps the gain map; an older device or an SDR screen shows the SDR picture as before.
 */
type HdrWindowModule = { isSupported(): boolean; setEnabled(enabled: boolean): Promise<boolean> };
const native = Platform.OS === "android" ? requireOptionalNativeModule<HdrWindowModule>("HdrWindow") : null;

/** Props for expo-image's <Image> of a photobook photo (no effect on Android and the web). */
export const HDR_IMAGE_PROPS = { preferHighDynamicRange: true } as const;

let users = 0;
let applied = false;

function sync() {
  const want = users > 0;
  if (!native || want === applied) return;
  applied = want;
  // A failure leaves the photo in SDR; nothing else depends on it.
  void native.setEnabled(want).catch(() => { applied = !want; });
}

/** While `active`, the Android window may show HDR. Counted, so overlapping users (crossfades) do not switch it off. */
export function useHdrWindow(active: boolean): void {
  useEffect(() => {
    if (!active || !native) return;
    users++;
    sync();
    return () => {
      users = Math.max(0, users - 1);
      sync();
    };
  }, [active]);
}
