package dev.herenfor.epubreader

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.content.pm.ServiceInfo
import android.media.AudioAttributes
import android.media.AudioFocusRequest
import android.media.AudioManager
import android.media.MediaMetadata
import android.media.session.MediaSession
import android.media.session.PlaybackState
import android.os.Build
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import android.speech.tts.TextToSpeech
import android.speech.tts.UtteranceProgressListener
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit

data class TtsQueueSnapshot(
    val seq: Long,
    val sessionId: String,
    val status: String,
    val index: Int,
    val total: Int,
    val error: String? = null,
)

/**
 * In-process singleton coordinator between `NativeTtsPlugin` and
 * `TtsPlaybackService`. Runs sentence progression natively on Android so
 * listening continues smoothly even when the screen turns off.
 */
object TtsPlaybackCoordinator {
    private val stateLock = Object()
    private val engineLock = Any()
    private val mainHandler = Handler(Looper.getMainLooper())

    @Volatile private var engine: TextToSpeech? = null
    @Volatile private var engineReady = false
    @Volatile private var serviceRef: TtsPlaybackService? = null
    @Volatile private var appContextRef: Context? = null
    @Volatile private var serviceDesired = false
    @Volatile private var startRequestPending = false

    private var seq: Long = 0
    private var sessionId: String = ""
    private var bookTitle: String = "SeLis"
    private var chapterTitle: String = ""
    private var sentences: List<String> = emptyList()
    private var currentIndex: Int = 0
    private var status: String = "idle"
    private var lastError: String? = null
    private var voiceId: String? = null
    private var rate: Float = 1.0f
    private var activeUtteranceId: String? = null
    private var pausedByTransientFocus = false

    fun attachService(service: TtsPlaybackService) {
        serviceRef = service
        appContextRef = service.applicationContext
        service.syncNotificationAndSession(currentMetadata(), snapshot())
    }

    fun detachService(service: TtsPlaybackService) {
        if (serviceRef === service) {
            serviceRef = null
            startRequestPending = false
        }
    }

    fun isServiceDesired(): Boolean = synchronized(stateLock) { serviceDesired }

    fun markStartDelivered() {
        startRequestPending = false
    }

    fun currentMetadata(): Pair<String, String> = synchronized(stateLock) {
        Pair(bookTitle, chapterTitle)
    }

    fun snapshot(): TtsQueueSnapshot = synchronized(stateLock) {
        TtsQueueSnapshot(seq, sessionId, status, currentIndex, sentences.size, lastError)
    }

    fun waitChange(sinceSeq: Long, timeoutMs: Long): TtsQueueSnapshot {
        val clampedTimeout = timeoutMs.coerceIn(200L, 20_000L)
        synchronized(stateLock) {
            if (seq == sinceSeq) {
                try {
                    stateLock.wait(clampedTimeout)
                } catch (_: InterruptedException) {
                    // Return current state immediately.
                }
            }
            return TtsQueueSnapshot(seq, sessionId, status, currentIndex, sentences.size, lastError)
        }
    }

    fun ensureEngine(context: Context): TextToSpeech? {
        appContextRef = context.applicationContext
        synchronized(engineLock) {
            val existing = engine
            if (existing != null && engineReady) return existing
            if (existing != null) {
                try { existing.shutdown() } catch (_: Throwable) {}
                engine = null
                engineReady = false
            }

            val latch = CountDownLatch(1)
            var initCode = TextToSpeech.ERROR
            val created = try {
                TextToSpeech(context.applicationContext) { code ->
                    initCode = code
                    latch.countDown()
                }
            } catch (_: Throwable) {
                return null
            }

            val ok = try { latch.await(4, TimeUnit.SECONDS) } catch (_: InterruptedException) { false }
            if (!ok || initCode != TextToSpeech.SUCCESS) {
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
                override fun onDone(utteranceId: String?) { handleUtteranceDone(utteranceId) }
                @Deprecated("Deprecated in Java")
                override fun onError(utteranceId: String?) { handleUtteranceError(utteranceId) }
                override fun onError(utteranceId: String?, errorCode: Int) { handleUtteranceError(utteranceId) }
                override fun onStop(utteranceId: String?, interrupted: Boolean) {}
            })

            engine = created
            engineReady = true
            return created
        }
    }

    fun startQueue(
        context: Context,
        newSessionId: String,
        newBookTitle: String,
        newChapterTitle: String,
        newSentences: List<String>,
        startIndex: Int,
        newVoiceId: String?,
        newRate: Double,
    ): TtsQueueSnapshot {
        val tts = ensureEngine(context)
            ?: return publishState(newSessionId, "error", 0, 0, "no-engine")
        if (newSentences.isEmpty()) {
            return publishState(newSessionId, "chapter-done", 0, 0, null)
        }

        val clampedIdx = startIndex.coerceIn(0, newSentences.lastIndex)
        val clampedRate = newRate.toFloat().coerceIn(0.4f, 3.0f)

        synchronized(stateLock) {
            sessionId = newSessionId
            bookTitle = newBookTitle.ifBlank { "SeLis" }
            chapterTitle = newChapterTitle
            sentences = newSentences
            currentIndex = clampedIdx
            voiceId = newVoiceId?.trim()?.takeIf { it.isNotEmpty() }
            rate = clampedRate
            lastError = null
            pausedByTransientFocus = false
            status = "playing"
            seq += 1
            stateLock.notifyAll()
        }

        startService(context)
        speakCurrentLocked(tts)
        return snapshot()
    }

    fun control(
        context: Context,
        action: String,
        index: Int?,
        newRate: Double?,
        newVoiceId: String?,
    ): TtsQueueSnapshot {
        val tts = ensureEngine(context)
        when (action) {
            "pause" -> {
                synchronized(stateLock) {
                    activeUtteranceId = null
                    pausedByTransientFocus = false
                    if (status == "playing") {
                        status = "paused"
                        seq += 1
                        stateLock.notifyAll()
                    }
                }
                try { tts?.stop() } catch (_: Throwable) {}
                notifyServiceUpdate()
            }
            "resume" -> {
                if (tts == null) return snapshot()
                var shouldSpeak = false
                synchronized(stateLock) {
                    if (sentences.isNotEmpty() && currentIndex in sentences.indices) {
                        newRate?.let { rate = it.toFloat().coerceIn(0.4f, 3.0f) }
                        if (newVoiceId != null) voiceId = newVoiceId.trim().takeIf { it.isNotEmpty() }
                        pausedByTransientFocus = false
                        status = "playing"
                        lastError = null
                        seq += 1
                        stateLock.notifyAll()
                        shouldSpeak = true
                    }
                }
                if (shouldSpeak) {
                    startService(context)
                    speakCurrentLocked(tts)
                }
            }
            "prev" -> {
                if (tts == null) return snapshot()
                synchronized(stateLock) {
                    if (sentences.isEmpty()) return snapshot()
                    currentIndex = (currentIndex - 1).coerceAtLeast(0)
                    status = "playing"
                    lastError = null
                    seq += 1
                    stateLock.notifyAll()
                }
                speakCurrentLocked(tts)
            }
            "next" -> {
                if (tts == null) return snapshot()
                var reachedEnd = false
                synchronized(stateLock) {
                    if (sentences.isEmpty()) return snapshot()
                    if (currentIndex + 1 < sentences.size) {
                        currentIndex += 1
                        status = "playing"
                        lastError = null
                    } else {
                        activeUtteranceId = null
                        status = "chapter-done"
                        reachedEnd = true
                    }
                    seq += 1
                    stateLock.notifyAll()
                }
                if (reachedEnd) {
                    try { tts.stop() } catch (_: Throwable) {}
                    notifyServiceUpdate()
                } else {
                    speakCurrentLocked(tts)
                }
            }
            "seek" -> {
                if (tts == null) return snapshot()
                synchronized(stateLock) {
                    if (sentences.isEmpty()) return snapshot()
                    val target = (index ?: currentIndex).coerceIn(0, sentences.lastIndex)
                    currentIndex = target
                    newRate?.let { rate = it.toFloat().coerceIn(0.4f, 3.0f) }
                    if (newVoiceId != null) voiceId = newVoiceId.trim().takeIf { it.isNotEmpty() }
                    status = "playing"
                    lastError = null
                    seq += 1
                    stateLock.notifyAll()
                }
                speakCurrentLocked(tts)
            }
            "stop" -> stopAll(context)
        }
        return snapshot()
    }

    fun handleAudioFocusChange(focusChange: Int) {
        val ctx = appContextRef ?: return
        when (focusChange) {
            AudioManager.AUDIOFOCUS_LOSS -> control(ctx, "pause", null, null, null)
            AudioManager.AUDIOFOCUS_LOSS_TRANSIENT,
            AudioManager.AUDIOFOCUS_LOSS_TRANSIENT_CAN_DUCK -> {
                val wasPlaying = synchronized(stateLock) { status == "playing" }
                if (wasPlaying) {
                    control(ctx, "pause", null, null, null)
                    synchronized(stateLock) { pausedByTransientFocus = true }
                }
            }
            AudioManager.AUDIOFOCUS_GAIN -> {
                val shouldResume = synchronized(stateLock) {
                    val resume = pausedByTransientFocus && status == "paused"
                    pausedByTransientFocus = false
                    resume
                }
                if (shouldResume) control(ctx, "resume", null, null, null)
            }
        }
    }

    fun handleBecomingNoisy() {
        val ctx = appContextRef ?: return
        control(ctx, "pause", null, null, null)
    }

    fun stopAll(context: Context? = appContextRef) {
        synchronized(stateLock) {
            activeUtteranceId = null
            pausedByTransientFocus = false
            sentences = emptyList()
            currentIndex = 0
            status = "stopped"
            lastError = null
            serviceDesired = false
            seq += 1
            stateLock.notifyAll()
        }
        try { engine?.stop() } catch (_: Throwable) {}
        mainHandler.post {
            val desired = synchronized(stateLock) { serviceDesired }
            if (desired) return@post
            if (startRequestPending) {
                // Keep the pending startForegroundService() alive until onStartCommand()
                // calls startForeground(), which will then stopSelf(startId) safely.
                return@post
            }
            serviceRef?.stopServiceCleanly()
        }
    }

    fun shutdownEngine() {
        stopAll()
        synchronized(engineLock) {
            try { engine?.shutdown() } catch (_: Throwable) {}
            engine = null
            engineReady = false
        }
    }

    private fun startService(context: Context) {
        synchronized(stateLock) { serviceDesired = true }
        val appCtx = context.applicationContext
        mainHandler.post {
            val desired = synchronized(stateLock) { serviceDesired }
            if (!desired) return@post
            val existing = serviceRef
            if (existing != null && existing.isForegroundActive()) {
                existing.requestFocusAndSync()
                return@post
            }
            if (startRequestPending) return@post
            startRequestPending = true
            val intent = Intent(appCtx, TtsPlaybackService::class.java).setAction(TtsPlaybackService.ACTION_START)
            try {
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                    appCtx.startForegroundService(intent)
                } else {
                    appCtx.startService(intent)
                }
            } catch (_: Throwable) {
                startRequestPending = false
            }
        }
    }

    private fun speakCurrentLocked(tts: TextToSpeech) {
        val text: String
        val reqVoice: String?
        val reqRate: Float
        val uttId: String
        synchronized(stateLock) {
            if (status != "playing" || currentIndex !in sentences.indices) return
            text = sentences[currentIndex]
            reqVoice = voiceId
            reqRate = rate
            uttId = "$sessionId:$currentIndex:${System.nanoTime()}"
            activeUtteranceId = uttId
        }

        tts.setSpeechRate(reqRate)
        if (!reqVoice.isNullOrEmpty()) {
            val match = try { tts.voices?.firstOrNull { it.name == reqVoice } } catch (_: Throwable) { null }
            if (match != null) tts.voice = match
        }
        val queued = tts.speak(text, TextToSpeech.QUEUE_FLUSH, null, uttId)
        if (queued != TextToSpeech.SUCCESS) {
            publishState(sessionId, "error", currentIndex, sentences.size, "native-tts-failed")
        } else {
            notifyServiceUpdate()
        }
    }

    private fun handleUtteranceDone(utteranceId: String?) {
        val tts = engine ?: return
        var hasNext = false
        synchronized(stateLock) {
            if (status != "playing" || utteranceId == null || utteranceId != activeUtteranceId) return
            if (currentIndex + 1 < sentences.size) {
                currentIndex += 1
                hasNext = true
            } else {
                activeUtteranceId = null
                status = "chapter-done"
            }
            seq += 1
            stateLock.notifyAll()
        }
        if (hasNext) {
            speakCurrentLocked(tts)
        } else {
            notifyServiceUpdate()
        }
    }

    private fun handleUtteranceError(utteranceId: String?) {
        synchronized(stateLock) {
            if (utteranceId != null && utteranceId != activeUtteranceId) return
            activeUtteranceId = null
            status = "error"
            lastError = "native-tts-failed"
            seq += 1
            stateLock.notifyAll()
        }
        notifyServiceUpdate()
    }

    private fun publishState(
        sid: String,
        newStatus: String,
        idx: Int,
        totalCount: Int,
        err: String?,
    ): TtsQueueSnapshot {
        val snap = synchronized(stateLock) {
            sessionId = sid
            status = newStatus
            currentIndex = idx
            lastError = err
            seq += 1
            stateLock.notifyAll()
            TtsQueueSnapshot(seq, sessionId, status, currentIndex, totalCount, lastError)
        }
        notifyServiceUpdate()
        return snap
    }

    private fun notifyServiceUpdate() {
        val meta = currentMetadata()
        val snap = snapshot()
        mainHandler.post {
            serviceRef?.syncNotificationAndSession(meta, snap)
        }
    }
}

/**
 * Lightweight Android ForegroundService + MediaSession for uninterrupted
 * screen-off TTS listening and lock-screen / headset transport controls.
 */
class TtsPlaybackService : Service() {
    companion object {
        const val CHANNEL_ID = "selis_tts_playback"
        const val NOTIFICATION_ID = 4402
        const val ACTION_START = "dev.herenfor.epubreader.tts.START"
        const val ACTION_PLAY_PAUSE = "dev.herenfor.epubreader.tts.PLAY_PAUSE"
        const val ACTION_PREV = "dev.herenfor.epubreader.tts.PREV"
        const val ACTION_NEXT = "dev.herenfor.epubreader.tts.NEXT"
        const val ACTION_STOP = "dev.herenfor.epubreader.tts.STOP"
    }

    private var mediaSession: MediaSession? = null
    private var audioManager: AudioManager? = null
    private var audioFocusRequest: AudioFocusRequest? = null
    private var noisyRegistered = false
    @Volatile private var foregroundStarted = false
    private var lastStartId: Int = -1

    fun isForegroundActive(): Boolean = foregroundStarted

    private val noisyReceiver = object : BroadcastReceiver() {
        override fun onReceive(context: Context?, intent: Intent?) {
            if (intent?.action == AudioManager.ACTION_AUDIO_BECOMING_NOISY) {
                TtsPlaybackCoordinator.handleBecomingNoisy()
            }
        }
    }

    private val focusListener = AudioManager.OnAudioFocusChangeListener { change ->
        TtsPlaybackCoordinator.handleAudioFocusChange(change)
    }

    override fun onCreate() {
        super.onCreate()
        audioManager = getSystemService(Context.AUDIO_SERVICE) as? AudioManager
        ensureNotificationChannel()

        val session = MediaSession(this, "SeLisTts")
        session.setCallback(object : MediaSession.Callback() {
            override fun onPlay() {
                TtsPlaybackCoordinator.control(applicationContext, "resume", null, null, null)
            }
            override fun onPause() {
                TtsPlaybackCoordinator.control(applicationContext, "pause", null, null, null)
            }
            override fun onSkipToNext() {
                TtsPlaybackCoordinator.control(applicationContext, "next", null, null, null)
            }
            override fun onSkipToPrevious() {
                TtsPlaybackCoordinator.control(applicationContext, "prev", null, null, null)
            }
            override fun onStop() {
                TtsPlaybackCoordinator.stopAll(applicationContext)
            }
        })
        session.isActive = true
        mediaSession = session

        if (!noisyRegistered) {
            try {
                registerReceiver(noisyReceiver, IntentFilter(AudioManager.ACTION_AUDIO_BECOMING_NOISY))
                noisyRegistered = true
            } catch (_: Throwable) {}
        }

        TtsPlaybackCoordinator.attachService(this)
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        lastStartId = startId
        TtsPlaybackCoordinator.markStartDelivered()
        ensureForeground(TtsPlaybackCoordinator.currentMetadata(), TtsPlaybackCoordinator.snapshot())
        if (!TtsPlaybackCoordinator.isServiceDesired() && (intent == null || intent.action == ACTION_START)) {
            stopServiceCleanly(startId)
            return START_NOT_STICKY
        }
        when (intent?.action) {
            ACTION_PLAY_PAUSE -> {
                val st = TtsPlaybackCoordinator.snapshot().status
                val cmd = if (st == "playing") "pause" else "resume"
                TtsPlaybackCoordinator.control(applicationContext, cmd, null, null, null)
            }
            ACTION_PREV -> TtsPlaybackCoordinator.control(applicationContext, "prev", null, null, null)
            ACTION_NEXT -> TtsPlaybackCoordinator.control(applicationContext, "next", null, null, null)
            ACTION_STOP -> TtsPlaybackCoordinator.stopAll(applicationContext)
            else -> requestFocusAndSync()
        }
        return START_NOT_STICKY
    }

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onDestroy() {
        TtsPlaybackCoordinator.detachService(this)
        abandonFocus()
        if (noisyRegistered) {
            try { unregisterReceiver(noisyReceiver) } catch (_: Throwable) {}
            noisyRegistered = false
        }
        try {
            mediaSession?.isActive = false
            mediaSession?.release()
        } catch (_: Throwable) {}
        mediaSession = null
        super.onDestroy()
    }

    fun requestFocusAndSync() {
        val am = audioManager ?: return
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            val req = audioFocusRequest ?: AudioFocusRequest.Builder(AudioManager.AUDIOFOCUS_GAIN)
                .setAudioAttributes(
                    AudioAttributes.Builder()
                        .setUsage(AudioAttributes.USAGE_MEDIA)
                        .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH)
                        .build()
                )
                .setOnAudioFocusChangeListener(focusListener)
                .build()
                .also { audioFocusRequest = it }
            am.requestAudioFocus(req)
        } else {
            @Suppress("DEPRECATION")
            am.requestAudioFocus(focusListener, AudioManager.STREAM_MUSIC, AudioManager.AUDIOFOCUS_GAIN)
        }
        syncNotificationAndSession(TtsPlaybackCoordinator.currentMetadata(), TtsPlaybackCoordinator.snapshot())
    }

    fun stopServiceCleanly(targetStartId: Int = lastStartId) {
        abandonFocus()
        if (foregroundStarted) {
            try {
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.N) {
                    stopForeground(STOP_FOREGROUND_REMOVE)
                } else {
                    @Suppress("DEPRECATION")
                    stopForeground(true)
                }
            } catch (_: Throwable) {}
            foregroundStarted = false
        }
        if (targetStartId > 0) {
            stopSelf(targetStartId)
        } else {
            stopSelf()
        }
    }

    fun syncNotificationAndSession(meta: Pair<String, String>, snap: TtsQueueSnapshot) {
        val session = mediaSession
        if (session != null) {
            val isPlaying = snap.status == "playing"
            val pbState = PlaybackState.Builder()
                .setActions(
                    PlaybackState.ACTION_PLAY or
                        PlaybackState.ACTION_PAUSE or
                        PlaybackState.ACTION_PLAY_PAUSE or
                        PlaybackState.ACTION_SKIP_TO_NEXT or
                        PlaybackState.ACTION_SKIP_TO_PREVIOUS or
                        PlaybackState.ACTION_STOP
                )
                .setState(
                    if (isPlaying) PlaybackState.STATE_PLAYING else PlaybackState.STATE_PAUSED,
                    snap.index.toLong(),
                    if (isPlaying) 1f else 0f
                )
                .build()
            session.setPlaybackState(pbState)
            session.setMetadata(
                MediaMetadata.Builder()
                    .putString(MediaMetadata.METADATA_KEY_TITLE, meta.first)
                    .putString(MediaMetadata.METADATA_KEY_ARTIST, meta.second.ifBlank { "SeLis" })
                    .build()
            )
        }

        if (snap.status == "stopped" || snap.status == "idle") return
        val notification = buildNotification(meta, snap)
        if (!foregroundStarted) {
            ensureForeground(meta, snap)
        } else {
            val nm = getSystemService(Context.NOTIFICATION_SERVICE) as? NotificationManager
            try { nm?.notify(NOTIFICATION_ID, notification) } catch (_: Throwable) {}
        }
    }

    private fun ensureForeground(meta: Pair<String, String>, snap: TtsQueueSnapshot) {
        val notification = buildNotification(meta, snap)
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                startForeground(NOTIFICATION_ID, notification, ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PLAYBACK)
            } else {
                startForeground(NOTIFICATION_ID, notification)
            }
            foregroundStarted = true
        } catch (_: Throwable) {}
    }

    private fun buildNotification(meta: Pair<String, String>, snap: TtsQueueSnapshot): Notification {
        val isPlaying = snap.status == "playing"
        val launchIntent = Intent(this, MainActivity::class.java).apply {
            flags = Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP
        }
        val contentPi = PendingIntent.getActivity(
            this, 0, launchIntent, PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        )

        val prevPi = serviceActionIntent(1, ACTION_PREV)
        val playPausePi = serviceActionIntent(2, ACTION_PLAY_PAUSE)
        val nextPi = serviceActionIntent(3, ACTION_NEXT)
        val stopPi = serviceActionIntent(4, ACTION_STOP)

        val subtitle = buildString {
            if (meta.second.isNotBlank()) append(meta.second)
            if (snap.total > 0) {
                if (isNotEmpty()) append(" · ")
                append("${(snap.index + 1).coerceAtMost(snap.total)}/${snap.total}")
            }
        }

        val builder = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            Notification.Builder(this, CHANNEL_ID)
        } else {
            @Suppress("DEPRECATION")
            Notification.Builder(this)
        }

        builder
            .setSmallIcon(android.R.drawable.ic_lock_silent_mode_off)
            .setContentTitle(meta.first.ifBlank { "SeLis" })
            .setContentText(subtitle.ifBlank { "Read Aloud" })
            .setContentIntent(contentPi)
            .setOngoing(isPlaying)
            .setVisibility(Notification.VISIBILITY_PUBLIC)
            .addAction(Notification.Action.Builder(android.R.drawable.ic_media_previous, "Prev", prevPi).build())
            .addAction(
                Notification.Action.Builder(
                    if (isPlaying) android.R.drawable.ic_media_pause else android.R.drawable.ic_media_play,
                    if (isPlaying) "Pause" else "Play",
                    playPausePi
                ).build()
            )
            .addAction(Notification.Action.Builder(android.R.drawable.ic_media_next, "Next", nextPi).build())
            .addAction(Notification.Action.Builder(android.R.drawable.ic_menu_close_clear_cancel, "Stop", stopPi).build())

        mediaSession?.let { session ->
            builder.setStyle(
                Notification.MediaStyle()
                    .setMediaSession(session.sessionToken)
                    .setShowActionsInCompactView(0, 1, 2)
            )
        }
        return builder.build()
    }

    private fun serviceActionIntent(requestCode: Int, action: String): PendingIntent {
        val intent = Intent(this, TtsPlaybackService::class.java).setAction(action)
        return PendingIntent.getService(
            this, requestCode, intent, PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        )
    }

    private fun ensureNotificationChannel() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return
        val nm = getSystemService(Context.NOTIFICATION_SERVICE) as? NotificationManager ?: return
        if (nm.getNotificationChannel(CHANNEL_ID) != null) return
        val channel = NotificationChannel(
            CHANNEL_ID,
            "Read Aloud",
            NotificationManager.IMPORTANCE_LOW
        ).apply {
            setShowBadge(false)
            lockscreenVisibility = Notification.VISIBILITY_PUBLIC
        }
        nm.createNotificationChannel(channel)
    }

    private fun abandonFocus() {
        val am = audioManager ?: return
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            audioFocusRequest?.let { am.abandonAudioFocusRequest(it) }
        } else {
            @Suppress("DEPRECATION")
            am.abandonAudioFocus(focusListener)
        }
    }
}
