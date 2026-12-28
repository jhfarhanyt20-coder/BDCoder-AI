package ai.bdcoder.remote

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.os.Build
import android.os.IBinder

/** Keeps the connection open while BDCoder works, so "done" and questions arrive with the screen off. */
class WorkingService : Service() {
    override fun onBind(intent: Intent?): IBinder? = null

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        channel(this, WORKING, "Working", NotificationManager.IMPORTANCE_LOW)
        val note = Notification.Builder(this, WORKING)
            .setSmallIcon(R.drawable.ic_note)
            .setContentTitle(intent?.getStringExtra("title") ?: "BDCoder")
            .setContentText(intent?.getStringExtra("text") ?: "")
            .setContentIntent(open(this, null))
            .setOngoing(true)
            .build()
        try {
            if (Build.VERSION.SDK_INT >= 29) startForeground(1, note, ServiceInfo.FOREGROUND_SERVICE_TYPE_CONNECTED_DEVICE)
            else startForeground(1, note)
        } catch (_: Exception) { stopSelf() }
        shown = true
        if (!wanted) stopSelf(startId)
        return START_NOT_STICKY
    }

    override fun onDestroy() { shown = false; super.onDestroy() }

    companion object {
        // Android closes the whole app when a started service is stopped before it could
        // show its notification: then the service stops itself, right after showing it.
        private var wanted = false
        private var shown = false

        fun start(c: Context, service: Intent) { wanted = true; c.startForegroundService(service) }
        fun stop(c: Context) { wanted = false; if (shown) c.stopService(Intent(c, WorkingService::class.java)) }

        const val WORKING = "working"
        const val NEWS = "news"

        fun channel(c: Context, id: String, name: String, level: Int) {
            c.getSystemService(NotificationManager::class.java).createNotificationChannel(NotificationChannel(id, name, level))
        }

        /** Opens the app; chat = the chat to show (what the page gave with the notice). */
        fun open(c: Context, chat: String?): PendingIntent = PendingIntent.getActivity(
            c, chat?.hashCode() ?: 0,
            Intent(c, MainActivity::class.java).putExtra("chat", chat).addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP),
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
        )
    }
}
