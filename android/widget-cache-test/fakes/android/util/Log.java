package android.util;

/**
 * Compile-time stand-in for {@code android.util.Log}. Silent by default; set
 * {@code -Dwidgetcache.verboseLog=true} to see what the service logs.
 */
public class Log {

    private static final boolean VERBOSE =
            Boolean.getBoolean("widgetcache.verboseLog");

    public static int d(String tag, String message) {
        return print("D", tag, message);
    }

    public static int i(String tag, String message) {
        return print("I", tag, message);
    }

    public static int w(String tag, String message) {
        return print("W", tag, message);
    }

    public static int e(String tag, String message) {
        return print("E", tag, message);
    }

    private static int print(String level, String tag, String message) {
        if (VERBOSE) {
            System.out.println(level + "/" + tag + ": " + message);
        }
        return 0;
    }
}
