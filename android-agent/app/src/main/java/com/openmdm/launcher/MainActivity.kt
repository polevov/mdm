package com.openmdm.launcher

import android.app.ActivityManager
import android.app.admin.DevicePolicyManager
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.graphics.Color
import android.graphics.Typeface
import android.graphics.drawable.GradientDrawable
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.text.Editable
import android.text.InputType
import android.text.TextUtils
import android.text.TextWatcher
import android.view.Gravity
import android.view.View
import android.widget.Button
import android.widget.EditText
import android.widget.GridLayout
import android.widget.ImageView
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.TextView
import android.widget.Toast
import androidx.appcompat.app.AlertDialog
import androidx.appcompat.app.AppCompatActivity
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale

class MainActivity : AppCompatActivity() {

    private lateinit var store: ConfigStore
    private lateinit var headerTitle: TextView
    private lateinit var headerMeta: TextView
    private lateinit var statusLine: TextView
    private lateinit var adminBanner: LinearLayout
    private lateinit var adminAllAppsBtn: Button
    private lateinit var allAppsSearch: EditText
    private lateinit var appGrid: GridLayout
    private lateinit var emptySetupContainer: LinearLayout

    private val handler = Handler(Looper.getMainLooper())
    private var tapCount = 0
    private var lastTapMs = 0L
    private var showAllAppsMode = false
    private var appSearchQuery = ""

    private val stateReceiver = object : BroadcastReceiver() {
        override fun onReceive(context: Context?, intent: Intent?) {
            if (!store.adminExitActive) {
                showAllAppsMode = false
            }
            renderUi()
            enforceLockTaskIfNeeded()
        }
    }

    private val periodicSyncRunnable = object : Runnable {
        override fun run() {
            if (store.isConfigured()) {
                SyncManager.syncAsync(this@MainActivity) { _, _ ->
                    runOnUiThread {
                        renderUi()
                        enforceLockTaskIfNeeded()
                    }
                }
            }
            val intervalMs = (store.getRemoteConfig()?.syncIntervalSec ?: 120) * 1000L
            handler.postDelayed(this, intervalMs)
        }
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        store = ConfigStore(this)
        SyncWorker.schedule(this)
        setContentView(buildRootLayout())
        renderUi()

        if (store.isConfigured()) {
            ControlSocketManager.ensureConnected(applicationContext)
            SyncManager.syncAsync(this) { _, _ ->
                runOnUiThread {
                    renderUi()
                    enforceLockTaskIfNeeded()
                }
            }
        }
    }

    override fun onStart() {
        super.onStart()
        val filter = IntentFilter(SyncManager.ACTION_STATE_UPDATED)
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            registerReceiver(stateReceiver, filter, Context.RECEIVER_NOT_EXPORTED)
        } else {
            @Suppress("UnspecifiedRegisterReceiverFlag")
            registerReceiver(stateReceiver, filter)
        }
    }

    override fun onResume() {
        super.onResume()
        ScreenCaptureService.setActiveActivity(this)
        if (store.isConfigured()) {
            ControlSocketManager.ensureConnected(applicationContext)
        }
        renderUi()
        enforceLockTaskIfNeeded()
        handler.removeCallbacks(periodicSyncRunnable)
        val intervalMs = (store.getRemoteConfig()?.syncIntervalSec ?: 120) * 1000L
        handler.postDelayed(periodicSyncRunnable, intervalMs)
    }

    override fun onPause() {
        super.onPause()
        ScreenCaptureService.setActiveActivity(null)
        handler.removeCallbacks(periodicSyncRunnable)
    }

    override fun onStop() {
        super.onStop()
        try {
            unregisterReceiver(stateReceiver)
        } catch (_: Exception) {
        }
    }

    @Deprecated("Deprecated in Java")
    override fun onBackPressed() {
        if (store.adminExitActive) {
            super.onBackPressed()
        }
    }

    private fun buildRootLayout(): View {
        val root = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setBackgroundColor(Color.parseColor("#F8FAFC"))
        }

        // Top industrial header bar (5 taps or long press opens Admin Password unlock)
        val header = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
            setBackgroundColor(Color.parseColor("#0F172A"))
            setPadding(dp(16), dp(14), dp(16), dp(14))
        }

        val titleCol = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            layoutParams = LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f)
            setOnClickListener { handleSecretAdminTap() }
            setOnLongClickListener {
                showAdminPasswordDialog()
                true
            }
        }

        headerTitle = TextView(this).apply {
            text = "OpenMDM"
            setTextColor(Color.WHITE)
            textSize = 18f
            typeface = Typeface.DEFAULT_BOLD
        }
        headerMeta = TextView(this).apply {
            setTextColor(Color.parseColor("#94A3B8"))
            textSize = 12f
        }
        titleCol.addView(headerTitle)
        titleCol.addView(headerMeta)

        val syncBtn = Button(this).apply {
            text = "Обновить"
            isAllCaps = false
            textSize = 12f
            setTextColor(Color.WHITE)
            background = GradientDrawable().apply {
                setColor(Color.parseColor("#1E293B"))
                cornerRadius = dp(8).toFloat()
                setStroke(dp(1), Color.parseColor("#334155"))
            }
            setPadding(dp(14), dp(6), dp(14), dp(6))
            setOnClickListener {
                Toast.makeText(this@MainActivity, "Синхронизация...", Toast.LENGTH_SHORT).show()
                SyncManager.syncAsync(this@MainActivity) { ok, err ->
                    runOnUiThread {
                        renderUi()
                        enforceLockTaskIfNeeded()
                        val msg = if (ok) "Синхронизировано" else "Ошибка: ${err ?: "нет связи"}"
                        Toast.makeText(this@MainActivity, msg, Toast.LENGTH_SHORT).show()
                    }
                }
            }
        }

        header.addView(titleCol)
        header.addView(syncBtn)
        root.addView(header)

        // Subtle status bar
        statusLine = TextView(this).apply {
            setBackgroundColor(Color.parseColor("#FFFFFF"))
            setTextColor(Color.parseColor("#475569"))
            textSize = 12f
            setPadding(dp(16), dp(8), dp(16), dp(8))
        }
        root.addView(statusLine)

        // Admin Unlocked Banner (visible only after entering unlock password)
        adminBanner = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setBackgroundColor(Color.parseColor("#FEF3C7"))
            setPadding(dp(12), dp(10), dp(12), dp(10))
            visibility = View.GONE
        }

        val bannerLabel = TextView(this).apply {
            text = "ТСД разблокирован: открыты Настройки и все приложения"
            setTextColor(Color.parseColor("#92400E"))
            textSize = 12f
            typeface = Typeface.DEFAULT_BOLD
            setPadding(0, 0, 0, dp(8))
        }

        val bannerRow = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
        }

        adminAllAppsBtn = makeAdminButton("Все приложения", "#0F172A", Color.WHITE) {
            showAllAppsMode = !showAllAppsMode
            appSearchQuery = ""
            allAppsSearch.setText("")
            renderUi()
        }
        val settingsBtn = makeAdminButton("Настройки", "#FFFFFF", Color.parseColor("#0F172A")) {
            startActivity(Intent(android.provider.Settings.ACTION_SETTINGS))
        }
        val lockBtn = makeAdminButton("Заблокировать", "#DC2626", Color.WHITE) {
            relockKiosk()
        }

        bannerRow.addView(adminAllAppsBtn)
        bannerRow.addView(settingsBtn)
        bannerRow.addView(lockBtn)
        adminBanner.addView(bannerLabel)
        adminBanner.addView(bannerRow)
        root.addView(adminBanner)

        // Search input shown when Admin views All Installed Apps
        allAppsSearch = EditText(this).apply {
            hint = "Поиск среди всех приложений..."
            textSize = 13f
            setBackgroundColor(Color.WHITE)
            setPadding(dp(14), dp(10), dp(14), dp(10))
            visibility = View.GONE
            addTextChangedListener(object : TextWatcher {
                override fun beforeTextChanged(s: CharSequence?, start: Int, count: Int, after: Int) {}
                override fun onTextChanged(s: CharSequence?, start: Int, before: Int, count: Int) {
                    appSearchQuery = s?.toString()?.trim()?.lowercase() ?: ""
                    renderAppGrid()
                }
                override fun afterTextChanged(s: Editable?) {}
            })
        }
        root.addView(allAppsSearch)

        val divider = View(this).apply {
            layoutParams = LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, dp(1))
            setBackgroundColor(Color.parseColor("#E2E8F0"))
        }
        root.addView(divider)

        // Scrollable grid of apps
        val scroll = ScrollView(this).apply {
            layoutParams = LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.MATCH_PARENT,
                0,
                1f
            )
        }

        val contentWrap = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(dp(12), dp(16), dp(12), dp(24))
        }

        emptySetupContainer = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            gravity = Gravity.CENTER_HORIZONTAL
            setPadding(dp(16), dp(24), dp(16), dp(24))
            visibility = View.GONE
        }

        appGrid = GridLayout(this).apply {
            columnCount = 3
            alignmentMode = GridLayout.ALIGN_BOUNDS
            useDefaultMargins = false
        }

        contentWrap.addView(emptySetupContainer)
        contentWrap.addView(appGrid)
        scroll.addView(contentWrap)
        root.addView(scroll)

        return root
    }

    private fun makeAdminButton(label: String, bgHex: String, textColor: Int, onClick: () -> Unit): Button {
        return Button(this).apply {
            text = label
            isAllCaps = false
            textSize = 11f
            setTextColor(textColor)
            background = GradientDrawable().apply {
                setColor(Color.parseColor(bgHex))
                cornerRadius = dp(6).toFloat()
                setStroke(dp(1), Color.parseColor("#CBD5E1"))
            }
            layoutParams = LinearLayout.LayoutParams(0, dp(36), 1f).apply {
                setMargins(dp(3), 0, dp(3), 0)
            }
            setPadding(dp(6), 0, dp(6), 0)
            setOnClickListener { onClick() }
        }
    }

    private fun renderUi() {
        val cfg = store.getRemoteConfig()
        val isOwner = PolicyEngine.isDeviceOwner(this)
        val battery = SyncManager.getBatteryLevel(this)
        val timeStr = SimpleDateFormat("HH:mm", Locale.getDefault()).format(Date())

        headerTitle.text = cfg?.name?.takeIf { it.isNotBlank() } ?: "OpenMDM"
        headerMeta.text = "${store.deviceId}  ·  $timeStr  ·  $battery%"

        val modeLabel = when {
            store.adminExitActive -> "Режим администратора (все ограничения сняты)"
            !isOwner -> "Внимание: Device Owner не назначен"
            cfg?.lockTaskMode == true -> "Киоск активен · Шторка ${if (cfg.disableStatusBar) "откл." else "вкл."}"
            else -> "Обычный рабочий стол OpenMDM"
        }
        val errSuffix = store.lastSyncError?.let { " · Ошибка: $it" } ?: ""
        statusLine.text = "$modeLabel$errSuffix"

        adminBanner.visibility = if (store.adminExitActive) View.VISIBLE else View.GONE
        adminAllAppsBtn.text = if (showAllAppsMode) "Иконки киоска" else "Все приложения"
        allAppsSearch.visibility = if (store.adminExitActive && showAllAppsMode) View.VISIBLE else View.GONE

        renderAppGrid()
    }

    private fun renderAppGrid() {
        val cfg = store.getRemoteConfig()
        appGrid.removeAllViews()
        emptySetupContainer.removeAllViews()

        if (store.adminExitActive && showAllAppsMode) {
            emptySetupContainer.visibility = View.GONE
            val pm = packageManager
            val mainIntent = Intent(Intent.ACTION_MAIN, null).apply {
                addCategory(Intent.CATEGORY_LAUNCHER)
            }
            val resolved = pm.queryIntentActivities(mainIntent, 0)
                .filter { it.activityInfo.packageName != packageName }
                .sortedBy { it.loadLabel(pm).toString().lowercase() }

            for (ri in resolved) {
                val pkg = ri.activityInfo.packageName
                val title = ri.loadLabel(pm).toString()
                if (appSearchQuery.isNotEmpty() &&
                    !title.lowercase().contains(appSearchQuery) &&
                    !pkg.lowercase().contains(appSearchQuery)
                ) {
                    continue
                }
                val launch = pm.getLaunchIntentForPackage(pkg) ?: continue
                appGrid.addView(buildAppTile(title, pkg, launch))
            }
            return
        }

        if (!store.isConfigured()) {
            emptySetupContainer.visibility = View.VISIBLE
            val hint = TextView(this).apply {
                text = "Терминал ещё не подключён к серверу OpenMDM.\nУкажите адрес сервера и токен или выполните ADB-скрипт."
                gravity = Gravity.CENTER
                setTextColor(Color.parseColor("#334155"))
                textSize = 14f
                setPadding(0, 0, 0, dp(16))
            }
            val cfgBtn = Button(this).apply {
                text = "Настроить подключение"
                isAllCaps = false
                setTextColor(Color.WHITE)
                background = GradientDrawable().apply {
                    setColor(Color.parseColor("#0F172A"))
                    cornerRadius = dp(8).toFloat()
                }
                setPadding(dp(20), dp(12), dp(20), dp(12))
                setOnClickListener { showServerConfigDialog() }
            }
            emptySetupContainer.addView(hint)
            emptySetupContainer.addView(cfgBtn)
            return
        }

        emptySetupContainer.visibility = View.GONE
        val appsToShow = (cfg?.apps ?: emptyList())
            .filter { (it.action == "allow" || it.action == "install") && it.showIcon }

        val pm = packageManager
        var visibleCount = 0
        for (app in appsToShow) {
            val launchIntent = pm.getLaunchIntentForPackage(app.pkg) ?: continue
            visibleCount++
            appGrid.addView(buildAppTile(app.name, app.pkg, launchIntent))
        }

        if (visibleCount == 0) {
            emptySetupContainer.visibility = View.VISIBLE
            val hint = TextView(this).apply {
                text = "Нет установленных разрешённых приложений в текущем профиле.\nНажмите «Обновить» после настройки профиля на сервере."
                gravity = Gravity.CENTER
                setTextColor(Color.parseColor("#64748B"))
                textSize = 13f
            }
            emptySetupContainer.addView(hint)
        }
    }

    private fun buildAppTile(title: String, pkg: String, launchIntent: Intent): View {
        val card = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            gravity = Gravity.CENTER_HORIZONTAL
            setPadding(dp(10), dp(16), dp(10), dp(14))
            background = GradientDrawable().apply {
                setColor(Color.WHITE)
                cornerRadius = dp(12).toFloat()
                setStroke(dp(1), Color.parseColor("#E2E8F0"))
            }
            layoutParams = GridLayout.LayoutParams().apply {
                width = 0
                height = GridLayout.LayoutParams.WRAP_CONTENT
                columnSpec = GridLayout.spec(GridLayout.UNDEFINED, 1f)
                setMargins(dp(6), dp(6), dp(6), dp(6))
            }
            setOnClickListener {
                try {
                    launchIntent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                    startActivity(launchIntent)
                } catch (_: Exception) {
                    Toast.makeText(this@MainActivity, "Не удалось запустить $title", Toast.LENGTH_SHORT).show()
                }
            }
        }

        val iconView = ImageView(this).apply {
            layoutParams = LinearLayout.LayoutParams(dp(52), dp(52))
            try {
                setImageDrawable(packageManager.getApplicationIcon(pkg))
            } catch (_: Exception) {
                setImageResource(android.R.drawable.sym_def_app_icon)
            }
        }

        val labelView = TextView(this).apply {
            text = title
            gravity = Gravity.CENTER
            maxLines = 2
            ellipsize = TextUtils.TruncateAt.END
            textSize = 12f
            setTextColor(Color.parseColor("#0F172A"))
            typeface = Typeface.create(Typeface.DEFAULT, Typeface.BOLD)
            setPadding(0, dp(10), 0, 0)
        }

        card.addView(iconView)
        card.addView(labelView)
        return card
    }

    private fun enforceLockTaskIfNeeded() {
        val cfg = store.getRemoteConfig() ?: return
        val dpm = getSystemService(Context.DEVICE_POLICY_SERVICE) as DevicePolicyManager
        val am = getSystemService(Context.ACTIVITY_SERVICE) as ActivityManager
        val lockState = am.lockTaskModeState

        // Immediately exit accidental user Screen Pinning (LOCK_TASK_MODE_PINNED)
        if (lockState == ActivityManager.LOCK_TASK_MODE_PINNED) {
            try {
                stopLockTask()
            } catch (_: Exception) {
            }
        }

        if (!dpm.isDeviceOwnerApp(packageName)) return

        if (cfg.lockTaskMode && !store.adminExitActive) {
            val permitted = PolicyEngine.ensureLockTaskAllowlist(this, cfg, false) &&
                dpm.isLockTaskPermitted(packageName)
            // Strictly require isLockTaskPermitted=true; otherwise Android shows the Screen Pinning dialog!
            if (permitted && am.lockTaskModeState != ActivityManager.LOCK_TASK_MODE_LOCKED) {
                try {
                    startLockTask()
                } catch (_: Exception) {
                }
            }
        } else {
            if (am.lockTaskModeState != ActivityManager.LOCK_TASK_MODE_NONE) {
                try {
                    stopLockTask()
                } catch (_: Exception) {
                }
            }
        }
    }

    private fun unlockForAdmin(openAllApps: Boolean) {
        store.adminExitActive = true
        showAllAppsMode = openAllApps
        PolicyEngine.temporarilyUnlockForAdmin(this)
        try {
            stopLockTask()
        } catch (_: Exception) {
        }
        renderUi()
    }

    private fun relockKiosk() {
        store.adminExitActive = false
        showAllAppsMode = false
        appSearchQuery = ""
        allAppsSearch.setText("")
        store.getRemoteConfig()?.let { PolicyEngine.applyConfiguration(this, it, store) }
        enforceLockTaskIfNeeded()
        renderUi()
        Toast.makeText(this, "Киоск-режим восстановлен", Toast.LENGTH_SHORT).show()
    }

    private fun handleSecretAdminTap() {
        val now = System.currentTimeMillis()
        if (now - lastTapMs > 2500L) {
            tapCount = 0
        }
        lastTapMs = now
        tapCount++
        if (tapCount >= 5) {
            tapCount = 0
            showAdminPasswordDialog()
        }
    }

    private fun showAdminPasswordDialog() {
        if (store.adminExitActive) {
            showAdminActionsDialog()
            return
        }

        val expectedPin = store.getRemoteConfig()?.adminPin?.takeIf { it.isNotBlank() } ?: "2580"
        val input = EditText(this).apply {
            hint = "Пароль или PIN разблокировки"
            inputType = InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_VARIATION_PASSWORD
        }

        AlertDialog.Builder(this)
            .setTitle("Разблокировка ТСД")
            .setMessage("Введите пароль из профиля OpenMDM для доступа к Настройкам и всем приложениям.")
            .setView(input)
            .setPositiveButton("Разблокировать") { _, _ ->
                if (input.text.toString().trim() == expectedPin) {
                    showAdminActionsDialog()
                } else {
                    Toast.makeText(this, "Неверный пароль", Toast.LENGTH_SHORT).show()
                }
            }
            .setNegativeButton("Отмена", null)
            .show()
    }

    private fun showAdminActionsDialog() {
        val isOwner = PolicyEngine.isDeviceOwner(this)
        val items = mutableListOf(
            "Разблокировать ТСД и показать ВСЕ приложения",
            "Открыть системные Настройки Android",
            if (ScreenCaptureService.isReady()) "Трансляция экрана (MediaProjection): активна" else "Выдать разрешение на экран и скриншоты",
            if (RemoteControlAccessibilityService.isAvailable()) "Удалённое управление (Accessibility): активно" else "Включить удалённое управление (Accessibility)",
            "Изменить сервер / токен / ID",
            "Принудительная синхронизация",
            "Вернуть блокировку киоска"
        )
        if (isOwner) {
            items.add("Снять Device Owner (для удаления OpenMDM)")
        } else {
            items.add("Удалить OpenMDM (открыть карточку приложения)")
        }

        AlertDialog.Builder(this)
            .setTitle("Меню администратора OpenMDM")
            .setItems(items.toTypedArray()) { _, which ->
                when (which) {
                    0 -> unlockForAdmin(openAllApps = true)
                    1 -> {
                        unlockForAdmin(openAllApps = false)
                        startActivity(Intent(android.provider.Settings.ACTION_SETTINGS))
                    }
                    2 -> {
                        unlockForAdmin(openAllApps = false)
                        ScreenCaptureActivity.requestPermission(this, captureImmediately = false)
                    }
                    3 -> {
                        unlockForAdmin(openAllApps = false)
                        startActivity(Intent(android.provider.Settings.ACTION_ACCESSIBILITY_SETTINGS))
                    }
                    4 -> showServerConfigDialog()
                    5 -> {
                        SyncManager.syncAsync(this) { ok, err ->
                            runOnUiThread {
                                renderUi()
                                enforceLockTaskIfNeeded()
                                Toast.makeText(this, if (ok) "OK" else "Ошибка: $err", Toast.LENGTH_SHORT).show()
                            }
                        }
                    }
                    6 -> relockKiosk()
                    7 -> {
                        if (isOwner) {
                            confirmClearDeviceOwnerDialog()
                        } else {
                            openSelfAppSettings()
                        }
                    }
                }
            }
            .setNegativeButton("Закрыть", null)
            .show()
    }

    private fun confirmClearDeviceOwnerDialog() {
        AlertDialog.Builder(this)
            .setTitle("Снять права Device Owner?")
            .setMessage(
                "Все ограничения киоска будут сняты, а OpenMDM перестанет быть Device Owner. " +
                    "После этого приложение можно удалить через Настройки или adb uninstall без сброса к заводским.\n\n" +
                    "Для повторного включения Device Owner потребуется команда adb или сброс устройства."
            )
            .setPositiveButton("Снять Device Owner") { _, _ ->
                try {
                    stopLockTask()
                } catch (_: Exception) {
                }
                val (ok, msg) = PolicyEngine.clearDeviceOwner(this)
                SyncManager.sendLogAsync(this, if (ok) "WARN" else "ERROR", msg)
                SyncManager.syncAsync(this)
                renderUi()
                if (ok) {
                    AlertDialog.Builder(this)
                        .setTitle("Device Owner снят")
                        .setMessage("Теперь OpenMDM можно удалить в Настройках или командой:\nadb uninstall com.openmdm.launcher")
                        .setPositiveButton("Открыть удаление") { _, _ -> openSelfAppSettings() }
                        .setNegativeButton("Закрыть", null)
                        .show()
                } else {
                    Toast.makeText(this, msg, Toast.LENGTH_LONG).show()
                }
            }
            .setNegativeButton("Отмена", null)
            .show()
    }

    private fun openSelfAppSettings() {
        try {
            val intent = Intent(android.provider.Settings.ACTION_APPLICATION_DETAILS_SETTINGS).apply {
                data = android.net.Uri.parse("package:$packageName")
                addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            }
            startActivity(intent)
        } catch (_: Exception) {
            startActivity(Intent(android.provider.Settings.ACTION_SETTINGS))
        }
    }

    private fun showServerConfigDialog() {
        val box = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(dp(20), dp(12), dp(20), dp(4))
        }
        val urlInput = EditText(this).apply {
            hint = "http://192.168.10.50:7000"
            setText(store.serverUrl)
        }
        val tokenInput = EditText(this).apply {
            hint = "Токен подключения (X-Enrollment-Token)"
            setText(store.enrollmentToken)
        }
        val idInput = EditText(this).apply {
            hint = "ID устройства (например TSD-01)"
            setText(store.deviceId)
        }
        box.addView(urlInput)
        box.addView(tokenInput)
        box.addView(idInput)

        AlertDialog.Builder(this)
            .setTitle("Подключение к OpenMDM")
            .setView(box)
            .setPositiveButton("Сохранить") { _, _ ->
                store.serverUrl = urlInput.text.toString()
                store.enrollmentToken = tokenInput.text.toString()
                store.deviceId = idInput.text.toString()
                store.adminExitActive = false
                showAllAppsMode = false
                renderUi()
                ControlSocketManager.reconnect(applicationContext)
                SyncManager.syncAsync(this) { ok, err ->
                    runOnUiThread {
                        renderUi()
                        enforceLockTaskIfNeeded()
                        Toast.makeText(this, if (ok) "Подключено" else "Ошибка: $err", Toast.LENGTH_SHORT).show()
                    }
                }
            }
            .setNegativeButton("Отмена", null)
            .show()
    }

    private fun dp(value: Int): Int = (value * resources.displayMetrics.density).toInt()
}
