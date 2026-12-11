package com.openmdm.launcher

import android.app.Activity
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.Service
import android.content.Context
import android.content.Intent
import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.PixelFormat
import android.hardware.display.DisplayManager
import android.hardware.display.VirtualDisplay
import android.media.ImageReader
import android.media.projection.MediaProjection
import android.media.projection.MediaProjectionManager
import android.os.Build
import android.os.Handler
import android.os.HandlerThread
import android.os.IBinder
import android.os.Looper
import android.util.DisplayMetrics
import android.view.WindowManager
import java.io.ByteArrayOutputStream
import java.lang.ref.WeakReference
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicReference

class ScreenCaptureService : Service() {

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        runningService = this
        startForeground(NOTIFICATION_ID, buildNotification())

        val resultCode = intent?.getIntExtra(EXTRA_RESULT_CODE, Activity.RESULT_CANCELED)
            ?: Activity.RESULT_CANCELED
        val resultData: Intent? = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            intent?.getParcelableExtra(EXTRA_RESULT_DATA, Intent::class.java)
        } else {
            @Suppress("DEPRECATION")
            intent?.getParcelableExtra(EXTRA_RESULT_DATA)
        }
        val captureNow = intent?.getBooleanExtra(EXTRA_CAPTURE_NOW, false) ?: false
        val startRemote = intent?.getBooleanExtra(EXTRA_START_REMOTE, false) ?: false

        if (resultCode == Activity.RESULT_OK && resultData != null) {
            try {
                cancelPendingAction()
                stopLiveStream()
                try {
                    projection?.stop()
                } catch (_: Exception) {
                }
                val mpm = getSystemService(Context.MEDIA_PROJECTION_SERVICE) as MediaProjectionManager
                projection = mpm.getMediaProjection(resultCode, resultData)
                SyncManager.sendLogAsync(this, "INFO", "Разрешение на скриншоты и удалённое управление активно")

                val appCtx = applicationContext
                if (startRemote) {
                    val runnable = Runnable {
                        pendingAction = null
                        if (projection != null) {
                            RemoteControlSession.onMediaProjectionReady(appCtx)
                        }
                    }
                    pendingAction = runnable
                    mainHandler.postDelayed(runnable, 150L)
                } else if (captureNow) {
                    val runnable = Runnable {
                        pendingAction = null
                        SyncManager.captureAndUploadScreenshotAsync(appCtx) {
                            if (!RemoteControlSession.isActive()) {
                                stopProjectionAndService(appCtx)
                            }
                        }
                    }
                    pendingAction = runnable
                    mainHandler.postDelayed(runnable, 350L)
                }
            } catch (e: Exception) {
                SyncManager.sendLogAsync(this, "ERROR", "MediaProjection init: ${e.message}")
                stopForegroundAndSelf()
            }
        } else {
            stopForegroundAndSelf()
        }

        return START_NOT_STICKY
    }

    private fun stopForegroundAndSelf() {
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.N) {
                stopForeground(STOP_FOREGROUND_REMOVE)
            } else {
                @Suppress("DEPRECATION")
                stopForeground(true)
            }
        } catch (_: Exception) {
        }
        try {
            stopSelf()
        } catch (_: Exception) {
        }
    }

    override fun onDestroy() {
        cancelPendingAction()
        stopLiveStream()
        try {
            projection?.stop()
        } catch (_: Exception) {
        }
        projection = null
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.N) {
                stopForeground(STOP_FOREGROUND_REMOVE)
            } else {
                @Suppress("DEPRECATION")
                stopForeground(true)
            }
        } catch (_: Exception) {
        }
        if (runningService === this) {
            runningService = null
        }
        super.onDestroy()
    }

    private fun buildNotification(): Notification {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            val channel = NotificationChannel(
                CHANNEL_ID,
                "OpenMDM Screen Capture",
                NotificationManager.IMPORTANCE_MIN
            )
            val nm = getSystemService(NotificationManager::class.java)
            nm.createNotificationChannel(channel)
            return Notification.Builder(this, CHANNEL_ID)
                .setContentTitle("OpenMDM")
                .setContentText("Служба управления экраном активна")
                .setSmallIcon(android.R.drawable.ic_menu_camera)
                .build()
        }
        @Suppress("DEPRECATION")
        return Notification.Builder(this)
            .setContentTitle("OpenMDM")
            .setContentText("Служба управления экраном активна")
            .setSmallIcon(android.R.drawable.ic_menu_camera)
            .build()
    }

    companion object {
        const val EXTRA_RESULT_CODE = "resultCode"
        const val EXTRA_RESULT_DATA = "resultData"
        const val EXTRA_CAPTURE_NOW = "captureNow"
        const val EXTRA_START_REMOTE = "startRemote"
        private const val CHANNEL_ID = "openmdm_screen_capture"
        private const val NOTIFICATION_ID = 4102

        private val mainHandler = Handler(Looper.getMainLooper())

        @Volatile
        private var pendingAction: Runnable? = null

        @Volatile
        private var runningService: ScreenCaptureService? = null

        @Volatile
        private var projection: MediaProjection? = null

        @Volatile
        private var activeActivityRef: WeakReference<Activity>? = null

        private val streamActive = AtomicBoolean(false)
        @Volatile
        private var liveVirtualDisplay: VirtualDisplay? = null
        @Volatile
        private var liveImageReader: ImageReader? = null
        @Volatile
        private var liveThread: HandlerThread? = null

        private fun cancelPendingAction() {
            val pending = pendingAction
            pendingAction = null
            if (pending != null) {
                mainHandler.removeCallbacks(pending)
            }
        }

        fun isReady(): Boolean = projection != null

        fun stopProjectionAndService(context: Context? = null) {
            cancelPendingAction()
            stopLiveStream()
            val mp = projection
            projection = null
            try {
                mp?.stop()
            } catch (_: Exception) {
            }
            mainHandler.post {
                try {
                    runningService?.stopForegroundAndSelf()
                } catch (_: Exception) {
                }
                val ctx = context?.applicationContext ?: runningService?.applicationContext
                if (ctx != null) {
                    try {
                        ctx.stopService(Intent(ctx, ScreenCaptureService::class.java))
                    } catch (_: Exception) {
                    }
                }
            }
        }

        fun setActiveActivity(activity: Activity?) {
            activeActivityRef = if (activity != null) WeakReference(activity) else null
        }

        fun getDisplayDimensions(context: Context): Pair<Int, Int> {
            val wm = context.getSystemService(Context.WINDOW_SERVICE) as WindowManager
            val metrics = DisplayMetrics()
            @Suppress("DEPRECATION")
            wm.defaultDisplay.getRealMetrics(metrics)
            return Pair(metrics.widthPixels.coerceAtLeast(320), metrics.heightPixels.coerceAtLeast(320))
        }

        fun startLiveStream(
            context: Context,
            maxWidth: Int,
            jpegQuality: Int,
            fps: Int,
            onFrame: (ByteArray) -> Unit
        ) {
            stopLiveStream()
            streamActive.set(true)

            val minFrameIntervalMs = (1000L / fps.coerceIn(1, 10)).coerceAtLeast(100L)
            val mp = projection
            if (mp != null) {
                val (rawWidth, rawHeight) = getDisplayDimensions(context)
                val wm = context.getSystemService(Context.WINDOW_SERVICE) as WindowManager
                val metrics = DisplayMetrics()
                @Suppress("DEPRECATION")
                wm.defaultDisplay.getRealMetrics(metrics)

                val clampedMax = maxWidth.coerceIn(320, 1080)
                val scale = if (rawWidth > clampedMax) clampedMax.toFloat() / rawWidth else 1f
                val width = ((rawWidth * scale).toInt() and 0xFFFE).coerceAtLeast(320)
                val height = ((rawHeight * scale).toInt() and 0xFFFE).coerceAtLeast(320)
                val density = metrics.densityDpi

                val thread = HandlerThread("openmdm-live-stream").apply { start() }
                val handler = Handler(thread.looper)
                val reader = ImageReader.newInstance(width, height, PixelFormat.RGBA_8888, 2)
                liveThread = thread
                liveImageReader = reader

                var lastSentAt = 0L
                reader.setOnImageAvailableListener({ r ->
                    if (!streamActive.get()) return@setOnImageAvailableListener
                    val image = r.acquireLatestImage() ?: return@setOnImageAvailableListener
                    try {
                        val now = System.currentTimeMillis()
                        if (now - lastSentAt < minFrameIntervalMs) return@setOnImageAvailableListener
                        lastSentAt = now

                        val plane = image.planes[0]
                        val buffer = plane.buffer
                        val pixelStride = plane.pixelStride
                        val rowStride = plane.rowStride
                        val rowPadding = rowStride - pixelStride * width
                        val paddedWidth = width + rowPadding / pixelStride

                        val fullBmp = Bitmap.createBitmap(paddedWidth, height, Bitmap.Config.ARGB_8888)
                        fullBmp.copyPixelsFromBuffer(buffer)
                        val cropped = Bitmap.createBitmap(fullBmp, 0, 0, width, height)
                        fullBmp.recycle()

                        val out = ByteArrayOutputStream()
                        cropped.compress(Bitmap.CompressFormat.JPEG, jpegQuality.coerceIn(25, 90), out)
                        cropped.recycle()
                        onFrame(out.toByteArray())
                    } catch (_: Exception) {
                    } finally {
                        image.close()
                    }
                }, handler)

                try {
                    liveVirtualDisplay = mp.createVirtualDisplay(
                        "OpenMDM-RemoteStream",
                        width,
                        height,
                        density,
                        DisplayManager.VIRTUAL_DISPLAY_FLAG_AUTO_MIRROR,
                        reader.surface,
                        null,
                        handler
                    )
                } catch (_: Exception) {
                    stopLiveStream()
                }
            } else {
                // Fallback polling while MediaProjection initializes (Accessibility full screen on Android 11+, or launcher view)
                val thread = HandlerThread("openmdm-live-fallback").apply { start() }
                val handler = Handler(thread.looper)
                liveThread = thread
                val clampedMax = maxWidth.coerceIn(320, 1080)
                val q = jpegQuality.coerceIn(25, 90)
                val pump = object : Runnable {
                    override fun run() {
                        if (!streamActive.get()) return
                        val jpg = RemoteControlAccessibilityService.captureScreenshotJpeg(clampedMax, q)
                            ?: captureFallbackViewJpeg(q)
                        if (jpg != null) onFrame(jpg)
                        if (streamActive.get()) {
                            handler.postDelayed(this, minFrameIntervalMs.coerceAtLeast(350L))
                        }
                    }
                }
                handler.post(pump)
            }
        }

        fun stopLiveStream() {
            streamActive.set(false)
            try {
                liveVirtualDisplay?.release()
            } catch (_: Exception) {
            }
            liveVirtualDisplay = null
            try {
                liveImageReader?.close()
            } catch (_: Exception) {
            }
            liveImageReader = null
            try {
                liveThread?.quitSafely()
            } catch (_: Exception) {
            }
            liveThread = null
        }

        fun captureScreenJpeg(context: Context): ByteArray? {
            val mp = projection ?: return null
            val wm = context.getSystemService(Context.WINDOW_SERVICE) as WindowManager
            val metrics = DisplayMetrics()
            @Suppress("DEPRECATION")
            wm.defaultDisplay.getRealMetrics(metrics)

            val rawWidth = metrics.widthPixels.coerceAtLeast(320)
            val rawHeight = metrics.heightPixels.coerceAtLeast(320)
            val scale = if (rawWidth > 1080) 1080f / rawWidth else 1f
            val width = (rawWidth * scale).toInt().coerceAtLeast(320)
            val height = (rawHeight * scale).toInt().coerceAtLeast(320)
            val density = metrics.densityDpi

            val thread = HandlerThread("openmdm-shot").apply { start() }
            val handler = Handler(thread.looper)
            val latch = CountDownLatch(1)
            val resultRef = AtomicReference<ByteArray?>(null)

            val reader = ImageReader.newInstance(width, height, PixelFormat.RGBA_8888, 2)
            val virtualDisplay = try {
                mp.createVirtualDisplay(
                    "OpenMDM-Screenshot",
                    width,
                    height,
                    density,
                    DisplayManager.VIRTUAL_DISPLAY_FLAG_AUTO_MIRROR,
                    reader.surface,
                    null,
                    handler
                )
            } catch (_: Exception) {
                reader.close()
                thread.quitSafely()
                return null
            }

            reader.setOnImageAvailableListener({ r ->
                if (resultRef.get() != null) return@setOnImageAvailableListener
                val image = r.acquireLatestImage() ?: return@setOnImageAvailableListener
                try {
                    val plane = image.planes[0]
                    val buffer = plane.buffer
                    val pixelStride = plane.pixelStride
                    val rowStride = plane.rowStride
                    val rowPadding = rowStride - pixelStride * width
                    val paddedWidth = width + rowPadding / pixelStride

                    val fullBmp = Bitmap.createBitmap(paddedWidth, height, Bitmap.Config.ARGB_8888)
                    fullBmp.copyPixelsFromBuffer(buffer)
                    val cropped = Bitmap.createBitmap(fullBmp, 0, 0, width, height)
                    fullBmp.recycle()

                    val out = ByteArrayOutputStream()
                    cropped.compress(Bitmap.CompressFormat.JPEG, 82, out)
                    cropped.recycle()
                    resultRef.set(out.toByteArray())
                } catch (_: Exception) {
                } finally {
                    image.close()
                    latch.countDown()
                }
            }, handler)

            latch.await(3, TimeUnit.SECONDS)

            try {
                virtualDisplay?.release()
            } catch (_: Exception) {
            }
            try {
                reader.close()
            } catch (_: Exception) {
            }
            thread.quitSafely()

            return resultRef.get()
        }

        fun captureFallbackViewJpeg(quality: Int = 82): ByteArray? {
            val activity = activeActivityRef?.get() ?: return null
            if (activity.isFinishing || activity.isDestroyed) return null

            val latch = CountDownLatch(1)
            val resultRef = AtomicReference<ByteArray?>(null)
            Handler(Looper.getMainLooper()).post {
                try {
                    val root = activity.window?.decorView?.rootView
                    if (root != null && root.width > 0 && root.height > 0) {
                        val bmp = Bitmap.createBitmap(root.width, root.height, Bitmap.Config.ARGB_8888)
                        val canvas = Canvas(bmp)
                        root.draw(canvas)
                        val out = ByteArrayOutputStream()
                        bmp.compress(Bitmap.CompressFormat.JPEG, quality, out)
                        bmp.recycle()
                        resultRef.set(out.toByteArray())
                    }
                } catch (_: Exception) {
                } finally {
                    latch.countDown()
                }
            }
            latch.await(2, TimeUnit.SECONDS)
            return resultRef.get()
        }
    }
}
