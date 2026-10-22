package android.appwidget;

import android.content.ComponentName;
import android.content.Context;
import android.widget.RemoteViews;

/**
 * Compile-time stand-in for {@code android.appwidget.AppWidgetManager}.
 *
 * <p>Reports no bound widget instances, which is the state of a device that has
 * not placed the widget on its home screen. {@code updateAllWidgets} therefore
 * returns before building any {@link RemoteViews} — rendering is out of scope
 * for Property 14, which is about the persisted cache.
 */
public class AppWidgetManager {

    private static final AppWidgetManager INSTANCE = new AppWidgetManager();

    public static AppWidgetManager getInstance(Context context) {
        return INSTANCE;
    }

    public int[] getAppWidgetIds(ComponentName provider) {
        return new int[0];
    }

    public void updateAppWidget(int appWidgetId, RemoteViews views) {
    }
}
