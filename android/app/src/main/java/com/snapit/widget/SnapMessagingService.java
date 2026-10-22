package com.snapit.widget;

import android.content.Context;
import android.content.SharedPreferences;
import android.text.TextUtils;
import android.util.Log;

import com.google.firebase.FirebaseApp;
import com.google.firebase.messaging.FirebaseMessagingService;
import com.google.firebase.messaging.RemoteMessage;

import org.json.JSONException;
import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.InterruptedIOException;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.net.URLEncoder;
import java.nio.charset.StandardCharsets;
import java.text.ParseException;
import java.text.SimpleDateFormat;
import java.util.Locale;
import java.util.Map;
import java.util.TimeZone;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.TimeoutException;
import java.util.concurrent.atomic.AtomicReference;

/**
 * Receives data-only snap pushes and refreshes the widget cache
 * (Requirements 16.3, 16.4, 16.5, 16.8).
 *
 * <p>The Cloud Function fan-out ({@code functions/index.js}) sends a data-only,
 * high-priority message carrying {@code snapId} plus small metadata — never the
 * image bytes, because FCM data payloads are capped at ~4 KB and a thumbnail is
 * up to 64 KB. This service therefore <em>fetches</em> the thumbnail by
 * {@code snapId} and then publishes it through {@link WidgetCacheStore}, the
 * single writer shared with the WebView bridge.
 *
 * <h3>Authentication</h3>
 * The authenticated session lives in the WebView's Firebase JS SDK, so the native
 * side has no {@code FirebaseAuth} user of its own. The web layer therefore
 * publishes its Firebase ID token (and that token's expiry) down to this process
 * via {@link WidgetCachePlugin}, and the fetch forwards it as a bearer token.
 *
 * <p>ID tokens are valid for one hour. A token that is missing or past
 * {@link #TOKEN_EXPIRY_SKEW_MS} of its expiry is treated as a hard,
 * non-retryable failure: the push is abandoned immediately rather than burning
 * three ten-second attempts on a request that is guaranteed to be rejected by the
 * membership-scoped security rules. The cache is left unchanged (16.8) and the
 * WebView's foreground sync repairs it the next time the app is opened.
 */
public class SnapMessagingService extends FirebaseMessagingService {

    private static final String TAG = "SnapMessagingService";

    // --- FCM data payload keys (must match functions/index.js) ---
    public static final String DATA_SNAP_ID = "snapId";
    public static final String DATA_SENDER_NAME = "senderName";
    public static final String DATA_CAPTION = "caption";
    public static final String DATA_CREATED_AT = "createdAt";

    // --- Typed pushes (must match worker/src/fcm.js) ---
    /** Push type. Absent on pushes from relays that predate typed messages: a snap. */
    public static final String DATA_TYPE = "type";
    /** Relay-built notification title for a non-snap push. */
    public static final String DATA_TITLE = "title";
    /** Relay-built notification body for a non-snap push; may be empty. */
    public static final String DATA_BODY = "body";
    /** Id of the reaction's snap, the note or the memory a non-snap push refers to. */
    public static final String DATA_EVENT_ID = "eventId";
    /** Circle of the item, when the relay includes it. */
    public static final String DATA_CIRCLE_ID = "circleId";

    public static final String TYPE_SNAP = "snap";
    public static final String TYPE_REACTION = "reaction";
    public static final String TYPE_NOTE = "note";
    public static final String TYPE_MEMORY = "memory";
    public static final String TYPE_UNLOCK = "unlock";

    /** Longest title / body posted from a push, in code points. */
    static final int MAX_EVENT_TITLE_LENGTH = 120;
    static final int MAX_EVENT_BODY_LENGTH = 240;

    /**
     * Prefs key holding a Firebase ID token published by the WebView layer, used
     * to authorize the thumbnail read (the snap documents are membership-scoped
     * by the security rules).
     */
    public static final String KEY_ID_TOKEN = "firebase_id_token";

    /**
     * Prefs key holding the epoch-millis expiry of {@link #KEY_ID_TOKEN}. Written
     * alongside the token so this process can tell a usable token from a stale one
     * without attempting a request.
     */
    public static final String KEY_ID_TOKEN_EXPIRES_AT = "firebase_id_token_expires_at";

    /**
     * Prefs key holding the Firebase REFRESH token published by the WebView layer.
     *
     * <p>WHY THIS EXISTS. ID tokens live one hour and only the WebView can mint them, so
     * a device whose app had been closed longer than that could not authenticate the
     * thumbnail read at all — the push arrived, the notification posted, and the widget
     * kept showing the previous photo until the app was next opened. That defeated the
     * point of the widget, whose whole job is to be current without being opened.
     *
     * <p>A refresh token does not expire on a schedule, so with one on hand this process
     * can mint its own ID token via Google's secure-token endpoint and complete the read
     * unattended. See {@link FirestoreThumbFetcher#exchangeRefreshToken}.
     *
     * <p>SECURITY NOTE, deliberately recorded here. This is a longer-lived credential
     * than the ID token it supplements: it grants access to the account until revoked,
     * whereas a stale ID token is inert. It is held in the app's private
     * {@code SharedPreferences} — the same place the Firebase Android SDK persists its
     * own refresh tokens, and unreadable by other apps on a non-rooted device — and it
     * is removed on sign-out by {@link #clearAuthToken}. The exposure
     * is a device with the app installed and already signed in, which is the same
     * exposure as the cached snap it is used to fetch.
     */
    public static final String KEY_REFRESH_TOKEN = "firebase_refresh_token";

    /**
     * Prefs key holding an FCM registration token that rotated while the WebView
     * was not running.
     *
     * <p>Only the web layer can write {@code users/{uid}.fcmTokens} (it owns the
     * authenticated session), so a token that rotates in the background is parked
     * here and picked up by {@link WidgetCachePlugin#getFcmToken} on the next app
     * launch. Without this, a rotated token would silently stop receiving pushes.
     */
    public static final String KEY_PENDING_FCM_TOKEN = "pending_fcm_token";

    /**
     * Prefs key holding the auth generation, a {@code long} that goes up by one on
     * every {@link #clearAuthToken}. In-flight native work captures it when it starts
     * and abandons its result if it has changed, so a sign-out cannot be undone by a
     * token exchange or a push that was already running.
     */
    public static final String KEY_AUTH_GENERATION = "auth_generation";

    /**
     * Guards writes of the stored credential: the clear on sign-out and the
     * persistence of tokens minted by a refresh-token exchange. When both locks are
     * needed, this one is taken before {@link WidgetCacheStore#CACHE_LOCK}.
     */
    static final Object AUTH_LOCK = new Object();

    /** Maximum number of fetch attempts for one payload (16.8). */
    static final int MAX_FETCH_ATTEMPTS = 3;

    /** Wall-clock budget for a single fetch attempt, in millis (16.8). */
    static final int FETCH_TIMEOUT_MS = 10_000;

    /**
     * Overall wall-clock budget for every fetch attempt and backoff of one push, in
     * millis. Each attempt waits at most the time left before this deadline.
     */
    static final long PUSH_FETCH_DEADLINE_MS = 9_000L;

    /** Base backoff between fetch attempts, in millis. */
    static final long RETRY_BACKOFF_MS = 500L;

    /**
     * Refuse to use an ID token within this margin of its expiry, so a token does
     * not lapse mid-request.
     */
    static final long TOKEN_EXPIRY_SKEW_MS = 60_000L;

    /** Pluggable thumbnail source, so the commit logic can be exercised in tests. */
    interface ThumbFetcher {
        /**
         * Fetches the thumbnail (and any authoritative metadata) for a snap.
         *
         * @return the fetched thumbnail, never {@code null}
         * @throws Exception when the snap cannot be fetched or has no thumbnail
         */
        SnapThumb fetch(String snapId) throws Exception;

        /**
         * Abandons any fetch in progress, from any thread. Blocking network I/O
         * ignores interrupts, so a fetcher that holds a connection disconnects it
         * here. Safe to call when nothing is in progress.
         */
        default void abort() {
        }
    }

    /**
     * Signals a fetch failure that retrying cannot fix — currently a missing or
     * expired ID token. {@link #fetchWithRetries} abandons the payload on sight of
     * this rather than sleeping through the remaining attempts.
     */
    static final class NonRetryableFetchException extends IOException {
        NonRetryableFetchException(String message) {
            super(message);
        }
    }

    /** Result of a successful thumbnail fetch. */
    static final class SnapThumb {
        final byte[] imageBytes;
        final String senderName;
        final String caption;
        final long createdAtMs;
        /** The document's {@code filterStyle}; {@code null} when the source has none. */
        final String filterStyle;

        SnapThumb(byte[] imageBytes, String senderName, String caption, long createdAtMs) {
            this(imageBytes, senderName, caption, createdAtMs, null);
        }

        SnapThumb(byte[] imageBytes, String senderName, String caption, long createdAtMs,
                String filterStyle) {
            this.imageBytes = imageBytes;
            this.senderName = senderName;
            this.caption = caption;
            this.createdAtMs = createdAtMs;
            this.filterStyle = filterStyle;
        }
    }

    @Override
    public void onMessageReceived(RemoteMessage message) {
        handlePayload(this, message.getData(), new FirestoreThumbFetcher(this));
    }

    /**
     * Routes one push on its {@link #DATA_TYPE}.
     *
     * <p>A missing or empty type, or {@link #TYPE_SNAP}, is a snap and goes through
     * {@link #handleSnapPayload} unchanged. A known event type only posts the
     * relay-built notification. An unknown type is ignored, so a newer relay cannot
     * make this build do anything it does not understand.
     *
     * @return what the chosen handler returned; {@code false} for an ignored push
     */
    static boolean handlePayload(Context context, Map<String, String> data, ThumbFetcher fetcher) {
        if (context == null || data == null) {
            return false;
        }
        String type = trimToEmpty(data.get(DATA_TYPE));
        if (TextUtils.isEmpty(type) || TYPE_SNAP.equals(type)) {
            return handleSnapPayload(context, data, fetcher);
        }
        return handleEventPayload(context, type, data);
    }

    /** True for the non-snap push types this build can display. */
    static boolean isEventType(String type) {
        return TYPE_REACTION.equals(type)
                || TYPE_NOTE.equals(type)
                || TYPE_MEMORY.equals(type)
                || TYPE_UNLOCK.equals(type);
    }

    /**
     * Posts the notification for a reaction, note, memory or unlock push.
     *
     * <p>The text is the relay's, built server-side from Firestore. Nothing is
     * fetched and the widget is not touched: these events do not change the photo it
     * shows. A device with no stored credential is signed out and posts nothing,
     * matching the snap path.
     *
     * @return {@code true} when a notification was handed to {@link SnapNotifier}
     */
    static boolean handleEventPayload(Context context, String type, Map<String, String> data) {
        if (context == null || data == null || !isEventType(type)) {
            Log.w(TAG, "Ignoring push of unsupported type.");
            return false;
        }
        SharedPreferences authPrefs = WidgetCacheStore.prefs(context);
        if (TextUtils.isEmpty(authPrefs.getString(KEY_ID_TOKEN, ""))
                && TextUtils.isEmpty(authPrefs.getString(KEY_REFRESH_TOKEN, ""))) {
            Log.d(TAG, "No stored credential; ignoring " + type + " payload.");
            return false;
        }
        String title = singleLine(data.get(DATA_TITLE), MAX_EVENT_TITLE_LENGTH);
        if (TextUtils.isEmpty(title)) {
            Log.w(TAG, "Event payload has no title; ignoring.");
            return false;
        }
        String body = singleLine(data.get(DATA_BODY), MAX_EVENT_BODY_LENGTH);
        // The ids ride on the tap intent so the app can open the item.
        SnapNotifier.notifyEvent(context, type, title, body,
                trimToEmpty(data.get(DATA_EVENT_ID)), trimToEmpty(data.get(DATA_CIRCLE_ID)));
        return true;
    }

    /**
     * Collapses control characters and runs of whitespace to single spaces, trims,
     * and caps the result at {@code maxCodePoints} so an emoji is never split into a
     * lone surrogate.
     */
    static String singleLine(String value, int maxCodePoints) {
        String line = trimToEmpty(value).replaceAll("[\\p{Cntrl}\\s]+", " ").trim();
        if (line.codePointCount(0, line.length()) <= maxCodePoints) {
            return line;
        }
        return line.substring(0, line.offsetByCodePoints(0, maxCodePoints)).trim();
    }

    @Override
    public void onNewToken(String token) {
        // Registration onto users/{uid}.fcmTokens requires the authenticated
        // session, which lives in the WebView (Requirement 16.2). Park the rotated
        // token so WidgetCachePlugin#getFcmToken can hand it to the web layer on
        // the next launch.
        if (TextUtils.isEmpty(token)) {
            return;
        }
        Log.d(TAG, "FCM registration token rotated; parking it for the web layer.");
        WidgetCacheStore.prefs(this)
                .edit()
                .putString(KEY_PENDING_FCM_TOKEN, token)
                .apply();
    }

    /** The current auth generation; 0 when none has been recorded. */
    static long authGeneration(SharedPreferences prefs) {
        return prefs.getLong(KEY_AUTH_GENERATION, 0L);
    }

    /**
     * Removes the stored ID token, its expiry and the refresh token, and bumps the
     * auth generation, all in one commit. Called on sign-out.
     *
     * <p>Clearing the refresh token is the part that matters: leaving it behind would
     * let the push path mint a fresh ID token for an account that has signed out. The
     * generation bump makes any exchange or push already in flight discard its result.
     * Holding {@link WidgetCacheStore#CACHE_LOCK} as well means a push's
     * generation check and its commit cannot straddle the bump.
     *
     * @return whether the clear was committed
     */
    static boolean clearAuthToken(Context context) {
        synchronized (AUTH_LOCK) {
            synchronized (WidgetCacheStore.CACHE_LOCK) {
                SharedPreferences prefs = WidgetCacheStore.prefs(context);
                return prefs.edit()
                        .remove(KEY_ID_TOKEN)
                        .remove(KEY_ID_TOKEN_EXPIRES_AT)
                        .remove(KEY_REFRESH_TOKEN)
                        .putLong(KEY_AUTH_GENERATION, authGeneration(prefs) + 1L)
                        .commit();
            }
        }
    }

    /**
     * Processes one snap payload: idempotence guard, bounded-retry fetch, atomic
     * commit, widget update.
     *
     * <p>The network fetch runs OUTSIDE {@link WidgetCacheStore#CACHE_LOCK}. Holding
     * the lock across it (as this once did) could block a foreground bridge call
     * from the WebView for up to three ten-second attempts plus backoff, stalling
     * the UI thread that is waiting on the plugin. Instead the snapId is checked
     * cheaply up front to avoid a pointless fetch, and
     * {@link WidgetCacheStore#commitSnap} re-checks it under the lock before
     * writing, so a concurrent writer cannot be clobbered.
     *
     * @return {@code true} when the cache was updated and the widget refreshed;
     *     {@code false} when the payload was a no-op or was discarded, in which
     *     case the persisted state is unchanged
     */
    static boolean handleSnapPayload(Context context, Map<String, String> data, ThumbFetcher fetcher) {
        if (context == null || data == null) {
            return false;
        }
        String snapId = trimToEmpty(data.get(DATA_SNAP_ID));
        if (TextUtils.isEmpty(snapId)) {
            Log.w(TAG, "Snap payload has no snapId; ignoring.");
            return false;
        }
        // A clear that lands after this point makes the commit below a no-op.
        long generation = authGeneration(WidgetCacheStore.prefs(context));

        // 16.5 — a re-delivery of the persisted snap needs no fetch and no write.
        synchronized (WidgetCacheStore.CACHE_LOCK) {
            if (snapId.equals(WidgetCacheStore.persistedSnapId(WidgetCacheStore.prefs(context)))) {
                Log.d(TAG, "Snap already persisted; no-op.");
                return false;
            }
        }

        // A device with no stored credential is signed out: post nothing, fetch
        // nothing, write nothing. An expired ID token still counts as a credential,
        // and so does a refresh token alone, since either can still yield a fetch.
        SharedPreferences authPrefs = WidgetCacheStore.prefs(context);
        if (TextUtils.isEmpty(authPrefs.getString(KEY_ID_TOKEN, ""))
                && TextUtils.isEmpty(authPrefs.getString(KEY_REFRESH_TOKEN, ""))) {
            Log.d(TAG, "No stored credential; ignoring snap payload.");
            return false;
        }

        // Tell the user, BEFORE the fetch and regardless of whether it succeeds.
        //
        // The push itself carries the sender and caption, which is everything the
        // notification needs — the fetch below is only for the widget's thumbnail. So
        // a failed fetch (an expired ID token being the common case) should still not
        // cost the user the one thing they actually care about: knowing a photo
        // arrived. Posting here rather than after the commit also means the alert does
        // not depend on the widget path working at all.
        //
        // Placed after the idempotence check so a snap already on screen is not
        // re-announced. A retried delivery of a snap whose fetch previously failed can
        // still reach this line. The notification uses one fixed id, so it always
        // replaces the previous one; it alerts again only when the snapId differs from
        // the last one notified, so a retry of the same snap updates silently.
        SnapNotifier.notifyNewSnap(context, snapId, data.get(DATA_SENDER_NAME), data.get(DATA_CAPTION),
                trimToEmpty(data.get(DATA_CIRCLE_ID)));

        SnapThumb thumb = fetchWithRetries(fetcher, snapId);
        if (thumb == null || thumb.imageBytes == null || thumb.imageBytes.length == 0) {
            // 16.8 — discard after the final failed attempt, state unchanged.
            Log.w(TAG, "Thumbnail fetch failed; discarding payload.");
            return false;
        }

        // The push metadata wins when present; the fetched document is the
        // fallback so a sparse payload still yields a complete cache entry.
        String senderName = firstNonEmpty(data.get(DATA_SENDER_NAME), thumb.senderName);
        String caption = firstNonEmpty(data.get(DATA_CAPTION), thumb.caption);
        long createdAtMs = parseMillis(data.get(DATA_CREATED_AT));
        if (createdAtMs <= 0L) {
            createdAtMs = thumb.createdAtMs;
        }

        synchronized (WidgetCacheStore.CACHE_LOCK) {
            if (authGeneration(WidgetCacheStore.prefs(context)) != generation) {
                Log.d(TAG, "Signed out while the snap was fetched; discarding payload.");
                return false;
            }
            // The filter comes from the fetched document only; the push carries none.
            if (!WidgetCacheStore.commitSnap(context, snapId, senderName, caption, createdAtMs,
                    thumb.imageBytes, "", false, thumb.filterStyle)) {
                return false;
            }
        }

        // The cache is already consistent, and rendering reads it through its own
        // prefs handle.
        SnapWidgetProvider.updateAllWidgets(context);
        return true;
    }

    /**
     * Fetches the thumbnail, retrying up to {@link #MAX_FETCH_ATTEMPTS} times, all
     * within {@link #PUSH_FETCH_DEADLINE_MS}. Each attempt waits at most
     * {@code min(FETCH_TIMEOUT_MS, remaining)}; a backoff that would reach the
     * deadline ends the loop instead of sleeping (16.8, 2.10).
     *
     * <p>A {@link NonRetryableFetchException} stops the loop immediately: retrying a
     * request that has no valid credential only wastes time and battery.
     *
     * @return the thumbnail, or {@code null} when every attempt failed or the
     *     deadline passed
     */
    static SnapThumb fetchWithRetries(ThumbFetcher fetcher, String snapId) {
        if (fetcher == null) {
            return null;
        }
        long deadlineNanos = System.nanoTime()
                + TimeUnit.MILLISECONDS.toNanos(PUSH_FETCH_DEADLINE_MS);
        for (int attempt = 1; attempt <= MAX_FETCH_ATTEMPTS; attempt++) {
            long remainingMs = remainingMillis(deadlineNanos);
            if (remainingMs <= 0L) {
                Log.w(TAG, "Push fetch deadline reached before attempt " + attempt + ".");
                return null;
            }
            try {
                SnapThumb thumb = fetchOnce(fetcher, snapId,
                        Math.min((long) FETCH_TIMEOUT_MS, remainingMs));
                if (thumb != null && thumb.imageBytes != null && thumb.imageBytes.length > 0) {
                    return thumb;
                }
                Log.w(TAG, "Fetch attempt " + attempt + " returned no image.");
            } catch (InterruptedException e) {
                Thread.currentThread().interrupt();
                return null;
            } catch (NonRetryableFetchException e) {
                Log.w(TAG, "Fetch cannot succeed as configured: " + e.getMessage());
                return null;
            } catch (Exception e) {
                if (isNonRetryable(e)) {
                    Log.w(TAG, "Fetch cannot succeed as configured: " + e.getMessage());
                    return null;
                }
                Log.w(TAG, "Fetch attempt " + attempt + " failed: " + e.getMessage());
            }

            if (attempt < MAX_FETCH_ATTEMPTS) {
                long backoffMs = RETRY_BACKOFF_MS * attempt;
                if (backoffMs >= remainingMillis(deadlineNanos)) {
                    Log.w(TAG, "Push fetch deadline leaves no time for attempt "
                            + (attempt + 1) + ".");
                    return null;
                }
                if (!sleepQuietly(backoffMs)) {
                    return null;
                }
            }
        }
        return null;
    }

    private static long remainingMillis(long deadlineNanos) {
        return TimeUnit.NANOSECONDS.toMillis(deadlineNanos - System.nanoTime());
    }

    /**
     * True when the throwable (or anything it wraps) signals a non-retryable
     * fetch. The fetch runs on an executor, so the real cause can arrive wrapped
     * in an {@code ExecutionException}.
     */
    private static boolean isNonRetryable(Throwable error) {
        for (Throwable cursor = error; cursor != null; cursor = cursor.getCause()) {
            if (cursor instanceof NonRetryableFetchException) {
                return true;
            }
            if (cursor == cursor.getCause()) {
                break;
            }
        }
        return false;
    }

    /**
     * Runs one fetch attempt under a hard wall-clock budget. An attempt that is
     * abandoned (timed out or interrupted) is aborted through
     * {@link ThumbFetcher#abort()}, because cancelling the future only interrupts
     * and blocking socket I/O ignores interrupts.
     */
    private static SnapThumb fetchOnce(ThumbFetcher fetcher, String snapId, long timeoutMs)
            throws Exception {
        ExecutorService executor = Executors.newSingleThreadExecutor();
        Future<SnapThumb> future = null;
        try {
            future = executor.submit(() -> fetcher.fetch(snapId));
            try {
                return future.get(timeoutMs, TimeUnit.MILLISECONDS);
            } catch (TimeoutException e) {
                abortQuietly(fetcher);
                future.cancel(true);
                throw new IOException("Thumbnail fetch exceeded " + timeoutMs + " ms");
            }
        } finally {
            if (future != null && !future.isDone()) {
                abortQuietly(fetcher);
                future.cancel(true);
            }
            executor.shutdownNow();
        }
    }

    private static void abortQuietly(ThumbFetcher fetcher) {
        try {
            fetcher.abort();
        } catch (RuntimeException e) {
            Log.w(TAG, "Fetcher abort failed: " + e.getMessage());
        }
    }

    /**
     * Reads {@code snaps/{snapId}.thumbData} through the Firestore REST API.
     *
     * <p>REST rather than the native Firestore SDK: the authenticated session
     * lives in the WebView's Firebase JS SDK, so the native side has no
     * {@code FirebaseAuth} user to read with. The ID token the WebView publishes
     * to {@link #KEY_ID_TOKEN} is forwarded as a bearer token. A missing or
     * expired token fails fast and non-retryably.
     */
    static final class FirestoreThumbFetcher implements ThumbFetcher {

        private static final String FIRESTORE_HOST = "https://firestore.googleapis.com/v1";

        /**
         * Google's secure-token endpoint, which trades a refresh token for an ID token.
         * This is the same endpoint the Firebase SDKs use internally.
         */
        private static final String SECURE_TOKEN_HOST =
                "https://securetoken.googleapis.com/v1/token";

        /** Opens the HTTP connection for a URL. A seam so tests can stub the network. */
        interface ConnectionOpener {
            HttpURLConnection open(URL url) throws IOException;
        }

        private final Context context;
        private final ConnectionOpener opener;

        /** The connection currently in use, so {@link #abort()} can disconnect it. */
        private final AtomicReference<HttpURLConnection> active = new AtomicReference<>();

        FirestoreThumbFetcher(Context context) {
            this(context, url -> (HttpURLConnection) url.openConnection());
        }

        FirestoreThumbFetcher(Context context, ConnectionOpener opener) {
            this.context = context.getApplicationContext();
            this.opener = opener;
        }

        @Override
        public SnapThumb fetch(String snapId) throws IOException, JSONException {
            String projectId = resolveProjectId();
            if (TextUtils.isEmpty(projectId)) {
                throw new NonRetryableFetchException(
                        "No Firebase project id available (is google-services.json present?)");
            }

            String idToken = readUsableIdToken();

            URL url = new URL(FIRESTORE_HOST + "/projects/" + projectId
                    + "/databases/(default)/documents/snaps/"
                    + URLEncoder.encode(snapId, "UTF-8"));

            HttpURLConnection connection = openTracked(url);
            try {
                connection.setRequestMethod("GET");
                connection.setConnectTimeout(FETCH_TIMEOUT_MS);
                connection.setReadTimeout(FETCH_TIMEOUT_MS);
                connection.setRequestProperty("Accept", "application/json");
                connection.setRequestProperty("Authorization", "Bearer " + idToken);

                int status = connection.getResponseCode();
                if (status == HttpURLConnection.HTTP_UNAUTHORIZED
                        || status == HttpURLConnection.HTTP_FORBIDDEN) {
                    // The credential was rejected. Retrying with the same token
                    // cannot help; the foreground sync will repair the cache.
                    throw new NonRetryableFetchException(
                            "Firestore rejected the stored ID token (HTTP " + status + ")");
                }
                if (status != HttpURLConnection.HTTP_OK) {
                    throw new IOException("Firestore returned HTTP " + status);
                }
                return parseSnapDocument(readAll(connection.getInputStream()));
            } finally {
                release(connection);
            }
        }

        /** Disconnects the connection in use, if any. Safe from any thread. */
        @Override
        public void abort() {
            HttpURLConnection connection = active.getAndSet(null);
            if (connection != null) {
                connection.disconnect();
            }
        }

        /**
         * Opens a connection and records it as active. An attempt that was already
         * abandoned (its thread interrupted) opens nothing, and one abandoned while
         * opening is disconnected at once.
         */
        private HttpURLConnection openTracked(URL url) throws IOException {
            if (Thread.currentThread().isInterrupted()) {
                throw new InterruptedIOException("Fetch abandoned before connecting");
            }
            HttpURLConnection connection = opener.open(url);
            active.set(connection);
            if (Thread.currentThread().isInterrupted()) {
                release(connection);
                throw new InterruptedIOException("Fetch abandoned while connecting");
            }
            return connection;
        }

        /** Stops tracking the connection and disconnects it. */
        private void release(HttpURLConnection connection) {
            active.compareAndSet(connection, null);
            connection.disconnect();
        }

        /**
         * Returns a non-expired ID token, or throws non-retryably.
         *
         * <p>Previously the token was optional: when absent the request simply went
         * out with no {@code Authorization} header, which the membership-scoped
         * rules always rejected. Since nothing wrote the token at all, that made
         * every push fetch fail with an opaque {@code HTTP 403}. Requiring the
         * token here surfaces the real cause instead.
         */
        private String readUsableIdToken() throws NonRetryableFetchException {
            SharedPreferences prefs = WidgetCacheStore.prefs(context);
            String idToken = prefs.getString(KEY_ID_TOKEN, "");
            long expiresAt = prefs.getLong(KEY_ID_TOKEN_EXPIRES_AT, 0L);

            boolean usable = !TextUtils.isEmpty(idToken)
                    && (expiresAt <= 0L
                            || System.currentTimeMillis() <= expiresAt - TOKEN_EXPIRY_SKEW_MS);
            if (usable) {
                return idToken;
            }

            // The cached token is missing or too close to expiry. Mint a fresh one rather
            // than giving up: this is the ONLY path by which the widget can update while
            // the app is closed, which is the case it exists for.
            String refreshed = exchangeRefreshToken(prefs);
            if (refreshed != null) {
                return refreshed;
            }

            throw new NonRetryableFetchException(TextUtils.isEmpty(idToken)
                    ? "No Firebase ID token available and no refresh token to mint one; "
                            + "open the app to refresh the widget."
                    : "Stored Firebase ID token has expired and could not be refreshed; "
                            + "open the app to refresh the widget.");
        }

        /**
         * Trades the stored refresh token for a fresh ID token via Google's secure-token
         * endpoint, persisting the result so later pushes in the same hour reuse it.
         *
         * <p>Returns {@code null} rather than throwing on every failure mode — no refresh
         * token stored, no API key, a network error, or a rejection. The caller turns that
         * into a single non-retryable failure, because none of these are fixed by trying
         * the same push again: a revoked or rotated refresh token stays revoked, and the
         * foreground sync repairs the cache when the app is next opened.
         *
         * <p>A rejection (HTTP 400, typically {@code TOKEN_EXPIRED} or
         * {@code USER_DISABLED}) also clears the stored credential. Keeping a refresh
         * token that the server has refused means re-attempting a guaranteed-failing
         * exchange on every future push, and holding a credential we know to be dead.
         */
        private String exchangeRefreshToken(SharedPreferences prefs) {
            // Captured before the refresh token is read: any write below happens only
            // if no clear ran since.
            long generation = authGeneration(prefs);
            String refreshToken = prefs.getString(KEY_REFRESH_TOKEN, "");
            if (TextUtils.isEmpty(refreshToken)) {
                return null;
            }

            String apiKey = resolveApiKey();
            if (TextUtils.isEmpty(apiKey)) {
                Log.w(TAG, "No Firebase API key available; cannot refresh the ID token.");
                return null;
            }

            HttpURLConnection connection = null;
            try {
                URL url = new URL(SECURE_TOKEN_HOST + "?key=" + URLEncoder.encode(apiKey, "UTF-8"));
                connection = openTracked(url);
                connection.setRequestMethod("POST");
                connection.setConnectTimeout(FETCH_TIMEOUT_MS);
                connection.setReadTimeout(FETCH_TIMEOUT_MS);
                connection.setDoOutput(true);
                connection.setRequestProperty("Content-Type",
                        "application/x-www-form-urlencoded");

                byte[] body = ("grant_type=refresh_token&refresh_token="
                        + URLEncoder.encode(refreshToken, "UTF-8"))
                        .getBytes(StandardCharsets.UTF_8);
                try (OutputStream out = connection.getOutputStream()) {
                    out.write(body);
                }

                int status = connection.getResponseCode();
                if (status == HttpURLConnection.HTTP_BAD_REQUEST
                        || status == HttpURLConnection.HTTP_UNAUTHORIZED
                        || status == HttpURLConnection.HTTP_FORBIDDEN) {
                    Log.w(TAG, "Refresh token rejected (HTTP " + status + "); discarding it.");
                    synchronized (AUTH_LOCK) {
                        if (authGeneration(prefs) == generation) {
                            prefs.edit().remove(KEY_REFRESH_TOKEN).commit();
                        }
                    }
                    return null;
                }
                if (status != HttpURLConnection.HTTP_OK) {
                    Log.w(TAG, "Secure-token endpoint returned HTTP " + status + ".");
                    return null;
                }

                JSONObject json = new JSONObject(readAll(connection.getInputStream()));
                String idToken = trimToEmpty(json.optString("id_token"));
                if (TextUtils.isEmpty(idToken)) {
                    Log.w(TAG, "Secure-token response carried no id_token.");
                    return null;
                }

                // `expires_in` is seconds, as a string. Fall back to the standard hour if it
                // is missing so a usable token is never discarded over a absent field; the
                // skew check above keeps a slightly optimistic expiry harmless.
                long lifetimeSeconds = 3600L;
                try {
                    long parsed = Long.parseLong(trimToEmpty(json.optString("expires_in")));
                    if (parsed > 0L) {
                        lifetimeSeconds = parsed;
                    }
                } catch (NumberFormatException ignored) {
                    // Keep the default.
                }

                // Persist so subsequent pushes within this token's life skip the exchange,
                // and so a rotated refresh token replaces the one we just used. A clear
                // that ran during the exchange wins: nothing is persisted, and the minted
                // token serves only this read, whose commit the generation check rejects.
                synchronized (AUTH_LOCK) {
                    if (authGeneration(prefs) != generation) {
                        Log.d(TAG, "Signed out during the token exchange; not persisting.");
                        return idToken;
                    }
                    SharedPreferences.Editor edit = prefs.edit()
                            .putString(KEY_ID_TOKEN, idToken)
                            .putLong(KEY_ID_TOKEN_EXPIRES_AT,
                                    System.currentTimeMillis() + lifetimeSeconds * 1000L);
                    String rotated = trimToEmpty(json.optString("refresh_token"));
                    if (!TextUtils.isEmpty(rotated)) {
                        edit.putString(KEY_REFRESH_TOKEN, rotated);
                    }
                    edit.commit();
                }

                Log.d(TAG, "Minted a fresh ID token from the stored refresh token.");
                return idToken;
            } catch (IOException | JSONException e) {
                Log.w(TAG, "Could not refresh the ID token: " + e.getMessage());
                return null;
            } finally {
                if (connection != null) {
                    release(connection);
                }
            }
        }

        /** The project's Web API key, which the secure-token endpoint requires. */
        private String resolveApiKey() {
            try {
                FirebaseApp app = FirebaseApp.getInstance();
                return app == null ? null : app.getOptions().getApiKey();
            } catch (IllegalStateException e) {
                return null;
            }
        }

        private String resolveProjectId() {
            try {
                FirebaseApp app = FirebaseApp.getInstance();
                return app == null ? null : app.getOptions().getProjectId();
            } catch (IllegalStateException e) {
                // No google-services.json / FirebaseApp not initialized.
                return null;
            }
        }
    }

    /** Extracts the thumbnail bytes and fallback metadata from a Firestore REST document. */
    static SnapThumb parseSnapDocument(String json) throws IOException, JSONException {
        JSONObject fields = new JSONObject(json).optJSONObject("fields");
        if (fields == null) {
            throw new IOException("Snap document has no fields");
        }
        byte[] imageBytes = WidgetCacheStore.decodeDataUrl(stringField(fields, "thumbData"));
        if (imageBytes == null || imageBytes.length == 0) {
            throw new IOException("Snap document has no decodable thumbData");
        }
        return new SnapThumb(
                imageBytes,
                stringField(fields, "senderName"),
                stringField(fields, "caption"),
                parseTimestamp(timestampField(fields, "createdAt")),
                SnapFilters.normalize(stringField(fields, "filterStyle")));
    }

    private static String stringField(JSONObject fields, String name) {
        JSONObject field = fields.optJSONObject(name);
        return field == null ? "" : trimToEmpty(field.optString("stringValue", ""));
    }

    private static String timestampField(JSONObject fields, String name) {
        JSONObject field = fields.optJSONObject(name);
        return field == null ? "" : field.optString("timestampValue", "");
    }

    /** Parses an RFC 3339 timestamp into epoch millis, returning {@code 0} on failure. */
    static long parseTimestamp(String timestamp) {
        if (TextUtils.isEmpty(timestamp)) {
            return 0L;
        }
        // Firestore emits fractional seconds of varying precision; SimpleDateFormat
        // cannot express that, so the fraction is dropped before parsing.
        String normalized = timestamp.replace("Z", "");
        int dot = normalized.indexOf('.');
        if (dot >= 0) {
            normalized = normalized.substring(0, dot);
        }
        SimpleDateFormat format = new SimpleDateFormat("yyyy-MM-dd'T'HH:mm:ss", Locale.US);
        format.setTimeZone(TimeZone.getTimeZone("UTC"));
        try {
            return format.parse(normalized).getTime();
        } catch (ParseException e) {
            return 0L;
        }
    }

    private static long parseMillis(String value) {
        if (TextUtils.isEmpty(value)) {
            return 0L;
        }
        try {
            return Long.parseLong(value.trim());
        } catch (NumberFormatException e) {
            return 0L;
        }
    }

    private static String readAll(InputStream in) throws IOException {
        ByteArrayOutputStream buffer = new ByteArrayOutputStream();
        byte[] chunk = new byte[8192];
        int read;
        try {
            while ((read = in.read(chunk)) != -1) {
                buffer.write(chunk, 0, read);
            }
        } finally {
            closeQuietly(in);
        }
        return buffer.toString("UTF-8");
    }

    private static boolean sleepQuietly(long millis) {
        try {
            Thread.sleep(millis);
            return true;
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
            return false;
        }
    }

    private static void closeQuietly(java.io.Closeable closeable) {
        if (closeable == null) {
            return;
        }
        try {
            closeable.close();
        } catch (IOException ignored) {
            // Nothing useful to do.
        }
    }

    private static String firstNonEmpty(String preferred, String fallback) {
        String value = trimToEmpty(preferred);
        return TextUtils.isEmpty(value) ? trimToEmpty(fallback) : value;
    }

    private static String trimToEmpty(String value) {
        return value == null ? "" : value.trim();
    }
}
