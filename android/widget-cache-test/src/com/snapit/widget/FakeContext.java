package com.snapit.widget;

import android.content.Context;
import android.content.SharedPreferences;
import java.io.File;
import java.util.HashMap;
import java.util.Map;

/**
 * {@link Context} backed by a real temp directory and in-memory prefs stores.
 *
 * <p>The files dir is a genuine directory on disk, so the service's temp-file
 * write, {@code fsync}, backup move, and rename all execute for real — that is
 * the part of Property 14 worth testing.
 */
final class FakeContext extends Context {

    private final File filesDir;
    private final Map<String, FakeSharedPreferences> stores = new HashMap<>();

    FakeContext(File filesDir) {
        this.filesDir = filesDir;
    }

    @Override
    public SharedPreferences getSharedPreferences(String name, int mode) {
        return prefs(name);
    }

    @Override
    public File getFilesDir() {
        return filesDir;
    }

    /** Same instance the service sees, so tests can inject a commit failure. */
    FakeSharedPreferences prefs(String name) {
        return stores.computeIfAbsent(name, key -> new FakeSharedPreferences());
    }
}
