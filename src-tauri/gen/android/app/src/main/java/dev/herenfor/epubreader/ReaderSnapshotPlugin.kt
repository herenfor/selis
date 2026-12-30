package dev.herenfor.epubreader

import android.app.Activity
import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Rect
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.view.PixelCopy
import android.webkit.WebView
import app.tauri.annotation.Command
import app.tauri.annotation.InvokeArg
import app.tauri.annotation.TauriPlugin
import app.tauri.plugin.Invoke
import app.tauri.plugin.Plugin
import java.io.ByteArrayOutputStream
import java.util.concurrent.Executors
import java.util.concurrent.RejectedExecutionException
import kotlin.math.min
import kotlin.math.roundToInt
import kotlin.math.sqrt

private const val MAX_PIXELS = 4_200_000

@InvokeArg
class ReaderSnapshotArgs {
  var ticket = 0
  var left = 0.0
  var top = 0.0
  var width = 0.0
  var height = 0.0
  var viewportWidth = 0.0
  var viewportHeight = 0.0
  var maxPixels = MAX_PIXELS

  fun crop(web: WebView): Rect {
    if (!left.isFinite() || !top.isFinite() || !width.isFinite() || !height.isFinite() ||
      !viewportWidth.isFinite() || !viewportHeight.isFinite() ||
      left < 0.0 || top < 0.0 || width <= 0.0 || height <= 0.0 ||
      web.width <= 0 || web.height <= 0
    ) {
      return Rect()
    }
    val css = viewportWidth >= 1.0 && viewportHeight >= 1.0
    if (!css && (viewportWidth != 0.0 || viewportHeight != 0.0)) return Rect()
    val sx = if (css) web.width.toDouble() / viewportWidth else 1.0
    val sy = if (css) web.height.toDouble() / viewportHeight else 1.0
    if (!sx.isFinite() || !sy.isFinite()) return Rect()
    fun x(v: Double): Int {
      val scaled = v * sx
      return if (scaled.isFinite()) scaled.roundToInt().coerceIn(0, web.width) else 0
    }
    fun y(v: Double): Int {
      val scaled = v * sy
      return if (scaled.isFinite()) scaled.roundToInt().coerceIn(0, web.height) else 0
    }
    return Rect(x(left), y(top), x(left + width), y(top + height))
  }
}

object ReaderSnapshotNative {
  @JvmStatic external fun deliver(ticket: Int, jpeg: ByteArray, width: Int, height: Int): Boolean
}

// Registered once by Tauri. The Activity owns the worker, not the plugin manager.
@TauriPlugin
class ReaderSnapshotPlugin(activity: Activity) : Plugin(activity) {
  private val main = activity as MainActivity

  override fun load(webView: WebView) {
    main.readerSnapshots.view = webView
  }

  @Command
  fun capture(invoke: Invoke) {
    val args = invoke.parseArgs(ReaderSnapshotArgs::class.java)
    main.runOnUiThread {
      try {
        main.readerSnapshots.capture(invoke, args)
      } catch (_: Throwable) {
        main.readerSnapshots.failIfActive(invoke)
      }
    }
  }
}

class ReaderSnapshotController(private val activity: Activity) {
  var view: WebView? = null
  private val ui = Handler(Looper.getMainLooper())
  private val worker = Executors.newSingleThreadExecutor { Thread(it, "ReaderSnapshot") }
  private var active: Invoke? = null
  private val timeout = Runnable { cancel() }

  // Only the main thread changes the request or completes invoke. A cancelled
  // PixelCopy still owns its bitmap until its callback, never recycle it early.
  fun cancel() {
    active?.let { finish(it, false) }
  }

  fun failIfActive(invoke: Invoke) {
    if (active === invoke) finish(invoke, false)
    else invoke.reject("capture unavailable")
  }

  fun destroy() {
    cancel()
    view = null
    worker.shutdown()
  }

  private fun finish(invoke: Invoke, delivered: Boolean) {
    if (active !== invoke) return
    active = null
    ui.removeCallbacks(timeout)
    if (delivered) invoke.resolve() else invoke.reject("capture unavailable")
  }

  fun capture(invoke: Invoke, args: ReaderSnapshotArgs) {
    try {
      val web = view
      if (active != null || web == null || !web.isShown || !web.hasWindowFocus() ||
        activity.isFinishing || activity.isDestroyed || worker.isShutdown) {
        invoke.reject("unavailable")
        return
      }
      val rect = args.crop(web)
      if (rect.isEmpty) {
        invoke.reject("invalid viewport")
        return
      }
      val width = rect.width()
      val height = rect.height()
      active = invoke
      ui.postDelayed(timeout, 4_000)
      worker.execute {
        val limit = args.maxPixels.coerceIn(1, MAX_PIXELS)
        val scale = min(1.0, sqrt(limit.toDouble() / width / height))
        val w = (width * scale).roundToInt().coerceIn(1, limit)
        val h = (height * scale).roundToInt().coerceIn(1, limit / w)
        val bitmap = try {
          Bitmap.createBitmap(w, h, Bitmap.Config.ARGB_8888)
        } catch (_: OutOfMemoryError) {
          ui.post { finish(invoke, false) }
          return@execute
        }
        ui.post { request(invoke, args.ticket, web, rect, bitmap) }
      }
    } catch (_: RuntimeException) {
      failIfActive(invoke)
    } catch (_: OutOfMemoryError) {
      failIfActive(invoke)
    }
  }

  private fun request(invoke: Invoke, ticket: Int, web: WebView, rect: Rect, bitmap: Bitmap) {
    if (active !== invoke || web !== view || !web.isShown || !web.hasWindowFocus() ||
      rect.right > web.width || rect.bottom > web.height) {
      bitmap.recycle()
      finish(invoke, false)
      return
    }
    try {
      if (Build.VERSION.SDK_INT >= 26) {
        val location = IntArray(2)
        web.getLocationInWindow(location)
        val source = Rect(rect).apply { offset(location[0], location[1]) }
        val decor = activity.window.decorView
        if (!source.intersect(0, 0, decor.width, decor.height)) {
          bitmap.recycle()
          finish(invoke, false)
          return
        }
        PixelCopy.request(activity.window, source, bitmap, { result ->
          if (result == PixelCopy.SUCCESS && active === invoke) encode(invoke, ticket, bitmap)
          else {
            bitmap.recycle()
            finish(invoke, false)
          }
        }, ui)
      } else {
        // API 24–25 have no Window overload. View.draw is UI-thread-only.
        val canvas = Canvas(bitmap)
        canvas.scale(bitmap.width.toFloat() / rect.width(), bitmap.height.toFloat() / rect.height())
        canvas.translate(-rect.left.toFloat(), -rect.top.toFloat())
        web.draw(canvas)
        encode(invoke, ticket, bitmap)
      }
    } catch (_: RuntimeException) {
      bitmap.recycle()
      finish(invoke, false)
    } catch (_: OutOfMemoryError) {
      bitmap.recycle()
      finish(invoke, false)
    }
  }

  private fun encode(invoke: Invoke, ticket: Int, bitmap: Bitmap) {
    try {
      worker.execute {
        val delivered = try {
          val bytes = ByteArrayOutputStream(128 * 1024)
          bitmap.compress(Bitmap.CompressFormat.JPEG, 97, bytes) &&
            ReaderSnapshotNative.deliver(ticket, bytes.toByteArray(), bitmap.width, bitmap.height)
        } catch (_: RuntimeException) {
          false
        } catch (_: OutOfMemoryError) {
          false
        } catch (_: UnsatisfiedLinkError) {
          false
        } finally {
          bitmap.recycle()
        }
        ui.post { finish(invoke, delivered) }
      }
    } catch (_: RejectedExecutionException) {
      // onDestroy may shut down the worker while PixelCopy is in flight.
      // The callback still owns this bitmap; release it without crossing JNI.
      bitmap.recycle()
      finish(invoke, false)
    }
  }
}
