package th.scp.scp_talk

import android.app.Application
import android.content.Context
import com.google.firebase.FirebaseApp
import com.google.firebase.FirebaseOptions

class ScpApplication : Application() {
    override fun onCreate() {
        super.onCreate()
        val prefs = getSharedPreferences("scp_firebase_options", Context.MODE_PRIVATE)
        val values = listOf("apiKey", "appId", "senderId", "projectId").associateWith { prefs.getString(it, "") ?: "" }
        if (values.values.all { it.isNotEmpty() }) {
            try { initialize(this, values) } catch (_: Exception) { /* Disabled until valid configuration is supplied. */ }
        }
    }
    companion object {
        fun configure(context: Context, values: Map<*, *>) {
            val strings = listOf("apiKey", "appId", "senderId", "projectId").associateWith { values[it] as? String ?: "" }
            require(strings.values.all { it.isNotEmpty() })
            initialize(context, strings)
            val edit = context.getSharedPreferences("scp_firebase_options", Context.MODE_PRIVATE).edit()
            strings.forEach { (k, v) -> edit.putString(k, v) }; edit.apply()
        }
        private fun initialize(context: Context, values: Map<String, String>) {
            if (FirebaseApp.getApps(context).isNotEmpty()) return
            val options = FirebaseOptions.Builder()
                .setApiKey(values.getValue("apiKey")).setApplicationId(values.getValue("appId"))
                .setGcmSenderId(values.getValue("senderId")).setProjectId(values.getValue("projectId")).build()
            FirebaseApp.initializeApp(context, options)
        }
    }
}
