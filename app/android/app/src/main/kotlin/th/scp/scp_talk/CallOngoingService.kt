package th.scp.scp_talk

import android.Manifest
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.content.pm.ServiceInfo
import android.net.wifi.WifiManager
import android.os.Build
import android.os.IBinder
import androidx.core.app.NotificationCompat
import androidx.core.content.ContextCompat

/**
 * Runs while the call screen is open. Without it Android silences the
 * microphone as soon as the screen locks or the person switches apps (Android
 * 11+ only lets a foreground service record in the background), so the other
 * side hears the call cut in and out. It also keeps Wi-Fi out of power saving,
 * which otherwise makes the sound choppy while the screen is off.
 */
class CallOngoingService : Service() {
    companion object {
        private const val CHANNEL = "call_ongoing"
        private const val ID = 0x5C1000

        fun start(context: Context, video: Boolean) {
            val i = Intent(context, CallOngoingService::class.java).putExtra("video", video)
            try { ContextCompat.startForegroundService(context, i) } catch (_: Exception) { /* not allowed now: the call still runs while the screen is on */ }
        }

        fun stop(context: Context) {
            context.stopService(Intent(context, CallOngoingService::class.java))
        }
    }

    private var wifiLock: WifiManager.WifiLock? = null

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        val video = intent?.getBooleanExtra("video", false) == true
        val nm = getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
        if (Build.VERSION.SDK_INT >= 26 && nm.getNotificationChannel(CHANNEL) == null) {
            nm.createNotificationChannel(NotificationChannel(CHANNEL, "กำลังโทร", NotificationManager.IMPORTANCE_LOW))
        }
        val open = Intent(this, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP)
        val pi = PendingIntent.getActivity(this, ID, open, PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE)
        val n = NotificationCompat.Builder(this, CHANNEL)
            .setSmallIcon(R.mipmap.ic_launcher)
            .setContentTitle(if (video) "กำลังวิดีโอคอล" else "กำลังโทร")
            .setContentText("SCP Talk · แตะเพื่อกลับไปที่สาย")
            .setCategory(NotificationCompat.CATEGORY_CALL)
            .setOngoing(true)
            .setContentIntent(pi)
            .build()
        try {
            if (Build.VERSION.SDK_INT >= 30) {
                // Android 14 refuses a type whose permission is not granted yet.
                var type = 0
                if (granted(Manifest.permission.RECORD_AUDIO)) type = type or ServiceInfo.FOREGROUND_SERVICE_TYPE_MICROPHONE
                if (video && granted(Manifest.permission.CAMERA)) type = type or ServiceInfo.FOREGROUND_SERVICE_TYPE_CAMERA
                if (type == 0) { stopSelf(); return START_NOT_STICKY }
                startForeground(ID, n, type)
            } else {
                startForeground(ID, n)
            }
        } catch (_: Exception) {
            stopSelf()
            return START_NOT_STICKY
        }
        holdWifi()
        return START_NOT_STICKY
    }

    private fun granted(p: String) = ContextCompat.checkSelfPermission(this, p) == PackageManager.PERMISSION_GRANTED

    private fun holdWifi() {
        if (wifiLock != null) return
        try {
            val wm = applicationContext.getSystemService(Context.WIFI_SERVICE) as WifiManager
            @Suppress("DEPRECATION")
            val mode = if (Build.VERSION.SDK_INT >= 29) WifiManager.WIFI_MODE_FULL_LOW_LATENCY else WifiManager.WIFI_MODE_FULL_HIGH_PERF
            wifiLock = wm.createWifiLock(mode, "scptalk:call").apply { setReferenceCounted(false); acquire() }
        } catch (_: Exception) {}
    }

    // Swiping the app away ends the call page, so end this too.
    override fun onTaskRemoved(rootIntent: Intent?) {
        stopSelf()
        super.onTaskRemoved(rootIntent)
    }

    override fun onDestroy() {
        try { wifiLock?.release() } catch (_: Exception) {}
        wifiLock = null
        super.onDestroy()
    }
}
