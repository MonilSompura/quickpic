package com.snapit.widget;

import android.content.Context;

/**
 * Stand-in for the real {@code SnapNotifier} on the JVM harness.
 *
 * <p>{@link SnapMessagingService#handleSnapPayload} posts a status bar notification
 * when a new snap arrives, so the symbol has to resolve for the service to compile.
 * The real notifier is not compiled here: it touches {@code NotificationManager},
 * {@code NotificationChannel}, {@code Notification.Builder}, and
 * {@code android.os.Build.VERSION}, none of which this harness has any reason to
 * fake. Same rationale as the {@code MainActivity} stub next to this file.
 *
 * <p>It posts nothing. It records each call (a count plus the last arguments) so a
 * suite can assert whether, and with what, the service would have alerted the user.
 * The record is process-wide, so a suite calls {@link #reset()} before each case that
 * inspects it. Suites that do not inspect it are unaffected by it.
 */
final class SnapNotifier {

    private static int calls;
    private static Context lastContext;
    private static String lastSnapId;
    private static String lastSenderName;
    private static String lastCaption;

    private SnapNotifier() {
    }

    /** Records the call; posts nothing. */
    static synchronized void notifyNewSnap(Context context, String snapId, String senderName,
            String caption) {
        calls++;
        lastContext = context;
        lastSnapId = snapId;
        lastSenderName = senderName;
        lastCaption = caption;
    }

    /** As the four-argument form; the circle id is not recorded. */
    static synchronized void notifyNewSnap(Context context, String snapId, String senderName,
            String caption, String circleId) {
        notifyNewSnap(context, snapId, senderName, caption);
    }

    private static int eventCalls;
    private static String lastEventType;
    private static String lastEventTitle;
    private static String lastEventBody;

    private static String lastEventId;
    /** Records an event post with the ids a tap opens; posts nothing. */
    static synchronized void notifyEvent(Context context, String type, String title, String body,
            String eventId, String circleId) {
        notifyEvent(context, type, title, body);
        lastEventId = eventId;
    }
    /** Event id passed to the most recent {@code notifyEvent}, or {@code null}. */
    static synchronized String lastEventId() {
        return lastEventId;
    }
    /** Records an event post; posts nothing. Counted separately from snaps. */
    static synchronized void notifyEvent(Context context, String type, String title, String body) {
        eventCalls++;
        lastContext = context;
        lastEventType = type;
        lastEventTitle = title;
        lastEventBody = body;
    }

    /** Number of {@code notifyEvent} calls since the last {@link #reset()}. */
    static synchronized int eventCallCount() {
        return eventCalls;
    }

    static synchronized String lastEventType() {
        return lastEventType;
    }

    static synchronized String lastEventTitle() {
        return lastEventTitle;
    }

    static synchronized String lastEventBody() {
        return lastEventBody;
    }

    /** Forgets every recorded call. */
    static synchronized void reset() {
        lastEventId = null;
        eventCalls = 0;
        lastEventType = null;
        lastEventTitle = null;
        lastEventBody = null;
        calls = 0;
        lastContext = null;
        lastSnapId = null;
        lastSenderName = null;
        lastCaption = null;
    }

    /** Number of {@code notifyNewSnap} calls since the last {@link #reset()}. */
    static synchronized int callCount() {
        return calls;
    }

    /** Context passed to the most recent call, or {@code null} when there was none. */
    static synchronized Context lastContext() {
        return lastContext;
    }

    /** SnapId passed to the most recent call, or {@code null} when there was none. */
    static synchronized String lastSnapId() {
        return lastSnapId;
    }

    /** Sender name passed to the most recent call, or {@code null} when there was none. */
    static synchronized String lastSenderName() {
        return lastSenderName;
    }

    /** Caption passed to the most recent call, or {@code null} when there was none. */
    static synchronized String lastCaption() {
        return lastCaption;
    }

    /** The most recent call in readable form, for failure messages. */
    static synchronized String describeLastCall() {
        if (calls == 0) {
            return "none";
        }
        return "notifyNewSnap(snapId=" + quote(lastSnapId)
                + ", senderName=" + quote(lastSenderName)
                + ", caption=" + quote(lastCaption) + ")";
    }

    private static String quote(String value) {
        return value == null ? "null" : "'" + value + "'";
    }
}
