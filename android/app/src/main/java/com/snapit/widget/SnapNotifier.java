package com.snapit.widget;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.os.Build;
import android.text.TextUtils;
import android.util.Log;

/**
 * Posts the "your partner sent you a photo" status bar notification, and the
 * relay-built notifications for reactions, notes, memories and unlocks.
 *
 * <p><strong>Why this class exists.</strong> {@link SnapMessagingService} received
 * data-only pushes and used them solely to refresh the home screen widget — it never
 * told the user anything. So a photo could arrive, the widget could silently update,
 * and unless you happened to look at your home screen you would never know. This is
 * the missing user-visible half of that path.
 *
 * <p><strong>Deliberately separate from the messaging service.</strong> The
 * widget-cache test harness ({@code android/widget-cache-test/run.sh}) compiles
 * {@link SnapMessagingService} against a small set of hand-written Android fakes. All
 * of the notification API surface below — {@code NotificationChannel},
 * {@code NotificationManager}, {@code Notification.Builder} — would have to be faked
 * too if it lived inline. Keeping it behind this one seam means the harness fakes a
 * single no-op class instead, which is the same reasoning that already keeps
 * {@code WidgetCachePlugin} and {@code WidgetRefreshWorker} out of that harness.
 *
 * <p><strong>What this does NOT do.</strong> It does not ask for permission. On
 * Android 13+ posting requires the {@code POST_NOTIFICATIONS} runtime grant, which is
 * requested in {@link MainActivity} because only an Activity can. Without the grant
 * every post here is dropped by the system, silently and without an exception — so
 * the absence of a crash is not evidence that a notification appeared.
 */
final class SnapNotifier {

    private static final String TAG = "SnapNotifier";

    /** Channel id for new-snap alerts. Stable: changing it resets user preferences. */
    static final String CHANNEL_ID = "snapit_new_snaps";

    /**
     * Channel for reactions, notes, memories and unlocks. Separate from new photos so
     * either can be muted on its own. Stable for the same reason as {@link #CHANNEL_ID}.
     */
    static final String EVENT_CHANNEL_ID = "snapit_partner_activity";

    /**
     * One fixed notification id, so a newer snap REPLACES the previous alert rather
     * than stacking.
     *
     * <p>That matches how the rest of the app behaves — the widget and the home
     * preview both show only the latest photo, so a pile of older alerts would point
     * at photos the app is no longer showing. Whether a post alerts is decided per
     * snap by {@link #onlyAlertOnce(String, String)}.
     */
    private static final int NOTIFICATION_ID = 1001;

    /** Widget-prefs key holding the snapId of the last posted notification. */
    static final String KEY_LAST_NOTIFIED_SNAP_ID = "last_notified_snap_id";

    private SnapNotifier() {
    }

    /**
     * Whether a post for {@code snapId} should update silently.
     *
     * <p>True only when it is the same snap as the last one notified, so a re-delivery
     * updates in place. A different snap, or the first one, alerts again.
     */
    static boolean onlyAlertOnce(String last, String snapId) {
        return last != null && !last.isEmpty() && last.equals(snapId);
    }

    /**
     * Posts (or replaces) the new-snap notification.
     *
     * <p>Never throws: a notification is a courtesy, and the widget refresh that runs
     * alongside it must not be lost because posting failed.
     *
     * @param context any context
     * @param snapId id of the snap being announced
     * @param senderName display name of the sender, may be empty
     * @param caption the snap's caption, may be empty
     */
    static void notifyNewSnap(Context context, String snapId, String senderName, String caption) {
        notifyNewSnap(context, snapId, senderName, caption, null);
    }

    /**
     * As {@link #notifyNewSnap(Context, String, String, String)}, with the snap's
     * {@code circleId} (when the push carries it) for the tap intent.
     */
    static void notifyNewSnap(Context context, String snapId, String senderName, String caption,
            String circleId) {
        if (context == null) {
            return;
        }
        try {
            NotificationManager manager =
                    (NotificationManager) context.getSystemService(Context.NOTIFICATION_SERVICE);
            if (manager == null) {
                return;
            }

            ensureChannel(context, manager);
            SharedPreferences prefs = WidgetCacheStore.prefs(context);

            String title = TextUtils.isEmpty(senderName)
                    ? context.getString(R.string.snap_notification_title_fallback)
                    : context.getString(R.string.snap_notification_title, senderName);
            String body = TextUtils.isEmpty(caption)
                    ? context.getString(R.string.snap_notification_body_fallback)
                    : caption;

            Notification.Builder builder = Build.VERSION.SDK_INT >= Build.VERSION_CODES.O
                    ? new Notification.Builder(context, CHANNEL_ID)
                    : new Notification.Builder(context);

            builder.setSmallIcon(R.drawable.ic_notification)
                    .setContentTitle(title)
                    .setContentText(body)
                    .setAutoCancel(true)
                    .setOnlyAlertOnce(onlyAlertOnce(prefs.getString(KEY_LAST_NOTIFIED_SNAP_ID, ""), snapId))
                    .setContentIntent(openAppIntent(context, NOTIFICATION_ID,
                            SnapMessagingService.TYPE_SNAP, snapId, circleId));

            manager.notify(NOTIFICATION_ID, builder.build());
            prefs.edit().putString(KEY_LAST_NOTIFIED_SNAP_ID, snapId == null ? "" : snapId).apply();
        } catch (RuntimeException e) {
            Log.w(TAG, "Could not post the new-snap notification.", e);
        }
    }

    /**
     * Notification id for an event type. One per type, so a reaction never replaces
     * the new-photo alert, and a newer event of the same type replaces the older one.
     */
    static int eventNotificationId(String type) {
        if (SnapMessagingService.TYPE_REACTION.equals(type)) {
            return 1002;
        }
        if (SnapMessagingService.TYPE_NOTE.equals(type)) {
            return 1003;
        }
        if (SnapMessagingService.TYPE_MEMORY.equals(type)) {
            return 1004;
        }
        return 1005;
    }

    /**
     * Posts (or replaces) the notification for a reaction, note, memory or unlock.
     *
     * <p>Never throws, for the same reason as {@link #notifyNewSnap}.
     *
     * @param context any context
     * @param type one of the event types in {@link SnapMessagingService}
     * @param title the relay-built title, non-empty
     * @param body the relay-built body, may be empty
     */
    static void notifyEvent(Context context, String type, String title, String body) {
        notifyEvent(context, type, title, body, null, null);
    }

    /**
     * As {@link #notifyEvent(Context, String, String, String)}, with the item a tap
     * opens: {@code eventId} (the reaction's snap, the note or the memory) and, when
     * known, its {@code circleId}.
     */
    static void notifyEvent(Context context, String type, String title, String body,
            String eventId, String circleId) {
        if (context == null || TextUtils.isEmpty(title)) {
            return;
        }
        try {
            NotificationManager manager =
                    (NotificationManager) context.getSystemService(Context.NOTIFICATION_SERVICE);
            if (manager == null) {
                return;
            }

            ensureEventChannel(context, manager);

            Notification.Builder builder = Build.VERSION.SDK_INT >= Build.VERSION_CODES.O
                    ? new Notification.Builder(context, EVENT_CHANNEL_ID)
                    : new Notification.Builder(context);

            builder.setSmallIcon(R.drawable.ic_notification)
                    .setContentTitle(title)
                    .setContentText(TextUtils.isEmpty(body)
                            ? context.getString(R.string.snap_notification_body_fallback)
                            : body)
                    .setAutoCancel(true)
                    .setContentIntent(openAppIntent(context, eventNotificationId(type),
                            type, eventId, circleId));

            manager.notify(eventNotificationId(type), builder.build());
        } catch (RuntimeException e) {
            Log.w(TAG, "Could not post the " + type + " notification.", e);
        }
    }

    /** Creates the partner-activity channel if it does not exist. See {@link #ensureChannel}. */
    private static void ensureEventChannel(Context context, NotificationManager manager) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) {
            return;
        }
        NotificationChannel channel = new NotificationChannel(
                EVENT_CHANNEL_ID,
                context.getString(R.string.event_channel_name),
                NotificationManager.IMPORTANCE_HIGH);
        channel.setDescription(context.getString(R.string.event_channel_description));
        manager.createNotificationChannel(channel);
    }

    /**
     * Creates the notification channel if it does not exist.
     *
     * <p>Required on Android 8+: a notification posted to a channel that was never
     * created is dropped. {@code createNotificationChannel} is idempotent and cheap,
     * and importantly it does NOT overwrite settings the user has since changed, so
     * calling it before every post is safe.
     */
    private static void ensureChannel(Context context, NotificationManager manager) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) {
            return;
        }
        NotificationChannel channel = new NotificationChannel(
                CHANNEL_ID,
                context.getString(R.string.snap_channel_name),
                // HIGH so a photo from your partner surfaces as a heads-up alert. It
                // is always a direct, person-to-person message rather than anything
                // automated.
                NotificationManager.IMPORTANCE_HIGH);
        channel.setDescription(context.getString(R.string.snap_channel_description));
        manager.createNotificationChannel(channel);
    }

    /**
     * Tapping the notification opens the app at the item: the type and ids travel as
     * extras, which {@link MainActivity} forwards to the web layer.
     *
     * <p>The request code is the notification id, so each notification keeps its own
     * PendingIntent; with one shared code, {@code FLAG_UPDATE_CURRENT} would rewrite
     * the extras of every other live notification.
     */
    private static PendingIntent openAppIntent(Context context, int requestCode, String type,
            String id, String circleId) {
        Intent intent = new Intent(context, MainActivity.class);
        // Reuse the existing task rather than stacking a second copy of the app on
        // top of itself when it is already open.
        intent.setFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_CLEAR_TOP);
        intent.putExtra(MainActivity.EXTRA_OPEN_TYPE, type == null ? "" : type);
        if (!TextUtils.isEmpty(id)) {
            intent.putExtra(MainActivity.EXTRA_OPEN_ID, id);
        }
        if (!TextUtils.isEmpty(circleId)) {
            intent.putExtra(MainActivity.EXTRA_OPEN_CIRCLE_ID, circleId);
        }
        // FLAG_IMMUTABLE is mandatory from Android 12 (S) — a mutable PendingIntent
        // without an explicit flag throws there.
        int flags = Build.VERSION.SDK_INT >= Build.VERSION_CODES.M
                ? PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE
                : PendingIntent.FLAG_UPDATE_CURRENT;
        return PendingIntent.getActivity(context, requestCode, intent, flags);
    }
}
