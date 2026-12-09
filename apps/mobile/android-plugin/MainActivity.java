// Template MainActivity for the generated Android project. setup-android.mjs
// copies this over android/app/src/main/java/ca/persistent/app/MainActivity.java
// so the custom AlarmPlugin is registered with the Capacitor bridge. The plugin
// class lives in the app module (ca.persistent.app.alarm) and carries the
// @CapacitorPlugin annotation, but app-module plugins must still be registered
// explicitly here (only plugins shipped as npm packages auto-register).
package ca.persistent.app;

import android.content.Intent;
import android.content.res.Configuration;
import android.graphics.Color;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.text.TextUtils;
import android.view.Window;
import androidx.core.view.WindowCompat;
import com.getcapacitor.BridgeActivity;
import com.getcapacitor.CapConfig;
import ca.persistent.app.alarm.AlarmPlugin;
import ca.persistent.app.alarm.AlarmReceiver;
import ca.persistent.app.alarm.PendingNavStore;
import ca.persistent.app.alarm.RequestNotifier;
import ca.persistent.app.alarm.PasskeyPlugin;
import ca.persistent.app.alarm.GoogleAuthPlugin;
import ca.persistent.app.alarm.LaunchConfig;
import ca.persistent.app.alarm.WebViewSystemInsets;

public class MainActivity extends BridgeActivity {
    @Override
    public void onCreate(Bundle savedInstanceState) {
        registerPlugin(AlarmPlugin.class);
        registerPlugin(PasskeyPlugin.class);
        registerPlugin(GoogleAuthPlugin.class);
        // Flavor-specific plugins: `direct` registers the in-app updater, `play`
        // registers nothing (see flavor/*/FlavorPlugins.java). UpdatePlugin cannot
        // be named here because it is not compiled into the play flavor.
        FlavorPlugins.register(this);
        // An install still signed in on the original address keeps loading it, and the first
        // launch after a move opens with its carried preferences (LaunchConfig);
        // BridgeActivity builds the bridge from this field during super.onCreate.
        CapConfig launchConfig = LaunchConfig.INSTANCE.launchConfig(this);
        if (launchConfig != null) {
            config = launchConfig;
        }
        super.onCreate(savedInstanceState);
        drawEdgeToEdge();
        WebViewSystemInsets.attach(getBridge());
        // Cold start from a notification tap: the WebView drains the store on startup.
        storePendingNav(getIntent());
    }

    /**
     * Let the WebView fill the display, under transparent system bars.
     *
     * This used to pad the content root by the system-bar insets instead, which
     * kept the layout correct but left a band above and below the WebView showing
     * the *window* background, a flat grey the app has no control over, framing
     * every screen. The web UI paints its own themed background, so the fix is to
     * stop insetting and let it reach the edges.
     *
     * The web shell uses the greater of CSS safe-area env() values and measured
     * native insets from WebViewSystemInsets. Older WebViews do not expose system
     * bars through env(), even with viewport-fit=cover. Deploy the matching web
     * shell before releasing this native change so it reads the native fallback.
     *
     * `setDecorFitsSystemWindows(false)` is the edge-to-edge switch. Disabling
     * contrast enforcement matters just as much on API 29+, since the system
     * otherwise draws its own translucent scrim behind the bars — which is grey,
     * and would put back most of what this removes.
     */
    private void drawEdgeToEdge() {
        Window window = getWindow();
        WindowCompat.setDecorFitsSystemWindows(window, false);
        // Deprecated in API 35 (javac says so on every build) and deliberately kept:
        // on 35 the bars are already transparent so these are no-ops, but the app
        // floor is far below that and they are what makes the bars transparent there.
        window.setStatusBarColor(Color.TRANSPARENT);
        window.setNavigationBarColor(Color.TRANSPARENT);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            window.setStatusBarContrastEnforced(false);
            window.setNavigationBarContrastEnforced(false);
        }
        // Reuse the native palette so light themes also have readable system icons.
        AlarmPlugin.applyAppearance(this);
        // Capacitor 8's built-in SystemBars plugin sets the bar icons from the system
        // night mode, and the window background from the theme, in a task it posts to
        // the main looper while the bridge loads inside super.onCreate. Posting here
        // queues behind that task, so the app's own appearance wins: the theme the
        // user chose in the app can differ from the system's.
        new Handler(Looper.getMainLooper()).post(() -> AlarmPlugin.applyAppearance(this));
    }

    /**
     * Re-assert the app's bar appearance after a configuration change.
     *
     * SystemBars resets the bar style on every configuration change, and Capacitor
     * notifies plugins in no fixed order, so AlarmPlugin's own handler may run before
     * it. Applying here, after every plugin has run, makes the app's palette win.
     */
    @Override
    public void onConfigurationChanged(Configuration newConfig) {
        super.onConfigurationChanged(newConfig);
        AlarmPlugin.applyAppearance(this);
    }

    @Override
    public void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        // Warm tap (launchMode=singleTask, so an existing task is reused rather than
        // re-created): record the target before Capacitor emits its `resume` event,
        // which is what makes nativeSync drain the store and navigate.
        setIntent(intent);
        storePendingNav(intent);
    }

    /**
     * A notification's content intent targets this activity directly (starting it
     * from AlarmReceiver would be a notification trampoline, which Android 12+
     * blocks). The reminder id rides along as an extra; park it where the WebView
     * can pick it up, since it owns the router.
     */
    private void storePendingNav(Intent intent) {
        if (intent == null) return;
        // A request notification opens a page rather than a reminder.
        String path = intent.getStringExtra(RequestNotifier.EXTRA_OPEN_PATH);
        if (!TextUtils.isEmpty(path)) {
            PendingNavStore.INSTANCE.setPath(this, path);
            AlarmPlugin.notifyPendingNavigation();
            intent.removeExtra(RequestNotifier.EXTRA_OPEN_PATH);
            return;
        }
        String reminderId = intent.getStringExtra(AlarmReceiver.EXTRA_REMINDER_ID);
        if (TextUtils.isEmpty(reminderId)) return;
        PendingNavStore.INSTANCE.set(this, reminderId);
        // Push it to the WebView rather than waiting for Capacitor's `resume`, which
        // never arrives when the activity was already foreground behind the shade.
        AlarmPlugin.notifyPendingNavigation();
        // Consume it so a later relaunch from Recents (which replays the same intent)
        // doesn't bounce the user back to this reminder.
        intent.removeExtra(AlarmReceiver.EXTRA_REMINDER_ID);
    }
}
