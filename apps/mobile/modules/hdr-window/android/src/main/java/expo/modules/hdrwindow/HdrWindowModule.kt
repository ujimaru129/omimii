package expo.modules.hdrwindow

import android.content.pm.ActivityInfo
import android.os.Build
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

/**
 * Android draws a photo's gain map (Ultra HDR / ISO 21496-1 JPEG, B53) only in a window whose colour
 * mode is HDR (Android 14, API 34, and later). The whole app is not put in that mode: SDR content in
 * an HDR window can look dimmer, so the app asks for it only while a photobook photo is on screen
 * (src/hdr-window.ts) and returns to the default afterwards.
 *
 * Whether expo-image (Glide) keeps the gain map when it decodes and scales the JPEG is NOT verified:
 * this only makes HDR possible (verification.md C70).
 */
class HdrWindowModule : Module() {
  override fun definition() = ModuleDefinition {
    Name("HdrWindow")

    /** API 34+: the system can draw gain maps. Says nothing about the screen itself. */
    Function("isSupported") {
      Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE
    }

    /** Sets the current activity's window to HDR (true) or the default colour mode (false). Returns whether it was applied. */
    AsyncFunction("setEnabled") { enabled: Boolean ->
      if (Build.VERSION.SDK_INT < Build.VERSION_CODES.UPSIDE_DOWN_CAKE) return@AsyncFunction false
      val activity = appContext.currentActivity ?: return@AsyncFunction false
      activity.runOnUiThread {
        activity.window.colorMode = if (enabled) ActivityInfo.COLOR_MODE_HDR else ActivityInfo.COLOR_MODE_DEFAULT
      }
      true
    }
  }
}
