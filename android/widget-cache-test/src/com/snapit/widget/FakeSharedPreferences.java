package com.snapit.widget;

import android.content.SharedPreferences;
import java.util.HashMap;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.Map;
import java.util.Set;
import java.util.TreeMap;

/**
 * In-memory {@link SharedPreferences} with an injectable commit failure.
 *
 * <p>Editor semantics: nothing is visible until {@link Editor#commit()} succeeds.
 * The real platform applies the batch to memory first and then reports the
 * result of the disk write, so a {@code false} return there can leave memory
 * ahead of disk. This fake models the stricter "nothing persisted" reading,
 * which is the contract {@code SnapMessagingService}'s rollback is written
 * against — persisted state is what the widget reads back after a process
 * restart.
 */
final class FakeSharedPreferences implements SharedPreferences {

    private final Map<String, Object> values = new HashMap<>();

    /** When set, the next {@code commit()} reports failure and persists nothing. */
    boolean failNextCommit;

    @Override
    public String getString(String key, String defaultValue) {
        Object value = values.get(key);
        return value instanceof String ? (String) value : defaultValue;
    }

    @Override
    public long getLong(String key, long defaultValue) {
        Object value = values.get(key);
        return value instanceof Long ? (Long) value : defaultValue;
    }

    @Override
    public Editor edit() {
        return new FakeEditor();
    }

    /** Every persisted key and value, sorted by key. A copy, so later commits do not change it. */
    Map<String, Object> contents() {
        return new TreeMap<>(values);
    }

    private final class FakeEditor implements Editor {

        private final Map<String, Object> pending = new LinkedHashMap<>();
        private final Set<String> removals = new HashSet<>();
        private boolean clearFirst;

        @Override
        public Editor putString(String key, String value) {
            pending.put(key, value);
            return this;
        }

        @Override
        public Editor putLong(String key, long value) {
            pending.put(key, value);
            return this;
        }

        @Override
        public Editor remove(String key) {
            removals.add(key);
            return this;
        }

        @Override
        public Editor clear() {
            clearFirst = true;
            return this;
        }

        @Override
        public boolean commit() {
            if (failNextCommit) {
                failNextCommit = false;
                return false;
            }
            if (clearFirst) {
                values.clear();
            }
            for (String key : removals) {
                values.remove(key);
            }
            values.putAll(pending);
            return true;
        }

        @Override
        public void apply() {
            commit();
        }
    }
}
