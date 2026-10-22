package android.content;

import java.io.File;

/**
 * Compile-time stand-in for {@code android.content.Context}.
 *
 * <p>Part of the minimal Android fake set used by the widget-cache property
 * harness (see {@code android/widget-cache-test/README.md}). Only the members
 * that {@code SnapMessagingService} and {@code SnapWidgetProvider} actually
 * reference are declared. Tests subclass this and supply real behaviour.
 */
public class Context {

    public static final int MODE_PRIVATE = 0;

    public SharedPreferences getSharedPreferences(String name, int mode) {
        throw new UnsupportedOperationException("getSharedPreferences is not stubbed");
    }

    public File getFilesDir() {
        throw new UnsupportedOperationException("getFilesDir is not stubbed");
    }

    public Context getApplicationContext() {
        return this;
    }

    public String getPackageName() {
        return "com.snapit.widget";
    }

    public String getString(int resId) {
        return "SnapIt";
    }
}
