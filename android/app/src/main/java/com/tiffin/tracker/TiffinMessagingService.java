package com.tiffin.tracker;

import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.graphics.Color;
import android.media.RingtoneManager;
import android.net.Uri;
import android.os.Build;
import android.util.Log;

import androidx.annotation.NonNull;
import androidx.core.app.NotificationCompat;

import com.google.firebase.messaging.FirebaseMessagingService;
import com.google.firebase.messaging.RemoteMessage;

import java.util.Map;

/**
 * TiffinMessagingService — Native Android FCM receiver that works in ALL app states:
 *   • Foreground (app is active on screen)
 *   • Background (app is minimized / home button pressed)
 *   • Killed (app swiped away from recents / force stopped)
 *
 * This service is woken by the Android system whenever an FCM message arrives.
 * It builds and displays a native Android notification — completely independent
 * of the Capacitor WebView, which does NOT exist when the app is killed.
 *
 * IMPORTANT: This service only receives data-only FCM messages (no "notification"
 * key in the payload). The Cloud Function MUST send data-only payloads so that
 * onMessageReceived() is ALWAYS called. If a "notification" key is present,
 * Android's system tray auto-handles display when the app is backgrounded/killed
 * and onMessageReceived() is NEVER called.
 */
public class TiffinMessagingService extends FirebaseMessagingService {

    private static final String TAG = "TiffinMessagingService";
    private static final String CHANNEL_ID = "tiffin_notifications";
    private static final String CHANNEL_NAME = "Tiffin Tracker Notifications";
    private static final String PREFS_NAME = "tiffin_fcm_prefs";
    private static final String PREF_TOKEN_KEY = "fcm_token";
    private static final String PREF_TOKEN_REFRESHED_KEY = "fcm_token_refreshed";

    /**
     * Called when a new FCM message is received.
     * This is invoked for EVERY data-only message, regardless of app state.
     */
    @Override
    public void onMessageReceived(@NonNull RemoteMessage remoteMessage) {
        super.onMessageReceived(remoteMessage);

        Log.d(TAG, "FCM message received from: " + remoteMessage.getFrom());

        Map<String, String> data = remoteMessage.getData();

        if (data.isEmpty()) {
            Log.w(TAG, "Received FCM message with empty data payload, ignoring.");
            return;
        }

        String title = data.get("title");
        String body = data.get("body");
        String roomCode = data.get("roomCode");
        String type = data.get("type");
        String tag = data.get("tag");
        String pollId = data.get("pollId");
        String senderId = data.get("senderId");

        // Fallback defaults
        if (title == null || title.isEmpty()) title = "Tiffin Tracker 🍲";
        if (body == null || body.isEmpty()) body = "New update in your flat";
        if (tag == null || tag.isEmpty()) tag = "tiffin-alert";

        Log.d(TAG, String.format(
            "Processing notification — Title: \"%s\", Body: \"%s\", Room: %s, Type: %s",
            title, body, roomCode, type
        ));

        // Determine notification ID strategy:
        // - Poll notifications: use pollId hash so reminders REPLACE previous (don't stack)
        // - Regular notifications: unique ID per message
        int notificationId;
        if (pollId != null && !pollId.isEmpty()) {
            notificationId = ("poll_" + pollId).hashCode();
        } else {
            notificationId = (int) (System.currentTimeMillis() % Integer.MAX_VALUE);
        }

        showNotification(title, body, roomCode, type, tag, pollId, notificationId, data);
    }

    /**
     * Called when FCM rotates the device registration token.
     * Happens periodically, on app reinstall, or when the user clears app data.
     * The app MUST sync the new token to Firestore next time it opens.
     */
    @Override
    public void onNewToken(@NonNull String token) {
        super.onNewToken(token);
        Log.d(TAG, "FCM token refreshed: " + token);

        // Store in SharedPreferences so the WebView can pick it up on next app open
        SharedPreferences prefs = getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE);
        prefs.edit()
            .putString(PREF_TOKEN_KEY, token)
            .putBoolean(PREF_TOKEN_REFRESHED_KEY, true)
            .apply();

        Log.d(TAG, "New FCM token saved to SharedPreferences for WebView sync.");
    }

    /**
     * Builds and displays a native Android notification.
     * Works completely independently of Capacitor and the WebView.
     */
    private void showNotification(
            String title,
            String body,
            String roomCode,
            String type,
            String tag,
            String pollId,
            int notificationId,
            Map<String, String> allData) {

        // 1. Ensure the notification channel exists (Android 8.0+)
        ensureNotificationChannel();

        // 2. Build the intent that opens the app when the user taps the notification
        Intent intent = new Intent(this, MainActivity.class);
        intent.addFlags(Intent.FLAG_ACTIVITY_CLEAR_TOP | Intent.FLAG_ACTIVITY_SINGLE_TOP);

        // Pass all FCM data as extras so the app can deep-link
        if (roomCode != null) intent.putExtra("roomCode", roomCode);
        if (type != null) intent.putExtra("type", type);
        if (pollId != null) intent.putExtra("pollId", pollId);
        if (tag != null) intent.putExtra("tag", tag);

        // Pass all data fields for maximum flexibility
        for (Map.Entry<String, String> entry : allData.entrySet()) {
            intent.putExtra(entry.getKey(), entry.getValue());
        }

        // Use FLAG_IMMUTABLE (required on Android 12+ / API 31+)
        int pendingFlags = PendingIntent.FLAG_UPDATE_CURRENT;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            pendingFlags |= PendingIntent.FLAG_IMMUTABLE;
        }

        PendingIntent pendingIntent = PendingIntent.getActivity(
            this, notificationId, intent, pendingFlags
        );

        // 3. Build the notification
        Uri defaultSound = RingtoneManager.getDefaultUri(RingtoneManager.TYPE_NOTIFICATION);

        NotificationCompat.Builder builder = new NotificationCompat.Builder(this, CHANNEL_ID)
            .setSmallIcon(R.mipmap.ic_launcher_round)
            .setContentTitle(title)
            .setContentText(body)
            .setStyle(new NotificationCompat.BigTextStyle().bigText(body))
            .setAutoCancel(true)
            .setContentIntent(pendingIntent)
            .setSound(defaultSound)
            .setVibrate(new long[]{0, 250, 250, 250})
            .setColor(Color.parseColor("#00f5a0"))
            .setPriority(NotificationCompat.PRIORITY_HIGH)
            .setCategory(NotificationCompat.CATEGORY_MESSAGE)
            .setVisibility(NotificationCompat.VISIBILITY_PUBLIC);

        // For poll reminders, add a distinctive style
        if ("poll_reminder".equals(type) || "poll_created".equals(type)) {
            builder.setSubText("📊 Tiffin Poll");
        }

        // 4. Display the notification
        NotificationManager notificationManager =
            (NotificationManager) getSystemService(Context.NOTIFICATION_SERVICE);

        if (notificationManager != null) {
            notificationManager.notify(tag, notificationId, builder.build());
            Log.d(TAG, String.format(
                "Notification displayed — ID: %d, Tag: %s, Title: \"%s\"",
                notificationId, tag, title
            ));
        }
    }

    /**
     * Ensures the high-importance notification channel exists.
     * Safe to call multiple times — Android no-ops if channel already exists.
     */
    private void ensureNotificationChannel() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            NotificationManager notificationManager =
                (NotificationManager) getSystemService(Context.NOTIFICATION_SERVICE);

            if (notificationManager != null) {
                NotificationChannel existing = notificationManager.getNotificationChannel(CHANNEL_ID);
                if (existing == null) {
                    NotificationChannel channel = new NotificationChannel(
                        CHANNEL_ID,
                        CHANNEL_NAME,
                        NotificationManager.IMPORTANCE_HIGH
                    );
                    channel.setDescription("Real-time mess ledger updates, meal notifications, polls, and flat reminders");
                    channel.enableLights(true);
                    channel.setLightColor(Color.parseColor("#00f5a0"));
                    channel.enableVibration(true);
                    channel.setVibrationPattern(new long[]{0, 250, 250, 250});
                    channel.setShowBadge(true);
                    channel.setLockscreenVisibility(android.app.Notification.VISIBILITY_PUBLIC);
                    notificationManager.createNotificationChannel(channel);
                    Log.d(TAG, "Created notification channel: " + CHANNEL_ID);
                }
            }
        }
    }

    // =========================================================================
    // Static helpers for token access from other components (e.g. MainActivity)
    // =========================================================================

    /**
     * Read the cached FCM token from SharedPreferences.
     */
    public static String getCachedToken(Context context) {
        SharedPreferences prefs = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE);
        return prefs.getString(PREF_TOKEN_KEY, null);
    }

    /**
     * Check if the token was refreshed since the WebView last synced it.
     */
    public static boolean wasTokenRefreshed(Context context) {
        SharedPreferences prefs = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE);
        return prefs.getBoolean(PREF_TOKEN_REFRESHED_KEY, false);
    }

    /**
     * Mark the refreshed token as synced (call after WebView picks it up).
     */
    public static void markTokenSynced(Context context) {
        SharedPreferences prefs = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE);
        prefs.edit().putBoolean(PREF_TOKEN_REFRESHED_KEY, false).apply();
    }
}
