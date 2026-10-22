package android.util;

/**
 * Compile-time stand-in for {@code android.util.Base64}, backed by the JDK
 * decoder. Like the platform version, invalid input raises
 * {@link IllegalArgumentException}.
 */
public class Base64 {

    public static final int DEFAULT = 0;
    public static final int NO_WRAP = 2;

    public static byte[] decode(String input, int flags) {
        return java.util.Base64.getMimeDecoder().decode(input);
    }

    public static String encodeToString(byte[] input, int flags) {
        return java.util.Base64.getEncoder().encodeToString(input);
    }
}
