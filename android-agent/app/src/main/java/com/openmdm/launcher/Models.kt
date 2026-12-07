package com.openmdm.launcher

import org.json.JSONArray
import org.json.JSONObject

data class RemoteWifiConfig(
    val enabled: Boolean = false,
    val ssid: String = "",
    val securityType: String = "WPA3_EAP",
    val eapMethod: String = "PEAP",
    val phase2Auth: String = "MSCHAPV2",
    val identity: String = "",
    val anonymousIdentity: String = "",
    val password: String = "",
    val domainSuffixMatch: String = "",
    val caCertPem: String = "",
    val hiddenSsid: Boolean = false
) {
    companion object {
        fun fromJson(obj: JSONObject?): RemoteWifiConfig {
            if (obj == null) return RemoteWifiConfig()
            return RemoteWifiConfig(
                enabled = obj.optBoolean("enabled", false),
                ssid = obj.optString("ssid", "").trim(),
                securityType = obj.optString("securityType", "WPA3_EAP").trim(),
                eapMethod = obj.optString("eapMethod", "PEAP").trim(),
                phase2Auth = obj.optString("phase2Auth", "MSCHAPV2").trim(),
                identity = obj.optString("identity", "").trim(),
                anonymousIdentity = obj.optString("anonymousIdentity", "").trim(),
                password = obj.optString("password", ""),
                domainSuffixMatch = obj.optString("domainSuffixMatch", "").trim(),
                caCertPem = obj.optString("caCertPem", "").trim(),
                hiddenSsid = obj.optBoolean("hiddenSsid", false)
            )
        }
    }
}

data class RemoteApp(
    val appId: Int,
    val pkg: String,
    val name: String,
    val versionName: String,
    val versionCode: Long,
    val isSystem: Boolean,
    val sha256: String?,
    val downloadUrl: String?,
    val action: String,
    val showIcon: Boolean,
    val autoStart: Boolean
)

data class RemoteFile(
    val fileId: Int,
    val name: String,
    val fileName: String,
    val sha256: String,
    val devicePath: String,
    val overwrite: Boolean,
    val downloadUrl: String
)

data class RemoteConfig(
    val id: Int,
    val name: String,
    val lockTaskMode: Boolean,
    val disableStatusBar: Boolean,
    val blockSettings: Boolean,
    val kioskHome: Boolean,
    val kioskRecents: Boolean,
    val kioskNotifications: Boolean,
    val kioskSystemInfo: Boolean,
    val kioskGlobalActions: Boolean,
    val sunmiCustomLauncher: Boolean,
    val clearQuickSettingsTiles: Boolean,
    val keepScreenOn: Boolean,
    val syncTimeWithServer: Boolean,
    val timeZone: String,
    val syncIntervalSec: Int,
    val adminPin: String,
    val restrictions: List<String>,
    val wifiConfig: RemoteWifiConfig,
    val apps: List<RemoteApp>,
    val files: List<RemoteFile>
) {
    companion object {
        fun fromJson(obj: JSONObject): RemoteConfig {
            val restrictionsArr = obj.optJSONArray("restrictions") ?: JSONArray()
            val restrictions = mutableListOf<String>()
            for (i in 0 until restrictionsArr.length()) {
                restrictions.add(restrictionsArr.optString(i))
            }

            val appsArr = obj.optJSONArray("apps") ?: JSONArray()
            val apps = mutableListOf<RemoteApp>()
            for (i in 0 until appsArr.length()) {
                val a = appsArr.optJSONObject(i) ?: continue
                apps.add(
                    RemoteApp(
                        appId = a.optInt("appId"),
                        pkg = a.optString("pkg"),
                        name = a.optString("name"),
                        versionName = a.optString("versionName", "1.0"),
                        versionCode = a.optLong("versionCode", 1L),
                        isSystem = a.optBoolean("isSystem", false),
                        sha256 = a.optString("sha256").takeIf { it.isNotBlank() && it != "null" },
                        downloadUrl = a.optString("downloadUrl").takeIf { it.isNotBlank() && it != "null" },
                        action = a.optString("action", "allow"),
                        showIcon = a.optBoolean("showIcon", true),
                        autoStart = a.optBoolean("autoStart", false)
                    )
                )
            }

            val filesArr = obj.optJSONArray("files") ?: JSONArray()
            val files = mutableListOf<RemoteFile>()
            for (i in 0 until filesArr.length()) {
                val f = filesArr.optJSONObject(i) ?: continue
                files.add(
                    RemoteFile(
                        fileId = f.optInt("fileId"),
                        name = f.optString("name"),
                        fileName = f.optString("fileName"),
                        sha256 = f.optString("sha256"),
                        devicePath = f.optString("devicePath"),
                        overwrite = f.optBoolean("overwrite", true),
                        downloadUrl = f.optString("downloadUrl")
                    )
                )
            }

            return RemoteConfig(
                id = obj.optInt("id"),
                name = obj.optString("name", "Default"),
                lockTaskMode = obj.optBoolean("lockTaskMode", true),
                disableStatusBar = obj.optBoolean("disableStatusBar", true),
                blockSettings = obj.optBoolean("blockSettings", true),
                kioskHome = obj.optBoolean("kioskHome", true),
                kioskRecents = obj.optBoolean("kioskRecents", false),
                kioskNotifications = obj.optBoolean("kioskNotifications", false),
                kioskSystemInfo = obj.optBoolean("kioskSystemInfo", true),
                kioskGlobalActions = obj.optBoolean("kioskGlobalActions", true),
                sunmiCustomLauncher = obj.optBoolean("sunmiCustomLauncher", false),
                clearQuickSettingsTiles = obj.optBoolean("clearQuickSettingsTiles", true),
                keepScreenOn = obj.optBoolean("keepScreenOn", false),
                syncTimeWithServer = obj.optBoolean("syncTimeWithServer", true),
                timeZone = obj.optString("timeZone", "").trim(),
                syncIntervalSec = obj.optInt("syncIntervalSec", 120).coerceIn(15, 3600),
                adminPin = obj.optString("adminPin", "2580"),
                restrictions = restrictions,
                wifiConfig = RemoteWifiConfig.fromJson(obj.optJSONObject("wifiConfig")),
                apps = apps,
                files = files
            )
        }
    }
}

data class PendingCommand(
    val id: Int,
    val command: String,
    val payload: JSONObject = JSONObject()
)
