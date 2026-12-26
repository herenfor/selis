package dev.herenfor.epubreader

import android.app.Activity
import android.media.AudioAttributes
import android.speech.tts.TextToSpeech
import android.speech.tts.UtteranceProgressListener
import androidx.appcompat.app.AppCompatActivity
import app.tauri.annotation.Command
import app.tauri.annotation.InvokeArg
import app.tauri.annotation.TauriPlugin
import app.tauri.plugin.Invoke
import app.tauri.plugin.JSArray
import app.tauri.plugin.JSObject
import app.tauri.plugin.Plugin
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicReference

@InvokeArg
class NativeTtsSpeakArgs {
    var utteranceId: String = ""
    var text: String = ""
    var voiceId: String? = null
    var rate: Double = 1.0
}

/**
 * Thin Android native TextToSpeech bridge.
 *
 * Uses whatever system TTS engine the user has configured (Samsung, Google,
 * MultiTTS, SherpaTTS, etc.) and reports `available = false` cleanly when no
 * engine or voice is installed.
 */
@TauriPlugin
class NativeTtsPlugin(private val activity: Activity) : Plugin(activity) {
    private val lock = Any()
    @Volatile private var engine: TextToSpeech? = null
    @Volatile private var initStatus: Int? = null
    private val pendingSpeak = AtomicReference<PendingUtterance?>(null)

    private class PendingUtterance(val id: String) {
        val latch = CountDownLatch(1)
        @Volatile var outcome: String = "stopped"

        fun finish(result: String) {
            outcome = result
            latch.countDown()
        }
    }

    private fun ensureEngine(): TextToSpeech? {
        synchronized(lock) {
            val existing = engine
            if (existing != null && initStatus == TextToSpeech.SUCCESS) {
                return existing
            }
            if (existing != null) {
                try { existing.shutdown() } catch (_: Throwable) {}
                engine = null
                initStatus = null
            }

            val latch = CountDownLatch(1)
            var status = TextToSpeech.ERROR
            val created = try {
                TextToSpeech(activity.applicationContext) { result ->
                    status = result
                    latch.countDown()
                }
            } catch (_: Throwable) {
                return null
            }

            val completed = try {
                latch.await(4, TimeUnit.SECONDS)
            } catch (_: InterruptedException) {
                false
            }

            if (!completed || status != TextToSpeech.SUCCESS) {
                try { created.shutdown() } catch (_: Throwable) {}
                return null
            }

            created.setAudioAttributes(
                AudioAttributes.Builder()
                    .setUsage(AudioAttributes.USAGE_MEDIA)
                    .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH)
                    .build()
            )
            created.setOnUtteranceProgressListener(object : UtteranceProgressListener() {
                override fun onStart(utteranceId: String?) {}

                override fun onDone(utteranceId: String?) {
                    completeIfMatch(utteranceId, "done")
                }

                @Deprecated("Deprecated in Java")
                override fun onError(utteranceId: String?) {
                    completeIfMatch(utteranceId, "error")
                }

                override fun onError(utteranceId: String?, errorCode: Int) {
                    completeIfMatch(utteranceId, "error")
                }

                override fun onStop(utteranceId: String?, interrupted: Boolean) {
                    completeIfMatch(utteranceId, "stopped")
                }
            })

            engine = created
            initStatus = status
            return created
        }
    }

    private fun completeIfMatch(utteranceId: String?, outcome: String) {
        val current = pendingSpeak.get() ?: return
        if (utteranceId == null || current.id == utteranceId) {
            pendingSpeak.compareAndSet(current, null)
            current.finish(outcome)
        }
    }

    @Command
    fun status(invoke: Invoke) {
        Thread {
            val tts = ensureEngine()
            val result = JSObject()
            result.put("mode", "speak")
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
    fun speak(invoke: Invoke) {
        val args = invoke.parseArgs(NativeTtsSpeakArgs::class.java)
        Thread {
            val tts = ensureEngine()
            if (tts == null) {
                invoke.reject("no-engine")
                return@Thread
            }

            val text = args.text.trim()
            if (text.isEmpty()) {
                val res = JSObject()
                res.put("status", "done")
                invoke.resolve(res)
                return@Thread
            }

            val utteranceId = args.utteranceId.ifBlank { "u-${System.nanoTime()}" }
            pendingSpeak.getAndSet(null)?.finish("stopped")

            val rate = args.rate.toFloat().coerceIn(0.4f, 3.0f)
            tts.setSpeechRate(rate)
            val requestedVoice = args.voiceId?.trim()
            if (!requestedVoice.isNullOrEmpty()) {
                val match = try {
                    tts.voices?.firstOrNull { it.name == requestedVoice }
                } catch (_: Throwable) {
                    null
                }
                if (match != null) {
                    tts.voice = match
                }
            }

            val pending = PendingUtterance(utteranceId)
            pendingSpeak.set(pending)
            val queued = tts.speak(text, TextToSpeech.QUEUE_FLUSH, null, utteranceId)
            if (queued != TextToSpeech.SUCCESS) {
                pendingSpeak.compareAndSet(pending, null)
                invoke.reject("native-tts-failed")
                return@Thread
            }

            try {
                pending.latch.await(180, TimeUnit.SECONDS)
            } catch (_: InterruptedException) {
                tts.stop()
                pending.outcome = "stopped"
            } finally {
                pendingSpeak.compareAndSet(pending, null)
            }

            if (pending.outcome == "error") {
                invoke.reject("native-tts-failed")
                return@Thread
            }
            val res = JSObject()
            res.put("status", pending.outcome)
            invoke.resolve(res)
        }.start()
    }

    @Command
    fun stop(invoke: Invoke) {
        pendingSpeak.getAndSet(null)?.finish("stopped")
        try {
            engine?.stop()
        } catch (_: Throwable) {}
        invoke.resolve(JSObject())
    }

    override fun onDestroy(activity: AppCompatActivity) {
        pendingSpeak.getAndSet(null)?.finish("stopped")
        synchronized(lock) {
            try { engine?.stop() } catch (_: Throwable) {}
            try { engine?.shutdown() } catch (_: Throwable) {}
            engine = null
            initStatus = null
        }
    }
}
