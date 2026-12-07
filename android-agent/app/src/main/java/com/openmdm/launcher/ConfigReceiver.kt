package com.openmdm.launcher

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent

/**
 * Allows zero-typing ADB enrollment:
 * adb shell am broadcast -n com.openmdm.launcher/.ConfigReceiver \
 *   --es serverUrl "http://192.168.10.50:7000" \
 *   --es enrollmentToken "..." \
 *   --es deviceId "TSD-01"
 */
class ConfigReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        val store = ConfigStore(context)
        val serverUrl = intent.getStringExtra("serverUrl")?.trim()
        val enrollmentToken = intent.getStringExtra("enrollmentToken")?.trim()
        val deviceId = intent.getStringExtra("deviceId")?.trim()
        val force = intent.getBooleanExtra("force", false)

        // Only overwrite an already-configured device when force=true or matching token
        if (store.isConfigured() && !force && enrollmentToken != store.enrollmentToken) {
            return
        }

        if (!serverUrl.isNullOrBlank()) store.serverUrl = serverUrl
        if (!enrollmentToken.isNullOrBlank()) store.enrollmentToken = enrollmentToken
        if (!deviceId.isNullOrBlank()) store.deviceId = deviceId
        store.adminExitActive = false

        SyncWorker.schedule(context)
        ControlSocketManager.reconnect(context.applicationContext)
        SyncManager.syncAsync(context)
    }
}
