package com.openmdm.launcher

import android.Manifest
import android.app.AlarmManager
import android.app.PendingIntent
import android.app.admin.DevicePolicyManager
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.content.pm.PackageInstaller
import android.content.pm.PackageManager
import android.net.Uri
import android.net.wifi.WifiConfiguration
import android.net.wifi.WifiEnterpriseConfig
import android.net.wifi.WifiManager
import android.net.wifi.WifiNetworkSuggestion
import android.os.Build
import android.os.Environment
import android.os.UserManager
import android.provider.Settings
import androidx.core.content.pm.PackageInfoCompat
import java.util.Collections
import java.util.TimeZone
import kotlin.math.abs
import okhttp3.OkHttpClient
import okhttp3.Request
import org.json.JSONArray
import org.json.JSONObject
import java.io.ByteArrayInputStream
import java.io.File
import java.io.FileInputStream
import java.io.FileOutputStream
import java.security.MessageDigest
import java.security.cert.CertificateFactory
import java.security.cert.X509Certificate
import java.util.concurrent.TimeUnit

object PolicyEngine {

    // Critical safety guard: never hide or uninstall system packages that cause Android 9 / SunmiOS bootloops
    private val PROTECTED_PACKAGES = setOf(
        "com.android.settings",
        "com.sunmi.usercenter",
        "com.android.systemui",
        "com.openmdm.launcher",
        "com.android.phone",
        "android"
    )

    private val MANAGED_RESTRICTIONS = listOf(
        "no_safe_boot",
        "no_factory_reset",
        "no_add_user",
        "no_modify_accounts",
        "no_config_date_time",
        "no_config_wifi",
        "no_config_bluetooth",
        "no_config_tethering",
        "no_config_vpn",
        "no_config_mobile_networks",
        "no_usb_file_transfer",
        "no_mount_physical_media",
        "no_uninstall_apps",
        "no_install_unknown_sources",
        "no_debugging_features"
    )

    private val downloadClient = OkHttpClient.Builder()
        .connectTimeout(20, TimeUnit.SECONDS)
        .readTimeout(120, TimeUnit.SECONDS)
        .followRedirects(true)
        .followSslRedirects(true)
        .build()

    private val installingPackages = Collections.synchronizedSet(mutableSetOf<String>())

    fun isDeviceOwner(context: Context): Boolean {
        val dpm = context.getSystemService(Context.DEVICE_POLICY_SERVICE) as DevicePolicyManager
        return dpm.isDeviceOwnerApp(context.packageName)
    }

    fun adminComponent(context: Context): ComponentName =
        ComponentName(context.applicationContext, AdminReceiver::class.java)

    fun temporarilyUnlockForAdmin(context: Context) {
        val dpm = context.getSystemService(Context.DEVICE_POLICY_SERVICE) as DevicePolicyManager
        if (!dpm.isDeviceOwnerApp(context.packageName)) return
        val admin = adminComponent(context)

        try {
            dpm.setStatusBarDisabled(admin, false)
        } catch (_: Exception) {
        }

        try {
            dpm.setLockTaskPackages(admin, emptyArray())
        } catch (_: Exception) {
        }

        for (key in MANAGED_RESTRICTIONS) {
            try {
                dpm.clearUserRestriction(admin, key)
            } catch (_: Exception) {
            }
        }
    }

    @Suppress("DEPRECATION")
    fun clearDeviceOwner(context: Context): Pair<Boolean, String> {
        val appCtx = context.applicationContext
        val dpm = appCtx.getSystemService(Context.DEVICE_POLICY_SERVICE) as DevicePolicyManager
        if (!dpm.isDeviceOwnerApp(appCtx.packageName)) {
            return Pair(true, "Права Device Owner уже сняты — приложение можно удалять")
        }
        val admin = adminComponent(appCtx)
        val store = ConfigStore(appCtx)
        store.adminExitActive = true

        // Stop active remote streaming & release all kiosk / policy locks first
        RemoteControlSession.stop(appCtx)
        temporarilyUnlockForAdmin(appCtx)
        try {
            dpm.clearPackagePersistentPreferredActivities(admin, appCtx.packageName)
        } catch (_: Exception) {
        }

        return try {
            dpm.clearDeviceOwnerApp(appCtx.packageName)
            appCtx.sendBroadcast(
                Intent(SyncManager.ACTION_STATE_UPDATED).setPackage(appCtx.packageName)
            )
            Pair(
                true,
                "Права Device Owner сняты — теперь OpenMDM можно удалить через Настройки или adb uninstall com.openmdm.launcher"
            )
        } catch (e: Exception) {
            Pair(false, "Не удалось снять Device Owner: ${e.message}")
        }
    }

    fun ensureLockTaskAllowlist(context: Context, config: RemoteConfig, adminExit: Boolean): Boolean {
        val dpm = context.getSystemService(Context.DEVICE_POLICY_SERVICE) as DevicePolicyManager
        if (!dpm.isDeviceOwnerApp(context.packageName)) return false
        val admin = adminComponent(context)

        if (!config.lockTaskMode || adminExit) {
            try {
                dpm.setLockTaskPackages(admin, emptyArray())
            } catch (_: Exception) {
            }
            return false
        }

        val allowlist = linkedSetOf(context.packageName)
        config.apps
            .filter { it.action == "allow" || it.action == "install" }
            .forEach { allowlist.add(it.pkg) }
        if (!config.blockSettings) {
            allowlist.add("com.android.settings")
        }

        try {
            dpm.setLockTaskPackages(admin, allowlist.toTypedArray())
        } catch (e: Exception) {
            SyncManager.sendLogAsync(context, "WARN", "setLockTaskPackages: ${e.message}")
            return false
        }

        return try {
            dpm.isLockTaskPermitted(context.packageName)
        } catch (_: Exception) {
            false
        }
    }

    fun applyConfiguration(context: Context, config: RemoteConfig, store: ConfigStore) {
        val dpm = context.getSystemService(Context.DEVICE_POLICY_SERVICE) as DevicePolicyManager
        val admin = adminComponent(context)
        val isOwner = dpm.isDeviceOwnerApp(context.packageName)
        val adminExit = store.adminExitActive

        if (isOwner) {
            // 1. Grant own storage permissions silently for file management & sync
            grantRuntimePermissionQuietly(dpm, admin, context.packageName, Manifest.permission.WRITE_EXTERNAL_STORAGE)
            grantRuntimePermissionQuietly(dpm, admin, context.packageName, Manifest.permission.READ_EXTERNAL_STORAGE)

            // 2. Pin OpenMDM as persistent HOME launcher
            try {
                val homeFilter = IntentFilter(Intent.ACTION_MAIN).apply {
                    addCategory(Intent.CATEGORY_HOME)
                    addCategory(Intent.CATEGORY_DEFAULT)
                }
                dpm.addPersistentPreferredActivity(
                    admin,
                    homeFilter,
                    ComponentName(context.packageName, MainActivity::class.java.name)
                )
            } catch (e: Exception) {
                SyncManager.sendLogAsync(context, "WARN", "Persistent launcher: ${e.message}")
            }

            // 3. Physical Status Bar disable (unrestricted Device Owner API)
            try {
                dpm.setStatusBarDisabled(admin, config.disableStatusBar && !adminExit)
            } catch (e: Exception) {
                SyncManager.sendLogAsync(context, "WARN", "setStatusBarDisabled: ${e.message}")
            }

            // 4. Multi-App Lock Task allowlist (Settings excluded when blockSettings=true without disabling it)
            ensureLockTaskAllowlist(context, config, adminExit)

            // 5. Lock Task UI features (Android 9+ / API 28+)
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
                var features = DevicePolicyManager.LOCK_TASK_FEATURE_NONE
                if (config.kioskHome) features = features or DevicePolicyManager.LOCK_TASK_FEATURE_HOME
                if (config.kioskRecents) features = features or DevicePolicyManager.LOCK_TASK_FEATURE_OVERVIEW
                if (config.kioskNotifications) features = features or DevicePolicyManager.LOCK_TASK_FEATURE_NOTIFICATIONS
                if (config.kioskSystemInfo) features = features or DevicePolicyManager.LOCK_TASK_FEATURE_SYSTEM_INFO
                if (config.kioskGlobalActions) features = features or DevicePolicyManager.LOCK_TASK_FEATURE_GLOBAL_ACTIONS
                try {
                    dpm.setLockTaskFeatures(admin, features)
                } catch (e: Exception) {
                    SyncManager.sendLogAsync(context, "WARN", "setLockTaskFeatures: ${e.message}")
                }
            }

            // 6. UserManager restrictions
            val wanted = config.restrictions.toSet()
            for (key in MANAGED_RESTRICTIONS) {
                try {
                    if (wanted.contains(key) && !adminExit) {
                        dpm.addUserRestriction(admin, key)
                    } else {
                        dpm.clearUserRestriction(admin, key)
                    }
                } catch (_: Exception) {
                }
            }

            // 7. Global/Secure system settings
            try {
                if (config.sunmiCustomLauncher) {
                    dpm.setGlobalSetting(admin, "custom_launcher", context.packageName)
                }
                if (config.clearQuickSettingsTiles && !adminExit) {
                    dpm.setSecureSetting(admin, "sysui_qs_tiles", "")
                }
                dpm.setGlobalSetting(
                    admin,
                    Settings.Global.STAY_ON_WHILE_PLUGGED_IN,
                    if (config.keepScreenOn) "7" else "0"
                )
            } catch (_: Exception) {
            }

            // 7b. Enable OpenMDM AccessibilityService for remote touch/key control
            try {
                dpm.setPermittedAccessibilityServices(admin, null)
            } catch (_: Exception) {
            }
            enableAccessibilityServiceIfPossible(context, dpm, admin)

            // 8. Hide/unhide or silently install/uninstall packages
            val pm = context.packageManager
            for (app in config.apps) {
                when (app.action) {
                    "hide" -> {
                        if (!PROTECTED_PACKAGES.contains(app.pkg)) {
                            try {
                                dpm.setApplicationHidden(admin, app.pkg, true)
                            } catch (_: Exception) {
                            }
                        }
                    }
                    "allow", "install" -> {
                        try {
                            if (dpm.isApplicationHidden(admin, app.pkg)) {
                                dpm.setApplicationHidden(admin, app.pkg, false)
                            }
                        } catch (_: Exception) {
                        }

                        grantRuntimePermissionQuietly(dpm, admin, app.pkg, Manifest.permission.CAMERA)
                        grantRuntimePermissionQuietly(dpm, admin, app.pkg, Manifest.permission.READ_EXTERNAL_STORAGE)
                        grantRuntimePermissionQuietly(dpm, admin, app.pkg, Manifest.permission.WRITE_EXTERNAL_STORAGE)
                    }
                    "uninstall" -> {
                        if (!PROTECTED_PACKAGES.contains(app.pkg) && getInstalledVersionCode(pm, app.pkg) != null) {
                            uninstallAppSilently(context, app.pkg)
                        }
                    }
                }
            }

            // 8b. Corporate Wi-Fi provisioning (WPA3-Enterprise / WPA2-Enterprise / PSK)
            if (config.wifiConfig.enabled && config.wifiConfig.ssid.isNotBlank()) {
                applyWifiConfig(context, dpm, admin, config.wifiConfig)
            }
        }

        // 8c. Install / update apps marked as "install" (silent for Device Owner, confirmation fallback otherwise)
        val pm = context.packageManager
        val installedApkPrefs = context.applicationContext.getSharedPreferences(
            "openmdm_installed_apks",
            Context.MODE_PRIVATE
        )
        for (app in config.apps) {
            if (app.action != "install") continue
            if (app.downloadUrl.isNullOrBlank()) {
                SyncManager.sendLogAsync(
                    context,
                    "WARN",
                    "Приложение ${app.pkg}: выбрана установка, но APK-файл не загружен на сервер"
                )
                continue
            }
            val currentCode = getInstalledVersionCode(pm, app.pkg)
            val savedSha = installedApkPrefs.getString("sha_${app.pkg}", null)
            val shaChanged = !app.sha256.isNullOrBlank() &&
                !savedSha.isNullOrBlank() &&
                !savedSha.equals(app.sha256, ignoreCase = true)
            val needsInstall = currentCode == null || currentCode < app.versionCode || shaChanged
            if (needsInstall) {
                installApkSilently(context, app, store.serverUrl, isOwner, dpm, admin)
            }
        }

        // 9. Synchronize managed files via SHA-256 verification
        syncManagedFiles(context, config.files, store.serverUrl)
    }

    private fun enableAccessibilityServiceIfPossible(
        context: Context,
        dpm: DevicePolicyManager,
        admin: ComponentName
    ) {
        val serviceId = ComponentName(context, RemoteControlAccessibilityService::class.java).flattenToString()
        val existing = try {
            Settings.Secure.getString(
                context.contentResolver,
                Settings.Secure.ENABLED_ACCESSIBILITY_SERVICES
            ) ?: ""
        } catch (_: Exception) {
            ""
        }
        val parts = existing.split(':').filter { it.isNotBlank() }.toMutableSet()
        val needsUpdate = !parts.contains(serviceId)
        if (needsUpdate) {
            parts.add(serviceId)
        }
        val joined = parts.joinToString(":")

        // Method 1: Direct Settings.Secure (works on Android 7-14 when WRITE_SECURE_SETTINGS is granted)
        try {
            if (needsUpdate) {
                Settings.Secure.putString(
                    context.contentResolver,
                    Settings.Secure.ENABLED_ACCESSIBILITY_SERVICES,
                    joined
                )
            }
            Settings.Secure.putInt(context.contentResolver, Settings.Secure.ACCESSIBILITY_ENABLED, 1)
            return
        } catch (_: Exception) {
        }

        // Method 2: DevicePolicyManager fallback (works on older Android / certain OEM ROMs)
        try {
            if (needsUpdate) {
                dpm.setSecureSetting(admin, Settings.Secure.ENABLED_ACCESSIBILITY_SERVICES, joined)
            }
            dpm.setSecureSetting(admin, Settings.Secure.ACCESSIBILITY_ENABLED, "1")
        } catch (_: Exception) {
        }
    }

    fun openAccessibilitySettings(context: Context) {
        val appCtx = context.applicationContext
        val store = ConfigStore(appCtx)
        store.adminExitActive = true
        temporarilyUnlockForAdmin(appCtx)
        appCtx.sendBroadcast(Intent(SyncManager.ACTION_STATE_UPDATED).setPackage(appCtx.packageName))
        val intent = Intent(Settings.ACTION_ACCESSIBILITY_SETTINGS).apply {
            addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        }
        try {
            appCtx.startActivity(intent)
        } catch (_: Exception) {
        }
    }

    fun hasAllFilesAccess(): Boolean {
        return if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            Environment.isExternalStorageManager()
        } else {
            true
        }
    }

    fun openAllFilesAccessSettings(context: Context) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.R) return
        val appCtx = context.applicationContext
        val store = ConfigStore(appCtx)
        store.adminExitActive = true
        temporarilyUnlockForAdmin(appCtx)
        appCtx.sendBroadcast(Intent(SyncManager.ACTION_STATE_UPDATED).setPackage(appCtx.packageName))
        try {
            val intent = Intent(Settings.ACTION_MANAGE_APP_ALL_FILES_ACCESS_PERMISSION).apply {
                data = Uri.parse("package:${appCtx.packageName}")
                addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            }
            appCtx.startActivity(intent)
        } catch (_: Exception) {
            try {
                val fallback = Intent(Settings.ACTION_MANAGE_ALL_FILES_ACCESS_PERMISSION).apply {
                    addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                }
                appCtx.startActivity(fallback)
            } catch (_: Exception) {
            }
        }
    }

    @Suppress("DEPRECATION")
    fun syncTimeWithServer(
        context: Context,
        serverTimeMs: Long,
        configuredTimeZone: String,
        serverTimeZone: String,
        force: Boolean = false
    ): Pair<Boolean, String> {
        if (serverTimeMs < 1_577_836_800_000L) {
            return Pair(false, "Некорректная метка времени сервера")
        }

        val dpm = context.getSystemService(Context.DEVICE_POLICY_SERVICE) as DevicePolicyManager
        val isOwner = dpm.isDeviceOwnerApp(context.packageName)
        val admin = adminComponent(context)

        val targetTz = when {
            configuredTimeZone.equals("SERVER", ignoreCase = true) -> serverTimeZone.trim()
            configuredTimeZone.isNotBlank() -> configuredTimeZone.trim()
            else -> ""
        }

        val driftMs = abs(System.currentTimeMillis() - serverTimeMs)
        var tzApplied = false

        if (isOwner && Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
            if (targetTz.isNotBlank() && TimeZone.getAvailableIDs().contains(targetTz)) {
                try {
                    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
                        try {
                            dpm.setAutoTimeZoneEnabled(admin, false)
                        } catch (_: Exception) {
                        }
                    }
                    if (TimeZone.getDefault().id != targetTz) {
                        tzApplied = dpm.setTimeZone(admin, targetTz)
                    }
                } catch (_: Exception) {
                }
            }

            if (!force && driftMs <= 2000L) {
                return Pair(
                    true,
                    if (tzApplied) "Часовой пояс обновлён ($targetTz), время точное" else "Время синхронизировано"
                )
            }

            // Disable automatic network time so DevicePolicyManager.setTime() is allowed
            try {
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
                    dpm.setAutoTimeEnabled(admin, false)
                } else {
                    dpm.setAutoTimeRequired(admin, false)
                }
            } catch (_: Exception) {
            }
            try {
                Settings.Global.putInt(context.contentResolver, Settings.Global.AUTO_TIME, 0)
            } catch (_: Exception) {
            }

            return try {
                val ok = dpm.setTime(admin, serverTimeMs)
                if (ok) {
                    val driftSec = driftMs / 1000L
                    val tzSuffix = if (tzApplied) ", пояс $targetTz" else ""
                    Pair(true, "Время синхронизировано с сервером (сдвиг ${driftSec}с$tzSuffix)")
                } else {
                    Pair(false, "Система отклонила установку времени (проверьте авто-время на ТСД)")
                }
            } catch (e: Exception) {
                Pair(false, "Ошибка установки времени: ${e.message}")
            }
        }

        // Fallback for Android 7–8 (API < 28) if SET_TIME permission is granted
        return try {
            val am = context.getSystemService(Context.ALARM_SERVICE) as AlarmManager
            am.setTime(serverTimeMs)
            Pair(true, "Время синхронизировано (AlarmManager)")
        } catch (_: Exception) {
            Pair(
                false,
                if (!isOwner) {
                    "Для синхронизации времени требуются права Device Owner"
                } else {
                    "Синхронизация времени через Device Owner поддерживается на Android 9+"
                }
            )
        }
    }

    @Suppress("DEPRECATION")
    private fun applyWifiConfig(
        context: Context,
        dpm: DevicePolicyManager,
        admin: ComponentName,
        wifi: RemoteWifiConfig
    ) {
        val fingerprint = sha256String(
            listOf(
                wifi.ssid,
                wifi.securityType,
                wifi.eapMethod,
                wifi.phase2Auth,
                wifi.identity,
                wifi.anonymousIdentity,
                wifi.password,
                wifi.domainSuffixMatch,
                wifi.caCertPem,
                wifi.hiddenSsid.toString()
            ).joinToString("|")
        )
        val prefs = context.applicationContext.getSharedPreferences("openmdm_wifi", Context.MODE_PRIVATE)
        if (prefs.getString("last_fingerprint", null) == fingerprint) {
            return
        }

        try {
            val wifiManager =
                context.applicationContext.getSystemService(Context.WIFI_SERVICE) as WifiManager

            var parsedCert: X509Certificate? = null
            if (wifi.caCertPem.isNotBlank()) {
                try {
                    val pemBytes = wifi.caCertPem.toByteArray(Charsets.UTF_8)
                    dpm.installCaCert(admin, pemBytes)
                    val cf = CertificateFactory.getInstance("X.509")
                    parsedCert = cf.generateCertificate(ByteArrayInputStream(pemBytes)) as? X509Certificate
                } catch (e: Exception) {
                    SyncManager.sendLogAsync(context, "WARN", "Wi-Fi CA cert: ${e.message}")
                }
            }

            val isEap = wifi.securityType == "WPA3_EAP" || wifi.securityType == "WPA2_EAP"
            val enterpriseConfig = if (isEap) {
                WifiEnterpriseConfig().apply {
                    eapMethod = when (wifi.eapMethod.uppercase()) {
                        "TTLS" -> WifiEnterpriseConfig.Eap.TTLS
                        else -> WifiEnterpriseConfig.Eap.PEAP
                    }
                    phase2Method = when (wifi.phase2Auth.uppercase()) {
                        "PAP" -> WifiEnterpriseConfig.Phase2.PAP
                        "GTC" -> WifiEnterpriseConfig.Phase2.GTC
                        "NONE" -> WifiEnterpriseConfig.Phase2.NONE
                        else -> WifiEnterpriseConfig.Phase2.MSCHAPV2
                    }
                    identity = wifi.identity
                    if (wifi.anonymousIdentity.isNotBlank()) {
                        anonymousIdentity = wifi.anonymousIdentity
                    }
                    password = wifi.password
                    if (wifi.domainSuffixMatch.isNotBlank()) {
                        domainSuffixMatch = wifi.domainSuffixMatch
                    }
                    if (parsedCert != null) {
                        caCertificate = parsedCert
                    }
                }
            } else {
                null
            }

            // 1. Android 10+ (API 29+) WifiNetworkSuggestion (supports native WPA3-Enterprise)
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                try {
                    val builder = WifiNetworkSuggestion.Builder()
                        .setSsid(wifi.ssid)
                        .setIsHiddenSsid(wifi.hiddenSsid)

                    when (wifi.securityType) {
                        "WPA3_EAP" -> {
                            val eap = enterpriseConfig!!
                            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                                builder.setWpa3EnterpriseStandardModeConfig(eap)
                            } else {
                                builder.setWpa3EnterpriseConfig(eap)
                            }
                        }
                        "WPA2_EAP" -> {
                            builder.setWpa2EnterpriseConfig(enterpriseConfig!!)
                        }
                        else -> {
                            if (wifi.password.isNotBlank()) {
                                builder.setWpa2Passphrase(wifi.password)
                            }
                        }
                    }

                    wifiManager.removeNetworkSuggestions(emptyList())
                    wifiManager.addNetworkSuggestions(listOf(builder.build()))
                } catch (e: Exception) {
                    SyncManager.sendLogAsync(context, "WARN", "Wi-Fi suggestion (${wifi.ssid}): ${e.message}")
                }
            }

            // 2. Device Owner direct saved WifiConfiguration (immediate auto-connect on Android 7–13)
            try {
                val conf = WifiConfiguration().apply {
                    SSID = "\"${wifi.ssid}\""
                    hiddenSSID = wifi.hiddenSsid
                    status = WifiConfiguration.Status.ENABLED
                }

                when (wifi.securityType) {
                    "WPA3_EAP" -> {
                        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                            conf.setSecurityParams(WifiConfiguration.SECURITY_TYPE_EAP_WPA3_ENTERPRISE)
                        } else {
                            conf.allowedKeyManagement.set(WifiConfiguration.KeyMgmt.WPA_EAP)
                            conf.allowedKeyManagement.set(WifiConfiguration.KeyMgmt.IEEE8021X)
                        }
                        conf.enterpriseConfig = enterpriseConfig
                    }
                    "WPA2_EAP" -> {
                        conf.allowedKeyManagement.set(WifiConfiguration.KeyMgmt.WPA_EAP)
                        conf.allowedKeyManagement.set(WifiConfiguration.KeyMgmt.IEEE8021X)
                        conf.enterpriseConfig = enterpriseConfig
                    }
                    else -> {
                        if (wifi.password.isNotBlank()) {
                            conf.preSharedKey = "\"${wifi.password}\""
                        } else {
                            conf.allowedKeyManagement.set(WifiConfiguration.KeyMgmt.NONE)
                        }
                    }
                }

                val netId = wifiManager.addNetwork(conf)
                if (netId != -1) {
                    wifiManager.enableNetwork(netId, true)
                    wifiManager.reconnect()
                }
            } catch (e: Exception) {
                SyncManager.sendLogAsync(context, "WARN", "Wi-Fi config (${wifi.ssid}): ${e.message}")
            }

            prefs.edit().putString("last_fingerprint", fingerprint).apply()
            SyncManager.sendLogAsync(
                context,
                "INFO",
                "Wi-Fi профиль применён: ${wifi.ssid} (${wifi.securityType}${if (isEap) " / ${wifi.eapMethod}-${wifi.phase2Auth}, user=${wifi.identity}" else ""})"
            )
        } catch (e: Exception) {
            SyncManager.sendLogAsync(context, "ERROR", "Ошибка настройки Wi-Fi ${wifi.ssid}: ${e.message}")
        }
    }

    private fun sha256String(input: String): String {
        val digest = MessageDigest.getInstance("SHA-256").digest(input.toByteArray(Charsets.UTF_8))
        return digest.joinToString("") { "%02x".format(it) }
    }

    fun setStatusBarDisabled(context: Context, disabled: Boolean) {
        val dpm = context.getSystemService(Context.DEVICE_POLICY_SERVICE) as DevicePolicyManager
        if (dpm.isDeviceOwnerApp(context.packageName)) {
            try {
                dpm.setStatusBarDisabled(adminComponent(context), disabled)
            } catch (_: Exception) {
            }
        }
    }

    fun rebootDevice(context: Context): Boolean {
        val dpm = context.getSystemService(Context.DEVICE_POLICY_SERVICE) as DevicePolicyManager
        if (!dpm.isDeviceOwnerApp(context.packageName)) return false
        return try {
            dpm.reboot(adminComponent(context))
            true
        } catch (e: Exception) {
            SyncManager.sendLogAsync(context, "ERROR", "Reboot failed: ${e.message}")
            false
        }
    }

    // -----------------------------------------------------------------------
    // Confined /sdcard remote file operations (LIST_DIR, PULL_FILE, DELETE_FILE)
    // -----------------------------------------------------------------------
    fun resolveConfinedSdFile(remotePath: String, allowRoot: Boolean): File? {
        val clean = remotePath.trim()
        if (!clean.startsWith("/") || clean.contains("..") || clean.contains("\\")) return null
        val sdRoot = Environment.getExternalStorageDirectory().canonicalFile
        val relative = clean.trimStart('/')
        if (relative.isEmpty()) {
            return if (allowRoot) sdRoot else null
        }
        val target = File(sdRoot, relative).canonicalFile
        if (target == sdRoot) {
            return if (allowRoot) sdRoot else null
        }
        if (!target.path.startsWith(sdRoot.path + File.separator)) return null
        return target
    }

    fun listDeviceDirectory(remotePath: String): Pair<String, JSONArray>? {
        val dir = resolveConfinedSdFile(remotePath, true) ?: return null
        if (!dir.exists() || !dir.isDirectory) return null

        val sdRoot = Environment.getExternalStorageDirectory().canonicalFile
        val normalizedPath = if (dir == sdRoot) {
            "/"
        } else {
            "/" + dir.path.removePrefix(sdRoot.path + File.separator).replace(File.separatorChar, '/')
        }

        val children = dir.listFiles()?.sortedWith(
            compareByDescending<File> { it.isDirectory }.thenBy { it.name.lowercase() }
        ) ?: emptyList()

        val arr = JSONArray()
        for (child in children.take(500)) {
            val childRel = "/" + child.canonicalFile.path
                .removePrefix(sdRoot.path + File.separator)
                .replace(File.separatorChar, '/')
            arr.put(
                JSONObject().apply {
                    put("name", child.name)
                    put("path", childRel)
                    put("isDirectory", child.isDirectory)
                    put("size", if (child.isDirectory) 0L else child.length())
                    put("modifiedAt", child.lastModified())
                }
            )
        }
        return Pair(normalizedPath, arr)
    }

    fun deleteDevicePath(remotePath: String): Pair<Boolean, String> {
        val target = resolveConfinedSdFile(remotePath, false)
            ?: return Pair(false, "Некорректный или запрещённый путь: $remotePath")
        if (!target.exists()) {
            return Pair(false, "Файл или папка не найдены: $remotePath")
        }
        val deleted = try {
            if (target.isDirectory) target.deleteRecursively() else target.delete()
        } catch (e: Exception) {
            return Pair(false, "Ошибка удаления: ${e.message}")
        }
        return if (deleted) {
            Pair(true, "Удалено: $remotePath")
        } else {
            Pair(false, "Не удалось удалить $remotePath (проверьте права доступа)")
        }
    }

    private fun grantRuntimePermissionQuietly(
        dpm: DevicePolicyManager,
        admin: ComponentName,
        pkg: String,
        permission: String
    ) {
        try {
            dpm.setPermissionGrantState(
                admin,
                pkg,
                permission,
                DevicePolicyManager.PERMISSION_GRANT_STATE_GRANTED
            )
        } catch (_: Exception) {
        }
    }

    private fun getInstalledVersionCode(pm: PackageManager, pkg: String): Long? {
        return try {
            val info = pm.getPackageInfo(pkg, 0)
            PackageInfoCompat.getLongVersionCode(info)
        } catch (_: Exception) {
            null
        }
    }

    private fun resolveServerFileUrl(rawUrl: String, serverBaseUrl: String): String {
        val cleanBase = serverBaseUrl.trim().trimEnd('/')
        val trimmed = rawUrl.trim()
        if (cleanBase.startsWith("http://") || cleanBase.startsWith("https://")) {
            val filesIdx = trimmed.indexOf("/files/")
            if (filesIdx >= 0) {
                return cleanBase + trimmed.substring(filesIdx)
            }
            if (trimmed.startsWith("/")) {
                return cleanBase + trimmed
            }
        }
        return trimmed
    }

    private fun clearInstallRestrictionsTemporarily(dpm: DevicePolicyManager, admin: ComponentName) {
        try {
            dpm.clearUserRestriction(admin, UserManager.DISALLOW_INSTALL_UNKNOWN_SOURCES)
        } catch (_: Exception) {
        }
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            try {
                dpm.clearUserRestriction(admin, UserManager.DISALLOW_INSTALL_UNKNOWN_SOURCES_GLOBALLY)
            } catch (_: Exception) {
            }
        }
        try {
            dpm.clearUserRestriction(admin, UserManager.DISALLOW_INSTALL_APPS)
        } catch (_: Exception) {
        }
    }

    private fun ensurePackageInLockTaskAllowlist(
        dpm: DevicePolicyManager,
        admin: ComponentName,
        pkg: String
    ) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return
        try {
            val current = dpm.getLockTaskPackages(admin).toMutableSet()
            if (current.add(pkg)) {
                dpm.setLockTaskPackages(admin, current.toTypedArray())
            }
        } catch (_: Exception) {
        }
    }

    @Suppress("DEPRECATION")
    private fun installApkSilently(
        context: Context,
        app: RemoteApp,
        serverBaseUrl: String,
        isOwner: Boolean,
        dpm: DevicePolicyManager,
        admin: ComponentName
    ) {
        val rawUrl = app.downloadUrl ?: return
        if (!installingPackages.add(app.pkg)) {
            return
        }

        val safeFileName = app.pkg.replace(Regex("[^a-zA-Z0-9._-]"), "_")
        val cacheApk = File(context.cacheDir, "${safeFileName}_${app.versionCode}.apk")
        try {
            val resolvedUrl = resolveServerFileUrl(rawUrl, serverBaseUrl)
            SyncManager.sendLogAsync(
                context,
                "INFO",
                "Скачивание APK ${app.pkg} v${app.versionName} ($resolvedUrl)..."
            )
            downloadToFile(resolvedUrl, cacheApk)

            if (!cacheApk.exists() || cacheApk.length() < 1024L) {
                SyncManager.sendLogAsync(
                    context,
                    "ERROR",
                    "Скачанный APK ${app.pkg} повреждён или пуст (${cacheApk.length()} Б)"
                )
                return
            }

            if (!app.sha256.isNullOrBlank()) {
                val actual = sha256File(cacheApk)
                if (!actual.equals(app.sha256, ignoreCase = true)) {
                    SyncManager.sendLogAsync(context, "ERROR", "Несовпадение SHA-256 для ${app.pkg}")
                    return
                }
            }

            val pm = context.packageManager
            val archiveInfo = try {
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                    pm.getPackageArchiveInfo(cacheApk.absolutePath, PackageManager.PackageInfoFlags.of(0))
                } else {
                    pm.getPackageArchiveInfo(cacheApk.absolutePath, 0)
                }
            } catch (_: Exception) {
                null
            }

            val archivePkg = archiveInfo?.packageName?.takeIf { it.isNotBlank() }
            val archiveVersionCode = archiveInfo?.let { PackageInfoCompat.getLongVersionCode(it) }
            val effectivePkg = archivePkg ?: app.pkg

            if (archivePkg != null && archivePkg != app.pkg) {
                SyncManager.sendLogAsync(
                    context,
                    "WARN",
                    "В каталоге указан пакет ${app.pkg}, а внутри APK — $archivePkg; устанавливаю $archivePkg"
                )
                if (isOwner) {
                    ensurePackageInLockTaskAllowlist(dpm, admin, archivePkg)
                }
            }

            // Re-check against true archive package & versionCode to avoid redundant reinstall loops
            val installedEffectiveCode = getInstalledVersionCode(pm, effectivePkg)
            val prefs = context.applicationContext.getSharedPreferences(
                "openmdm_installed_apks",
                Context.MODE_PRIVATE
            )
            val savedSha = prefs.getString("sha_$effectivePkg", null)
            val targetCode = maxOf(app.versionCode, archiveVersionCode ?: 0L)
            if (installedEffectiveCode != null && installedEffectiveCode >= targetCode) {
                if (app.sha256.isNullOrBlank() || savedSha.equals(app.sha256, ignoreCase = true)) {
                    if (!app.sha256.isNullOrBlank() && savedSha == null) {
                        prefs.edit()
                            .putString("sha_$effectivePkg", app.sha256)
                            .putString("sha_${app.pkg}", app.sha256)
                            .apply()
                    }
                    return
                }
            }

            if (isOwner) {
                // Temporarily lift install restrictions so OEM Android 9-14 ROMs never reject PackageInstaller
                clearInstallRestrictionsTemporarily(dpm, admin)
            }

            val installer = pm.packageInstaller
            val params = PackageInstaller.SessionParams(PackageInstaller.SessionParams.MODE_FULL_INSTALL)
            params.setAppPackageName(effectivePkg)
            params.setSize(cacheApk.length())
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                params.setRequireUserAction(PackageInstaller.SessionParams.USER_ACTION_NOT_REQUIRED)
            }
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                params.setPackageSource(PackageInstaller.PACKAGE_SOURCE_STORE)
            }

            val sessionId = installer.createSession(params)
            val session = installer.openSession(sessionId)

            session.use { s ->
                s.openWrite("openmdm_apk", 0, cacheApk.length()).use { out ->
                    FileInputStream(cacheApk).use { input ->
                        input.copyTo(out)
                    }
                    s.fsync(out)
                }
                val intent = Intent(context, PackageInstallReceiver::class.java).apply {
                    putExtra("pkg", effectivePkg)
                    putExtra("catalogPkg", app.pkg)
                    putExtra("sha256", app.sha256 ?: "")
                    putExtra("actionType", "install")
                }
                val piFlags = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                    PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_MUTABLE
                } else {
                    PendingIntent.FLAG_UPDATE_CURRENT
                }
                val pendingIntent = PendingIntent.getBroadcast(context, sessionId, intent, piFlags)
                s.commit(pendingIntent.intentSender)
            }
            SyncManager.sendLogAsync(
                context,
                "INFO",
                "Запущена установка $effectivePkg (${app.versionName}${if (!isOwner) ", требуется подтверждение" else ""})"
            )
        } catch (e: Exception) {
            SyncManager.sendLogAsync(context, "ERROR", "Ошибка установки ${app.pkg}: ${e.message}")
        } finally {
            installingPackages.remove(app.pkg)
            if (cacheApk.exists()) cacheApk.delete()
        }
    }

    private fun uninstallAppSilently(context: Context, pkg: String) {
        try {
            val installer = context.packageManager.packageInstaller
            val intent = Intent(context, PackageInstallReceiver::class.java).apply {
                putExtra("pkg", pkg)
                putExtra("actionType", "uninstall")
            }
            val piFlags = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_MUTABLE
            } else {
                PendingIntent.FLAG_UPDATE_CURRENT
            }
            val pendingIntent = PendingIntent.getBroadcast(context, pkg.hashCode(), intent, piFlags)
            installer.uninstall(pkg, pendingIntent.intentSender)
            SyncManager.sendLogAsync(context, "INFO", "Запущено удаление $pkg")
        } catch (e: Exception) {
            SyncManager.sendLogAsync(context, "ERROR", "Ошибка удаления $pkg: ${e.message}")
        }
    }

    private fun syncManagedFiles(context: Context, files: List<RemoteFile>, serverBaseUrl: String) {
        if (files.isEmpty()) return

        for (file in files) {
            try {
                val target = resolveConfinedSdFile(file.devicePath, false) ?: continue

                if (target.exists()) {
                    if (!file.overwrite) continue
                    val currentHash = sha256File(target)
                    if (currentHash.equals(file.sha256, ignoreCase = true)) {
                        continue
                    }
                }

                target.parentFile?.mkdirs()
                val tmp = File(target.parentFile, ".${target.name}.tmp")
                val resolvedUrl = resolveServerFileUrl(file.downloadUrl, serverBaseUrl)
                downloadToFile(resolvedUrl, tmp)

                val downloadedHash = sha256File(tmp)
                if (file.sha256.isNotBlank() && !downloadedHash.equals(file.sha256, ignoreCase = true)) {
                    tmp.delete()
                    SyncManager.sendLogAsync(context, "ERROR", "SHA-256 ошибка для файла ${file.devicePath}")
                    continue
                }

                if (target.exists()) target.delete()
                tmp.renameTo(target)
                SyncManager.sendLogAsync(context, "INFO", "Файл обновлён: /sdcard${file.devicePath}")
            } catch (e: Exception) {
                SyncManager.sendLogAsync(context, "ERROR", "Ошибка доставки ${file.devicePath}: ${e.message}")
            }
        }
    }

    private fun downloadToFile(url: String, dest: File) {
        val request = Request.Builder().url(url).get().build()
        downloadClient.newCall(request).execute().use { response ->
            if (!response.isSuccessful) {
                throw IllegalStateException("HTTP ${response.code}")
            }
            val body = response.body ?: throw IllegalStateException("Empty body")
            body.byteStream().use { input ->
                FileOutputStream(dest).use { output ->
                    input.copyTo(output)
                }
            }
        }
    }

    private fun sha256File(file: File): String {
        val digest = MessageDigest.getInstance("SHA-256")
        FileInputStream(file).use { input ->
            val buf = ByteArray(8192)
            while (true) {
                val read = input.read(buf)
                if (read <= 0) break
                digest.update(buf, 0, read)
            }
        }
        return digest.digest().joinToString("") { "%02x".format(it) }
    }
}
