package android.text.format;

/** Compile-time stand-in for {@code android.text.format.DateUtils}. */
public class DateUtils {

    public static final long MINUTE_IN_MILLIS = 60_000L;

    public static CharSequence getRelativeTimeSpanString(long time, long now, long minResolution) {
        return "";
    }
}
