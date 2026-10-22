package com.snapit.widget;

import android.content.Context;
import android.util.Log;

import androidx.annotation.NonNull;
import androidx.work.ExistingPeriodicWorkPolicy;
import androidx.work.PeriodicWorkRequest;
import androidx.work.WorkManager;
import androidx.work.Worker;
import androidx.work.WorkerParameters;

import java.util.concurrent.TimeUnit;

/**
 * Periodic WorkManager job that RE-RENDERS the home screen widget from the
 * already-cached snap (Requirement 16.7).
 *
 * <p><strong>What this does and does not do.</strong> It calls
 * {@link SnapWidgetProvider#updateAllWidgets(Context)}, which rebuilds the
 * {@code RemoteViews} from {@link WidgetCacheStore}. It performs no network I/O
 * and fetches nothing, so it cannot discover a snap the device has not already
 * received. Its real value is keeping the rendered relative timestamp honest —
 * without it a widget would read "2m ago" indefinitely.
 *
 * <p>This was previously described as the "no-Blaze fallback" for snap delivery,
 * which it is not and cannot be: a data fetch needs an authenticated Firestore
 * read, and the authenticated session lives in the WebView. The two paths that
 * genuinely populate the cache are the FCM push
 * ({@link SnapMessagingService}, Blaze-only) and the app-foreground sync from the
 * web layer ({@link WidgetCachePlugin}). Without Blaze, opening the app is what
 * refreshes the widget.
 *
 * <p>Android caps periodic work at a minimum repeat interval of 15 minutes, so
 * {@link #REPEAT_INTERVAL_MINUTES} is pinned at that floor to bound how stale the
 * rendered timestamp can get, while honoring the "no shorter than 15 minutes"
 * constraint in 16.7.
 * The work is enqueued as <em>unique</em> periodic work with a
 * {@link ExistingPeriodicWorkPolicy#KEEP} policy so repeated enqueue calls
 * (e.g. on every app launch) do not stack duplicate pollers.
 */
public class WidgetRefreshWorker extends Worker {

    private static final String TAG = "WidgetRefreshWorker";

    /** Unique name for the periodic poll so it is never enqueued more than once. */
    public static final String UNIQUE_WORK_NAME = "snapit_widget_refresh_poll";

    /**
     * Repeat interval, in minutes. Android's minimum for periodic work is 15
     * minutes; going lower is silently clamped, so 15 is both the floor allowed
     * by 16.7 and the smallest interval the platform honors.
     */
    public static final long REPEAT_INTERVAL_MINUTES = 15L;

    public WidgetRefreshWorker(@NonNull Context context, @NonNull WorkerParameters params) {
        super(context, params);
    }

    @NonNull
    @Override
    public Result doWork() {
        try {
            // Re-render every widget instance from the shared cache, reusing the
            // one refresh entry point rather than inventing a separate update path.
            // No network access: this repaints, it does not poll for new snaps.
            SnapWidgetProvider.updateAllWidgets(getApplicationContext());
            return Result.success();
        } catch (RuntimeException e) {
            Log.w(TAG, "Widget refresh poll failed; will retry on next interval.", e);
            return Result.retry();
        }
    }

    /**
     * Enqueues the periodic widget-refresh poll as unique periodic work. Safe to
     * call repeatedly: the {@link ExistingPeriodicWorkPolicy#KEEP} policy leaves
     * an already-scheduled poll in place instead of rescheduling it.
     */
    public static void enqueue(@NonNull Context context) {
        PeriodicWorkRequest request = new PeriodicWorkRequest.Builder(
                WidgetRefreshWorker.class, REPEAT_INTERVAL_MINUTES, TimeUnit.MINUTES)
                .build();

        WorkManager.getInstance(context.getApplicationContext())
                .enqueueUniquePeriodicWork(
                        UNIQUE_WORK_NAME,
                        ExistingPeriodicWorkPolicy.KEEP,
                        request);
    }
}
