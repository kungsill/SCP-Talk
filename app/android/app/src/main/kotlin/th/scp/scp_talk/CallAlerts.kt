package th.scp.scp_talk

import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.media.AudioAttributes
import android.media.Ringtone
import android.media.RingtoneManager
import android.os.Build
import android.os.VibrationEffect
import android.os.Vibrator
import androidx.core.app.NotificationCompat

/** The phone's ringtone and vibration while the incoming call screen shows. */
object CallRinger {
    private var tone: Ringtone? = null
    private var vibrator: Vibrator? = null

    fun start(context: Context) {
        stop()
        try {
            val uri = RingtoneManager.getActualDefaultRingtoneUri(context, RingtoneManager.TYPE_RINGTONE)
                ?: RingtoneManager.getDefaultUri(RingtoneManager.TYPE_RINGTONE)
            tone = RingtoneManager.getRingtone(context, uri)?.also {
                it.audioAttributes = AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_NOTIFICATION_RINGTONE)
                    .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION).build()
                if (Build.VERSION.SDK_INT >= 28) it.isLooping = true
                it.play()
            }
        } catch (_: Exception) { /* silent phone or no ringtone: the screen still shows */ }
        try {
            @Suppress("DEPRECATION")
            val v = context.getSystemService(Context.VIBRATOR_SERVICE) as? Vibrator
            vibrator = v
            val pattern = longArrayOf(0, 800, 800)
            if (Build.VERSION.SDK_INT >= 26) v?.vibrate(VibrationEffect.createWaveform(pattern, 0))
            else @Suppress("DEPRECATION") v?.vibrate(pattern, 0)
        } catch (_: Exception) {}
    }

    fun stop() {
        try { tone?.stop() } catch (_: Exception) {}
        try { vibrator?.cancel() } catch (_: Exception) {}
        tone = null
        vibrator = null
    }
}

/** "Incoming call" notification for when the app is closed or in the background. */
object CallNotifier {
    private const val CHANNEL = "calls"

    private fun id(callId: String) = 0x5C0000 + (callId.hashCode() and 0xFFFF)

    fun show(context: Context, callId: String, video: Boolean) {
        val nm = context.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
        if (Build.VERSION.SDK_INT >= 26 && nm.getNotificationChannel(CHANNEL) == null) {
            val ch = NotificationChannel(CHANNEL, "สายเรียกเข้า", NotificationManager.IMPORTANCE_HIGH)
            ch.setSound(
                RingtoneManager.getDefaultUri(RingtoneManager.TYPE_RINGTONE),
                AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_NOTIFICATION_RINGTONE).build(),
            )
            ch.enableVibration(true)
            ch.vibrationPattern = longArrayOf(0, 800, 800)
            nm.createNotificationChannel(ch)
        }
        val open = Intent(context, MainActivity::class.java).apply {
            putExtra("callId", callId)
            addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP)
        }
        val pi = PendingIntent.getActivity(context, id(callId), open, PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE)
        // Never names: the person and chat are shown only inside the app.
        val n = NotificationCompat.Builder(context, CHANNEL)
            .setSmallIcon(R.mipmap.ic_launcher)
            .setContentTitle(if (video) "วิดีโอคอลเข้า" else "สายเรียกเข้า")
            .setContentText("SCP Talk · แตะเพื่อรับสาย")
            .setCategory(NotificationCompat.CATEGORY_CALL)
            .setPriority(NotificationCompat.PRIORITY_MAX)
            .setSound(RingtoneManager.getDefaultUri(RingtoneManager.TYPE_RINGTONE))
            .setContentIntent(pi)
            .setFullScreenIntent(pi, true)
            .setAutoCancel(true)
            .setOngoing(true)
            .setTimeoutAfter(45_000)
            .build()
        n.flags = n.flags or android.app.Notification.FLAG_INSISTENT
        try { nm.notify(id(callId), n) } catch (_: SecurityException) { /* notifications not allowed */ }
    }

    fun cancel(context: Context, callId: String) {
        (context.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager).cancel(id(callId))
    }
}
