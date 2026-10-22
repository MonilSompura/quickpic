package com.snapit.widget;

import android.Manifest;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.content.ContentResolver;
import android.content.ContentValues;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.PackageManager;
import android.net.Uri;
import android.os.Build;
import android.os.Environment;
import android.provider.MediaStore;
import android.provider.Settings;
import android.text.TextUtils;
import android.util.Log;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.google.firebase.messaging.FirebaseMessaging;

import org.json.JSONException;

import java.io.IOException;
import java.io.OutputStream;
import java.util.Locale;

/**
 * The native half of the WebView → widget bridge.
 *
 * <p>{@code src/utils/widgetCache.js} looks for a Capacitor plugin named
 * {@code WidgetCache} and no-ops when it is absent. Before this plugin nothing
 * native registered one, so the foreground widget-cache sync
 * (Requirement 16.6) silently did nothing on every call, and the FCM token the
 * web layer registered was a *web push* token that could never reach
 * {@link SnapMessagingService}. This plugin supplies the missing half.
 *
 * <h3>Exposed methods</h3>
 * <ul>
 *   <li>{@link #write} — publish the latest snap into the widget cache. Used by
 *       the app-foreground backstop, and the reason the widget can show a snap at
 *       all without a working push path.</li>
 *   <li>{@link #clearCache} / {@link #readState} — empty the widget cache, and
 *       report the snap it holds.</li>
 *   <li>{@link #getFcmToken} — hand the NATIVE FCM registration token to the web
 *       layer, which owns the authenticated session and writes it to
 *       {@code users/{uid}.fcmTokens} (Requirement 16.2).</li>
 *   <li>{@link #setAuthToken} / {@link #clearAuthToken} — publish (and revoke) the
 *       Firebase ID token that {@link SnapMessagingService} needs in order to read
 *       the thumbnail under the membership-scoped security rules.</li>
 * </ul>
 */
@CapacitorPlugin(name = "WidgetCache")
public class WidgetCachePlugin extends Plugin {

    private static final String TAG = "WidgetCachePlugin";

    /**
     * Writes the supplied snap into the widget cache and refreshes every widget
     * instance.
     *
     * <p>Expected call data mirrors {@code snapToCacheEntry` in widgetCache.js}:
     * {@code snapId} (string, required), {@code senderName} (string),
     * {@code caption} (string), {@code createdAtMs} (number),
     * {@code imageDataUrl} (a {@code data:image/...;base64,...} URL, required),
     * {@code filterStyle} (string, applied when the widget renders; see
     * {@link SnapFilters}), {@code replaceNewer} (boolean, default false). An older snap never replaces a
     * newer cached one unless {@code replaceNewer} is true, which only a
     * server-confirmed delivery sets.
     *
     * <p>Resolves with {@code { written: boolean }}. {@code written} is
     * {@code false} — not an error — when the snap was already the persisted one,
     * which keeps the call idempotent for a caller that syncs on every foreground.
     */
    @PluginMethod
    public void write(PluginCall call) {
        String snapId = trimToEmpty(call.getString("snapId"));
        String imageDataUrl = call.getString("imageDataUrl");

        if (TextUtils.isEmpty(snapId)) {
            call.reject("snapId is required");
            return;
        }
        if (TextUtils.isEmpty(imageDataUrl)) {
            call.reject("imageDataUrl is required");
            return;
        }

        byte[] imageBytes = WidgetCacheStore.decodeDataUrl(imageDataUrl);
        if (imageBytes == null || imageBytes.length == 0) {
            call.reject("imageDataUrl did not contain decodable base64 image data");
            return;
        }

        String senderName = trimToEmpty(call.getString("senderName"));
        String caption = trimToEmpty(call.getString("caption"));
        String reactions = trimToEmpty(call.getString("reactions"));
        // Capacitor marshals JS numbers as Double; epoch millis exceed int range.
        double createdAtRaw = call.getDouble("createdAtMs", 0d);
        long createdAtMs = (long) createdAtRaw;
        boolean replaceNewer = Boolean.TRUE.equals(call.getBoolean("replaceNewer", false));
        // Null when the caller sent none, which leaves a persisted snap's style alone.
        String filterStyle = call.getString("filterStyle");

        boolean written = WidgetCacheStore.commitSnap(
                getContext(), snapId, senderName, caption, createdAtMs, imageBytes, reactions,
                replaceNewer, filterStyle);

        if (written) {
            SnapWidgetProvider.updateAllWidgets(getContext());
        }

        JSObject result = new JSObject();
        result.put("written", written);
        call.resolve(result);
    }

    /**
     * Removes the cached snap and its image, then repaints every widget in its empty
     * state. The repaint always runs, so a widget never keeps showing a snap the
     * cache no longer holds. Resolves with {@code { cleared: boolean }}.
     */
    @PluginMethod
    public void clearCache(PluginCall call) {
        boolean cleared = WidgetCacheStore.clearSnap(getContext());
        SnapWidgetProvider.updateAllWidgets(getContext());

        JSObject result = new JSObject();
        result.put("cleared", cleared);
        call.resolve(result);
    }

    /**
     * Resolves with what the widget cache currently holds as
     * {@code { snapId, reactions, filterStyle }}. Empty strings mean nothing is cached.
     * The JS sync decides whether to write from this, not from its own marker.
     */
    @PluginMethod
    public void readState(PluginCall call) {
        WidgetCacheStore.State state = WidgetCacheStore.readState(getContext());

        JSObject result = new JSObject();
        result.put("snapId", state.snapId);
        result.put("reactions", state.reactions);
        result.put("filterStyle", state.filterStyle);
        call.resolve(result);
    }

    /**
     * Resolves with this device's native FCM registration token as
     * {@code { token: string|null }}.
     *
     * <p>This is the token that actually routes a data message to
     * {@link SnapMessagingService}. The web layer previously obtained a token via
     * {@code firebase/messaging}, the Web SDK — a VAPID web-push token bound to a
     * service worker, which a native {@code FirebaseMessagingService} never
     * receives. Fanning out to it meant no push ever reached the widget.
     *
     * <p>Any token parked by {@link SnapMessagingService#onNewToken} while the
     * WebView was not running is cleared once reported, so a background rotation is
     * picked up exactly once.
     */
    @PluginMethod
    public void getFcmToken(PluginCall call) {
        SharedPreferences prefs = WidgetCacheStore.prefs(getContext());
        String parked = prefs.getString(SnapMessagingService.KEY_PENDING_FCM_TOKEN, "");

        // Without google-services.json the default FirebaseApp is never
        // initialized, and `FirebaseMessaging.getInstance()` throws
        // IllegalStateException. That is the expected state for a build where push
        // has not been set up, so resolve with a null token rather than surfacing
        // an error: the caller treats "no token" as "rely on the foreground sync",
        // which is exactly right.
        FirebaseMessaging messaging;
        try {
            messaging = FirebaseMessaging.getInstance();
        } catch (IllegalStateException e) {
            Log.i(TAG, "Firebase is not configured in this build; no FCM token available.");
            JSObject result = new JSObject();
            result.put("token", null);
            call.resolve(result);
            return;
        }

        messaging.getToken().addOnCompleteListener(task -> {
            JSObject result = new JSObject();
            String token = null;

            if (task.isSuccessful() && !TextUtils.isEmpty(task.getResult())) {
                token = task.getResult();
            } else if (!TextUtils.isEmpty(parked)) {
                // Fall back to the parked rotation if the live lookup failed.
                token = parked;
            } else {
                Log.w(TAG, "Could not obtain an FCM token: "
                        + (task.getException() == null ? "no token" : task.getException().getMessage()));
            }

            if (!TextUtils.isEmpty(parked)) {
                prefs.edit().remove(SnapMessagingService.KEY_PENDING_FCM_TOKEN).apply();
            }

            result.put("token", token);
            call.resolve(result);
        });
    }

    /**
     * Reports whether Android will actually display a notification posted by
     * {@link SnapNotifier}.
     *
     * <p>The manifest declaration and a successful {@code manager.notify()} are not
     * evidence of delivery: Android silently discards posts when the Android 13 runtime
     * permission is denied, when app notifications are disabled, or when this channel
     * is disabled. Exposing each layer gives the web UI a useful diagnosis instead of
     * the vague "push is broken" state.
     */
    @PluginMethod
    public void getNotificationStatus(PluginCall call) {
        NotificationManager manager =
                (NotificationManager) getContext().getSystemService(Context.NOTIFICATION_SERVICE);

        boolean permissionGranted = Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU
                || getContext().checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS)
                        == PackageManager.PERMISSION_GRANTED;
        boolean appEnabled = manager != null
                && (Build.VERSION.SDK_INT < Build.VERSION_CODES.N
                        || manager.areNotificationsEnabled());
        boolean channelEnabled = true;
        int channelImportance = -1;

        if (manager != null && Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            NotificationChannel channel = manager.getNotificationChannel(SnapNotifier.CHANNEL_ID);
            // A channel is created on the first incoming message. Its absence does not
            // mean disabled; it means FCM has not reached this device yet.
            if (channel != null) {
                channelImportance = channel.getImportance();
                channelEnabled = channelImportance != NotificationManager.IMPORTANCE_NONE;
            }
        }

        JSObject result = new JSObject();
        result.put("permissionGranted", permissionGranted);
        result.put("appEnabled", appEnabled);
        result.put("channelEnabled", channelEnabled);
        result.put("channelImportance", channelImportance);
        result.put("enabled", permissionGranted && appEnabled && channelEnabled);
        call.resolve(result);
    }

    /**
     * Returns and clears the notification tap {@link MainActivity} parked, as
     * {@code { open: { type, eventId?, snapId?, circleId? } }}, or {@code {}} when
     * there is none. Lets the web layer route a tap that cold-started the app.
     */
    @PluginMethod
    public void takePendingOpen(PluginCall call) {
        JSObject result = new JSObject();
        String open = MainActivity.takePendingOpen();
        if (!TextUtils.isEmpty(open)) {
            try {
                result.put("open", new JSObject(open));
            } catch (JSONException e) {
                Log.w(TAG, "Dropping an unreadable open request.", e);
            }
        }
        call.resolve(result);
    }

    /** Opens Android's notification settings for this app. */
    @PluginMethod
    public void openNotificationSettings(PluginCall call) {
        try {
            Intent intent = new Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS);
            intent.putExtra(Settings.EXTRA_APP_PACKAGE, getContext().getPackageName());
            intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            getContext().startActivity(intent);
            call.resolve();
        } catch (RuntimeException error) {
            call.reject("Could not open notification settings", error);
        }
    }

    /**
     * Stores the Firebase ID token (and its expiry) that
     * {@link SnapMessagingService} forwards when reading a thumbnail.
     *
     * <p>Expected data: {@code idToken} (string, required),
     * {@code expiresAtMs} (number, epoch millis) and {@code refreshToken}
     * (string, optional). The expiry is recorded so the push path can reject a stale
     * token up front instead of issuing a request the security rules are certain to
     * refuse.
     *
     * <p>The refresh token is what lets the push path keep working while the app is
     * closed: an ID token lasts an hour and only this WebView can mint one, so without
     * a refresh token a device idle overnight could not authenticate the thumbnail read
     * and the widget stayed stale until the app was reopened. It is optional so a caller
     * that has only an ID token still works, and so a plain browser (which has no
     * bridge at all) is unaffected. See {@link SnapMessagingService#KEY_REFRESH_TOKEN}
     * for the security note on holding it.
     */
    @PluginMethod
    public void setAuthToken(PluginCall call) {
        String idToken = call.getString("idToken");
        if (TextUtils.isEmpty(idToken)) {
            call.reject("idToken is required");
            return;
        }

        double expiresAtRaw = call.getDouble("expiresAtMs", 0d);
        String refreshToken = call.getString("refreshToken");

        SharedPreferences.Editor edit = WidgetCacheStore.prefs(getContext())
                .edit()
                .putString(SnapMessagingService.KEY_ID_TOKEN, idToken)
                .putLong(SnapMessagingService.KEY_ID_TOKEN_EXPIRES_AT, (long) expiresAtRaw);

        // Only written when supplied. A call that omits it must not silently wipe a
        // refresh token stored by an earlier call, or the push path would lose the
        // ability to refresh the moment any caller passed an ID token on its own.
        if (!TextUtils.isEmpty(refreshToken)) {
            edit.putString(SnapMessagingService.KEY_REFRESH_TOKEN, refreshToken);
        }
        edit.apply();

        call.resolve();
    }

    /**
     * Removes the stored ID token AND the refresh token. Called on sign-out so a
     * signed-out device cannot keep reading snaps in the background.
     *
     * <p>Clearing the refresh token here is the part that matters: leaving it behind
     * would let the push path mint a fresh ID token for an account that has signed out,
     * so the device would keep pulling snaps indefinitely. The clear also bumps the auth
     * generation, so a token exchange or push already in flight persists nothing. See
     * {@link SnapMessagingService#clearAuthToken}.
     */
    @PluginMethod
    public void clearAuthToken(PluginCall call) {
        SnapMessagingService.clearAuthToken(getContext());
        call.resolve();
    }

    /**
     * Saves a snap into the device's photo gallery.
     *
     * <p>Expected data: {@code imageDataUrl} (a {@code data:image/...;base64,...}
     * URL, required) and {@code filename} (optional, defaults to a timestamp).
     * The gallery MIME type and the file extension follow the payload's
     * {@code data:image/...} prefix (jpeg, webp or png; JPEG otherwise).
     * Resolves with {@code { saved: true, uri }}.
     *
     * <p>WHY THIS IS NATIVE: the web way to save an image is an
     * {@code <a download>} pointing at a {@code data:} or {@code blob:} URL. A
     * Capacitor WebView registers no {@code DownloadListener}, so such a click does
     * nothing at all — silently. The download control would look functional and
     * save nothing, which is the same class of defect as a button that pretends to
     * send a reaction.
     *
     * <p>Writing through {@link MediaStore} on API 29+ needs NO storage permission,
     * which is why the manifest can keep {@code WRITE_EXTERNAL_STORAGE} removed.
     * On API 24–28 that permission WOULD be required, so those devices are rejected
     * with a clear message and the JS layer falls back to the browser anchor.
     */
    @PluginMethod
    public void saveImage(PluginCall call) {
        String dataUrl = call.getString("imageDataUrl");
        if (TextUtils.isEmpty(dataUrl)) {
            call.reject("imageDataUrl is required");
            return;
        }

        byte[] bytes = WidgetCacheStore.decodeDataUrl(dataUrl);
        if (bytes == null || bytes.length == 0) {
            call.reject("imageDataUrl did not contain decodable base64 image data");
            return;
        }

        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.Q) {
            // Pre-Android-10 needs WRITE_EXTERNAL_STORAGE, which this app
            // deliberately does not request.
            call.reject("UNSUPPORTED_OS_VERSION");
            return;
        }

        String mime = WidgetCacheStore.mimeTypeOf(dataUrl);
        String extension = WidgetCacheStore.extensionFor(mime);
        String filename = trimToEmpty(call.getString("filename"));
        if (TextUtils.isEmpty(filename)) {
            filename = "quickpic-" + System.currentTimeMillis() + "." + extension;
        } else {
            filename = withExtension(filename, mime, extension);
        }

        ContentResolver resolver = getContext().getContentResolver();
        ContentValues values = new ContentValues();
        values.put(MediaStore.MediaColumns.DISPLAY_NAME, filename);
        values.put(MediaStore.MediaColumns.MIME_TYPE, mime);
        values.put(
                MediaStore.MediaColumns.RELATIVE_PATH,
                Environment.DIRECTORY_PICTURES + "/QuickPic");

        Uri uri = resolver.insert(MediaStore.Images.Media.EXTERNAL_CONTENT_URI, values);
        if (uri == null) {
            call.reject("Could not create a gallery entry for the image.");
            return;
        }

        OutputStream out = null;
        try {
            out = resolver.openOutputStream(uri);
            if (out == null) {
                throw new IOException("Gallery entry could not be opened for writing");
            }
            out.write(bytes);
            out.flush();
        } catch (IOException e) {
            // Roll the placeholder entry back so a failed save does not leave an
            // empty item in the user's gallery.
            resolver.delete(uri, null, null);
            Log.w(TAG, "Saving the snap to the gallery failed: " + e.getMessage());
            call.reject("Could not write the image to the gallery.");
            return;
        } finally {
            if (out != null) {
                try {
                    out.close();
                } catch (IOException ignored) {
                    // Nothing useful to do.
                }
            }
        }

        JSObject result = new JSObject();
        result.put("saved", true);
        result.put("uri", uri.toString());
        call.resolve(result);
    }

    /**
     * Returns {@code filename} with an extension that matches {@code mime}: a
     * disagreeing extension is replaced and a missing one is appended, so the gallery
     * never lists a WebP as {@code .jpg}. {@code .jpeg} is accepted for JPEG.
     */
    private static String withExtension(String filename, String mime, String extension) {
        int dot = filename.lastIndexOf('.');
        String base = dot > 0 ? filename.substring(0, dot) : filename;
        if (dot > 0) {
            String current = filename.substring(dot + 1).toLowerCase(Locale.ROOT);
            if (current.equals(extension)
                    || ("image/jpeg".equals(mime) && current.equals("jpeg"))) {
                return filename;
            }
        }
        return base + "." + extension;
    }

    private static String trimToEmpty(String value) {
        return value == null ? "" : value.trim();
    }
}
