package com.openmdm.launcher

import android.content.Context
import android.os.Handler
import android.os.Looper
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.Response
import okhttp3.WebSocket
import okhttp3.WebSocketListener
import okio.ByteString
import org.json.JSONObject
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean

object RemoteControlSession {

    private val wsClient = OkHttpClient.Builder()
        .connectTimeout(15, TimeUnit.SECONDS)
        .readTimeout(0, TimeUnit.MILLISECONDS)
        .pingInterval(20, TimeUnit.SECONDS)
        .build()

    private val handler = Handler(Looper.getMainLooper())

    @Volatile
    private var activeSocket: WebSocket? = null

    @Volatile
    private var activeContext: Context? = null

    private val running = AtomicBoolean(false)

    @Volatile
    private var targetFps = 4

    @Volatile
    private var targetJpegQuality = 65

    @Volatile
    private var targetMaxWidth = 720

    private val statusHeartbeat = object : Runnable {
        override fun run() {
            val ctx = activeContext
            val ws = activeSocket
            if (running.get() && ctx != null && ws != null) {
                sendStatus(ctx, ws)
                handler.postDelayed(this, 4000L)
            }
        }
    }

    fun isActive(): Boolean = running.get()

    fun notifyStatusChanged(context: Context) {
        val ws = activeSocket ?: return
        if (running.get()) {
            sendStatus(context.applicationContext, ws)
        }
    }

    fun onMediaProjectionReady(context: Context) {
        val appCtx = context.applicationContext
        val ws = activeSocket
        if (running.get() && ws != null) {
            startFramePump(appCtx, ws)
            sendStatus(appCtx, ws)
        } else {
            start(appCtx)
        }
    }

    fun start(context: Context) {
        val appCtx = context.applicationContext
        val store = ConfigStore(appCtx)
        if (!store.isConfigured()) return

        stop(releaseProjection = false)
        running.set(true)
        activeContext = appCtx

        val wsBase = store.serverUrl
            .trimEnd('/')
            .replaceFirst(Regex("^https://", RegexOption.IGNORE_CASE), "wss://")
            .replaceFirst(Regex("^http://", RegexOption.IGNORE_CASE), "ws://")

        val req = Request.Builder()
            .url("$wsBase/ws/remote/agent")
            .header("X-Enrollment-Token", store.enrollmentToken)
            .header("X-Device-Id", store.deviceId)
            .build()

        activeSocket = wsClient.newWebSocket(req, object : WebSocketListener() {
            override fun onOpen(webSocket: WebSocket, response: Response) {
                SyncManager.sendLogAsync(appCtx, "INFO", "Сеанс удалённого управления подключён")
                sendStatus(appCtx, webSocket)
                handler.removeCallbacks(statusHeartbeat)
                handler.postDelayed(statusHeartbeat, 4000L)
                startFramePump(appCtx, webSocket)
            }

            override fun onMessage(webSocket: WebSocket, text: String) {
                handleControlMessage(appCtx, webSocket, text)
            }

            override fun onClosing(webSocket: WebSocket, code: Int, reason: String) {
                webSocket.close(1000, null)
                cleanup(appCtx, webSocket)
            }

            override fun onClosed(webSocket: WebSocket, code: Int, reason: String) {
                cleanup(appCtx, webSocket)
            }

            override fun onFailure(webSocket: WebSocket, t: Throwable, response: Response?) {
                SyncManager.sendLogAsync(appCtx, "WARN", "Удалённое управление отключено: ${t.message}")
                cleanup(appCtx, webSocket)
            }
        })
    }

    fun stop(context: Context? = null, releaseProjection: Boolean = true) {
        running.set(false)
        handler.removeCallbacks(statusHeartbeat)
        val ctx = context?.applicationContext ?: activeContext
        if (releaseProjection) {
            ScreenCaptureService.stopProjectionAndService(ctx)
        } else {
            ScreenCaptureService.stopLiveStream()
        }
        val ws = activeSocket
        activeSocket = null
        try {
            ws?.close(1000, "Stopped")
        } catch (_: Exception) {
        }
    }

    private fun cleanup(context: Context, socket: WebSocket) {
        if (activeSocket === socket) {
            running.set(false)
            handler.removeCallbacks(statusHeartbeat)
            activeSocket = null
            ScreenCaptureService.stopProjectionAndService(context)
            SyncManager.sendLogAsync(context, "INFO", "Сеанс удалённого управления завершён")
        }
    }

    private fun sendStatus(context: Context, webSocket: WebSocket) {
        val (w, h) = ScreenCaptureService.getDisplayDimensions(context)
        val status = JSONObject().apply {
            put("type", "status")
            put("accessibilityEnabled", RemoteControlAccessibilityService.isAvailable())
            put("mediaProjectionReady", ScreenCaptureService.isReady())
            put("width", w)
            put("height", h)
            put("streaming", running.get())
        }
        webSocket.send(status.toString())
    }

    private fun startFramePump(context: Context, webSocket: WebSocket) {
        ScreenCaptureService.startLiveStream(
            context = context,
            maxWidth = targetMaxWidth,
            jpegQuality = targetJpegQuality,
            fps = targetFps,
            onFrame = { jpegBytes ->
                if (!running.get() || activeSocket !== webSocket) return@startLiveStream
                if (webSocket.queueSize() < 512 * 1024) {
                    webSocket.send(ByteString.of(*jpegBytes))
                }
            }
        )
    }

    private fun handleControlMessage(context: Context, webSocket: WebSocket, raw: String) {
        try {
            val obj = JSONObject(raw)
            when (obj.optString("type")) {
                "tap" -> {
                    val x = obj.optDouble("x", -1.0)
                    val y = obj.optDouble("y", -1.0)
                    if (x in 0.0..1.0 && y in 0.0..1.0) {
                        RemoteControlAccessibilityService.instance?.performTap(x, y)
                    }
                }
                "longPress" -> {
                    val x = obj.optDouble("x", -1.0)
                    val y = obj.optDouble("y", -1.0)
                    val dur = obj.optLong("durationMs", 650L)
                    if (x in 0.0..1.0 && y in 0.0..1.0) {
                        RemoteControlAccessibilityService.instance?.performLongPress(x, y, dur)
                    }
                }
                "swipe" -> {
                    val x1 = obj.optDouble("x1", -1.0)
                    val y1 = obj.optDouble("y1", -1.0)
                    val x2 = obj.optDouble("x2", -1.0)
                    val y2 = obj.optDouble("y2", -1.0)
                    val dur = obj.optLong("durationMs", 280L)
                    if (x1 in 0.0..1.0 && y1 in 0.0..1.0 && x2 in 0.0..1.0 && y2 in 0.0..1.0) {
                        RemoteControlAccessibilityService.instance?.performSwipe(x1, y1, x2, y2, dur)
                    }
                }
                "key" -> {
                    val action = obj.optString("action", "")
                    if (action.isNotBlank()) {
                        RemoteControlAccessibilityService.instance?.performNavAction(action)
                    }
                }
                "text" -> {
                    val text = obj.optString("text", "")
                    if (text.isNotEmpty()) {
                        RemoteControlAccessibilityService.instance?.inputText(text)
                    }
                }
                "quality" -> {
                    targetFps = obj.optInt("fps", 4).coerceIn(1, 10)
                    targetJpegQuality = obj.optInt("jpegQuality", 65).coerceIn(25, 90)
                    targetMaxWidth = obj.optInt("maxWidth", 720).coerceIn(320, 1080)
                    startFramePump(context, webSocket)
                    sendStatus(context, webSocket)
                }
                "openAccessibility" -> {
                    PolicyEngine.openAccessibilitySettings(context)
                }
                "stop" -> {
                    stop(context, releaseProjection = true)
                }
            }
        } catch (_: Exception) {
        }
    }
}
