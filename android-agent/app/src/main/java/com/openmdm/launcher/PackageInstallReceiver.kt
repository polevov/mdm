package com.openmdm.launcher

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.pm.PackageInstaller
import android.os.Build

class PackageInstallReceiver : BroadcastReceiver() {
    @Suppress("DEPRECATION")
    override fun onReceive(context: Context, intent: Intent) {
        val pkg = intent.getStringExtra("pkg") ?: "unknown"
        val catalogPkg = intent.getStringExtra("catalogPkg") ?: pkg
        val sha256 = intent.getStringExtra("sha256") ?: ""
        val actionType = intent.getStringExtra("actionType") ?: "install"
        val status = intent.getIntExtra(PackageInstaller.EXTRA_STATUS, PackageInstaller.STATUS_FAILURE)
        val message = intent.getStringExtra(PackageInstaller.EXTRA_STATUS_MESSAGE) ?: ""

        when (status) {
            PackageInstaller.STATUS_PENDING_USER_ACTION -> {
                val confirmIntent = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                    intent.getParcelableExtra(Intent.EXTRA_INTENT, Intent::class.java)
                } else {
                    intent.getParcelableExtra(Intent.EXTRA_INTENT)
                }
                if (confirmIntent != null) {
                    confirmIntent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                    try {
                        context.startActivity(confirmIntent)
                        SyncManager.sendLogAsync(
                            context,
                            "INFO",
                            "Пакет $pkg ($actionType): открыто системное подтверждение"
                        )
                    } catch (e: Exception) {
                        SyncManager.sendLogAsync(
                            context,
                            "ERROR",
                            "Пакет $pkg ($actionType): не удалось открыть подтверждение (${e.message})"
                        )
                    }
                } else {
                    SyncManager.sendLogAsync(
                        context,
                        "ERROR",
                        "Пакет $pkg ($actionType): требуется подтверждение пользователя (нет Device Owner)"
                    )
                }
            }

            PackageInstaller.STATUS_SUCCESS -> {
                val prefs = context.applicationContext.getSharedPreferences(
                    "openmdm_installed_apks",
                    Context.MODE_PRIVATE
                )
                if (actionType == "install" && sha256.isNotBlank()) {
                    prefs.edit()
                        .putString("sha_$pkg", sha256)
                        .putString("sha_$catalogPkg", sha256)
                        .apply()
                } else if (actionType == "uninstall") {
                    prefs.edit()
                        .remove("sha_$pkg")
                        .remove("sha_$catalogPkg")
                        .apply()
                }
                SyncManager.sendLogAsync(context, "INFO", "Пакет $pkg ($actionType): успешно")
                context.sendBroadcast(
                    Intent(SyncManager.ACTION_STATE_UPDATED).setPackage(context.packageName)
                )
                // Re-sync immediately so the server sees the newly installed app and profile restrictions are restored
                SyncManager.syncAsync(context)
            }

            else -> {
                val hint = when {
                    message.contains("INSTALL_FAILED_VERSION_DOWNGRADE", ignoreCase = true) ->
                        " (на устройстве уже стоит более новая версия)"
                    message.contains("INSTALL_FAILED_UPDATE_INCOMPATIBLE", ignoreCase = true) ->
                        " (конфликт подписи APK с уже установленной версией — сначала удалите старую)"
                    message.contains("INSTALL_FAILED_USER_RESTRICTED", ignoreCase = true) ->
                        " (установка заблокирована политикой ограничений)"
                    message.contains("INSTALL_FAILED_NO_MATCHING_ABIS", ignoreCase = true) ->
                        " (APK собран под другую архитектуру CPU)"
                    message.contains("INSTALL_PARSE_FAILED", ignoreCase = true) ->
                        " (повреждённый или неподписанный APK)"
                    else -> ""
                }
                SyncManager.sendLogAsync(
                    context,
                    "ERROR",
                    "Пакет $pkg ($actionType) ошибка #$status: $message$hint"
                )
                SyncManager.syncAsync(context)
            }
        }
    }
}
