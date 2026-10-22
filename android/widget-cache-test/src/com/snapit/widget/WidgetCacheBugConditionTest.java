package com.snapit.widget;

import java.io.File;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.TreeMap;

/**
 * Feature: snapit-bug-sweep, bug condition exploration cases for the native widget path.
 *
 * <p>Each case encodes the EXPECTED (fixed) behavior for one defect. On unfixed code
 * the cases fail, and the failure message is the counterexample. Every case runs
 * against a fresh temp files dir and prefs store; all cases run even if one fails,
 * and the process exits non-zero when any case fails.
 *
 * <p>Cases:
 * <ul>
 *   <li>H1 (Property 1, Requirements 2.2): a push for a non-persisted snap on a device
 *       with no stored ID token and no stored refresh token posts no notification,
 *       never calls the fetcher, and leaves prefs and files byte-identical.</li>
 *   <li>H2 (Property 2, Requirements 2.3): {@code WidgetCacheStore.clearSnap} removes
 *       every snap key and deletes {@code widget_snap.jpg}, {@code .tmp} and
 *       {@code .bak}. Looked up by reflection, so its absence is a failure.</li>
 *   <li>M3 (Property 5, Requirements 2.8): with S2 persisted, a different snap S1 with
 *       an older {@code createdAtMs} is rejected, both through
 *       {@code handleSnapPayload} and through {@code commitSnap} directly, and the
 *       cache is left unchanged.</li>
 *   <li>M4 (Property 6, Requirements 2.10): with a fetcher that stalls until its own
 *       {@code abort()} runs, {@code fetchWithRetries} returns within the 9 s push
 *       deadline (plus 1 s slack) and calls {@code abort()} at least once.</li>
 *   <li>L2 (Property 11, Requirements 2.16): when sign-out's clear (token keys removed,
 *       {@code auth_generation} bumped) lands during a refresh-token exchange, no ID
 *       token or refresh token is persisted afterwards; when it lands during a push
 *       fetch, no snap is committed.</li>
 * </ul>
 *
 * <p>Run with {@code WIDGETCACHE_SUITE=WidgetCacheBugConditionTest npm run test:widget-cache}.
 */
public final class WidgetCacheBugConditionTest {

    private WidgetCacheBugConditionTest() {
    }

    /** One named exploration case. Throws {@link AssertionError} on failure. */
    private interface Case {
        void run(FakeContext context) throws Exception;
    }

    public static void main(String[] args) {
        System.out.println("Feature: snapit-bug-sweep, bug condition exploration (native)");

        Map<String, Case> cases = new LinkedHashMap<>();
        cases.put("H1 no-credential push posts nothing and fetches nothing",
                WidgetCacheBugConditionTest::h1NoCredentialPush);
        cases.put("H2 clearSnap removes the snap keys and every image file",
                WidgetCacheBugConditionTest::h2ClearSnap);
        cases.put("M3 late push for an older snap does not replace the newer one",
                WidgetCacheBugConditionTest::m3OlderPushRejected);
        cases.put("M3 commitSnap rejects an older different snap",
                WidgetCacheBugConditionTest::m3OlderCommitRejected);
        cases.put("M4 a stalled push fetch is bounded by the deadline and aborted",
                WidgetCacheBugConditionTest::m4StalledFetchBounded);
        cases.put("L2 a token exchange that completes after a clear persists no tokens",
                WidgetCacheBugConditionTest::l2ExchangeAfterClear);
        cases.put("L2 a push whose fetch straddles a clear commits no snap",
                WidgetCacheBugConditionTest::l2CommitAfterClear);

        int failures = 0;
        for (Map.Entry<String, Case> entry : cases.entrySet()) {
            File filesDir = null;
            try {
                filesDir = Files.createTempDirectory("snapit-bug-condition").toFile();
                SnapNotifier.reset();
                entry.getValue().run(new FakeContext(filesDir));
                System.out.println("PASS  " + entry.getKey());
            } catch (AssertionError | Exception failure) {
                failures++;
                System.out.println("FAIL  " + entry.getKey());
                System.out.println("      " + String.valueOf(failure.getMessage())
                        .replace("\n", "\n      "));
            } finally {
                if (filesDir != null) {
                    deleteRecursively(filesDir);
                }
            }
        }

        System.out.println((cases.size() - failures) + "/" + cases.size() + " cases passed");
        if (failures > 0) {
            System.exit(1);
        }
    }

    // --- H1 ---

    private static void h1NoCredentialPush(FakeContext context) throws Exception {
        FakeSharedPreferences prefs = context.prefs(SnapWidgetProvider.PREFS_NAME);

        // A previously persisted snap, so the incoming push is for a NEW snapId and
        // gets past the idempotence guard.
        check(WidgetCacheStore.commitSnap(context, "snap-old", "Partner", "old caption",
                        1_700_000_000_000L, "img:old".getBytes(StandardCharsets.UTF_8)),
                "could not seed the persisted snap");

        // Signed out / handed over: no ID token and no refresh token stored.
        prefs.edit()
                .remove(SnapMessagingService.KEY_ID_TOKEN)
                .remove(SnapMessagingService.KEY_ID_TOKEN_EXPIRES_AT)
                .remove(SnapMessagingService.KEY_REFRESH_TOKEN)
                .commit();
        SnapNotifier.reset();

        Map<String, Object> prefsBefore = prefs.contents();
        Map<String, String> filesBefore = files(context.getFilesDir());

        Map<String, String> data = new LinkedHashMap<>();
        data.put(SnapMessagingService.DATA_SNAP_ID, "snap-new");
        data.put(SnapMessagingService.DATA_SENDER_NAME, "Partner");
        data.put(SnapMessagingService.DATA_CAPTION, "private caption");
        data.put(SnapMessagingService.DATA_CREATED_AT, "1700000100000");

        CountingFetcher fetcher = new CountingFetcher();
        boolean result = SnapMessagingService.handleSnapPayload(context, data, fetcher);

        List<String> problems = new ArrayList<>();
        if (result) {
            problems.add("handleSnapPayload returned true");
        }
        if (SnapNotifier.callCount() != 0) {
            problems.add("notifier called " + SnapNotifier.callCount() + " time(s): "
                    + SnapNotifier.describeLastCall());
        }
        if (fetcher.calls != 0) {
            problems.add("fetcher called " + fetcher.calls + " time(s)");
        }
        Map<String, Object> prefsAfter = prefs.contents();
        if (!prefsAfter.equals(prefsBefore)) {
            problems.add("prefs changed: before=" + prefsBefore + " after=" + prefsAfter);
        }
        Map<String, String> filesAfter = files(context.getFilesDir());
        if (!filesAfter.equals(filesBefore)) {
            problems.add("files changed: before=" + filesBefore + " after=" + filesAfter);
        }
        check(problems.isEmpty(), "push for 'snap-new' with empty "
                + SnapMessagingService.KEY_ID_TOKEN + " and "
                + SnapMessagingService.KEY_REFRESH_TOKEN + ": " + problems);
    }

    // --- H2 ---

    /** The snap metadata keys a clear must remove. Token keys are not part of it. */
    private static final String[] SNAP_KEYS = {
        SnapWidgetProvider.KEY_LAST_SNAP_ID,
        SnapWidgetProvider.KEY_SENDER_NAME,
        SnapWidgetProvider.KEY_CAPTION,
        SnapWidgetProvider.KEY_CREATED_AT_MS,
        SnapWidgetProvider.KEY_IMAGE_PATH,
        SnapWidgetProvider.KEY_REACTIONS,
    };

    private static void h2ClearSnap(FakeContext context) throws Exception {
        FakeSharedPreferences prefs = context.prefs(SnapWidgetProvider.PREFS_NAME);
        seedCredential(prefs);

        check(WidgetCacheStore.commitSnap(context, "snap-partner", "Partner", "private caption",
                        1_700_000_000_000L, "img:partner".getBytes(StandardCharsets.UTF_8),
                        "❤️"),
                "could not seed the persisted snap");

        File filesDir = context.getFilesDir();
        File image = new File(filesDir, SnapWidgetProvider.IMAGE_FILE_NAME);
        File tmp = new File(filesDir, SnapWidgetProvider.IMAGE_FILE_NAME + ".tmp");
        File bak = new File(filesDir, SnapWidgetProvider.IMAGE_FILE_NAME + ".bak");
        check(image.exists(), "seeded snap left no " + image.getName());
        // Leftover debris from an interrupted commit must go too.
        Files.write(tmp.toPath(), "img:tmp".getBytes(StandardCharsets.UTF_8));
        Files.write(bak.toPath(), "img:bak".getBytes(StandardCharsets.UTF_8));

        Map<String, Object> prefsBefore = prefs.contents();

        // Looked up by reflection: on unfixed code the method does not exist.
        java.lang.reflect.Method clearSnap;
        try {
            clearSnap = WidgetCacheStore.class.getDeclaredMethod("clearSnap",
                    android.content.Context.class);
        } catch (NoSuchMethodException missing) {
            throw new AssertionError("WidgetCacheStore.clearSnap(Context) does not exist; "
                    + "persisted cache stays: prefs=" + prefsBefore
                    + " files=" + files(filesDir).keySet());
        }
        clearSnap.setAccessible(true);
        clearSnap.invoke(null, context);

        List<String> problems = new ArrayList<>();
        Map<String, Object> prefsAfter = prefs.contents();
        for (String key : SNAP_KEYS) {
            if (prefsAfter.containsKey(key)) {
                problems.add("key '" + key + "' still present = " + prefsAfter.get(key));
            }
        }
        for (File f : new File[] {image, tmp, bak}) {
            if (f.exists()) {
                problems.add(f.getName() + " still exists");
            }
        }
        check(problems.isEmpty(), "after clearSnap: " + problems);
    }

    // --- M3 ---

    /** S2 created 10:05 and S1 created 10:00 on the same day (UTC). */
    private static final long S2_CREATED_MS = 1_700_000_700_000L;
    private static final long S1_CREATED_MS = S2_CREATED_MS - 5 * 60_000L;

    /** Seeds a credential and persists the newer snap S2. */
    private static FakeSharedPreferences seedNewerSnap(FakeContext context) {
        FakeSharedPreferences prefs = context.prefs(SnapWidgetProvider.PREFS_NAME);
        seedCredential(prefs);
        check(WidgetCacheStore.commitSnap(context, "snap-S2", "Partner", "newer caption",
                        S2_CREATED_MS, "img:S2".getBytes(StandardCharsets.UTF_8)),
                "could not seed the persisted snap S2");
        return prefs;
    }

    private static void m3OlderPushRejected(FakeContext context) throws Exception {
        FakeSharedPreferences prefs = seedNewerSnap(context);
        Map<String, Object> prefsBefore = prefs.contents();
        Map<String, String> filesBefore = files(context.getFilesDir());

        Map<String, String> data = new LinkedHashMap<>();
        data.put(SnapMessagingService.DATA_SNAP_ID, "snap-S1");
        data.put(SnapMessagingService.DATA_SENDER_NAME, "Partner");
        data.put(SnapMessagingService.DATA_CAPTION, "older caption");
        data.put(SnapMessagingService.DATA_CREATED_AT, Long.toString(S1_CREATED_MS));

        SnapMessagingService.ThumbFetcher fetcher = snapId -> new SnapMessagingService.SnapThumb(
                "img:S1".getBytes(StandardCharsets.UTF_8), "Partner", "older caption",
                S1_CREATED_MS);
        boolean result = SnapMessagingService.handleSnapPayload(context, data, fetcher);

        List<String> problems = cacheProblems(prefs, prefsBefore, filesBefore,
                files(context.getFilesDir()));
        if (result) {
            problems.add(0, "handleSnapPayload returned true");
        }
        check(problems.isEmpty(), "persisted S2 (createdAtMs=" + S2_CREATED_MS
                + "), push S1 (createdAtMs=" + S1_CREATED_MS + "): " + problems);
    }

    private static void m3OlderCommitRejected(FakeContext context) throws Exception {
        FakeSharedPreferences prefs = seedNewerSnap(context);
        Map<String, Object> prefsBefore = prefs.contents();
        Map<String, String> filesBefore = files(context.getFilesDir());

        boolean result = WidgetCacheStore.commitSnap(context, "snap-S1", "Partner",
                "older caption", S1_CREATED_MS, "img:S1".getBytes(StandardCharsets.UTF_8));

        List<String> problems = cacheProblems(prefs, prefsBefore, filesBefore,
                files(context.getFilesDir()));
        if (result) {
            problems.add(0, "commitSnap returned true");
        }
        check(problems.isEmpty(), "persisted S2 (createdAtMs=" + S2_CREATED_MS
                + "), commitSnap S1 (createdAtMs=" + S1_CREATED_MS + "): " + problems);
    }

    /** Differences between the cache before and after, as readable problems. */
    private static List<String> cacheProblems(FakeSharedPreferences prefs,
            Map<String, Object> prefsBefore, Map<String, String> filesBefore,
            Map<String, String> filesAfter) {
        List<String> problems = new ArrayList<>();
        Map<String, Object> prefsAfter = prefs.contents();
        if (!prefsAfter.equals(prefsBefore)) {
            problems.add(SnapWidgetProvider.KEY_LAST_SNAP_ID + " "
                    + prefsBefore.get(SnapWidgetProvider.KEY_LAST_SNAP_ID) + " -> "
                    + prefsAfter.get(SnapWidgetProvider.KEY_LAST_SNAP_ID) + ", "
                    + SnapWidgetProvider.KEY_CREATED_AT_MS + " "
                    + prefsBefore.get(SnapWidgetProvider.KEY_CREATED_AT_MS) + " -> "
                    + prefsAfter.get(SnapWidgetProvider.KEY_CREATED_AT_MS));
        }
        if (!filesAfter.equals(filesBefore)) {
            problems.add("image file rewritten");
        }
        return problems;
    }

    // --- M4 ---

    /** The fixed overall push-fetch deadline (2.10), mirrored here since F lacks it. */
    private static final long PUSH_FETCH_DEADLINE_MS = 9_000L;
    private static final long DEADLINE_SLACK_MS = 1_000L;

    private static void m4StalledFetchBounded(FakeContext context) throws Exception {
        seedCredential(context.prefs(SnapWidgetProvider.PREFS_NAME));
        StallingFetcher fetcher = new StallingFetcher();
        long started = System.nanoTime();
        SnapMessagingService.SnapThumb thumb;
        try {
            thumb = SnapMessagingService.fetchWithRetries(fetcher, "snap-stall");
        } finally {
            fetcher.release();
        }
        long elapsedMs = (System.nanoTime() - started) / 1_000_000L;

        List<String> problems = new ArrayList<>();
        if (elapsedMs > PUSH_FETCH_DEADLINE_MS + DEADLINE_SLACK_MS) {
            problems.add("elapsed " + elapsedMs + " ms > " + PUSH_FETCH_DEADLINE_MS
                    + " + " + DEADLINE_SLACK_MS + " ms");
        }
        if (fetcher.aborts.get() == 0) {
            problems.add("abort() never called");
        }
        if (thumb != null) {
            problems.add("returned a thumb from a fetcher that never completes");
        }
        check(problems.isEmpty(), "stalling fetcher (" + fetcher.attempts.get()
                + " attempt(s), " + fetcher.aborts.get() + " abort(s)): " + problems);
    }

    /**
     * Blocks every {@code fetch} until {@link #abort()} is called, like an
     * {@code HttpURLConnection} read that ignores interrupts. A 40 s safety release
     * caps each stall so a broken run cannot hang forever.
     */
    private static final class StallingFetcher implements SnapMessagingService.ThumbFetcher {
        private static final long SAFETY_RELEASE_MS = 40_000L;
        final java.util.concurrent.atomic.AtomicInteger attempts =
                new java.util.concurrent.atomic.AtomicInteger();
        final java.util.concurrent.atomic.AtomicInteger aborts =
                new java.util.concurrent.atomic.AtomicInteger();
        private final java.util.concurrent.CountDownLatch latch =
                new java.util.concurrent.CountDownLatch(1);

        @Override
        public SnapMessagingService.SnapThumb fetch(String snapId) throws Exception {
            attempts.incrementAndGet();
            long deadline = System.nanoTime() + SAFETY_RELEASE_MS * 1_000_000L;
            boolean interrupted = false;
            try {
                while (latch.getCount() > 0) {
                    long remaining = deadline - System.nanoTime();
                    if (remaining <= 0) {
                        break;
                    }
                    try {
                        latch.await(remaining, java.util.concurrent.TimeUnit.NANOSECONDS);
                    } catch (InterruptedException e) {
                        // Blocking socket I/O ignores interrupts; keep waiting.
                        interrupted = true;
                    }
                }
            } finally {
                if (interrupted) {
                    Thread.currentThread().interrupt();
                }
            }
            throw new IOException("stall released (aborted=" + (aborts.get() > 0) + ")");
        }

        /** Not an override on F: {@code ThumbFetcher} has no abort() yet. */
        public void abort() {
            aborts.incrementAndGet();
            latch.countDown();
        }

        /** Test cleanup: release any stalled thread without counting as an abort. */
        void release() {
            latch.countDown();
        }
    }

    // --- L2 ---

    /** Prefs key of the auth generation (design glossary). Not present on F. */
    private static final String KEY_AUTH_GENERATION = "auth_generation";

    /**
     * What sign-out's native clear does once fixed: remove the three token keys and
     * bump {@code auth_generation}, in one commit. Written directly here because F's
     * {@code WidgetCachePlugin.clearAuthToken} is not compiled by the harness and has
     * no generation.
     */
    private static void simulateSignOutClear(FakeSharedPreferences prefs) {
        long generation = prefs.getLong(KEY_AUTH_GENERATION, 0L);
        check(prefs.edit()
                        .remove(SnapMessagingService.KEY_ID_TOKEN)
                        .remove(SnapMessagingService.KEY_ID_TOKEN_EXPIRES_AT)
                        .remove(SnapMessagingService.KEY_REFRESH_TOKEN)
                        .putLong(KEY_AUTH_GENERATION, generation + 1)
                        .commit(),
                "simulated clear did not commit");
    }

    private static void l2ExchangeAfterClear(FakeContext context) throws Exception {
        FakeSharedPreferences prefs = context.prefs(SnapWidgetProvider.PREFS_NAME);
        // Expired ID token plus a refresh token, so fetch() goes to the exchange.
        prefs.edit()
                .putString(SnapMessagingService.KEY_ID_TOKEN, "id-expired")
                .putLong(SnapMessagingService.KEY_ID_TOKEN_EXPIRES_AT,
                        System.currentTimeMillis() - 3_600_000L)
                .putString(SnapMessagingService.KEY_REFRESH_TOKEN, "refresh-old")
                .putLong(KEY_AUTH_GENERATION, 7L)
                .commit();

        List<String> requests = new ArrayList<>();
        SnapMessagingService.FirestoreThumbFetcher.ConnectionOpener opener = url -> {
            String host = url.getHost();
            requests.add(host);
            if (host.startsWith("securetoken")) {
                // Sign-out's clear lands while the token endpoint is responding.
                return new StubConnection(url, 200,
                        "{\"id_token\":\"id-minted\",\"expires_in\":\"3600\","
                                + "\"refresh_token\":\"refresh-rotated\"}",
                        () -> simulateSignOutClear(prefs));
            }
            // Firestore GET: irrelevant to the property, fail it transiently.
            return new StubConnection(url, 503, "{}", null);
        };

        installFirebaseForTest();
        try {
            SnapMessagingService.FirestoreThumbFetcher fetcher =
                    new SnapMessagingService.FirestoreThumbFetcher(context, opener);
            try {
                fetcher.fetch("snap-any");
            } catch (IOException expected) {
                // The 503 from the Firestore GET; the exchange already ran.
            }
        } finally {
            com.google.firebase.FirebaseApp.resetForTest();
        }

        check(requests.contains("securetoken.googleapis.com"),
                "the exchange never ran; requests=" + requests);
        Map<String, Object> after = prefs.contents();
        List<String> problems = new ArrayList<>();
        for (String key : new String[] {SnapMessagingService.KEY_ID_TOKEN,
                SnapMessagingService.KEY_REFRESH_TOKEN}) {
            if (after.containsKey(key)) {
                problems.add(key + "=" + after.get(key));
            }
        }
        check(problems.isEmpty(), "clear ran mid-exchange (" + KEY_AUTH_GENERATION + " 7 -> "
                + after.get(KEY_AUTH_GENERATION) + "), tokens persisted afterwards: " + problems);
    }

    private static void l2CommitAfterClear(FakeContext context) throws Exception {
        FakeSharedPreferences prefs = context.prefs(SnapWidgetProvider.PREFS_NAME);
        seedCredential(prefs);
        prefs.edit().putLong(KEY_AUTH_GENERATION, 3L).commit();
        // An older persisted snap, so the incoming one is newer and the M3 guard
        // cannot be what rejects it.
        check(WidgetCacheStore.commitSnap(context, "snap-old", "Partner", "old caption",
                        1_700_000_000_000L, "img:old".getBytes(StandardCharsets.UTF_8)),
                "could not seed the persisted snap");

        Map<String, String> data = new LinkedHashMap<>();
        data.put(SnapMessagingService.DATA_SNAP_ID, "snap-new");
        data.put(SnapMessagingService.DATA_SENDER_NAME, "Partner");
        data.put(SnapMessagingService.DATA_CAPTION, "private caption");
        data.put(SnapMessagingService.DATA_CREATED_AT, "1700000100000");

        SnapMessagingService.ThumbFetcher fetcher = snapId -> {
            // Sign-out's clear lands while the fetch is in flight.
            simulateSignOutClear(prefs);
            return new SnapMessagingService.SnapThumb(
                    "img:new".getBytes(StandardCharsets.UTF_8), "Partner", "private caption",
                    1_700_000_100_000L);
        };
        Map<String, String> filesBefore = files(context.getFilesDir());
        boolean result = SnapMessagingService.handleSnapPayload(context, data, fetcher);

        Map<String, Object> after = prefs.contents();
        List<String> problems = new ArrayList<>();
        if (result) {
            problems.add("handleSnapPayload returned true");
        }
        Object lastSnap = after.get(SnapWidgetProvider.KEY_LAST_SNAP_ID);
        if (!"snap-old".equals(lastSnap)) {
            problems.add(SnapWidgetProvider.KEY_LAST_SNAP_ID + " snap-old -> " + lastSnap);
        }
        if (!files(context.getFilesDir()).equals(filesBefore)) {
            problems.add("image file rewritten");
        }
        check(problems.isEmpty(), "clear ran mid-fetch (" + KEY_AUTH_GENERATION + " 3 -> "
                + after.get(KEY_AUTH_GENERATION) + "): " + problems);
    }

    private static void installFirebaseForTest() {
        com.google.firebase.FirebaseApp.installForTest("test-project", "test-api-key");
    }

    /**
     * Canned {@link java.net.HttpURLConnection}: fixed status and body, with an
     * optional hook that runs once when the status is first read, i.e. while the
     * server is "responding".
     */
    private static final class StubConnection extends java.net.HttpURLConnection {
        private final int status;
        private final String body;
        private Runnable onRespond;

        StubConnection(java.net.URL url, int status, String body, Runnable onRespond) {
            super(url);
            this.status = status;
            this.body = body;
            this.onRespond = onRespond;
        }

        @Override
        public int getResponseCode() {
            if (onRespond != null) {
                Runnable hook = onRespond;
                onRespond = null;
                hook.run();
            }
            return status;
        }

        @Override
        public java.io.InputStream getInputStream() {
            return new java.io.ByteArrayInputStream(body.getBytes(StandardCharsets.UTF_8));
        }

        @Override
        public java.io.OutputStream getOutputStream() {
            return new java.io.ByteArrayOutputStream();
        }

        @Override
        public void connect() {
        }

        @Override
        public void disconnect() {
        }

        @Override
        public boolean usingProxy() {
            return false;
        }
    }

    // --- helpers ---

    /** Seeds a stored credential so the H1 gate cannot mask the case. */
    private static void seedCredential(FakeSharedPreferences prefs) {
        prefs.edit()
                .putString(SnapMessagingService.KEY_ID_TOKEN, "id-token")
                .putLong(SnapMessagingService.KEY_ID_TOKEN_EXPIRES_AT, Long.MAX_VALUE)
                .putString(SnapMessagingService.KEY_REFRESH_TOKEN, "refresh-token")
                .commit();
    }

    /** Records calls and fails the fetch, as an uncredentialed real fetch would. */
    private static final class CountingFetcher implements SnapMessagingService.ThumbFetcher {
        volatile int calls;

        @Override
        public SnapMessagingService.SnapThumb fetch(String snapId) throws Exception {
            calls++;
            throw new SnapMessagingService.NonRetryableFetchException(
                    "no credential (exploration fetcher)");
        }
    }

    private static void check(boolean condition, String message) {
        if (!condition) {
            throw new AssertionError(message);
        }
    }

    /** Every file under {@code dir}, relative name to content (hex-free, UTF-8 view). */
    private static Map<String, String> files(File dir) throws IOException {
        Map<String, String> out = new TreeMap<>();
        collect(dir, dir, out);
        return out;
    }

    private static void collect(File root, File current, Map<String, String> out)
            throws IOException {
        File[] children = current.listFiles();
        if (children == null) {
            return;
        }
        for (File child : children) {
            String name = root.toPath().relativize(child.toPath()).toString();
            if (child.isDirectory()) {
                out.put(name + "/", "<dir>");
                collect(root, child, out);
            } else {
                out.put(name, Arrays.toString(Files.readAllBytes(child.toPath())));
            }
        }
    }

    private static void deleteRecursively(File file) {
        File[] children = file.listFiles();
        if (children != null) {
            for (File child : children) {
                deleteRecursively(child);
            }
        }
        file.delete();
    }
}
