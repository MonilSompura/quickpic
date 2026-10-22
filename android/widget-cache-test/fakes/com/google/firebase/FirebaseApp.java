package com.google.firebase;

/**
 * Compile-time stand-in for {@code com.google.firebase.FirebaseApp}.
 *
 * <p>Behaves like an uninitialized app by default, which is what most suites want:
 * they inject their own {@code ThumbFetcher}. A suite that drives the real
 * {@code FirestoreThumbFetcher} against a stubbed network installs options with
 * {@link #installForTest} and removes them with {@link #resetForTest}.
 */
public class FirebaseApp {

    private static volatile FirebaseApp installed;

    private final FirebaseOptions options;

    private FirebaseApp(FirebaseOptions options) {
        this.options = options;
    }

    public static FirebaseApp getInstance() {
        FirebaseApp app = installed;
        if (app == null) {
            throw new IllegalStateException("FirebaseApp is not initialized");
        }
        return app;
    }

    public FirebaseOptions getOptions() {
        return options == null ? new FirebaseOptions() : options;
    }

    /** Test hook: makes {@link #getInstance} return an app with these ids. */
    public static void installForTest(String projectId, String apiKey) {
        installed = new FirebaseApp(new FirebaseOptions(projectId, apiKey));
    }

    /** Test hook: back to the uninitialized default. */
    public static void resetForTest() {
        installed = null;
    }
}
