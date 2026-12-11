package com.openmdm.launcher

import android.accessibilityservice.AccessibilityService
import android.accessibilityservice.GestureDescription
import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import android.graphics.Bitmap
import android.graphics.Path
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.util.DisplayMetrics
import android.view.Display
import android.view.WindowManager
import android.view.accessibility.AccessibilityEvent
import android.view.accessibility.AccessibilityNodeInfo
import java.io.ByteArrayOutputStream
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicReference

class RemoteControlAccessibilityService : AccessibilityService() {

    private val mainHandler = Handler(Looper.getMainLooper())

    override fun onServiceConnected() {
        super.onServiceConnected()
        instance = this
        RemoteControlSession.notifyStatusChanged(this)
        SyncManager.sendLogAsync(this, "INFO", "Служба удалённого управления (Accessibility) активна")
    }

    override fun onAccessibilityEvent(event: AccessibilityEvent?) {
        // No passive event scraping needed; service is used purely for admin remote input injection
    }

    override fun onInterrupt() {
        // No-op
    }

    override fun onDestroy() {
        if (instance === this) {
            instance = null
            RemoteControlSession.notifyStatusChanged(this)
        }
        super.onDestroy()
    }

    private fun screenMetrics(): Pair<Float, Float> {
        val wm = getSystemService(Context.WINDOW_SERVICE) as WindowManager
        val dm = DisplayMetrics()
        @Suppress("DEPRECATION")
        wm.defaultDisplay.getRealMetrics(dm)
        return Pair(dm.widthPixels.coerceAtLeast(1).toFloat(), dm.heightPixels.coerceAtLeast(1).toFloat())
    }

    fun performTap(normX: Double, normY: Double) {
        val (w, h) = screenMetrics()
        val x = (normX.coerceIn(0.0, 1.0) * w).toFloat().coerceIn(1f, w - 1f)
        val y = (normY.coerceIn(0.0, 1.0) * h).toFloat().coerceIn(1f, h - 1f)
        mainHandler.post {
            val path = Path().apply { moveTo(x, y) }
            val stroke = GestureDescription.StrokeDescription(path, 0L, 60L)
            val gesture = GestureDescription.Builder().addStroke(stroke).build()
            dispatchGesture(gesture, null, null)
        }
    }

    fun performLongPress(normX: Double, normY: Double, durationMs: Long = 650L) {
        val (w, h) = screenMetrics()
        val x = (normX.coerceIn(0.0, 1.0) * w).toFloat().coerceIn(1f, w - 1f)
        val y = (normY.coerceIn(0.0, 1.0) * h).toFloat().coerceIn(1f, h - 1f)
        val dur = durationMs.coerceIn(250L, 3000L)
        mainHandler.post {
            val path = Path().apply { moveTo(x, y) }
            val stroke = GestureDescription.StrokeDescription(path, 0L, dur)
            val gesture = GestureDescription.Builder().addStroke(stroke).build()
            dispatchGesture(gesture, null, null)
        }
    }

    fun performSwipe(normX1: Double, normY1: Double, normX2: Double, normY2: Double, durationMs: Long = 280L) {
        val (w, h) = screenMetrics()
        val x1 = (normX1.coerceIn(0.0, 1.0) * w).toFloat().coerceIn(1f, w - 1f)
        val y1 = (normY1.coerceIn(0.0, 1.0) * h).toFloat().coerceIn(1f, h - 1f)
        val x2 = (normX2.coerceIn(0.0, 1.0) * w).toFloat().coerceIn(1f, w - 1f)
        val y2 = (normY2.coerceIn(0.0, 1.0) * h).toFloat().coerceIn(1f, h - 1f)
        val dur = durationMs.coerceIn(60L, 2000L)
        mainHandler.post {
            val path = Path().apply {
                moveTo(x1, y1)
                lineTo(x2, y2)
            }
            val stroke = GestureDescription.StrokeDescription(path, 0L, dur)
            val gesture = GestureDescription.Builder().addStroke(stroke).build()
            dispatchGesture(gesture, null, null)
        }
    }

    fun performNavAction(action: String) {
        val globalAction = when (action.uppercase()) {
            "BACK" -> GLOBAL_ACTION_BACK
            "HOME" -> GLOBAL_ACTION_HOME
            "RECENTS" -> GLOBAL_ACTION_RECENTS
            "NOTIFICATIONS" -> GLOBAL_ACTION_NOTIFICATIONS
            "POWER_DIALOG" -> GLOBAL_ACTION_POWER_DIALOG
            else -> return
        }
        mainHandler.post {
            performGlobalAction(globalAction)
        }
    }

    fun inputText(text: String) {
        if (text.isEmpty()) return
        mainHandler.post {
            try {
                val root = rootInActiveWindow
                val focused = root?.findFocus(AccessibilityNodeInfo.FOCUS_INPUT)
                if (focused != null) {
                    val existing = focused.text?.toString() ?: ""
                    val args = Bundle().apply {
                        putCharSequence(
                            AccessibilityNodeInfo.ACTION_ARGUMENT_SET_TEXT_CHARSEQUENCE,
                            existing + text
                        )
                    }
                    val ok = focused.performAction(AccessibilityNodeInfo.ACTION_SET_TEXT, args)
                    if (!ok) {
                        val cm = getSystemService(Context.CLIPBOARD_SERVICE) as ClipboardManager
                        cm.setPrimaryClip(ClipData.newPlainText("openmdm", text))
                        focused.performAction(AccessibilityNodeInfo.ACTION_PASTE)
                    }
                }
            } catch (_: Exception) {
            }
        }
    }

    companion object {
        @Volatile
        var instance: RemoteControlAccessibilityService? = null
            private set

        fun isAvailable(): Boolean = instance != null

        fun captureScreenshotJpeg(maxWidth: Int = 1080, quality: Int = 82): ByteArray? {
            if (Build.VERSION.SDK_INT < Build.VERSION_CODES.R) return null
            if (Looper.myLooper() == Looper.getMainLooper()) return null
            val service = instance ?: return null

            val latch = CountDownLatch(1)
            val resultRef = AtomicReference<ByteArray?>(null)
            try {
                service.takeScreenshot(
                    Display.DEFAULT_DISPLAY,
                    service.mainExecutor,
                    object : TakeScreenshotCallback {
                        override fun onSuccess(screenshot: ScreenshotResult) {
                            try {
                                val hwBuf = screenshot.hardwareBuffer
                                val colorSpace = screenshot.colorSpace
                                val hwBmp = Bitmap.wrapHardwareBuffer(hwBuf, colorSpace)
                                hwBuf.close()
                                if (hwBmp != null) {
                                    val swBmp = hwBmp.copy(Bitmap.Config.ARGB_8888, false)
                                    hwBmp.recycle()
                                    if (swBmp != null) {
                                        val clampedMax = maxWidth.coerceIn(320, 1440)
                                        val finalBmp = if (swBmp.width > clampedMax) {
                                            val scale = clampedMax.toFloat() / swBmp.width
                                            val scaledH = (swBmp.height * scale).toInt().coerceAtLeast(1)
                                            Bitmap.createScaledBitmap(swBmp, clampedMax, scaledH, true).also {
                                                if (it !== swBmp) swBmp.recycle()
                                            }
                                        } else {
                                            swBmp
                                        }
                                        val out = ByteArrayOutputStream()
                                        finalBmp.compress(Bitmap.CompressFormat.JPEG, quality.coerceIn(25, 95), out)
                                        finalBmp.recycle()
                                        resultRef.set(out.toByteArray())
                                    }
                                }
                            } catch (_: Exception) {
                            } finally {
                                latch.countDown()
                            }
                        }

                        override fun onFailure(errorCode: Int) {
                            latch.countDown()
                        }
                    }
                )
            } catch (_: Exception) {
                return null
            }

            latch.await(3, TimeUnit.SECONDS)
            return resultRef.get()
        }
    }
}
