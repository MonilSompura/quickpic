package com.snapit.widget;

import android.Manifest;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.os.Build;
import android.os.Bundle;
import android.text.TextUtils;
import android.webkit.WebView;
import androidx.activity.OnBackPressedCallback;
import com.getcapacitor.BridgeActivity;
import org.json.JSONException;
import org.json.JSONObject;

public class MainActivity extends BridgeActivity {

    /** Request code for the Android 13+ notification permission prompt. */
    private static final int REQUEST_POST_NOTIFICATIONS = 1101;

    /** Notification-tap extras set by {@link SnapNotifier}: what to open. */
    static final String EXTRA_OPEN_TYPE = "com.snapit.widget.open.type";
    static final String EXTRA_OPEN_ID = "com.snapit.widget.open.id";
    static final String EXTRA_OPEN_CIRCLE_ID = "com.snapit.widget.open.circleId";

    /**
     * The latest open request as JSON, kept for {@code WidgetCache.takePendingOpen()}:
     * on a cold start the page is not loaded yet when the intent arrives, so the
     * live event is missed and the web layer picks this up instead.
     */
    private static String pendingOpen;

    /** Returns and clears the parked open request, or {@code null}. */
    static synchronized String takePendingOpen() {
        String open = pendingOpen;
        pendingOpen = null;
        return open;
    }

    private static synchronized void setPendingOpen(String open) {
        pendingOpen = open;
    }

    @Override
    public void onCreate(Bundle savedInstanceState) {
        // Register the app-local WidgetCache plugin BEFORE the bridge is built, so
        // it is available to the WebView on first load. Without this registration
        // `window.Capacitor.Plugins.WidgetCache` is undefined and every
        // widget-cache sync from the web layer silently no-ops.
        registerPlugin(WidgetCachePlugin.class);
        super.onCreate(savedInstanceState);
        registerBackHandler();
        // Schedule the widget repaint poll (Requirement 16.7). Enqueued as unique
        // KEEP work, so relaunches never stack duplicate pollers.
        WidgetRefreshWorker.enqueue(this);
        requestNotificationPermissionIfNeeded();
        forwardOpenIntent(getIntent());
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        setIntent(intent);
        forwardOpenIntent(intent);
    }

    /**
     * Hands a notification tap's extras to the web layer as
     * {@code window} {@code CustomEvent('quickpic:open', { detail })}, and parks them
     * for {@link #takePendingOpen()} in case the page is not listening yet. The
     * extras are removed so a recreated activity does not replay the tap.
     */
    private void forwardOpenIntent(Intent intent) {
        if (intent == null) {
            return;
        }
        String type = intent.getStringExtra(EXTRA_OPEN_TYPE);
        if (TextUtils.isEmpty(type)) {
            return;
        }
        String id = intent.getStringExtra(EXTRA_OPEN_ID);
        String circleId = intent.getStringExtra(EXTRA_OPEN_CIRCLE_ID);
        intent.removeExtra(EXTRA_OPEN_TYPE);
        intent.removeExtra(EXTRA_OPEN_ID);
        intent.removeExtra(EXTRA_OPEN_CIRCLE_ID);

        String detail;
        try {
            JSONObject json = new JSONObject();
            json.put("type", type);
            if (!TextUtils.isEmpty(id)) {
                json.put("eventId", id);
                if ("snap".equals(type) || "reaction".equals(type)) {
                    json.put("snapId", id);
                }
            }
            if (!TextUtils.isEmpty(circleId)) {
                json.put("circleId", circleId);
            }
            detail = json.toString();
        } catch (JSONException e) {
            return;
        }
        setPendingOpen(detail);
        if (getBridge() != null) {
            // JSONObject.toString() is a valid JS object literal.
            getBridge().eval(
                    "window.dispatchEvent(new CustomEvent('quickpic:open',{detail:" + detail + "}))",
                    null);
        }
    }

    /**
     * Routes the hardware back button through WebView history (Requirement 13.2).
     *
     * <p>Without this, back finishes the activity whatever the in-app state. The web
     * layer pushes a history entry for each open dialog and for a non-Camera tab, so
     * {@code goBack()} fires {@code popstate} and the web app closes the dialog or
     * returns to Camera. Only when the WebView has nothing to go back to does the
     * press fall through to the default behaviour, which exits.
     *
     * <p>This is done here rather than with {@code @capacitor/app}, whose own back
     * callback would compete with this one.
     */
    private void registerBackHandler() {
        getOnBackPressedDispatcher().addCallback(this, new OnBackPressedCallback(true) {
            @Override
            public void handleOnBackPressed() {
                WebView webView = getBridge() != null ? getBridge().getWebView() : null;
                if (webView != null && webView.canGoBack()) {
                    // Same-document entries: fires popstate, never reloads the page.
                    webView.goBack();
                    return;
                }
                // Nothing left in WebView history: let the default handler exit.
                setEnabled(false);
                getOnBackPressedDispatcher().onBackPressed();
                setEnabled(true);
            }
        });
    }

    /**
     * Asks for {@code POST_NOTIFICATIONS} on Android 13+.
     *
     * <p>The permission is declared in the manifest, but from Android 13 declaring it
     * is not enough: without the runtime grant the system DISCARDS every notification
     * the app posts, silently and without raising anything. So the new-snap alert in
     * {@link SnapNotifier} cannot work at all until this has been granted, and the
     * failure mode gives no clue as to why.
     *
     * <p>Asked on launch rather than at a more meaningful moment, which is a
     * compromise: prompting in context (say, just after pairing with a partner) earns
     * more grants than prompting before the user knows what the app is. Doing that
     * needs the request routed from the WebView through a plugin method, which is more
     * moving parts than this is worth for a two-person app. Android only shows the
     * dialog once either way; if it is declined, notifications must be re-enabled from
     * system settings.
     */
    private void requestNotificationPermissionIfNeeded() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU) {
            // Pre-13 the grant is implicit at install time.
            return;
        }
        if (checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS)
                == PackageManager.PERMISSION_GRANTED) {
            return;
        }
        requestPermissions(
                new String[] { Manifest.permission.POST_NOTIFICATIONS },
                REQUEST_POST_NOTIFICATIONS);
    }
}
