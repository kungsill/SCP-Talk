package th.scp.scp_talk

import io.flutter.embedding.android.FlutterFragmentActivity
import io.flutter.embedding.engine.FlutterEngine
import io.flutter.plugin.common.MethodChannel
import android.content.Intent
import android.os.Build
import android.os.Bundle
import android.view.WindowManager
import com.google.firebase.messaging.FirebaseMessaging

class MainActivity : FlutterFragmentActivity() {
    companion object { @Volatile var visible = false }
    private var pushChannel: MethodChannel? = null
    private var pendingTarget: String? = null
    override fun configureFlutterEngine(flutterEngine: FlutterEngine) {
        super.configureFlutterEngine(flutterEngine)
        pendingTarget = targetOf(intent)
        val channel = MethodChannel(flutterEngine.dartExecutor.binaryMessenger, "th.scp.talk/push")
        pushChannel = channel
        ScpMessagingService.channel = channel
        MethodChannel(flutterEngine.dartExecutor.binaryMessenger, "th.scp.talk/ring").setMethodCallHandler { call, result ->
            when (call.method) {
                "start" -> { CallRinger.start(applicationContext); result.success(null) }
                "stop" -> { CallRinger.stop(); showOverLockScreen(false); result.success(null) }
                "clear" -> { (call.arguments as? String)?.let { CallNotifier.cancel(applicationContext, it) }; result.success(null) }
                "inCall" -> {
                    val video = call.arguments == true
                    CallOngoingService.start(applicationContext, video)
                    // Video calls keep the screen on; voice calls may turn it off at the ear.
                    if (video) window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
                    result.success(null)
                }
                "callEnded" -> {
                    CallOngoingService.stop(applicationContext)
                    window.clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
                    result.success(null)
                }
                else -> result.notImplemented()
            }
        }
        channel.setMethodCallHandler { call, result ->
            try {
                when (call.method) {
                    "initialize" -> {
                        val values = call.arguments as? Map<*, *> ?: error("Missing configuration")
                        ScpApplication.configure(applicationContext, values)
                        result.success(null)
                    }
                    "initialTarget" -> { result.success(pendingTarget); pendingTarget = null }
                    "getToken" -> FirebaseMessaging.getInstance().token.addOnCompleteListener { task ->
                        if (task.isSuccessful) result.success(task.result) else result.error("token_failed", "FCM token unavailable", null)
                    }
                    "deleteToken" -> FirebaseMessaging.getInstance().deleteToken().addOnCompleteListener { task ->
                        if (task.isSuccessful) result.success(null) else result.error("token_failed", "FCM token deletion failed", null)
                    }
                    else -> result.notImplemented()
                }
            } catch (_: Exception) { result.error("push_unavailable", "Push configuration unavailable", null) }
        }
    }
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        if (intent?.getStringExtra("callId") != null) showOverLockScreen(true)
    }
    override fun onResume() { super.onResume(); visible = true }
    override fun onPause() { visible = false; super.onPause() }
    /** Only an incoming call may show the app over the lock screen and wake it. */
    private fun showOverLockScreen(on: Boolean) {
        if (Build.VERSION.SDK_INT >= 27) {
            setShowWhenLocked(on)
            setTurnScreenOn(on)
        } else {
            @Suppress("DEPRECATION")
            val flags = WindowManager.LayoutParams.FLAG_SHOW_WHEN_LOCKED or WindowManager.LayoutParams.FLAG_TURN_SCREEN_ON
            if (on) window.addFlags(flags) else window.clearFlags(flags)
        }
    }
    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        setIntent(intent)
        if (intent.getStringExtra("callId") != null) showOverLockScreen(true)
        targetOf(intent)?.let { pushChannel?.invokeMethod("opened", it) }
    }
    private fun targetOf(intent: Intent?): String? {
        val conv = intent?.getStringExtra("conversationId")
        val meeting = intent?.getStringExtra("meetingId")
        val call = intent?.getStringExtra("callId")
        return if (call != null) "call:$call" else if (conv != null) "conv:$conv" else if (meeting != null) "meeting:$meeting" else null
    }
    override fun onDestroy() {
        if (ScpMessagingService.channel === pushChannel) ScpMessagingService.channel = null
        pushChannel = null
        super.onDestroy()
    }
}
