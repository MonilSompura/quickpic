package android.content;

/** Compile-time stand-in for {@code android.content.SharedPreferences}. */
public interface SharedPreferences {

    String getString(String key, String defaultValue);

    long getLong(String key, long defaultValue);

    Editor edit();

    interface Editor {

        Editor putString(String key, String value);

        Editor putLong(String key, long value);

        Editor remove(String key);

        Editor clear();

        boolean commit();

        void apply();
    }
}
