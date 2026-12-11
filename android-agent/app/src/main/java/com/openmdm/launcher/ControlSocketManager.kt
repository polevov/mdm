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
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean

/**
 * Always-on lightweight WebSocket control channel to /ws/agent/control.
 * Allows OpenMDM server to push profile updates, remote commands, instant file
 * operations (fs_rpc), time sync, and remote screen sessions in <1 second.
 */
object ControlSocketManager {

    private val wsClient = OkHttpClient.Builder()
        .connectTimeout(15, TimeUnit.SECONDS)
        .readTimeout(0, TimeUnit.MILLISECONDS)
        .pingInterval(20, TimeUnit.SECONDS)
        .build()

    private val handler = Handler(Looper.getMainLooper())
    private val fsExecutor = Executors.newSingleThreadExecutor()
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
                handlePush(ctx, webSocket, text)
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

    private fun handlePush(ctx: Context, ws: WebSocket, raw: String) {
        try {
            val obj = JSONObject(raw)
            when (obj.optString("type")) {
                "sync", "command" -> {
                    SyncManager.syncAsync(ctx)
                }
                "sync_time" -> {
                    val srvMs = obj.optLong("serverTimeMs", 0L)
                    val srvTz = obj.optString("serverTimeZone", "UTC")
                    val force = obj.optBoolean("force", true)
                    fsExecutor.execute {
                        SyncManager.syncTimeFromServer(ctx, srvMs, srvTz, force)
                        SyncManager.syncAsync(ctx)
                    }
                }
                "fs_rpc" -> {
                    val requestId = obj.optString("requestId", "")
                    val op = obj.optString("op", "")
                    val targetPath = obj.optString("path", "/")
                    if (requestId.isNotBlank()) {
                        fsExecutor.execute {
                            handleFsRpc(ctx, ws, requestId, op, targetPath)
                        }
                    }
                }
                "openStorageSettings" -> {
                    PolicyEngine.openAllFilesAccessSettings(ctx)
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
                    RemoteControlSession.stop(ctx)
                }
                "openAccessibility" -> {
                    PolicyEngine.openAccessibilitySettings(ctx)
                }
            }
        } catch (_: Exception) {
        }
    }

    private fun handleFsRpc(
        ctx: Context,
        ws: WebSocket,
        requestId: String,
        op: String,
        targetPath: String
    ) {
        val reply = JSONObject().apply {
            put("type", "fs_rpc_res")
            put("requestId", requestId)
            put("storageGranted", PolicyEngine.hasAllFilesAccess())
        }
        try {
            when (op) {
                "LIST_DIR" -> {
                    val listing = PolicyEngine.listDeviceDirectory(targetPath)
                    if (listing != null) {
                        reply.put("ok", true)
                        reply.put("path", listing.first)
                        reply.put("entries", listing.second)
                    } else {
                        reply.put("ok", false)
                        reply.put(
                            "error",
                            if (!PolicyEngine.hasAllFilesAccess()) {
                                "Нет разрешения «Доступ ко всем файлам» (Android 11+)"
                            } else {
                                "Папка не найдена или нет доступа: $targetPath"
                            }
                        )
                    }
                }
                "PULL_FILE" -> {
                    val file = PolicyEngine.resolveConfinedSdFile(targetPath, false)
                    if (file == null || !file.exists() || !file.isFile) {
                        reply.put("ok", false)
                        reply.put("error", "Файл не найден: $targetPath")
                    } else if (file.length() > 150L * 1024L * 1024L) {
                        reply.put("ok", false)
                        reply.put("error", "Файл слишком большой (>150 МБ): $targetPath")
                    } else {
                        val uploaded = SyncManager.uploadDeviceFileNow(ctx, targetPath, file)
                        reply.put("ok", uploaded)
                        reply.put(
                            "message",
                            if (uploaded) {
                                "Файл загружен на сервер: $targetPath"
                            } else {
                                "Ошибка передачи файла на сервер: $targetPath"
                            }
                        )
                    }
                }
                "DELETE_FILE" -> {
                    val res = PolicyEngine.deleteDevicePath(targetPath)
                    reply.put("ok", res.first)
                    reply.put("message", res.second)
                    if (res.first) {
                        val clean = targetPath.trimEnd('/')
                        val idx = clean.lastIndexOf('/')
                        val parent = if (idx <= 0) "/" else clean.substring(0, idx)
                        val refreshed = PolicyEngine.listDeviceDirectory(parent)
                        if (refreshed != null) {
                            reply.put("parentPath", refreshed.first)
                            reply.put("parentEntries", refreshed.second)
                        }
                    }
                }
                else -> {
                    reply.put("ok", false)
                    reply.put("error", "Неизвестная операция: $op")
                }
            }
        } catch (e: Exception) {
            reply.put("ok", false)
            reply.put("error", e.message ?: "Ошибка файловой операции")
        }
        try {
            ws.send(reply.toString())
        } catch (_: Exception) {
        }
    }
}
