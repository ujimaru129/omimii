import * as ScreenOrientation from "expo-screen-orientation";
import { useFocusEffect } from "expo-router";
import { useCallback } from "react";

/**
 * The app is upright everywhere; only the photobook viewer may turn sideways (ADR-0043). Failures
 * (web preview, an old build without the native module) are ignored: the screen simply stays as it is.
 */
export function lockPortrait(): void {
  void ScreenOrientation.lockAsync(ScreenOrientation.OrientationLock.PORTRAIT_UP).catch(() => undefined);
}

/** While the calling screen is focused the device may rotate; leaving it locks portrait again. */
export function useRotationWhileFocused(): void {
  useFocusEffect(useCallback(() => {
    void ScreenOrientation.unlockAsync().catch(() => undefined);
    return lockPortrait;
  }, []));
}
