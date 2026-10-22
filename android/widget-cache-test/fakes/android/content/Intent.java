package android.content;

/** Compile-time stand-in for {@code android.content.Intent}. */
public class Intent {

    public static final String ACTION_MAIN = "android.intent.action.MAIN";
    public static final String CATEGORY_LAUNCHER = "android.intent.category.LAUNCHER";
    public static final int FLAG_ACTIVITY_NEW_TASK = 0x10000000;
    public static final int FLAG_ACTIVITY_SINGLE_TOP = 0x20000000;

    public Intent() {
    }

    public Intent(Context context, Class<?> target) {
    }

    public Intent setAction(String action) {
        return this;
    }

    public Intent addCategory(String category) {
        return this;
    }

    public Intent setFlags(int flags) {
        return this;
    }
}
