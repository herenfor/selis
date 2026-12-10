package dev.herenfor.epubreader

import android.app.Activity
import android.content.Intent
import android.content.pm.PackageManager
import android.os.Process
import android.webkit.WebView
import app.tauri.annotation.Command
import app.tauri.annotation.InvokeArg
import app.tauri.annotation.TauriPlugin
import app.tauri.plugin.Invoke
import app.tauri.plugin.JSObject
import app.tauri.plugin.Plugin
import java.lang.ref.WeakReference
import java.util.UUID
import org.json.JSONObject

private const val EPUB_MIME = "application/epub+zip"
private const val TEXT_MIME = "text/plain"
private val EXTERNAL_OPEN_EXTENSIONS = listOf(".epub", ".txt")

/**
 * True when a VIEW intent belongs in the external-open inbox.
 *
 * MIME is the primary signal for content:// URIs whose last path segment is
 * opaque; the import pipeline still inspects the actual bytes/name and rejects
 * non-book files. The extension fallback supports providers that omit a type.
 */
internal fun isSupportedExternalOpen(
    action: String?,
    scheme: String?,
    mimeType: String?,
    lastPathSegment: String?,
): Boolean {
    if (action != Intent.ACTION_VIEW) return false
    if (scheme != "content") return false
    val type = mimeType?.substringBefore(';')?.trim()?.lowercase()
    if (type == EPUB_MIME || type == TEXT_MIME) return true
    val name = lastPathSegment?.lowercase() ?: return false
    return EXTERNAL_OPEN_EXTENSIONS.any { name.endsWith(it) }
}

@InvokeArg
class ExternalOpenAckArgs {
    lateinit var requestId: String
}

/** Metadata only: URI bytes continue through the existing bounded import bridge. */
internal object ExternalOpenInbox {
    private data class Request(val id: String, val uri: String) {
        fun json(): JSObject = JSObject().apply {
            put("requestId", id)
            put("source", JSObject().apply {
                put("kind", "contentUri")
                put("uri", uri)
            })
            // The provider display name is queried by the existing import worker.
            put("fileName", JSONObject.NULL)
        }
    }
    private val pending = ArrayDeque<Request>()
    private var plugin = WeakReference<ExternalOpenPlugin>(null)

    @Synchronized
    fun attach(value: ExternalOpenPlugin) { plugin = WeakReference(value) }

    @Synchronized
    fun capture(activity: Activity, intent: Intent?) {
        if (intent?.action != Intent.ACTION_VIEW) return
        val uri = intent.data ?: return
        if (!isSupportedExternalOpen(intent.action, uri.scheme, intent.type, uri.lastPathSegment)) return
        if (isOwnFileProvider(activity, uri)) return
        if (activity.checkUriPermission(uri, Process.myPid(), Process.myUid(),
                Intent.FLAG_GRANT_READ_URI_PERMISSION) != PackageManager.PERMISSION_GRANTED) return
        val value = uri.toString()
        if (pending.any { it.uri == value }) return
        pending.addLast(Request(UUID.randomUUID().toString(), value))
        plugin.get()?.signalPending()
    }

    @Synchronized
    fun clear() { pending.clear(); plugin.clear() }

    @Synchronized
    fun peek(): JSObject? = pending.firstOrNull()?.json()

    @Synchronized
    fun ack(id: String): Boolean {
        if (pending.firstOrNull()?.id != id) return false
        pending.removeFirst()
        return true
    }
}

@TauriPlugin
class ExternalOpenPlugin(activity: Activity) : Plugin(activity) {
    override fun load(webView: WebView) { ExternalOpenInbox.attach(this) }

    internal fun signalPending() {
        try { trigger("pending", JSObject()) } catch (_: Exception) {
            // The retained request is read after JS readiness; an event is only a hint.
        }
    }

    @Command
    fun peek(invoke: Invoke) {
        invoke.resolve(JSObject().apply { put("request", ExternalOpenInbox.peek() ?: JSONObject.NULL) })
    }

    @Command
    fun ack(invoke: Invoke) {
        val args = invoke.parseArgs(ExternalOpenAckArgs::class.java)
        invoke.resolve(JSObject().apply { put("acknowledged", ExternalOpenInbox.ack(args.requestId)) })
    }
}
