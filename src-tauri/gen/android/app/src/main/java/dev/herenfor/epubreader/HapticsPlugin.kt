package dev.herenfor.epubreader

import android.app.Activity
import android.os.Build
import android.view.HapticFeedbackConstants
import app.tauri.annotation.Command
import app.tauri.annotation.InvokeArg
import app.tauri.annotation.TauriPlugin
import app.tauri.plugin.Invoke
import app.tauri.plugin.Plugin

@InvokeArg
class HapticsImpactArgs {
  var style: String? = null
}

/**
 * Lightweight native tactile feedback for outcome-bearing UI actions.
 *
 * Uses `View.performHapticFeedback` without ignore-setting flags so Android's
 * system touch-feedback toggle is respected automatically and no extra
 * `VIBRATE` permission is required.
 */
@TauriPlugin
class HapticsPlugin(private val activity: Activity) : Plugin(activity) {
  @Command
  fun impact(invoke: Invoke) {
    val style = invoke.parseArgs(HapticsImpactArgs::class.java).style ?: "light"
    val feedbackConstant = when (style) {
      "confirm" -> when {
        Build.VERSION.SDK_INT >= Build.VERSION_CODES.R -> HapticFeedbackConstants.CONFIRM
        Build.VERSION.SDK_INT >= Build.VERSION_CODES.M -> HapticFeedbackConstants.CONTEXT_CLICK
        else -> HapticFeedbackConstants.KEYBOARD_TAP
      }
      "selection" -> HapticFeedbackConstants.LONG_PRESS
      else -> HapticFeedbackConstants.CLOCK_TICK
    }
    activity.runOnUiThread {
      try {
        activity.window?.decorView?.performHapticFeedback(feedbackConstant)
        invoke.resolve()
      } catch (error: Exception) {
        invoke.reject(error.message ?: error.toString())
      }
    }
  }
}
