package com.snapit.widget;

import android.app.PendingIntent;
import android.appwidget.AppWidgetManager;
import android.appwidget.AppWidgetProvider;
import android.content.ComponentName;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.graphics.Canvas;
import android.graphics.ColorMatrixColorFilter;
import android.graphics.Paint;
import android.text.TextUtils;
import android.text.format.DateUtils;
import android.widget.RemoteViews;

import java.io.File;
import java.util.HashMap;
import java.util.Map;

/**
 * Home screen widget for SnapIt (Requirement 16.1).
 *
 * <p>The widget renders the latest snap — sender, caption, relative time, and
 * photo — that was received for this device. It is a pure <em>reader</em>: it
 * never fetches from the network. Snap metadata is read from a private
 * {@link SharedPreferences} store and the thumbnail image is read from a file in
 * the app's private files dir. The writer of that cache is
 * {@code SnapMessagingService} (task 24, implemented separately); the app's
 * foreground sync (task 25) and a WorkManager poll (task 26) are additional
 * writers. All of them share the key contract defined below.
 *
 * <h3>SharedPreferences key contract</h3>
 * Writers MUST publish the image file first and only then commit the prefs, so
 * the widget never points at a partially written file. The contract is:
 * <ul>
 *   <li>{@link #PREFS_NAME} — the prefs file name.</li>
 *   <li>{@link #KEY_LAST_SNAP_ID} (String) — id of the currently persisted
 *       snap. Empty/absent means "no snap yet" and the widget shows the empty
 *       state. Also the idempotence key: a writer skips a payload whose snapId
 *       already matches this value.</li>
 *   <li>{@link #KEY_SENDER_NAME} (String) — display name of the sender.</li>
 *   <li>{@link #KEY_CAPTION} (String) — snap caption (may be empty).</li>
 *   <li>{@link #KEY_CREATED_AT_MS} (long) — snap creation time in epoch millis;
 *       {@code 0} or absent means "unknown", and no time line is shown.</li>
 *   <li>{@link #KEY_IMAGE_PATH} (String) — absolute path to the cached image in
 *       the app's private files dir. Convention: {@link #IMAGE_FILE_NAME} inside
 *       {@link Context#getFilesDir()}.</li>
 *   <li>{@link #KEY_FILTER_STYLE} (String) — the snap's {@code filterStyle},
 *       applied when the image is rendered.</li>
 * </ul>
 */
public class SnapWidgetProvider extends AppWidgetProvider {

    // --- SharedPreferences key contract (shared with tasks 24/25) ---
    public static final String PREFS_NAME = "snapit_widget_prefs";
    public static final String KEY_LAST_SNAP_ID = "last_snap_id";
    public static final String KEY_SENDER_NAME = "sender_name";
    public static final String KEY_CAPTION = "caption";
    public static final String KEY_CREATED_AT_MS = "created_at_ms";
    public static final String KEY_IMAGE_PATH = "image_path";

    /**
     * Emoji left on the displayed snap, as a plain string (e.g. {@code "❤️🔥"}).
     * Empty or absent means "no reactions", and the corner badge is hidden.
     *
     * <p>Only the recipient can react, so on this widget — which shows the partner's
     * photo — these are the viewer's own reactions, echoed back as confirmation that
     * the tap landed.
     */
    public static final String KEY_REACTIONS = "reactions";

    /**
     * The snap's {@code filterStyle} ({@code normal}, {@code warm}, {@code vintage}
     * or {@code mono}). The cached image is stored unfiltered, exactly as uploaded, and
     * the filter is applied when the widget bitmap is decoded, see
     * {@link #applyFilter}. Absent or unknown means {@code normal}.
     */
    public static final String KEY_FILTER_STYLE = "filter_style";

    /** Canonical file name for the cached widget image inside {@code getFilesDir()}. */
    public static final String IMAGE_FILE_NAME = "widget_snap.jpg";

    @Override
    public void onUpdate(Context context, AppWidgetManager appWidgetManager, int[] appWidgetIds) {
        for (int appWidgetId : appWidgetIds) {
            appWidgetManager.updateAppWidget(appWidgetId, buildRemoteViews(context));
        }
    }

    /**
     * Convenience entry point for other components (e.g. the messaging service,
     * foreground sync, or WorkManager poll) to refresh every instance of this
     * widget after they have updated the shared cache.
     */
    public static void updateAllWidgets(Context context) {
        AppWidgetManager appWidgetManager = AppWidgetManager.getInstance(context);
        ComponentName provider = new ComponentName(context, SnapWidgetProvider.class);
        int[] appWidgetIds = appWidgetManager.getAppWidgetIds(provider);
        if (appWidgetIds == null || appWidgetIds.length == 0) {
            return;
        }
        RemoteViews views = buildRemoteViews(context);
        for (int appWidgetId : appWidgetIds) {
            appWidgetManager.updateAppWidget(appWidgetId, views);
        }
    }

    /**
     * Builds the {@link RemoteViews} for the widget from the shared cache,
     * handling the empty / no-snap-yet state gracefully.
     */
    static RemoteViews buildRemoteViews(Context context) {
        RemoteViews views = new RemoteViews(context.getPackageName(), R.layout.widget_snap);

        SharedPreferences prefs = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE);
        String snapId = prefs.getString(KEY_LAST_SNAP_ID, "");

        // Tapping the widget opens the app.
        views.setOnClickPendingIntent(R.id.widget_root, buildLaunchIntent(context));

        if (TextUtils.isEmpty(snapId)) {
            renderEmptyState(views);
            return views;
        }

        String senderName = prefs.getString(KEY_SENDER_NAME, "");
        String caption = prefs.getString(KEY_CAPTION, "");
        long createdAtMs = prefs.getLong(KEY_CREATED_AT_MS, 0L);
        String imagePath = prefs.getString(KEY_IMAGE_PATH, "");
        String reactions = prefs.getString(KEY_REACTIONS, "");
        String filterStyle = prefs.getString(KEY_FILTER_STYLE, SnapFilters.NORMAL);

        // Reaction badge, top-left. Hidden entirely when nobody has reacted, so an
        // un-reacted snap shows no empty chrome.
        if (TextUtils.isEmpty(reactions)) {
            views.setViewVisibility(R.id.widget_reactions, android.view.View.GONE);
        } else {
            views.setViewVisibility(R.id.widget_reactions, android.view.View.VISIBLE);
            views.setTextViewText(R.id.widget_reactions, reactions);
        }

        // Metadata section.
        views.setViewVisibility(R.id.widget_empty, android.view.View.GONE);
        views.setViewVisibility(R.id.widget_meta, android.view.View.VISIBLE);

        views.setTextViewText(R.id.widget_sender,
                TextUtils.isEmpty(senderName) ? context.getString(R.string.app_name) : senderName);

        if (TextUtils.isEmpty(caption)) {
            views.setViewVisibility(R.id.widget_caption, android.view.View.GONE);
        } else {
            views.setViewVisibility(R.id.widget_caption, android.view.View.VISIBLE);
            views.setTextViewText(R.id.widget_caption, caption);
        }

        if (createdAtMs > 0L) {
            CharSequence relativeTime = DateUtils.getRelativeTimeSpanString(
                    createdAtMs, System.currentTimeMillis(), DateUtils.MINUTE_IN_MILLIS);
            views.setViewVisibility(R.id.widget_time, android.view.View.VISIBLE);
            views.setTextViewText(R.id.widget_time, relativeTime);
        } else {
            views.setViewVisibility(R.id.widget_time, android.view.View.GONE);
        }

        // Image section — read from the private files dir.
        Bitmap bitmap = loadWidgetBitmap(imagePath, filterStyle);
        if (bitmap != null) {
            views.setViewVisibility(R.id.widget_image, android.view.View.VISIBLE);
            views.setImageViewBitmap(R.id.widget_image, bitmap);
        } else {
            views.setViewVisibility(R.id.widget_image, android.view.View.GONE);
        }

        return views;
    }

    private static void renderEmptyState(RemoteViews views) {
        views.setViewVisibility(R.id.widget_image, android.view.View.GONE);
        views.setViewVisibility(R.id.widget_meta, android.view.View.GONE);
        views.setViewVisibility(R.id.widget_reactions, android.view.View.GONE);
        views.setViewVisibility(R.id.widget_empty, android.view.View.VISIBLE);
    }

    /**
     * Longest edge, in pixels, that the widget bitmap is decoded down to.
     *
     * <p>A {@code RemoteViews} object crosses a Binder transaction with a hard ~1 MB
     * budget, and {@link RemoteViews#setImageViewBitmap} carries the decoded bitmap
     * inside it. The cached thumbnail is up to 480px on its longest edge, which at
     * {@code ARGB_8888} decodes to 480*480*4 ≈ 900 KB — close enough to the limit
     * that an update could fail outright. Decoding down to this bound, in
     * {@code RGB_565} (2 bytes per pixel instead of 4), keeps a worst case around
     * 320 KB with no visible loss for a photograph. A widget is a few hundred
     * pixels wide, so nothing larger would be visible anyway.
     */
    private static final int WIDGET_BITMAP_MAX_DIMENSION = 400;

    /**
     * Decodes the cached image file, scaled down for the widget, returning
     * {@code null} if it is missing or unreadable.
     */
    private static Bitmap loadBitmap(String imagePath, Bitmap.Config config, boolean mutable) {
        if (TextUtils.isEmpty(imagePath)) {
            return null;
        }
        File file = new File(imagePath);
        if (!file.exists() || !file.canRead()) {
            return null;
        }
        try {
            // Pass 1: read the dimensions only, allocating nothing.
            BitmapFactory.Options bounds = new BitmapFactory.Options();
            bounds.inJustDecodeBounds = true;
            BitmapFactory.decodeFile(imagePath, bounds);

            // Pass 2: decode at the smallest power-of-two subsample that still
            // covers WIDGET_BITMAP_MAX_DIMENSION.
            BitmapFactory.Options options = new BitmapFactory.Options();
            options.inSampleSize = computeSampleSize(bounds.outWidth, bounds.outHeight);
            options.inPreferredConfig = config;
            options.inMutable = mutable;
            return scaleToFit(BitmapFactory.decodeFile(imagePath, options), config, mutable);
        } catch (OutOfMemoryError | RuntimeException e) {
            return null;
        }
    }

    /**
     * Scales {@code decoded} so its longest edge is at most
     * {@link #WIDGET_BITMAP_MAX_DIMENSION}. A power-of-two subsample can leave it up
     * to twice that; this bounds the {@code RemoteViews} payload and the filter
     * passes exactly. Returns {@code decoded} when it already fits; otherwise the
     * scaled copy (mutable when asked) and {@code decoded} is recycled.
     */
    static Bitmap scaleToFit(Bitmap decoded, Bitmap.Config config, boolean mutable) {
        if (decoded == null) {
            return null;
        }
        int width = decoded.getWidth();
        int height = decoded.getHeight();
        int longest = Math.max(width, height);
        if (longest <= WIDGET_BITMAP_MAX_DIMENSION) {
            return decoded;
        }
        float scale = (float) WIDGET_BITMAP_MAX_DIMENSION / longest;
        int targetWidth = Math.max(1, Math.round(width * scale));
        int targetHeight = Math.max(1, Math.round(height * scale));
        Bitmap scaled = Bitmap.createScaledBitmap(decoded, targetWidth, targetHeight, true);
        if (scaled != decoded) {
            decoded.recycle();
        }
        if (mutable && !scaled.isMutable()) {
            Bitmap copy = scaled.copy(config, true);
            scaled.recycle();
            return copy;
        }
        return scaled;
    }

    /**
     * Smallest power-of-two subsample factor that brings the longest edge to at or
     * below {@link #WIDGET_BITMAP_MAX_DIMENSION}. Returns 1 when the image is
     * already small enough or its bounds could not be read.
     */
    static int computeSampleSize(int width, int height) {
        int longest = Math.max(width, height);
        if (longest <= 0) {
            return 1;
        }
        int sampleSize = 1;
        while (longest / (sampleSize * 2) >= WIDGET_BITMAP_MAX_DIMENSION) {
            sampleSize *= 2;
        }
        return sampleSize;
    }

    /** The color filters per style, built on first use and shared by every repaint. */
    private static final Map<String, ColorMatrixColorFilter[]> COLOR_FILTERS = new HashMap<>();

    /**
     * One {@link ColorMatrixColorFilter} per draw pass for {@code style}, or
     * {@code null} when the style is {@code normal} or unknown.
     */
    private static ColorMatrixColorFilter[] colorFiltersFor(String style) {
        String key = SnapFilters.normalize(style);
        synchronized (COLOR_FILTERS) {
            ColorMatrixColorFilter[] filters = COLOR_FILTERS.get(key);
            if (filters == null) {
                float[][] passes = SnapFilters.passes(key);
                if (passes == null) {
                    return null;
                }
                filters = new ColorMatrixColorFilter[passes.length];
                for (int i = 0; i < passes.length; i++) {
                    filters[i] = new ColorMatrixColorFilter(passes[i]);
                }
                COLOR_FILTERS.put(key, filters);
            }
            return filters;
        }
    }

    /**
     * Decodes the cached image for the widget with the snap's filter applied.
     *
     * <p>An unfiltered snap decodes straight to {@code RGB_565}, as before. A filtered
     * one decodes to a mutable {@code ARGB_8888} bitmap so the passes in
     * {@link #applyFilter} clamp and round at 8 bits per channel, as a browser does;
     * clamping in {@code RGB_565} between passes would cost up to ~19 levels.
     */
    private static Bitmap loadWidgetBitmap(String imagePath, String filterStyle) {
        if (colorFiltersFor(filterStyle) == null) {
            return loadBitmap(imagePath, Bitmap.Config.RGB_565, false);
        }
        return applyFilter(loadBitmap(imagePath, Bitmap.Config.ARGB_8888, true), filterStyle);
    }

    /**
     * Applies the snap's CSS filter (see {@link SnapFilters}) to the decoded widget
     * bitmap, so the widget matches what the app shows.
     *
     * <p>Applied here at render time, not when the cache is written: the cached file
     * stays the uploaded bytes verbatim, and every repaint (push, foreground sync,
     * {@link WidgetRefreshWorker}) reads the style from the same prefs.
     *
     * <p>Each pass is one {@link ColorMatrixColorFilter} draw into an 8-bit bitmap,
     * which is what clamps between CSS functions. Drawing a bitmap onto its own canvas
     * is undefined, so passes alternate between the mutable {@code source} and one
     * spare {@code ARGB_8888} bitmap, and the last pass draws into the
     * {@code RGB_565} result that the {@code RemoteViews} carries. A one-pass filter
     * needs no spare.
     *
     * <p>Returns {@code source} itself for {@code normal}, an unknown style or a
     * {@code null} bitmap. On success {@code source} is recycled. Out of memory
     * recycles {@code source} and returns {@code null}.
     */
    static Bitmap applyFilter(Bitmap source, String style) {
        if (source == null) {
            return null;
        }
        ColorMatrixColorFilter[] filters = colorFiltersFor(style);
        if (filters == null) {
            return source;
        }
        int width = source.getWidth();
        int height = source.getHeight();
        Bitmap spare = null;
        Bitmap output = null;
        boolean sourceOverwritten = false;
        try {
            output = Bitmap.createBitmap(width, height, Bitmap.Config.RGB_565);
            Canvas canvas = new Canvas();
            Paint paint = new Paint();
            Bitmap current = source;
            for (int i = 0; i < filters.length; i++) {
                Bitmap target;
                if (i == filters.length - 1) {
                    target = output;
                } else if (current == source) {
                    if (spare == null) {
                        spare = Bitmap.createBitmap(width, height, Bitmap.Config.ARGB_8888);
                    }
                    target = spare;
                } else {
                    target = source;
                    // The default SRC_OVER would blend any transparent pixels with the
                    // previous contents.
                    target.eraseColor(0);
                    sourceOverwritten = true;
                }
                canvas.setBitmap(target);
                paint.setColorFilter(filters[i]);
                canvas.drawBitmap(current, 0f, 0f, paint);
                current = target;
            }
            canvas.setBitmap(null);
            source.recycle();
            return output;
        } catch (OutOfMemoryError e) {
            // Out of memory: drop everything rather than hand the full ARGB source on
            // to the RemoteViews.
            if (output != null) {
                output.recycle();
            }
            source.recycle();
            return null;
        } catch (RuntimeException e) {
            if (output != null) {
                output.recycle();
            }
            if (sourceOverwritten) {
                source.recycle();
                return null;
            }
            // Showing the unfiltered photo beats showing none.
            return source;
        } finally {
            if (spare != null) {
                spare.recycle();
            }
        }
    }

    private static PendingIntent buildLaunchIntent(Context context) {
        Intent intent = new Intent(context, MainActivity.class);
        intent.setAction(Intent.ACTION_MAIN);
        intent.addCategory(Intent.CATEGORY_LAUNCHER);
        intent.setFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_SINGLE_TOP);
        return PendingIntent.getActivity(
                context,
                0,
                intent,
                PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
    }
}
