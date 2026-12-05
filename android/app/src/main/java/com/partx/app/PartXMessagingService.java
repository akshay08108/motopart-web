package com.partx.app;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.os.Build;
import androidx.core.app.NotificationCompat;
import com.google.firebase.messaging.FirebaseMessagingService;
import com.google.firebase.messaging.RemoteMessage;
import java.util.Map;
import java.util.Objects;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

public class PartXMessagingService extends FirebaseMessagingService {
    static final String OPEN_ORDER = "com.partx.app.OPEN_NOTIFICATION_ORDER";
    static final String TOKEN_CHANGED = "com.partx.app.PUSH_TOKEN_CHANGED";
    private static final Pattern ORDER_LINK = Pattern.compile("/orders/([A-Za-z0-9_-]{1,80})");

    private static SharedPreferences preferences(Context context) {
        return context.getSharedPreferences("partx_push", Context.MODE_PRIVATE);
    }

    static synchronized void setRecipient(Context context, String userId) {
        SharedPreferences prefs = preferences(context);
        if (Objects.equals(userId, prefs.getString("userId", null))) return;
        prefs.edit().putString("userId", userId).apply();
        context.getSystemService(NotificationManager.class).cancelAll();
    }

    static synchronized void clearRecipientUnless(Context context, String userId) {
        if (!Objects.equals(userId, preferences(context).getString("userId", null))) {
            setRecipient(context, null);
        }
    }

    @Override
    public void onNewToken(String token) {
        // An active WebView can update Firestore now. A closed app reconciles on its next launch.
        sendBroadcast(new Intent(TOKEN_CHANGED).setPackage(getPackageName()));
    }

    @Override
    public void onMessageReceived(RemoteMessage message) {
        synchronized (PartXMessagingService.class) {
            Map<String, String> data = message.getData();
            String userId = preferences(this).getString("userId", null);
            if (userId == null || !userId.equals(data.get("userId"))) return;
            String title = data.get("title");
            String body = data.get("body");
            NotificationManager manager = getSystemService(NotificationManager.class);
            if (title == null || body == null || !manager.areNotificationsEnabled()) return;

            boolean rider = "com.partx.rider".equals(getPackageName());
            String channelId = rider ? "partx_rider_assignments" : "partx_order_updates";
            if (Build.VERSION.SDK_INT >= 26) {
                manager.createNotificationChannel(new NotificationChannel(channelId,
                    rider ? "PartX rider assignments" : "PartX order updates", NotificationManager.IMPORTANCE_HIGH));
            }
            String tag = data.getOrDefault("tag", "order");
            Intent open = new Intent(this, MainActivity.class).setFlags(Intent.FLAG_ACTIVITY_CLEAR_TOP | Intent.FLAG_ACTIVITY_SINGLE_TOP);
            Matcher link = ORDER_LINK.matcher(data.getOrDefault("link", ""));
            if (link.matches()) {
                open.setAction(OPEN_ORDER).putExtra("orderId", link.group(1)).putExtra("userId", userId);
            }
            PendingIntent tap = PendingIntent.getActivity(this, tag.hashCode(), open, PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
            Notification details = new NotificationCompat.Builder(this, channelId)
                .setSmallIcon(R.drawable.ic_notification_partx)
                .setContentTitle(title)
                .setContentText(body)
                .setStyle(new NotificationCompat.BigTextStyle().bigText(body))
                .setVisibility(NotificationCompat.VISIBILITY_PRIVATE)
                .setPriority(NotificationCompat.PRIORITY_HIGH)
                .setDefaults(Notification.DEFAULT_SOUND)
                .setContentIntent(tap)
                .setAutoCancel(true)
                .build();
            manager.notify(tag, 1, details);
        }
    }
}
