package com.tiffin.tracker;

import android.Manifest;
import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.graphics.Color;
import android.graphics.drawable.ColorDrawable;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.PowerManager;
import android.provider.Settings;
import android.util.Log;
import android.view.View;
import android.view.Window;
import android.view.WindowManager;

import androidx.annotation.NonNull;
import androidx.core.app.ActivityCompat;
import androidx.core.content.ContextCompat;
import androidx.core.graphics.Insets;
import androidx.core.view.ViewCompat;
import androidx.core.view.WindowCompat;
import androidx.core.view.WindowInsetsCompat;
import androidx.core.view.WindowInsetsControllerCompat;
import androidx.work.Constraints;
import androidx.work.ExistingPeriodicWorkPolicy;
import androidx.work.NetworkType;
import androidx.work.OneTimeWorkRequest;
import androidx.work.PeriodicWorkRequest;
import androidx.work.WorkManager;

import com.getcapacitor.BridgeActivity;
import com.google.firebase.crashlytics.FirebaseCrashlytics;
import com.google.firebase.perf.FirebasePerformance;
import com.google.firebase.perf.metrics.Trace;
import com.google.firebase.remoteconfig.FirebaseRemoteConfig;
import com.google.firebase.remoteconfig.FirebaseRemoteConfigSettings;

import java.util.concurrent.TimeUnit;

public class MainActivity extends BridgeActivity {
    private static final String TAG = "MainActivity";
    private static final int NOTIFICATION_PERMISSION_REQUEST_CODE = 1001;

    private FirebaseRemoteConfig remoteConfig;
    private FirebaseCrashlytics crashlytics;
    private FirebasePerformance performance;
    private Trace startupTrace;

    @Override
    public void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);

        // A. Start Firebase Performance Monitoring startup trace
        try {
            performance = FirebasePerformance.getInstance();
            performance.setPerformanceCollectionEnabled(true);
            startupTrace = performance.newTrace("tiffin_app_startup");
            startupTrace.start();
        } catch (Exception e) {
            Log.w(TAG, "Firebase Performance trace initialization warning: " + e.getMessage());
        }

        // B. Initialize Firebase Crashlytics
        try {
            crashlytics = FirebaseCrashlytics.getInstance();
            crashlytics.setCrashlyticsCollectionEnabled(true);
            crashlytics.setCustomKey("app_version", "6.0.0");
            crashlytics.setCustomKey("build_type", "release");
        } catch (Exception e) {
            Log.w(TAG, "Firebase Crashlytics initialization warning: " + e.getMessage());
        }

        // C. Initialize Firebase Remote Config
        initRemoteConfig();

        Window window = getWindow();

        // 1. Transparent status/navigation bars so the app's obsidian dark theme spans seamlessly
        WindowCompat.setDecorFitsSystemWindows(window, false);
        window.addFlags(WindowManager.LayoutParams.FLAG_DRAWS_SYSTEM_BAR_BACKGROUNDS);
        window.setStatusBarColor(Color.TRANSPARENT);
        window.setNavigationBarColor(Color.TRANSPARENT);
        window.setBackgroundDrawable(new ColorDrawable(Color.parseColor("#05080c")));

        WindowInsetsControllerCompat insetsController = WindowCompat.getInsetsController(window, window.getDecorView());
        if (insetsController != null) {
            insetsController.setAppearanceLightStatusBars(false);
            insetsController.setAppearanceLightNavigationBars(false);
        }

        // 2. Measure real hardware cutouts & status bar and send exact values into CSS
        View decorView = window.getDecorView();
        ViewCompat.setOnApplyWindowInsetsListener(decorView, (v, windowInsets) -> {
            Insets insets = windowInsets.getInsets(
                WindowInsetsCompat.Type.statusBars() | WindowInsetsCompat.Type.displayCutout()
            );
            Insets navInsets = windowInsets.getInsets(
                WindowInsetsCompat.Type.navigationBars()
            );

            float density = getResources().getDisplayMetrics().density;
            int topDp = (density > 0) ? Math.max((int) Math.ceil(insets.top / density), 40) : 44;
            int bottomDp = (density > 0) ? Math.max((int) Math.ceil(navInsets.bottom / density), 18) : 22;

            if (bridge != null && bridge.getWebView() != null) {
                bridge.getWebView().post(() -> {
                    String js = String.format(
                        "document.documentElement.style.setProperty('--safe-area-top', '%dpx');" +
                        "document.documentElement.style.setProperty('--safe-area-bottom', '%dpx');" +
                        "document.body.classList.add('is-native-android');",
                        topDp, bottomDp
                    );
                    bridge.getWebView().evaluateJavascript(js, null);
                });
            }
            return windowInsets;
        });

        // 3. Register NativeAppInstaller & FirebaseBridge Javascript Interfaces
        if (bridge != null && bridge.getWebView() != null) {
            bridge.getWebView().addJavascriptInterface(
                new NativeAppInstaller(this, bridge.getWebView()),
                "NativeAppInstaller"
            );
            bridge.getWebView().addJavascriptInterface(
                new FirebaseBridge(this, remoteConfig, crashlytics, performance),
                "FirebaseBridge"
            );
        }

        // 4. Register default Android Notification Channel on app startup
        createDefaultNotificationChannel();

        // 5. Automatically request POST_NOTIFICATIONS runtime permission on Android 13+ (API 33+)
        requestNotificationPermissionIfNeeded();

        // 6. Schedule Background WorkManager Update Checker (Checks even when app is killed)
        scheduleBackgroundUpdateCheck();

        // 7. Handle notification click if app was launched from an update alert or FCM push
        handleUpdateNotificationIntent(getIntent());
        handleFcmNotificationIntent(getIntent());

        // 8. Inject native FCM token into WebView (handles token refresh when app was killed)
        injectNativeFcmToken();

        // 9. Prompt user to disable battery optimization (critical for OEM devices)
        promptBatteryOptimization();

        // 10. Conclude app startup trace
        if (startupTrace != null) {
            try {
                startupTrace.stop();
            } catch (Exception ignored) {}
        }
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        setIntent(intent);
        handleUpdateNotificationIntent(intent);
        handleFcmNotificationIntent(intent);
    }

    @Override
    public void onResume() {
        super.onResume();
        // Re-inject FCM token on every resume in case it was refreshed while app was backgrounded
        injectNativeFcmToken();
    }

    private void handleUpdateNotificationIntent(Intent intent) {
        if (intent == null) return;

        boolean isUpdate = intent.getBooleanExtra("OPEN_UPDATE_MODAL", false);
        if (!isUpdate) {
            String val = intent.getStringExtra("OPEN_UPDATE_MODAL");
            if (val != null && (val.equalsIgnoreCase("true") || val.equals("1"))) {
                isUpdate = true;
            }
        }
        if (!isUpdate && intent.hasExtra("update")) {
            isUpdate = true;
        }
        // Also check if notification title/body mentions "update" or "version"
        if (!isUpdate) {
            String title = intent.getStringExtra("title");
            String body = intent.getStringExtra("body");
            if (body == null) body = intent.getStringExtra("message");
            if ((title != null && title.toLowerCase().contains("update")) ||
                (body != null && body.toLowerCase().contains("update"))) {
                isUpdate = true;
            }
        }

        if (isUpdate) {
            final String payload = intent.getStringExtra("UPDATE_PAYLOAD");
            Log.d(TAG, "Opened via Update Notification! Triggering UI dialog...");
            if (bridge != null && bridge.getWebView() != null) {
                bridge.getWebView().postDelayed(() -> {
                    if (payload != null && !payload.trim().isEmpty()) {
                        bridge.getWebView().evaluateJavascript(
                            "if (window.AppUpdater && window.AppUpdater.showUpdateModalFromPayload) { window.AppUpdater.showUpdateModalFromPayload(" + payload + "); }",
                            null
                        );
                    } else {
                        bridge.getWebView().evaluateJavascript(
                            "if (window.AppUpdater && window.AppUpdater.checkForUpdate) { window.AppUpdater.checkForUpdate(true); }",
                            null
                        );
                    }
                }, 1500);
            }
        }
    }

    private void initRemoteConfig() {
        try {
            remoteConfig = FirebaseRemoteConfig.getInstance();
            FirebaseRemoteConfigSettings configSettings = new FirebaseRemoteConfigSettings.Builder()
                .setMinimumFetchIntervalInSeconds(60)
                .build();
            remoteConfig.setConfigSettingsAsync(configSettings);
            remoteConfig.setDefaultsAsync(R.xml.remote_config_defaults);
            remoteConfig.fetchAndActivate().addOnCompleteListener(this, task -> {
                if (task.isSuccessful()) {
                    Log.d(TAG, "Firebase Remote Config fetched and activated successfully.");
                } else {
                    Log.w(TAG, "Remote Config fetch failed: " + task.getException());
                }
            });
        } catch (Exception e) {
            Log.w(TAG, "Remote Config initialization warning: " + e.getMessage());
        }
    }

    private void scheduleBackgroundUpdateCheck() {
        try {
            Constraints constraints = new Constraints.Builder()
                .setRequiredNetworkType(NetworkType.CONNECTED)
                .build();

            // Periodic background check every 2 hours
            PeriodicWorkRequest updateRequest = new PeriodicWorkRequest.Builder(
                    UpdateCheckWorker.class,
                    2, TimeUnit.HOURS
                )
                .setConstraints(constraints)
                .addTag("tiffin_update_worker")
                .build();

            WorkManager.getInstance(getApplicationContext()).enqueueUniquePeriodicWork(
                "TiffinTrackerUpdateChecker",
                ExistingPeriodicWorkPolicy.KEEP,
                updateRequest
            );

            // Immediate check on startup so user does not have to wait 2 hours
            OneTimeWorkRequest immediateRequest = new OneTimeWorkRequest.Builder(UpdateCheckWorker.class)
                .setConstraints(constraints)
                .addTag("startup_update_check")
                .build();
            WorkManager.getInstance(getApplicationContext()).enqueue(immediateRequest);

            Log.d(TAG, "Scheduled background UpdateCheckWorker via Android WorkManager successfully.");
        } catch (Exception e) {
            Log.e(TAG, "Failed to schedule UpdateCheckWorker: " + e.getMessage(), e);
        }
    }

    public static final String DEFAULT_CHANNEL_ID = "tiffin_notifications";
    public static final String DEFAULT_CHANNEL_NAME = "Tiffin Tracker Notifications";

    private void createDefaultNotificationChannel() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            NotificationManager notificationManager = (NotificationManager) getSystemService(Context.NOTIFICATION_SERVICE);
            if (notificationManager != null) {
                NotificationChannel channel = notificationManager.getNotificationChannel(DEFAULT_CHANNEL_ID);
                if (channel == null) {
                    channel = new NotificationChannel(
                        DEFAULT_CHANNEL_ID,
                        DEFAULT_CHANNEL_NAME,
                        NotificationManager.IMPORTANCE_HIGH
                    );
                    channel.setDescription("Real-time mess ledger updates, meal notifications, and flat reminders");
                    channel.enableLights(true);
                    channel.setLightColor(Color.GREEN);
                    channel.enableVibration(true);
                    channel.setVibrationPattern(new long[]{0, 250, 250, 250});
                    channel.setShowBadge(true);
                    channel.setLockscreenVisibility(Notification.VISIBILITY_PUBLIC);
                    notificationManager.createNotificationChannel(channel);
                    Log.d(TAG, "Created notification channel: " + DEFAULT_CHANNEL_ID + " with IMPORTANCE_HIGH");
                }
            }
        }
    }

    private void requestNotificationPermissionIfNeeded() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            if (ContextCompat.checkSelfPermission(this, Manifest.permission.POST_NOTIFICATIONS) 
                    != PackageManager.PERMISSION_GRANTED) {
                ActivityCompat.requestPermissions(
                    this,
                    new String[]{Manifest.permission.POST_NOTIFICATIONS},
                    NOTIFICATION_PERMISSION_REQUEST_CODE
                );
            }
        }
    }

    @Override
    public void onRequestPermissionsResult(int requestCode, @NonNull String[] permissions, @NonNull int[] grantResults) {
        super.onRequestPermissionsResult(requestCode, permissions, grantResults);
        if (requestCode == NOTIFICATION_PERMISSION_REQUEST_CODE) {
            if (grantResults.length > 0 && grantResults[0] == PackageManager.PERMISSION_GRANTED) {
                Log.d(TAG, "POST_NOTIFICATIONS permission granted by user.");
            } else {
                Log.w(TAG, "POST_NOTIFICATIONS permission denied by user.");
            }
        }
    }

    /**
     * Handle FCM push notification intents (deep-link to poll or specific screen).
     * Called when app is launched or resumed from tapping a notification built by TiffinMessagingService.
     */
    private void handleFcmNotificationIntent(Intent intent) {
        if (intent == null) return;

        String type = intent.getStringExtra("type");
        String roomCode = intent.getStringExtra("roomCode");
        String pollId = intent.getStringExtra("pollId");

        if (type == null && pollId == null) return;

        Log.d(TAG, "FCM notification tap — type: " + type + ", roomCode: " + roomCode + ", pollId: " + pollId);

        if (bridge != null && bridge.getWebView() != null) {
            bridge.getWebView().postDelayed(() -> {
                String js;
                if (pollId != null && !pollId.isEmpty()) {
                    // Deep-link to poll view
                    js = "window.location.hash = '#poll/" + pollId.replace("'", "\\'") + "';";
                } else if ("member_joined".equals(type) || "member_left".equals(type) || "member_kicked".equals(type)) {
                    js = "window.location.hash = '#view-logger';";
                } else {
                    js = "window.location.hash = '#view-logger';";
                }
                bridge.getWebView().evaluateJavascript(js, null);
            }, 1200);
        }

        // Clear the intent extras so we don't re-handle on configuration change
        intent.removeExtra("type");
        intent.removeExtra("pollId");
    }

    /**
     * Inject the native FCM token into the WebView's localStorage.
     * This handles the case where TiffinMessagingService.onNewToken() fired
     * while the app was killed — the token is stored in SharedPreferences,
     * and we push it to the WebView so firebase-sync.js can register it in Firestore.
     */
    private void injectNativeFcmToken() {
        if (bridge == null || bridge.getWebView() == null) return;

        String nativeToken = TiffinMessagingService.getCachedToken(this);
        if (nativeToken == null || nativeToken.isEmpty()) return;

        boolean wasRefreshed = TiffinMessagingService.wasTokenRefreshed(this);
        final String token = nativeToken;

        bridge.getWebView().postDelayed(() -> {
            // Always set the token in localStorage; the JS layer will sync to Firestore
            String js = String.format(
                "localStorage.setItem('tiffin_fcm_token', '%s');" +
                "if (window.FirebaseSync && typeof window.FirebaseSync.registerFcmToken === 'function') {" +
                "  window.FirebaseSync.registerFcmToken('%s');" +
                "  console.log('[NativeBridge] FCM token injected from native SharedPreferences');" +
                "}",
                token.replace("'", "\\'"),
                token.replace("'", "\\'")
            );
            bridge.getWebView().evaluateJavascript(js, null);
        }, 2000);

        if (wasRefreshed) {
            TiffinMessagingService.markTokenSynced(this);
            Log.d(TAG, "Injected refreshed FCM token into WebView for Firestore sync.");
        }
    }

    /**
     * Prompt the user to exempt Tiffin Tracker from battery optimization.
     * Critical for OEM devices (Xiaomi, Samsung, Oppo, Vivo, etc.) that aggressively
     * kill background services and block FCM delivery.
     * Only prompts once — subsequent launches skip if already exempted.
     */
    private void promptBatteryOptimization() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
            try {
                PowerManager pm = (PowerManager) getSystemService(Context.POWER_SERVICE);
                if (pm != null && !pm.isIgnoringBatteryOptimizations(getPackageName())) {
                    // Check if we've already asked the user (don't nag every launch)
                    boolean alreadyAsked = getSharedPreferences("tiffin_fcm_prefs", MODE_PRIVATE)
                        .getBoolean("battery_opt_asked", false);

                    if (!alreadyAsked) {
                        Intent intent = new Intent(Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS);
                        intent.setData(Uri.parse("package:" + getPackageName()));
                        startActivity(intent);

                        getSharedPreferences("tiffin_fcm_prefs", MODE_PRIVATE)
                            .edit()
                            .putBoolean("battery_opt_asked", true)
                            .apply();

                        Log.d(TAG, "Prompted user to disable battery optimization for reliable notifications.");
                    }
                }
            } catch (Exception e) {
                Log.w(TAG, "Battery optimization prompt warning: " + e.getMessage());
            }
        }
    }
}
