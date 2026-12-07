package com.openmdm.launcher

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.pm.PackageInstaller

class PackageInstallReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        val pkg = intent.getStringExtra("pkg") ?: "unknown"
        val actionType = intent.getStringExtra("actionType") ?: "install"
        val status = intent.getIntExtra(PackageInstaller.EXTRA_STATUS, PackageInstaller.STATUS_FAILURE)
        val message = intent.getStringExtra(PackageInstaller.EXTRA_STATUS_MESSAGE) ?: ""

        if (status == PackageInstaller.STATUS_SUCCESS) {
            SyncManager.sendLogAsync(context, "INFO", "Пакет $pkg ($actionType): успешно")
            context.sendBroadcast(Intent(SyncManager.ACTION_STATE_UPDATED).setPackage(context.packageName))
        } else {
            SyncManager.sendLogAsync(
                context,
                "ERROR",
                "Пакет $pkg ($actionType) ошибка #$status: $message"
            )
        }
    }
}
