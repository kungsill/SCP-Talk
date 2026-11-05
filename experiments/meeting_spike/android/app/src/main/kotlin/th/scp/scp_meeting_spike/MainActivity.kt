package th.scp.scp_meeting_spike

import io.flutter.embedding.android.FlutterActivity
import io.flutter.embedding.engine.FlutterEngine
import io.flutter.plugin.common.MethodChannel
import android.content.Intent
import android.os.Build

class MainActivity : FlutterActivity() {
    override fun configureFlutterEngine(flutterEngine: FlutterEngine) {
        super.configureFlutterEngine(flutterEngine)
        val channel = MethodChannel(flutterEngine.dartExecutor.binaryMessenger, "scp_meeting_lab/projection")
        ProjectionService.stopped = { channel.invokeMethod("projectionStopped", null) }
        channel.setMethodCallHandler { call, result ->
            when (call.method) {
                "start" -> {
                    ProjectionService.ready = { result.success(null) }
                    val intent = Intent(this, ProjectionService::class.java)
                    if (Build.VERSION.SDK_INT >= 26) startForegroundService(intent) else startService(intent)
                }
                "stop" -> {
                    stopService(Intent(this, ProjectionService::class.java))
                    result.success(null)
                }
                else -> result.notImplemented()
            }
        }
    }
}
