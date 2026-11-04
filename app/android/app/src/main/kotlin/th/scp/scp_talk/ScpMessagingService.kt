package th.scp.scp_talk

import android.os.Handler
import android.os.Looper
import com.google.firebase.messaging.FirebaseMessagingService
import com.google.firebase.messaging.RemoteMessage
import io.flutter.plugin.common.MethodChannel

class ScpMessagingService : FirebaseMessagingService() {
    companion object { var channel: MethodChannel? = null }
    override fun onNewToken(token: String) {
        Handler(Looper.getMainLooper()).post { channel?.invokeMethod("token", token) }
    }
    override fun onMessageReceived(message: RemoteMessage) {
        // Foreground messages are displayed by the authenticated WebSocket path.
        // Android displays notification payloads itself when the app is backgrounded.
    }
}
