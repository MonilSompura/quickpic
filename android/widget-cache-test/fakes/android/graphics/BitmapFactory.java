package android.graphics;

/**
 * Compile-time stand-in for {@code android.graphics.BitmapFactory}.
 *
 * <p>Always reports "not decodable". Image decoding belongs to widget rendering,
 * which Property 14 does not cover; the harness compares the cached file's raw
 * bytes instead.
 *
 * <p>{@link Options} exists so {@code SnapWidgetProvider}'s scaled two-pass decode
 * compiles. The bounds pass leaves {@code outWidth}/{@code outHeight} at their
 * default of 0, which is exactly the "bounds unreadable" case
 * {@code computeSampleSize} is written to tolerate.
 */
public class BitmapFactory {

    /** Stand-in for {@code BitmapFactory.Options}. */
    public static class Options {
        public boolean inJustDecodeBounds;
        public int inSampleSize = 1;
        public Bitmap.Config inPreferredConfig;
        public boolean inMutable;
        public int outWidth;
        public int outHeight;
    }

    public static Bitmap decodeFile(String path) {
        return null;
    }

    public static Bitmap decodeFile(String path, Options options) {
        return null;
    }
}
