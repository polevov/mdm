package com.openmdm.launcher

import android.app.admin.DeviceAdminReceiver
import android.app.admin.DevicePolicyManager
import android.content.Context
import android.content.Intent
import android.os.PersistableBundle

class AdminReceiver : DeviceAdminReceiver() {

    override fun onEnabled(context: Context, intent: Intent) {
        super.onEnabled(context, intent)
        SyncWorker.schedule(context)
    }

    override fun onProfileProvisioningComplete(context: Context, intent: Intent) {
        super.onProfileProvisioningComplete(context, intent)

        val extras: PersistableBundle? =
            intent.getParcelableExtra(DevicePolicyManager.EXTRA_PROVISIONING_ADMIN_EXTRAS_BUNDLE)

        val store = ConfigStore(context)
        if (extras != null) {
            extras.getString("serverUrl")?.let { if (it.isNotBlank()) store.serverUrl = it }
            extras.getString("enrollmentToken")?.let { if (it.isNotBlank()) store.enrollmentToken = it }
            extras.getString("deviceId")?.let { if (it.isNotBlank()) store.deviceId = it }
        }

        SyncWorker.schedule(context)
        SyncManager.syncAsync(context)

        val launch = Intent(context, MainActivity::class.java).apply {
            addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP)
        }
        context.startActivity(launch)
    }
}
