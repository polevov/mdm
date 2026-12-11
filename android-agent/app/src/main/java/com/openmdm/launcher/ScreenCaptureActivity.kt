package com.openmdm.launcher

import android.app.Activity
import android.content.Context
import android.content.Intent
import android.media.projection.MediaProjectionManager
import android.os.Build
import android.os.Bundle

class ScreenCaptureActivity : Activity() {

    private var captureNow = false
    private var startRemote = false

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        @Suppress("DEPRECATION")
        overridePendingTransition(0, 0)
        captureNow = intent.getBooleanExtra(EXTRA_CAPTURE_NOW, false)
        startRemote = intent.getBooleanExtra(EXTRA_START_REMOTE, false)

        val mpm = getSystemService(Context.MEDIA_PROJECTION_SERVICE) as MediaProjectionManager
        @Suppress("DEPRECATION")
        startActivityForResult(mpm.createScreenCaptureIntent(), REQ_CAPTURE)
    }

    @Deprecated("Deprecated in Java")
    override fun onActivityResult(requestCode: Int, resultCode: Int, data: Intent?) {
        super.onActivityResult(requestCode, resultCode, data)
        if (requestCode == REQ_CAPTURE && resultCode == RESULT_OK && data != null) {
            val svc = Intent(this, ScreenCaptureService::class.java).apply {
                putExtra(ScreenCaptureService.EXTRA_RESULT_CODE, resultCode)
                putExtra(ScreenCaptureService.EXTRA_RESULT_DATA, data)
                putExtra(ScreenCaptureService.EXTRA_CAPTURE_NOW, captureNow)
                putExtra(ScreenCaptureService.EXTRA_START_REMOTE, startRemote)
            }
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                startForegroundService(svc)
            } else {
                startService(svc)
            }
        } else {
            SyncManager.sendLogAsync(this, "WARN", "Разрешение MediaProjection отклонено на ТСД")
        }
        try {
            moveTaskToBack(true)
        } catch (_: Exception) {
        }
        finish()
        @Suppress("DEPRECATION")
        overridePendingTransition(0, 0)
    }

    companion object {
        const val EXTRA_CAPTURE_NOW = "captureNow"
        const val EXTRA_START_REMOTE = "startRemote"
        private const val REQ_CAPTURE = 9101

        fun requestPermission(
            context: Context,
            captureImmediately: Boolean = false,
            startRemoteControl: Boolean = false
        ) {
            val intent = Intent(context, ScreenCaptureActivity::class.java).apply {
                addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                putExtra(EXTRA_CAPTURE_NOW, captureImmediately)
                putExtra(EXTRA_START_REMOTE, startRemoteControl)
            }
            context.startActivity(intent)
        }
    }
}
