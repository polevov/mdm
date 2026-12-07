package com.openmdm.launcher

import android.content.Context
import android.os.Handler
import android.os.Looper
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.Response
import okhttp3.WebSocket
import okhttp3.WebSocketListener
import org.json.JSONObject
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean

/**
 * Always-on lightweight WebSocket control channel to /ws/agent/control.
 * Allows OpenMDM server to push profile updates, remote commands, and
 * remote screen sessions to the terminal in <1 second without manual refresh.
 */
object ControlSocketManager {

    private val wsClient = OkHttpClient.Builder()
        .connectTimeout(15, TimeUnit.SECONDS)
        .readTimeout(0, TimeUnit.MILLISECONDS)
        .pingInterval(20, TimeUnit.SECONDS)
        .build()

    private val handler = Handler(Looper.getMainLooper())
    private val connectingOrOpen = AtomicBoolean(false)

    @Volatile
    private var socket: WebSocket? = null

    @Volatile
    private var connectedKey: String? = null

    @Volatile
    private var reconnectDelayMs = 3000L

    private var appContext: Context? = null

    private val reconnectRunnable = Runnable {
        appContext?.let { ensureConnected(it) }
    }

    fun ensureConnected(context: Context) {
        val ctx = context.applicationContext
        appContext = ctx
        val store = ConfigStore(ctx)
        if (!store.isConfigured()) return

        val key = "${store.serverUrl}|${store.enrollmentToken}|${store.deviceId}"
        if (connectedKey != null && connectedKey != key) {
            reconnect(ctx)
            return
        }

        if (!connectingOrOpen.compareAndSet(false, true)) {
            return
        }

        handler.removeCallbacks(reconnectRunnable)
        connectedKey = key

        val wsBase = store.serverUrl
            .trimEnd('/')
            .replaceFirst(Regex("^https://", RegexOption.IGNORE_CASE), "wss://")
            .replaceFirst(Regex("^http://", RegexOption.IGNORE_CASE), "ws://")

        val req = Request.Builder()
            .url("$wsBase/ws/agent/control")
            .header("X-Enrollment-Token", store.enrollmentToken)
            .header("X-Device-Id", store.deviceId)
            .build()

        socket = wsClient.newWebSocket(req, object : WebSocketListener() {
            override fun onOpen(webSocket: WebSocket, response: Response) {
                reconnectDelayMs = 3000L
            }

            override fun onMessage(webSocket: WebSocket, text: String) {
                handlePush(ctx, text)
            }

            override fun onClosing(webSocket: WebSocket, code: Int, reason: String) {
                webSocket.close(1000, null)
                scheduleReconnect(webSocket)
            }

            override fun onClosed(webSocket: WebSocket, code: Int, reason: String) {
                scheduleReconnect(webSocket)
            }

            override fun onFailure(webSocket: WebSocket, t: Throwable, response: Response?) {
                scheduleReconnect(webSocket)
            }
        })
    }

    fun reconnect(context: Context) {
        val ctx = context.applicationContext
        appContext = ctx
        handler.removeCallbacks(reconnectRunnable)
        val prev = socket
        socket = null
        connectedKey = null
        connectingOrOpen.set(false)
        try {
            prev?.close(1000, "Reconnecting")
        } catch (_: Exception) {
        }
        reconnectDelayMs = 3000L
        ensureConnected(ctx)
    }

    private fun scheduleReconnect(closedSocket: WebSocket) {
        if (socket !== closedSocket && socket != null) return
        socket = null
        connectingOrOpen.set(false)
        val delay = reconnectDelayMs
        reconnectDelayMs = (reconnectDelayMs * 2).coerceAtMost(15000L)
        handler.removeCallbacks(reconnectRunnable)
        handler.postDelayed(reconnectRunnable, delay)
    }

    private fun handlePush(ctx: Context, raw: String) {
        try {
            val obj = JSONObject(raw)
            when (obj.optString("type")) {
                "sync", "command" -> {
                    SyncManager.syncAsync(ctx)
                }
                "start_remote" -> {
                    if (ScreenCaptureService.isReady()) {
                        RemoteControlSession.start(ctx)
                    } else {
                        RemoteControlSession.start(ctx)
                        try {
                            ScreenCaptureActivity.requestPermission(
                                ctx,
                                captureImmediately = false,
                                startRemoteControl = true
                            )
                        } catch (_: Exception) {
                        }
                    }
                }
                "stop_remote" -> {
                    RemoteControlSession.stop()
                }
                "openAccessibility" -> {
                    PolicyEngine.openAccessibilitySettings(ctx)
                }
            }
        } catch (_: Exception) {
        }
    }
}
