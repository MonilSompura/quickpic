package android.graphics;

/** Compile-time stand-in for {@code android.graphics.Bitmap}. */
public class Bitmap {
    /**
     * Stand-in for {@code Bitmap.Config}. Only the members the widget provider
     * references are present; the harness never decodes, so the values carry no
     * behaviour.
     */
    public enum Config {
        ARGB_8888,
        RGB_565
    }

    private final int width;
    private final int height;
    private final Config config;

    private Bitmap(int width, int height, Config config) {
        this.width = width;
        this.height = height;
        this.config = config;
    }

    public static Bitmap createBitmap(int width, int height, Config config) {
        return new Bitmap(width, height, config);
    }

    public static Bitmap createScaledBitmap(Bitmap src, int dstWidth, int dstHeight, boolean filter) {
        return new Bitmap(dstWidth, dstHeight, src.config);
    }

    public int getWidth() {
        return width;
    }

    public int getHeight() {
        return height;
    }

    public Config getConfig() {
        return config;
    }

    public boolean isMutable() {
        return true;
    }

    public Bitmap copy(Config config, boolean isMutable) {
        return new Bitmap(width, height, config);
    }

    public void eraseColor(int color) {
    }

    public void recycle() {
    }
}
