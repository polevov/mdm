package com.openmdm.launcher

import android.app.ActivityManager
import android.content.Context
import android.content.Intent
import android.net.wifi.WifiManager
import android.os.BatteryManager
import android.os.Build
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.MultipartBody
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.asRequestBody
import okhttp3.RequestBody.Companion.toRequestBody
import org.json.JSONObject
import java.io.File
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit

object SyncManager {
    const val ACTION_STATE_UPDATED = "com.openmdm.launcher.ACTION_STATE_UPDATED"

    private val JSON_MEDIA = "application/json; charset=utf-8".toMediaType()
    private val OCTET_MEDIA = "application/octet-stream".toMediaType()
    private val JPEG_MEDIA = "image/jpeg".toMediaType()
    private val executor = Executors.newSingleThreadExecutor()
    private val client = OkHttpClient.Builder()
        .connectTimeout(15, TimeUnit.SECONDS)
        .readTimeout(60, TimeUnit.SECONDS)
        .writeTimeout(120, TimeUnit.SECONDS)
        .build()

    fun syncAsync(context: Context, onDone: ((Boolean, String?) -> Unit)? = null) {
        val appCtx = context.applicationContext
        executor.execute {
            val result = syncBlocking(appCtx)
            onDone?.invoke(result.first, result.second)
        }
    }

    fun captureAndUploadScreenshotAsync(context: Context, onDone: (() -> Unit)? = null) {
        val appCtx = context.applicationContext
        executor.execute {
            try {
                val store = ConfigStore(appCtx)
                if (!store.isConfigured()) return@execute
                val jpeg = ScreenCaptureService.captureScreenJpeg(appCtx)
                    ?: RemoteControlAccessibilityService.captureScreenshotJpeg(1080, 82)
                    ?: ScreenCaptureService.captureFallbackViewJpeg()
                if (jpeg != null) {
                    uploadScreenshot(store, jpeg)
                }
            } finally {
                onDone?.invoke()
            }
        }
    }

    fun syncBlocking(context: Context): Pair<Boolean, String?> {
        val store = ConfigStore(context)
        if (!store.isConfigured()) {
            return Pair(false, "Сервер не настроен")
        }

        val payload = JSONObject().apply {
            put("deviceId", store.deviceId)
            put("model", Build.MODEL ?: "")
            put("manufacturer", Build.MANUFACTURER ?: "")
            put("androidVersion", Build.VERSION.RELEASE ?: "")
            put("agentVersion", getSelfVersion(context))
            put("batteryLevel", getBatteryLevel(context))
            put("wifiSsid", getWifiSsid(context))
            put("serialNumber", Build.HARDWARE ?: "")
            put("isDeviceOwner", PolicyEngine.isDeviceOwner(context))
            put("lockTaskActive", isLockTaskActive(context))
            put("statusBarDisabled", (store.getRemoteConfig()?.disableStatusBar == true) && !store.adminExitActive)
            put("installedApps", collectInstalledApps(context))
        }

        val req = Request.Builder()
            .url("${store.serverUrl}/api/agent/sync")
            .header("X-Enrollment-Token", store.enrollmentToken)
            .post(payload.toString().toRequestBody(JSON_MEDIA))
            .build()

        val reqStart = System.currentTimeMillis()
        return try {
            client.newCall(req).execute().use { res ->
                val reqEnd = System.currentTimeMillis()
                val bodyStr = res.body?.string() ?: ""
                if (!res.isSuccessful) {
                    val err = "HTTP ${res.code}"
                    store.lastSyncError = err
                    return Pair(false, err)
                }

                val json = JSONObject(bodyStr)
                val serverTimeMs = json.optLong("serverTimeMs", 0L)
                val serverTimeZone = json.optString("serverTimeZone", "UTC")
                val rttHalf = ((reqEnd - reqStart).coerceIn(0L, 10_000L)) / 2L

                val cfgObj = json.optJSONObject("configuration")
                var remoteConfig: RemoteConfig? = null
                if (cfgObj != null) {
                    store.saveRemoteConfigJson(cfgObj.toString())
                    val parsedCfg = RemoteConfig.fromJson(cfgObj)
                    remoteConfig = parsedCfg
                    PolicyEngine.applyConfiguration(context, parsedCfg, store)
                    if (parsedCfg.syncTimeWithServer && serverTimeMs > 0L) {
                        val timeRes = PolicyEngine.syncTimeWithServer(
                            context,
                            serverTimeMs + rttHalf,
                            parsedCfg.timeZone,
                            serverTimeZone,
                            force = false
                        )
                        if (timeRes.first && timeRes.second.contains("сдвиг")) {
                            sendLogAsync(context, "INFO", timeRes.second)
                        }
                    }
                }

                val commandsArr = json.optJSONArray("commands")
                if (commandsArr != null) {
                    for (i in 0 until commandsArr.length()) {
                        val cObj = commandsArr.optJSONObject(i) ?: continue
                        val cmd = PendingCommand(
                            id = cObj.optInt("id"),
                            command = cObj.optString("command"),
                            payload = cObj.optJSONObject("payload") ?: JSONObject()
                        )
                        executeCommand(context, store, cmd, remoteConfig)
                    }
                }

                store.lastSyncAt = System.currentTimeMillis()
                store.lastSyncError = null
                ControlSocketManager.ensureConnected(context.applicationContext)
                context.sendBroadcast(Intent(ACTION_STATE_UPDATED).setPackage(context.packageName))
                Pair(true, null)
            }
        } catch (e: Exception) {
            val err = e.message ?: "Ошибка сети"
            store.lastSyncError = err
            Pair(false, err)
        }
    }

    fun syncTimeFromServer(
        context: Context,
        fallbackServerTimeMs: Long = 0L,
        fallbackServerTimeZone: String = "UTC",
        force: Boolean = true
    ): Pair<Boolean, String> {
        val store = ConfigStore(context.applicationContext)
        val cfg = store.getRemoteConfig()
        val configuredTz = cfg?.timeZone ?: ""

        var targetMs = fallbackServerTimeMs
        var targetServerTz = fallbackServerTimeZone

        if (store.isConfigured()) {
            try {
                val req = Request.Builder()
                    .url("${store.serverUrl}/api/agent/time")
                    .header("X-Enrollment-Token", store.enrollmentToken)
                    .get()
                    .build()
                val t0 = System.currentTimeMillis()
                client.newCall(req).execute().use { res ->
                    val t1 = System.currentTimeMillis()
                    if (res.isSuccessful) {
                        val obj = JSONObject(res.body?.string() ?: "{}")
                        val srvMs = obj.optLong("serverTimeMs", 0L)
                        if (srvMs > 0L) {
                            val halfRtt = ((t1 - t0).coerceIn(0L, 10_000L)) / 2L
                            targetMs = srvMs + halfRtt
                        }
                        val srvTz = obj.optString("serverTimeZone", "")
                        if (srvTz.isNotBlank()) targetServerTz = srvTz
                    }
                }
            } catch (_: Exception) {
            }
        }

        val result = PolicyEngine.syncTimeWithServer(
            context.applicationContext,
            targetMs,
            configuredTz,
            targetServerTz,
            force = force
        )
        sendLogAsync(context, if (result.first) "INFO" else "WARN", result.second)
        return result
    }

    fun uploadDeviceFileNow(context: Context, remotePath: String, file: File): Boolean {
        val store = ConfigStore(context.applicationContext)
        if (!store.isConfigured()) return false
        return uploadDeviceFile(store, remotePath, file)
    }

    private fun executeCommand(
        context: Context,
        store: ConfigStore,
        cmd: PendingCommand,
        remoteConfig: RemoteConfig? = null
    ) {
        var ok = true
        var resultMessage = ""

        when (cmd.command) {
            "EXIT_KIOSK" -> {
                store.adminExitActive = true
                PolicyEngine.temporarilyUnlockForAdmin(context)
                resultMessage = "Киоск приостановлен, Настройки и все приложения открыты"
                sendLogAsync(context, "INFO", resultMessage)
            }
            "ENTER_KIOSK" -> {
                store.adminExitActive = false
                (remoteConfig ?: store.getRemoteConfig())?.let { PolicyEngine.applyConfiguration(context, it, store) }
                resultMessage = "Киоск-режим включён"
                sendLogAsync(context, "INFO", resultMessage)
            }
            "REBOOT" -> {
                ackCommand(store, cmd.id, true, "Перезагрузка запущена")
                ok = PolicyEngine.rebootDevice(context)
                if (!ok) ackCommand(store, cmd.id, false, "Нет прав Device Owner для перезагрузки")
                return
            }
            "SYNC" -> {
                resultMessage = "Синхронизация выполнена"
                sendLogAsync(context, "INFO", resultMessage)
            }
            "SYNC_TIME" -> {
                val res = syncTimeFromServer(context, force = true)
                ok = res.first
                resultMessage = res.second
            }
            "LIST_DIR" -> {
                val targetPath = cmd.payload.optString("path", "/")
                val listing = PolicyEngine.listDeviceDirectory(targetPath)
                if (listing != null) {
                    val uploaded = uploadDirListing(store, listing.first, listing.second)
                    ok = uploaded
                    resultMessage = if (uploaded) {
                        "Прочитано ${listing.second.length()} элем. в ${listing.first}"
                    } else {
                        "Ошибка отправки списка файлов на сервер"
                    }
                } else {
                    ok = false
                    resultMessage = "Папка не найдена или нет доступа: $targetPath"
                }
                sendLogAsync(context, if (ok) "INFO" else "WARN", resultMessage)
            }
            "PULL_FILE" -> {
                val targetPath = cmd.payload.optString("path", "")
                val file = PolicyEngine.resolveConfinedSdFile(targetPath, false)
                if (file == null || !file.exists() || !file.isFile) {
                    ok = false
                    resultMessage = "Файл не найден: $targetPath"
                } else if (file.length() > 150L * 1024L * 1024L) {
                    ok = false
                    resultMessage = "Файл слишком большой (>150 МБ): $targetPath"
                } else {
                    ok = uploadDeviceFile(store, targetPath, file)
                    resultMessage = if (ok) {
                        "Файл загружен на сервер: $targetPath (${file.length()} Б)"
                    } else {
                        "Ошибка передачи файла: $targetPath"
                    }
                }
                sendLogAsync(context, if (ok) "INFO" else "ERROR", resultMessage)
            }
            "DELETE_FILE" -> {
                val targetPath = cmd.payload.optString("path", "")
                val res = PolicyEngine.deleteDevicePath(targetPath)
                ok = res.first
                resultMessage = res.second
                sendLogAsync(context, if (ok) "INFO" else "ERROR", resultMessage)
            }
            "SCREENSHOT" -> {
                val captured: ByteArray? = when {
                    ScreenCaptureService.isReady() -> ScreenCaptureService.captureScreenJpeg(context)
                    Build.VERSION.SDK_INT >= Build.VERSION_CODES.R && RemoteControlAccessibilityService.isAvailable() ->
                        RemoteControlAccessibilityService.captureScreenshotJpeg(1080, 82)
                    else -> null
                }

                if (captured != null) {
                    ok = uploadScreenshot(store, captured)
                    resultMessage = if (ok) "Скриншот экрана отправлен" else "Ошибка отправки скриншота"
                } else {
                    try {
                        ScreenCaptureActivity.requestPermission(context, captureImmediately = true)
                        ok = true
                        resultMessage = "Запущен захват скриншота экрана"
                    } catch (_: Exception) {
                        val fallback = ScreenCaptureService.captureFallbackViewJpeg()
                        if (fallback != null) {
                            ok = uploadScreenshot(store, fallback)
                            resultMessage = if (ok) {
                                "Снят экран OpenMDM (включите Accessibility или MediaProjection для съёмки поверх других приложений)"
                            } else {
                                "Ошибка отправки скриншота"
                            }
                        } else {
                            ok = false
                            resultMessage = "Требуется разрешение на скриншоты на ТСД"
                        }
                    }
                }
                sendLogAsync(context, if (ok) "INFO" else "WARN", resultMessage)
            }
            "START_REMOTE_CONTROL" -> {
                if (ScreenCaptureService.isReady()) {
                    RemoteControlSession.start(context)
                    resultMessage = "Сеанс удалённого управления запущен"
                } else {
                    // Connect immediately (fallback view + control) and request MediaProjection if needed
                    RemoteControlSession.start(context)
                    try {
                        ScreenCaptureActivity.requestPermission(
                            context,
                            captureImmediately = false,
                            startRemoteControl = true
                        )
                        resultMessage = "Удалённое управление запущено (запрошено разрешение MediaProjection)"
                    } catch (_: Exception) {
                        resultMessage = "Удалённое управление запущено (требуется разрешение MediaProjection)"
                    }
                }
                sendLogAsync(context, "INFO", resultMessage)
            }
            "STOP_REMOTE_CONTROL" -> {
                RemoteControlSession.stop(context)
                resultMessage = "Удалённое управление остановлено"
                sendLogAsync(context, "INFO", resultMessage)
            }
            "CLEAR_DEVICE_OWNER" -> {
                val res = PolicyEngine.clearDeviceOwner(context)
                ok = res.first
                resultMessage = res.second
                sendLogAsync(context, if (ok) "WARN" else "ERROR", resultMessage)
            }
        }
        ackCommand(store, cmd.id, ok, resultMessage)
    }

    private fun uploadDirListing(store: ConfigStore, path: String, entries: org.json.JSONArray): Boolean {
        return try {
            val body = JSONObject().apply {
                put("deviceId", store.deviceId)
                put("path", path)
                put("entries", entries)
            }
            val req = Request.Builder()
                .url("${store.serverUrl}/api/agent/dir-listing")
                .header("X-Enrollment-Token", store.enrollmentToken)
                .post(body.toString().toRequestBody(JSON_MEDIA))
                .build()
            client.newCall(req).execute().use { it.isSuccessful }
        } catch (_: Exception) {
            false
        }
    }

    private fun uploadDeviceFile(store: ConfigStore, remotePath: String, file: File): Boolean {
        return try {
            val multipart = MultipartBody.Builder()
                .setType(MultipartBody.FORM)
                .addFormDataPart("deviceId", store.deviceId)
                .addFormDataPart("remotePath", remotePath)
                .addFormDataPart("file", file.name, file.asRequestBody(OCTET_MEDIA))
                .build()
            val req = Request.Builder()
                .url("${store.serverUrl}/api/agent/file-upload")
                .header("X-Enrollment-Token", store.enrollmentToken)
                .post(multipart)
                .build()
            client.newCall(req).execute().use { it.isSuccessful }
        } catch (_: Exception) {
            false
        }
    }

    private fun uploadScreenshot(store: ConfigStore, jpegBytes: ByteArray): Boolean {
        return try {
            val fileName = "${store.deviceId}_${System.currentTimeMillis()}.jpg"
            val multipart = MultipartBody.Builder()
                .setType(MultipartBody.FORM)
                .addFormDataPart("deviceId", store.deviceId)
                .addFormDataPart("file", fileName, jpegBytes.toRequestBody(JPEG_MEDIA))
                .build()
            val req = Request.Builder()
                .url("${store.serverUrl}/api/agent/screenshot")
                .header("X-Enrollment-Token", store.enrollmentToken)
                .post(multipart)
                .build()
            client.newCall(req).execute().use { it.isSuccessful }
        } catch (_: Exception) {
            false
        }
    }

    private fun ackCommand(store: ConfigStore, commandId: Int, ok: Boolean, message: String) {
        try {
            val body = JSONObject().apply {
                put("commandId", commandId)
                put("status", if (ok) "executed" else "failed")
                put("message", message)
            }
            val req = Request.Builder()
                .url("${store.serverUrl}/api/agent/command-ack")
                .header("X-Enrollment-Token", store.enrollmentToken)
                .post(body.toString().toRequestBody(JSON_MEDIA))
                .build()
            client.newCall(req).execute().close()
        } catch (_: Exception) {
        }
    }

    fun sendLogAsync(context: Context, level: String, message: String) {
        val appCtx = context.applicationContext
        executor.execute {
            val store = ConfigStore(appCtx)
            if (!store.isConfigured()) return@execute
            try {
                val body = JSONObject().apply {
                    put("deviceId", store.deviceId)
                    put("level", level)
                    put("message", message)
                }
                val req = Request.Builder()
                    .url("${store.serverUrl}/api/agent/logs")
                    .header("X-Enrollment-Token", store.enrollmentToken)
                    .post(body.toString().toRequestBody(JSON_MEDIA))
                    .build()
                client.newCall(req).execute().close()
            } catch (_: Exception) {
            }
        }
    }

    private fun getSelfVersion(context: Context): String {
        return try {
            context.packageManager.getPackageInfo(context.packageName, 0).versionName ?: "1.0.0"
        } catch (_: Exception) {
            "1.0.0"
        }
    }

    fun getBatteryLevel(context: Context): Int {
        val bm = context.getSystemService(Context.BATTERY_SERVICE) as BatteryManager
        return bm.getIntProperty(BatteryManager.BATTERY_PROPERTY_CAPACITY).coerceIn(0, 100)
    }

    @Suppress("DEPRECATION")
    private fun getWifiSsid(context: Context): String {
        return try {
            val wm = context.applicationContext.getSystemService(Context.WIFI_SERVICE) as WifiManager
            val ssid = wm.connectionInfo?.ssid ?: ""
            ssid.trim('"').takeIf { it != "<unknown ssid>" } ?: ""
        } catch (_: Exception) {
            ""
        }
    }

    private fun isLockTaskActive(context: Context): Boolean {
        val am = context.getSystemService(Context.ACTIVITY_SERVICE) as ActivityManager
        return am.lockTaskModeState != ActivityManager.LOCK_TASK_MODE_NONE
    }

    private fun collectInstalledApps(context: Context): JSONObject {
        val out = JSONObject()
        val pm = context.packageManager
        val store = ConfigStore(context)
        val tracked = store.getRemoteConfig()?.apps?.map { it.pkg }?.toSet() ?: emptySet()
        for (pkg in tracked) {
            try {
                val info = pm.getPackageInfo(pkg, 0)
                out.put(pkg, info.versionName ?: "installed")
            } catch (_: Exception) {
            }
        }
        return out
    }
}
