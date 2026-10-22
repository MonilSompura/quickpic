package android.widget;

import android.app.PendingIntent;
import android.graphics.Bitmap;

/** Compile-time stand-in for {@code android.widget.RemoteViews}. */
public class RemoteViews {

    public RemoteViews(String packageName, int layoutId) {
    }

    public void setOnClickPendingIntent(int viewId, PendingIntent pendingIntent) {
    }

    public void setViewVisibility(int viewId, int visibility) {
    }

    public void setTextViewText(int viewId, CharSequence text) {
    }

    public void setImageViewBitmap(int viewId, Bitmap bitmap) {
    }
}
