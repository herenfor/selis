package dev.herenfor.epubreader

import android.app.Activity
import androidx.appcompat.app.AppCompatActivity
import app.tauri.annotation.Command
import app.tauri.annotation.InvokeArg
import app.tauri.annotation.TauriPlugin
import app.tauri.plugin.Invoke
import app.tauri.plugin.JSArray
import app.tauri.plugin.JSObject
import app.tauri.plugin.Plugin

@InvokeArg
class NativeTtsQueueStartArgs {
    var sessionId: String = ""
    var bookTitle: String = ""
    var chapterTitle: String = ""
    var sentences: Array<String> = emptyArray()
    var startIndex: Int = 0
    var voiceId: String? = null
    var rate: Double = 1.0
}

@InvokeArg
class NativeTtsQueueControlArgs {
    var action: String = ""
    var index: Int? = null
    var rate: Double? = null
    var voiceId: String? = null
}

@InvokeArg
class NativeTtsQueueWaitArgs {
    var sinceSeq: Long = 0
    var timeoutMs: Long = 15000
}

/**
 * Thin Tauri Android bridge delegating system TTS probing and background
 * chapter-queue playback to `TtsPlaybackCoordinator` / `TtsPlaybackService`.
 */
@TauriPlugin
class NativeTtsPlugin(private val activity: Activity) : Plugin(activity) {
    private fun toJson(snap: TtsQueueSnapshot): JSObject {
        val obj = JSObject()
        obj.put("seq", snap.seq)
        obj.put("sessionId", snap.sessionId)
        obj.put("status", snap.status)
        obj.put("index", snap.index)
        obj.put("total", snap.total)
        if (snap.error != null) obj.put("error", snap.error)
        return obj
    }

    @Command
    fun status(invoke: Invoke) {
        Thread {
            val tts = TtsPlaybackCoordinator.ensureEngine(activity.applicationContext)
            val result = JSObject()
            result.put("mode", "queue")
            if (tts == null) {
                result.put("available", false)
                result.put("reason", "no-engine")
                result.put("voices", JSArray())
                invoke.resolve(result)
                return@Thread
            }

            val voices = JSArray()
            val rawVoices = try { tts.voices } catch (_: Throwable) { null }
            rawVoices
                ?.filter { voice -> voice != null && !voice.isNetworkConnectionRequired }
                ?.sortedWith(compareBy({ it.locale?.toLanguageTag() ?: "" }, { it.name }))
                ?.forEach { voice ->
                    val item = JSObject()
                    item.put("id", voice.name)
                    val tag = voice.locale?.toLanguageTag() ?: ""
                    val display = voice.locale?.displayName?.takeIf { it.isNotBlank() }
                    item.put("name", if (display != null) "$display (${voice.name})" else voice.name)
                    item.put("lang", tag)
                    item.put("localOnly", !voice.isNetworkConnectionRequired)
                    voices.put(item)
                }

            val hasVoices = voices.length() > 0 || tts.defaultVoice != null
            result.put("available", hasVoices)
            result.put("engineName", tts.defaultEngine ?: "Android TTS")
            if (!hasVoices) {
                result.put("reason", "no-engine")
            }
            result.put("voices", voices)
            invoke.resolve(result)
        }.start()
    }

    @Command
    fun startQueue(invoke: Invoke) {
        val args = invoke.parseArgs(NativeTtsQueueStartArgs::class.java)
        Thread {
            val snap = TtsPlaybackCoordinator.startQueue(
                activity.applicationContext,
                args.sessionId,
                args.bookTitle,
                args.chapterTitle,
                args.sentences.toList(),
                args.startIndex,
                args.voiceId,
                args.rate,
            )
            invoke.resolve(toJson(snap))
        }.start()
    }

    @Command
    fun controlQueue(invoke: Invoke) {
        val args = invoke.parseArgs(NativeTtsQueueControlArgs::class.java)
        Thread {
            val snap = TtsPlaybackCoordinator.control(
                activity.applicationContext,
                args.action,
                args.index,
                args.rate,
                args.voiceId,
            )
            invoke.resolve(toJson(snap))
        }.start()
    }

    @Command
    fun waitQueue(invoke: Invoke) {
        val args = invoke.parseArgs(NativeTtsQueueWaitArgs::class.java)
        Thread {
            val snap = TtsPlaybackCoordinator.waitChange(args.sinceSeq, args.timeoutMs)
            invoke.resolve(toJson(snap))
        }.start()
    }

    @Command
    fun stop(invoke: Invoke) {
        Thread {
            TtsPlaybackCoordinator.stopAll(activity.applicationContext)
            invoke.resolve(JSObject())
        }.start()
    }

    override fun onDestroy(activity: AppCompatActivity) {
        TtsPlaybackCoordinator.shutdownEngine()
    }
}
