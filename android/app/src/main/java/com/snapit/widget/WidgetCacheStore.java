package com.snapit.widget;

import android.content.Context;
import android.content.SharedPreferences;
import android.text.TextUtils;
import android.util.Base64;
import android.util.Log;

import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.util.Locale;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * The single writer for the home screen widget's cache.
 *
 * <p>Three components need to publish a snap to the widget:
 * <ol>
 *   <li>{@link SnapMessagingService} — when an FCM data push arrives;</li>
 *   <li>{@link WidgetCachePlugin} — when the WebView layer syncs the latest snap
 *       on app foreground (the backstop for a missed push);</li>
 *   <li>{@link WidgetRefreshWorker} — which only re-renders and never writes.</li>
 * </ol>
 *
 * <p>All writers funnel through {@link #commitSnap} so the atomicity and
 * idempotence guarantees live in exactly one place rather than being
 * re-implemented (and drifting) per caller.
 *
 * <h3>Atomicity (Requirements 16.3, 16.4)</h3>
 * The image file and the metadata are committed as one unit, in this order:
 * <ol>
 *   <li>bytes are written to a temp file and fsynced;</li>
 *   <li>the current image (if any) is moved aside to a backup;</li>
 *   <li>the temp file is renamed onto {@link SnapWidgetProvider#IMAGE_FILE_NAME}
 *       (a single atomic filesystem operation);</li>
 *   <li>all five metadata keys are written in one
 *       {@link SharedPreferences.Editor#commit()}.</li>
 * </ol>
 * If any step fails the backup is restored, so the persisted state either fully
 * reflects the new payload or is byte-for-byte what it was before.
 *
 * <h3>Idempotence (Requirement 16.5)</h3>
 * A payload whose {@code snapId} equals {@link SnapWidgetProvider#KEY_LAST_SNAP_ID}
 * is a no-op.
 *
 * <h3>Ordering</h3>
 * A different snap that is older than the persisted one is rejected unless the
 * caller explicitly asks to replace newer content.
 */
final class WidgetCacheStore {

    private static final String TAG = "WidgetCacheStore";

    private static final String TMP_SUFFIX = ".tmp";
    private static final String BAK_SUFFIX = ".bak";

    /**
     * Serializes the check-and-commit unit across every writer. FCM delivers on a
     * background thread while the Capacitor bridge calls in on its own thread, so
     * the read-modify-write is guarded rather than merely ordered.
     *
     * <p>Java monitors are reentrant, so a caller that already holds this lock can
     * safely call into {@link #commitSnap}.
     *
     * <p>Deliberately NOT held across a network fetch — see
     * {@link SnapMessagingService#handleSnapPayload}.
     */
    static final Object CACHE_LOCK = new Object();

    private WidgetCacheStore() {
    }

    /** The widget's private preference store. */
    static SharedPreferences prefs(Context context) {
        return context.getSharedPreferences(SnapWidgetProvider.PREFS_NAME, Context.MODE_PRIVATE);
    }

    /** The snapId currently persisted, or {@code ""} when the cache is empty. */
    static String persistedSnapId(SharedPreferences prefs) {
        return prefs.getString(SnapWidgetProvider.KEY_LAST_SNAP_ID, "");
    }

    /**
     * Commits a snap to the cache as one atomic unit, skipping the write when the
     * snap is already persisted.
     *
     * <p>Does NOT refresh the widget; callers do that after releasing the lock, so
     * rendering never happens while the cache is mid-update.
     *
     * @return {@code true} when the cache now fully reflects this snap;
     *     {@code false} when the payload was a no-op or the commit failed, in
     *     which case the persisted state is unchanged
     */
    static boolean commitSnap(Context context, String snapId, String senderName, String caption,
            long createdAtMs, byte[] imageBytes) {
        return commitSnap(context, snapId, senderName, caption, createdAtMs, imageBytes, "");
    }

    /**
     * As {@link #commitSnap(Context, String, String, String, long, byte[])}, with the
     * emoji to show in the widget's corner.
     *
     * <p>Handles a REACTIONS-ONLY change specially. A reaction arrives on a snap that
     * is already cached, so the snapId is unchanged and the idempotence guard would
     * otherwise discard it. When the snapId matches but the reactions differ, only
     * the reactions key is rewritten — the image file is left completely alone, since
     * re-writing several hundred kilobytes to change two characters would be absurd.
     */
    static boolean commitSnap(Context context, String snapId, String senderName, String caption,
            long createdAtMs, byte[] imageBytes, String reactions) {
        return commitSnap(context, snapId, senderName, caption, createdAtMs, imageBytes,
                reactions, false);
    }

    /**
     * As {@link #commitSnap(Context, String, String, String, long, byte[], String)},
     * with control over the age guard.
     *
     * <p>A different snap whose {@code createdAtMs} is older than the persisted
     * snap's is rejected, so a late delivery never replaces newer content. The
     * guard applies only when both timestamps are known (greater than zero).
     * {@code replaceNewer} bypasses it for a caller that knows the older snap is now
     * the current one, for example after the newer snap was deleted on the server.
     */
    static boolean commitSnap(Context context, String snapId, String senderName, String caption,
            long createdAtMs, byte[] imageBytes, String reactions, boolean replaceNewer) {
        return commitSnap(context, snapId, senderName, caption, createdAtMs, imageBytes,
                reactions, replaceNewer, null);
    }

    /**
     * As {@link #commitSnap(Context, String, String, String, long, byte[], String, boolean)},
     * with the snap's {@code filterStyle}, which the widget applies when it renders.
     *
     * <p>{@code filterStyle} is normalized through {@link SnapFilters#normalize}. A
     * {@code null} style means "not known to this caller": a new snap is stored as
     * {@code normal} and the persisted snap keeps its style. A known style that differs
     * from the persisted snap's is rewritten like a reactions change, without touching
     * the image, so a snap cached before styles were stored picks its style up on the
     * next foreground sync.
     */
    static boolean commitSnap(Context context, String snapId, String senderName, String caption,
            long createdAtMs, byte[] imageBytes, String reactions, boolean replaceNewer,
            String filterStyle) {
        if (context == null || TextUtils.isEmpty(snapId)) {
            return false;
        }
        if (imageBytes == null || imageBytes.length == 0) {
            Log.w(TAG, "Refusing to commit a snap with no image bytes.");
            return false;
        }

        String safeReactions = reactions == null ? "" : reactions;
        String safeFilterStyle = filterStyle == null ? null : SnapFilters.normalize(filterStyle);

        synchronized (CACHE_LOCK) {
            SharedPreferences prefs = prefs(context);

            if (snapId.equals(persistedSnapId(prefs))) {
                // Same snap. Only worth writing if the reactions or the filter moved.
                boolean reactionsChanged = !safeReactions.equals(
                        prefs.getString(SnapWidgetProvider.KEY_REACTIONS, ""));
                boolean filterChanged = safeFilterStyle != null && !safeFilterStyle.equals(
                        prefs.getString(SnapWidgetProvider.KEY_FILTER_STYLE, SnapFilters.NORMAL));
                if (!reactionsChanged && !filterChanged) {
                    // 16.5 — re-delivery of the persisted snap changes nothing.
                    Log.d(TAG, "Snap already persisted; no-op.");
                    return false;
                }
                Log.d(TAG, "Reactions or filter changed on the persisted snap; updating those only.");
                SharedPreferences.Editor edit = prefs.edit()
                        .putString(SnapWidgetProvider.KEY_REACTIONS, safeReactions);
                if (safeFilterStyle != null) {
                    edit.putString(SnapWidgetProvider.KEY_FILTER_STYLE, safeFilterStyle);
                }
                return edit.commit();
            }

            long persistedCreatedAtMs = prefs.getLong(SnapWidgetProvider.KEY_CREATED_AT_MS, 0L);
            if (!replaceNewer && createdAtMs > 0L && persistedCreatedAtMs > 0L
                    && createdAtMs < persistedCreatedAtMs) {
                Log.d(TAG, "Snap is older than the persisted one; leaving cache unchanged.");
                return false;
            }

            return writeAtomically(context, prefs, snapId, senderName, caption, createdAtMs,
                    imageBytes, safeReactions,
                    safeFilterStyle == null ? SnapFilters.NORMAL : safeFilterStyle);
        }
    }

    /** What the cache currently holds. Empty strings and 0 mean "nothing cached". */
    static final class State {
        final String snapId;
        final String reactions;
        final long createdAtMs;
        /** The persisted snap's filter style; {@code normal} when none was stored. */
        final String filterStyle;

        State(String snapId, String reactions, long createdAtMs, String filterStyle) {
            this.snapId = snapId;
            this.reactions = reactions;
            this.createdAtMs = createdAtMs;
            this.filterStyle = filterStyle;
        }
    }

    /** Reads the persisted snap's id, reactions, creation time and filter style. */
    static State readState(Context context) {
        synchronized (CACHE_LOCK) {
            SharedPreferences prefs = prefs(context);
            return new State(
                    persistedSnapId(prefs),
                    prefs.getString(SnapWidgetProvider.KEY_REACTIONS, ""),
                    prefs.getLong(SnapWidgetProvider.KEY_CREATED_AT_MS, 0L),
                    SnapFilters.normalize(prefs.getString(
                            SnapWidgetProvider.KEY_FILTER_STYLE, SnapFilters.NORMAL)));
        }
    }

    /**
     * Empties the cache: the snap metadata is removed in one commit, then the
     * image and any temp or backup file are deleted. Metadata goes first so the
     * widget never pairs a missing image with a stale caption. Auth tokens in the
     * same store are left alone.
     *
     * <p>Does NOT refresh the widget; callers do that after this returns.
     *
     * @return the result of the metadata commit
     */
    static boolean clearSnap(Context context) {
        if (context == null) {
            return false;
        }
        synchronized (CACHE_LOCK) {
            boolean committed = prefs(context).edit()
                    .remove(SnapWidgetProvider.KEY_LAST_SNAP_ID)
                    .remove(SnapWidgetProvider.KEY_SENDER_NAME)
                    .remove(SnapWidgetProvider.KEY_CAPTION)
                    .remove(SnapWidgetProvider.KEY_CREATED_AT_MS)
                    .remove(SnapWidgetProvider.KEY_IMAGE_PATH)
                    .remove(SnapWidgetProvider.KEY_REACTIONS)
                    .remove(SnapWidgetProvider.KEY_FILTER_STYLE)
                    .commit();

            File filesDir = context.getFilesDir();
            if (filesDir != null) {
                new File(filesDir, SnapWidgetProvider.IMAGE_FILE_NAME).delete();
                new File(filesDir, SnapWidgetProvider.IMAGE_FILE_NAME + TMP_SUFFIX).delete();
                new File(filesDir, SnapWidgetProvider.IMAGE_FILE_NAME + BAK_SUFFIX).delete();
            }
            return committed;
        }
    }

    /**
     * Performs the image-then-metadata commit, restoring the previous image on any
     * failure so the cache is never partially written (16.3, 16.4).
     *
     * <p>Caller must hold {@link #CACHE_LOCK}.
     *
     * @return {@code true} when the new snap is fully persisted
     */
    static boolean writeAtomically(Context context, SharedPreferences prefs, String snapId,
            String senderName, String caption, long createdAtMs, byte[] imageBytes) {
        return writeAtomically(context, prefs, snapId, senderName, caption, createdAtMs,
                imageBytes, "");
    }

    /** As above, also persisting the reaction summary. */
    static boolean writeAtomically(Context context, SharedPreferences prefs, String snapId,
            String senderName, String caption, long createdAtMs, byte[] imageBytes,
            String reactions) {
        return writeAtomically(context, prefs, snapId, senderName, caption, createdAtMs,
                imageBytes, reactions, SnapFilters.NORMAL);
    }

    /** As above, also persisting the snap's filter style (normalized). */
    static boolean writeAtomically(Context context, SharedPreferences prefs, String snapId,
            String senderName, String caption, long createdAtMs, byte[] imageBytes,
            String reactions, String filterStyle) {
        File filesDir = context.getFilesDir();
        if (filesDir == null) {
            Log.w(TAG, "No files dir available; leaving cache unchanged.");
            return false;
        }
        File image = new File(filesDir, SnapWidgetProvider.IMAGE_FILE_NAME);
        File tmp = new File(filesDir, SnapWidgetProvider.IMAGE_FILE_NAME + TMP_SUFFIX);
        File backup = new File(filesDir, SnapWidgetProvider.IMAGE_FILE_NAME + BAK_SUFFIX);

        backup.delete();
        if (!writeFully(tmp, imageBytes)) {
            tmp.delete();
            return false;
        }

        boolean hadImage = image.exists();
        if (hadImage && !image.renameTo(backup)) {
            Log.w(TAG, "Could not move the current image aside; leaving cache unchanged.");
            tmp.delete();
            return false;
        }

        // Atomic at the filesystem level: the widget either sees the old file or
        // the complete new one.
        if (!tmp.renameTo(image)) {
            Log.w(TAG, "Could not publish the new image; rolling back.");
            tmp.delete();
            restore(backup, image, hadImage);
            return false;
        }

        boolean committed = prefs.edit()
                .putString(SnapWidgetProvider.KEY_LAST_SNAP_ID, snapId)
                .putString(SnapWidgetProvider.KEY_SENDER_NAME, senderName == null ? "" : senderName)
                .putString(SnapWidgetProvider.KEY_CAPTION, caption == null ? "" : caption)
                .putLong(SnapWidgetProvider.KEY_CREATED_AT_MS, Math.max(createdAtMs, 0L))
                .putString(SnapWidgetProvider.KEY_IMAGE_PATH, image.getAbsolutePath())
                .putString(SnapWidgetProvider.KEY_REACTIONS, reactions == null ? "" : reactions)
                .putString(SnapWidgetProvider.KEY_FILTER_STYLE, SnapFilters.normalize(filterStyle))
                .commit();

        if (!committed) {
            Log.w(TAG, "Metadata commit failed; rolling back the image.");
            restore(backup, image, hadImage);
            return false;
        }

        backup.delete();
        return true;
    }

    /** Puts the previous image back, or clears the slot when there was none. */
    private static void restore(File backup, File image, boolean hadImage) {
        if (!hadImage) {
            image.delete();
            return;
        }
        image.delete();
        if (!backup.renameTo(image)) {
            Log.w(TAG, "Could not restore the previous image from backup.");
        }
    }

    /** Writes bytes to {@code file}, forcing them to disk before returning. */
    private static boolean writeFully(File file, byte[] bytes) {
        FileOutputStream out = null;
        try {
            out = new FileOutputStream(file);
            out.write(bytes);
            out.flush();
            out.getFD().sync();
            return true;
        } catch (IOException e) {
            Log.w(TAG, "Failed to write the thumbnail: " + e.getMessage());
            return false;
        } finally {
            if (out != null) {
                try {
                    out.close();
                } catch (IOException ignored) {
                    // Nothing useful to do.
                }
            }
        }
    }

    private static final String DEFAULT_MIME = "image/jpeg";

    /** Matches the JS {@code mimeOfDataUrl} prefix rule: {@code data:image/<letters>;base64,}. */
    private static final Pattern DATA_URL_MIME =
            Pattern.compile("^data:(image/[a-z]+);base64,", Pattern.CASE_INSENSITIVE);

    /**
     * MIME of a data URL, lower-cased; {@code "image/jpeg"} when absent or not one of
     * jpeg, webp or png.
     */
    static String mimeTypeOf(String dataUrl) {
        if (dataUrl == null) {
            return DEFAULT_MIME;
        }
        Matcher m = DATA_URL_MIME.matcher(dataUrl);
        if (!m.find()) {
            return DEFAULT_MIME;
        }
        String mime = m.group(1).toLowerCase(Locale.ROOT);
        return extensionOrNull(mime) != null ? mime : DEFAULT_MIME;
    }

    /** File extension (no dot) for an allowlisted MIME; {@code "jpg"} for anything else. */
    static String extensionFor(String mime) {
        String ext = extensionOrNull(mime == null ? "" : mime.toLowerCase(Locale.ROOT));
        return ext != null ? ext : "jpg";
    }

    private static String extensionOrNull(String mime) {
        switch (mime) {
            case "image/jpeg":
                return "jpg";
            case "image/webp":
                return "webp";
            case "image/png":
                return "png";
            default:
                return null;
        }
    }

    /** Decodes a {@code data:image/...;base64,...} URL (or a bare base64 string). */
    static byte[] decodeDataUrl(String dataUrl) {
        if (TextUtils.isEmpty(dataUrl)) {
            return null;
        }
        int marker = dataUrl.indexOf("base64,");
        String payload = marker >= 0 ? dataUrl.substring(marker + "base64,".length()) : dataUrl;
        try {
            return Base64.decode(payload, Base64.DEFAULT);
        } catch (IllegalArgumentException e) {
            Log.w(TAG, "Thumbnail is not valid base64.");
            return null;
        }
    }
}
