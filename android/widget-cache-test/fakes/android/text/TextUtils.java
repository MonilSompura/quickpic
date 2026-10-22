package android.text;

/** Compile-time stand-in for {@code android.text.TextUtils}. */
public class TextUtils {

    /** Matches the platform contract: null or zero-length is empty. */
    public static boolean isEmpty(CharSequence value) {
        return value == null || value.length() == 0;
    }
}
