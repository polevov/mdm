package com.openmdm.launcher

import android.content.Context
import android.os.Build
import org.json.JSONObject

class ConfigStore(context: Context) {
    private val prefs = context.applicationContext.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)

    var serverUrl: String
        get() = prefs.getString(KEY_SERVER_URL, "")?.trim()?.trimEnd('/') ?: ""
        set(value) = prefs.edit().putString(KEY_SERVER_URL, value.trim().trimEnd('/')).apply()

    var enrollmentToken: String
        get() = prefs.getString(KEY_ENROLLMENT_TOKEN, "")?.trim() ?: ""
        set(value) = prefs.edit().putString(KEY_ENROLLMENT_TOKEN, value.trim()).apply()

    var deviceId: String
        get() {
            val saved = prefs.getString(KEY_DEVICE_ID, "")?.trim()
            if (!saved.isNullOrBlank()) return saved
            val generated = "${Build.MODEL.replace(Regex("[^a-zA-Z0-9_-]"), "")}_${Build.ID.take(6)}"
            prefs.edit().putString(KEY_DEVICE_ID, generated).apply()
            return generated
        }
        set(value) {
            val clean = value.trim()
            if (clean.isNotEmpty()) {
                prefs.edit().putString(KEY_DEVICE_ID, clean).apply()
            }
        }

    var adminExitActive: Boolean
        get() = prefs.getBoolean(KEY_ADMIN_EXIT, false)
        set(value) = prefs.edit().putBoolean(KEY_ADMIN_EXIT, value).apply()

    var lastSyncAt: Long
        get() = prefs.getLong(KEY_LAST_SYNC, 0L)
        set(value) = prefs.edit().putLong(KEY_LAST_SYNC, value).apply()

    var lastSyncError: String?
        get() = prefs.getString(KEY_LAST_ERROR, null)
        set(value) = prefs.edit().putString(KEY_LAST_ERROR, value).apply()

    fun saveRemoteConfigJson(rawJson: String?) {
        if (rawJson.isNullOrBlank()) {
            prefs.edit().remove(KEY_CONFIG_JSON).apply()
        } else {
            prefs.edit().putString(KEY_CONFIG_JSON, rawJson).apply()
        }
    }

    fun getRemoteConfig(): RemoteConfig? {
        val raw = prefs.getString(KEY_CONFIG_JSON, null) ?: return null
        return try {
            RemoteConfig.fromJson(JSONObject(raw))
        } catch (_: Exception) {
            null
        }
    }

    fun isConfigured(): Boolean = serverUrl.startsWith("http://") || serverUrl.startsWith("https://")

    companion object {
        private const val PREFS_NAME = "openmdm_prefs"
        private const val KEY_SERVER_URL = "server_url"
        private const val KEY_ENROLLMENT_TOKEN = "enrollment_token"
        private const val KEY_DEVICE_ID = "device_id"
        private const val KEY_ADMIN_EXIT = "admin_exit_active"
        private const val KEY_CONFIG_JSON = "cached_config_json"
        private const val KEY_LAST_SYNC = "last_sync_at"
        private const val KEY_LAST_ERROR = "last_sync_error"
    }
}
