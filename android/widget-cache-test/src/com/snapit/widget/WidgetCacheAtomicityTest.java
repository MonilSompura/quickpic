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
import java.util.Random;

/**
 * Feature: snapit-optimization, Property 14: Widget cache updates are atomic and idempotent
 *
 * <p><strong>Validates: Requirements 16.4, 16.5</strong>
 *
 * <p>For any sequence of incoming snap payloads, the widget's persisted state
 * either fully reflects one of them or is unchanged — never partially written —
 * and re-delivering a payload whose {@code snapId} matches the current state is
 * a no-op.
 *
 * <p>Each generated sequence runs against a fresh temp files dir and a fresh
 * prefs store, driving the real
 * {@link SnapMessagingService#handleSnapPayload(android.content.Context, Map,
 * SnapMessagingService.ThumbFetcher)} with an injected fetcher. After every step
 * the harness asserts:
 *
 * <ol>
 *   <li><em>Atomicity</em> — the snapshot (all five prefs keys plus the cached
 *       image bytes) either matches the payload completely or equals the previous
 *       snapshot byte for byte. Failures are injected at both commit points: the
 *       image write and the metadata commit.</li>
 *   <li><em>Idempotence</em> — a payload whose {@code snapId} equals the
 *       persisted one returns {@code false}, never invokes the fetcher, and
 *       leaves the snapshot untouched.</li>
 *   <li><em>No debris</em> — no {@code .tmp} or {@code .bak} file survives a
 *       step, so a later reader cannot pick up a half-written image.</li>
 * </ol>
 *
 * <p>Each step's thumbnail is a JPEG or WebP payload from {@link ThumbPayloads},
 * decoded from its {@code thumbData} data URL by the real
 * {@link WidgetCacheStore#decodeDataUrl}, so the assertions hold over mixed
 * JPEG/WebP sequences.
 *
 * <p>The run ends by asserting coverage counters are non-zero, so a vacuous pass
 * (e.g. every generated payload turning out to be a no-op) fails loudly.
 *
 * <p>Run with {@code npm run test:widget-cache}. Options:
 * {@code -Dwidgetcache.sequences=N}, {@code -Dwidgetcache.seed=N},
 * {@code -Dwidgetcache.verboseLog=true}.
 */
public final class WidgetCacheAtomicityTest {

    private static final int DEFAULT_SEQUENCES = 120;
    private static final long DEFAULT_SEED = 20240814L;
    private static final int MAX_STEPS = 6;

    /** Small pool, so re-delivery of an already persisted snapId arises naturally. */
    private static final String[] SNAP_ID_POOL = {"snap-a", "snap-b", "snap-c"};

    /**
     * Caps on the failure modes that burn the service's real retry backoff
     * (500 ms then 1000 ms between attempts), keeping the suite under ~20 s while
     * still exercising every path. Exhausted budgets downgrade to a plain
     * successful fetch.
     */
    private static final int BUDGET_FETCH_FAIL_ONCE = 12;
    private static final int BUDGET_FETCH_ALWAYS_FAILS = 4;
    private static final int BUDGET_FETCH_EMPTY = 2;

    private WidgetCacheAtomicityTest() {
    }

    /** How a generated step behaves. */
    private enum Mode {
        /** Fetch succeeds on the first attempt; the commit should go through. */
        FETCH_OK,
        /** First fetch attempt throws, the retry succeeds. */
        FETCH_FAIL_ONCE,
        /** Every fetch attempt throws; the payload must be discarded. */
        FETCH_ALWAYS_FAILS,
        /** Every fetch attempt returns zero bytes; the payload must be discarded. */
        FETCH_EMPTY,
        /** Fetch succeeds but the temp image cannot be written. */
        IMAGE_WRITE_FAILS,
        /** Fetch and image publish succeed but the metadata commit fails. */
        PREFS_COMMIT_FAILS,
        /** Payload carries a blank snapId and must be ignored outright. */
        BLANK_SNAP_ID,
        /**
         * A different snap, created before the persisted one, fetches fine; the age
         * guard must reject it and leave the cache unchanged.
         */
        OLDER_SNAP,
        /** The cache is cleared instead of receiving a payload. */
        CLEAR,
        /**
         * The fetch blocks, ignoring interrupts, until the fetcher's own abort()
         * runs; the push must be discarded within the deadline.
         */
        STALLS_UNTIL_ABORT,
        /**
         * A new snap arrives on a device holding no stored credential; nothing is
         * posted, nothing is fetched and the cache is unchanged.
         */
        NO_CREDENTIAL,
        /**
         * A new, newer snap whose fetch succeeds, but sign-out's clear (token keys
         * removed, auth generation bumped) lands mid-fetch; nothing is committed.
         */
        GENERATION_BUMP
    }

    /** Stored credential seeded into every sequence so pushes reach the fetch. */
    private static final String SEEDED_ID_TOKEN = "seeded-id-token";
    private static final String SEEDED_REFRESH_TOKEN = "seeded-refresh-token";

    /** Each stall costs a full push deadline of real time, so it is capped tightly. */
    private static final int BUDGET_STALLS_UNTIL_ABORT = 2;

    /** Scheduling slack allowed on top of the push deadline. */
    private static final long DEADLINE_SLACK_MS = 1_000L;

    /** Releases a stalled fetch that was never aborted, so a broken run cannot hang. */
    private static final long STALL_SAFETY_RELEASE_MS = 20_000L;

    private static final class Budgets {
        int failOnce = BUDGET_FETCH_FAIL_ONCE;
        int alwaysFails = BUDGET_FETCH_ALWAYS_FAILS;
        int empty = BUDGET_FETCH_EMPTY;
        int stalls = BUDGET_STALLS_UNTIL_ABORT;
    }

    private static final class Coverage {
        int commits;
        int idempotentNoOps;
        int rollbacksOverExistingImage;
        int discardedFetchFailures;
        int blankPayloadsIgnored;
        int staleRejections;
        int clears;
        int abortedStalls;
        int credentialSkips;
        int generationRejections;
        int jpegCommits;
        int webpCommits;
        /** Commits whose format differs from the image they replaced. */
        int formatSwitches;
        /** Re-deliveries left alone while the cached image is WebP. */
        int idempotentOverWebp;
        /** WebP payloads that reached the cache logic but left an existing image intact. */
        int webpRejectedOverExistingImage;
    }

    public static void main(String[] args) throws Exception {
        int sequences = Integer.getInteger("widgetcache.sequences", DEFAULT_SEQUENCES);
        long seed = Long.getLong("widgetcache.seed", DEFAULT_SEED);

        System.out.println("Feature: snapit-optimization, "
                + "Property 14: Widget cache updates are atomic and idempotent");
        System.out.println("Validates: Requirements 16.4, 16.5");
        System.out.println("sequences=" + sequences + " maxSteps=" + MAX_STEPS + " seed=" + seed);

        Budgets budgets = new Budgets();
        Coverage coverage = new Coverage();
        long startedAt = System.currentTimeMillis();

        for (int sequence = 0; sequence < sequences; sequence++) {
            long sequenceSeed = seed * 31L + sequence;
            try {
                runSequence(new Random(sequenceSeed), budgets, coverage);
            } catch (AssertionError failure) {
                System.out.println();
                System.out.println("FAILED sequence #" + sequence + " (seed " + sequenceSeed + ")");
                System.out.println("Replay with -Dwidgetcache.seed=" + seed
                        + " -Dwidgetcache.sequences=" + (sequence + 1));
                System.out.println(failure.getMessage());
                System.exit(1);
            }
        }

        assertCoverage(coverage);
        System.out.println("PASSED " + sequences + " sequences in "
                + (System.currentTimeMillis() - startedAt) + " ms");
        System.out.println("  commits=" + coverage.commits
                + " idempotentNoOps=" + coverage.idempotentNoOps
                + " rollbacksOverExistingImage=" + coverage.rollbacksOverExistingImage
                + " discardedFetchFailures=" + coverage.discardedFetchFailures
                + " blankPayloadsIgnored=" + coverage.blankPayloadsIgnored
                + " staleRejections=" + coverage.staleRejections
                + " clears=" + coverage.clears
                + " abortedStalls=" + coverage.abortedStalls
                + " credentialSkips=" + coverage.credentialSkips
                + " generationRejections=" + coverage.generationRejections);
        System.out.println("  jpegCommits=" + coverage.jpegCommits
                + " webpCommits=" + coverage.webpCommits
                + " formatSwitches=" + coverage.formatSwitches
                + " idempotentOverWebp=" + coverage.idempotentOverWebp
                + " webpRejectedOverExistingImage=" + coverage.webpRejectedOverExistingImage);
    }

    /** Runs one generated payload sequence against a fresh cache. */
    private static void runSequence(Random random, Budgets budgets, Coverage coverage)
            throws IOException {
        File filesDir = Files.createTempDirectory("snapit-widget-cache").toFile();
        FakeContext context = new FakeContext(filesDir);
        FakeSharedPreferences prefs = context.prefs(SnapWidgetProvider.PREFS_NAME);
        List<String> trace = new ArrayList<>();
        seedCredential(prefs);

        try {
            int steps = 1 + random.nextInt(MAX_STEPS);
            for (int step = 0; step < steps; step++) {
                runStep(context, prefs, random, budgets, coverage, trace, step);
            }
        } finally {
            deleteRecursively(filesDir);
        }
    }

    private static void runStep(FakeContext context, FakeSharedPreferences prefs, Random random,
            Budgets budgets, Coverage coverage, List<String> trace, int step) {
        Snapshot before = Snapshot.of(context);
        Mode mode = pickMode(random, budgets);
        if (mode == Mode.OLDER_SNAP && (before.snapId.isEmpty() || before.createdAtMs <= 0L)) {
            // Nothing dated is persisted, so there is nothing to be older than.
            mode = Mode.FETCH_OK;
        }

        File imageFile = new File(context.getFilesDir(), SnapWidgetProvider.IMAGE_FILE_NAME);
        File tmpFile = new File(context.getFilesDir(),
                SnapWidgetProvider.IMAGE_FILE_NAME + ".tmp");
        File bakFile = new File(context.getFilesDir(),
                SnapWidgetProvider.IMAGE_FILE_NAME + ".bak");

        if (mode == Mode.CLEAR) {
            trace.add("step " + step + " mode=CLEAR before=" + before.describe());
            boolean cleared = WidgetCacheStore.clearSnap(context);
            check(cleared, trace, "clearSnap returned false");
            Snapshot after = Snapshot.of(context);
            Snapshot empty = new Snapshot("", "", "", "", 0L, null);
            check(after.sameAs(empty), trace,
                    "cache is not empty after clearSnap: " + after.describe());
            check(prefs.getString(SnapWidgetProvider.KEY_REACTIONS, "").isEmpty(), trace,
                    "reactions survived clearSnap");
            check(!tmpFile.exists(), trace, "a temp image file survived clearSnap");
            check(!bakFile.exists(), trace, "a backup image file survived clearSnap");
            coverage.clears++;
            return;
        }

        // Deliberately bias towards re-delivering whatever is currently persisted,
        // so the idempotence branch (16.5) is hit often rather than by luck.
        String rawSnapId;
        if (mode == Mode.BLANK_SNAP_ID) {
            rawSnapId = random.nextBoolean() ? "" : "   ";
        } else if (mode == Mode.OLDER_SNAP || mode == Mode.NO_CREDENTIAL
                || mode == Mode.GENERATION_BUMP) {
            String other;
            do {
                other = SNAP_ID_POOL[random.nextInt(SNAP_ID_POOL.length)];
            } while (other.equals(before.snapId));
            rawSnapId = padRandomly(other, random);
        } else if (!before.snapId.isEmpty() && random.nextInt(100) < 35) {
            rawSnapId = padRandomly(before.snapId, random);
        } else {
            rawSnapId = padRandomly(SNAP_ID_POOL[random.nextInt(SNAP_ID_POOL.length)], random);
        }
        String snapId = rawSnapId.trim();

        String pushSender = maybeText(random, "Ada", "Grace ", " ");
        String pushCaption = maybeText(random, "hello", "  spaced  ", "");
        long pushCreatedAt = 1_700_000_000_000L + random.nextInt(1_000_000);
        String pushCreatedAtRaw;
        if (mode == Mode.OLDER_SNAP) {
            pushCreatedAtRaw = Long.toString(before.createdAtMs - 1L - random.nextInt(1_000));
        } else if (mode == Mode.GENERATION_BUMP) {
            // Newer than anything persisted, so only the generation check can reject it.
            pushCreatedAtRaw = Long.toString(
                    Math.max(pushCreatedAt, before.createdAtMs + 1L + random.nextInt(1_000)));
        } else {
            pushCreatedAtRaw = pickCreatedAtRaw(random, pushCreatedAt);
        }

        Map<String, String> data = new LinkedHashMap<>();
        if (!(mode == Mode.BLANK_SNAP_ID && random.nextBoolean())) {
            data.put(SnapMessagingService.DATA_SNAP_ID, rawSnapId);
        }
        if (pushSender != null) {
            data.put(SnapMessagingService.DATA_SENDER_NAME, pushSender);
        }
        if (pushCaption != null) {
            data.put(SnapMessagingService.DATA_CAPTION, pushCaption);
        }
        if (pushCreatedAtRaw != null) {
            data.put(SnapMessagingService.DATA_CREATED_AT, pushCreatedAtRaw);
        }

        ThumbPayloads.Payload payload = payloadFor(snapId, step, random);
        byte[] fetchedBytes = decodedBytes(payload, trace);
        String fetchedSender = pickOne(random, "Fetched Sender", " Padded ", "");
        String fetchedCaption = pickOne(random, "fetched caption", "", "  ");
        // Negative values exercise the clamp in WidgetCacheStore.writeAtomically.
        long fetchedCreatedAt = pickOne(random,
                1_600_000_000_000L, 0L, -5L, 1_650_000_000_000L);
        SnapMessagingService.SnapThumb thumb = new SnapMessagingService.SnapThumb(
                fetchedBytes, fetchedSender, fetchedCaption, fetchedCreatedAt);
        long generationBefore = SnapMessagingService.authGeneration(prefs);
        ScriptedFetcher fetcher = new ScriptedFetcher(mode, thumb, mode == Mode.GENERATION_BUMP
                ? () -> check(SnapMessagingService.clearAuthToken(context), trace,
                        "clearAuthToken did not commit")
                : null);

        boolean blank = snapId.isEmpty();
        boolean idempotent = !blank && snapId.equals(before.snapId);
        boolean noCredential = mode == Mode.NO_CREDENTIAL;
        boolean expectFetch = !blank && !idempotent && !noCredential;
        // A different snap older than the persisted one is rejected once fetched,
        // whatever failure was injected after the fetch.
        long effectiveCreatedAt = expectedCreatedAt(pushCreatedAtRaw, fetchedCreatedAt);
        boolean fetchYieldsImage = mode != Mode.FETCH_ALWAYS_FAILS && mode != Mode.FETCH_EMPTY
                && mode != Mode.STALLS_UNTIL_ABORT;
        boolean stale = expectFetch && fetchYieldsImage
                && effectiveCreatedAt > 0L && before.createdAtMs > 0L
                && effectiveCreatedAt < before.createdAtMs;
        check(mode != Mode.OLDER_SNAP || stale, trace,
                "generator bug: OLDER_SNAP step is not older than the persisted snap");
        check(mode != Mode.GENERATION_BUMP || (expectFetch && !stale), trace,
                "generator bug: GENERATION_BUMP step does not reach the commit");
        boolean expectSuccess = expectFetch && !stale
                && (mode == Mode.FETCH_OK || mode == Mode.FETCH_FAIL_ONCE);

        // Only arm the injections on a step that actually reaches the commit, so a
        // one-shot failure cannot leak into a later step.
        if (expectFetch && mode == Mode.IMAGE_WRITE_FAILS) {
            // A directory where the temp file belongs makes the real write fail.
            if (!tmpFile.mkdirs()) {
                throw new AssertionError("could not stage the image-write failure");
            }
        }
        if (expectFetch && mode == Mode.PREFS_COMMIT_FAILS) {
            prefs.failNextCommit = true;
        }

        trace.add("step " + step + " mode=" + mode + " format=" + payload.format
                + " snapId='" + rawSnapId + "'"
                + " data=" + data + " before=" + before.describe());

        if (noCredential) {
            prefs.edit()
                    .remove(SnapMessagingService.KEY_ID_TOKEN)
                    .remove(SnapMessagingService.KEY_REFRESH_TOKEN)
                    .commit();
        }
        SnapNotifier.reset();
        long startedAt = System.currentTimeMillis();
        boolean result;
        try {
            result = SnapMessagingService.handleSnapPayload(context, data, fetcher);
        } finally {
            fetcher.release();
            if (noCredential || mode == Mode.GENERATION_BUMP) {
                seedCredential(prefs);
            }
        }
        long elapsedMs = System.currentTimeMillis() - startedAt;
        prefs.failNextCommit = false;

        check(result == expectSuccess, trace,
                "handleSnapPayload returned " + result + ", expected " + expectSuccess);
        if (expectFetch && mode == Mode.STALLS_UNTIL_ABORT) {
            check(elapsedMs <= SnapMessagingService.PUSH_FETCH_DEADLINE_MS + DEADLINE_SLACK_MS,
                    trace, "stalled push took " + elapsedMs + " ms, deadline is "
                            + SnapMessagingService.PUSH_FETCH_DEADLINE_MS + " ms");
            check(fetcher.aborts > 0, trace, "the stalled fetch was never aborted");
            check(fetcher.notificationsAtFirstFetch == 1, trace,
                    "the notification was not posted before the fetch (calls at fetch: "
                            + fetcher.notificationsAtFirstFetch + ")");
        }
        long expectedGeneration = generationBefore + (mode == Mode.GENERATION_BUMP ? 1L : 0L);
        check(SnapMessagingService.authGeneration(prefs) == expectedGeneration, trace,
                "auth generation is " + SnapMessagingService.authGeneration(prefs)
                        + ", expected " + expectedGeneration);
        if (noCredential) {
            check(SnapNotifier.callCount() == 0, trace,
                    "a notification was posted with no stored credential: "
                            + SnapNotifier.describeLastCall());
        }
        check(fetcher.attempts == expectedAttempts(mode, expectFetch), trace,
                "fetcher was called " + fetcher.attempts + " times, expected "
                        + expectedAttempts(mode, expectFetch));

        Snapshot after = Snapshot.of(context);
        if (expectSuccess) {
            Snapshot expected = new Snapshot(
                    snapId,
                    firstNonEmpty(pushSender, fetchedSender),
                    firstNonEmpty(pushCaption, fetchedCaption),
                    imageFile.getAbsolutePath(),
                    Math.max(expectedCreatedAt(pushCreatedAtRaw, fetchedCreatedAt), 0L),
                    fetchedBytes);
            check(after.sameAs(expected), trace,
                    "persisted state does not fully reflect the payload\n  actual:   "
                            + after.describe() + "\n  expected: " + expected.describe());
            coverage.commits++;
            if (payload.format == ThumbPayloads.Format.WEBP) {
                coverage.webpCommits++;
                if (ThumbPayloads.looksLikeJpeg(before.image)) {
                    coverage.formatSwitches++;
                }
            } else {
                coverage.jpegCommits++;
                if (ThumbPayloads.looksLikeWebp(before.image)) {
                    coverage.formatSwitches++;
                }
            }
        } else {
            check(after.sameAs(before), trace,
                    "persisted state changed on a step that must leave it alone\n  before: "
                            + before.describe() + "\n  after:  " + after.describe());
            if (payload.format == ThumbPayloads.Format.WEBP && before.image != null
                    && !blank && !idempotent) {
                coverage.webpRejectedOverExistingImage++;
            }
            if (blank) {
                coverage.blankPayloadsIgnored++;
            } else if (idempotent) {
                coverage.idempotentNoOps++;
                if (ThumbPayloads.looksLikeWebp(before.image)) {
                    coverage.idempotentOverWebp++;
                }
            } else if (noCredential) {
                coverage.credentialSkips++;
            } else if (stale) {
                coverage.staleRejections++;
            } else if (mode == Mode.GENERATION_BUMP) {
                coverage.generationRejections++;
            } else if (mode == Mode.STALLS_UNTIL_ABORT) {
                coverage.abortedStalls++;
            } else if (mode == Mode.FETCH_ALWAYS_FAILS || mode == Mode.FETCH_EMPTY) {
                coverage.discardedFetchFailures++;
            } else if (before.image != null) {
                coverage.rollbacksOverExistingImage++;
            }
        }

        if (expectFetch && mode == Mode.IMAGE_WRITE_FAILS && tmpFile.isDirectory()) {
            // Remove the injected directory before checking for real debris.
            deleteRecursively(tmpFile);
        }
        check(!tmpFile.exists(), trace, "a temp image file survived the step");
        check(!bakFile.exists(), trace, "a backup image file survived the step");
        check(prefs.getString(SnapWidgetProvider.KEY_IMAGE_PATH, "").isEmpty()
                        || imageFile.exists(), trace,
                "prefs point at an image path that does not exist");
    }

    // --- expectations mirrored from SnapMessagingService ---

    private static int expectedAttempts(Mode mode, boolean expectFetch) {
        if (!expectFetch) {
            return 0;
        }
        switch (mode) {
            case FETCH_FAIL_ONCE:
                return 2;
            case FETCH_ALWAYS_FAILS:
            case FETCH_EMPTY:
                return SnapMessagingService.MAX_FETCH_ATTEMPTS;
            default:
                return 1;
        }
    }

    /** Push metadata wins when non-blank, the fetched document is the fallback. */
    private static String firstNonEmpty(String preferred, String fallback) {
        String value = trimToEmpty(preferred);
        return value.isEmpty() ? trimToEmpty(fallback) : value;
    }

    private static long expectedCreatedAt(String pushRaw, long fetchedCreatedAt) {
        long pushed = parseMillis(pushRaw);
        return pushed > 0L ? pushed : fetchedCreatedAt;
    }

    private static long parseMillis(String value) {
        if (value == null || value.isEmpty()) {
            return 0L;
        }
        try {
            return Long.parseLong(value.trim());
        } catch (NumberFormatException e) {
            return 0L;
        }
    }

    private static String trimToEmpty(String value) {
        return value == null ? "" : value.trim();
    }

    // --- generators ---

    private static Mode pickMode(Random random, Budgets budgets) {
        int roll = random.nextInt(126);
        Mode mode;
        if (roll >= 122) {
            mode = Mode.GENERATION_BUMP;
        } else if (roll >= 116) {
            mode = Mode.NO_CREDENTIAL;
        } else if (roll >= 112) {
            mode = Mode.STALLS_UNTIL_ABORT;
        } else if (roll >= 108) {
            mode = Mode.CLEAR;
        } else if (roll >= 100) {
            mode = Mode.OLDER_SNAP;
        } else if (roll < 46) {
            mode = Mode.FETCH_OK;
        } else if (roll < 61) {
            mode = Mode.PREFS_COMMIT_FAILS;
        } else if (roll < 76) {
            mode = Mode.IMAGE_WRITE_FAILS;
        } else if (roll < 84) {
            mode = Mode.FETCH_FAIL_ONCE;
        } else if (roll < 90) {
            mode = Mode.FETCH_ALWAYS_FAILS;
        } else if (roll < 94) {
            mode = Mode.FETCH_EMPTY;
        } else {
            mode = Mode.BLANK_SNAP_ID;
        }

        // Slow modes wait out the service's real retry backoff, so they are capped.
        if (mode == Mode.FETCH_FAIL_ONCE) {
            return budgets.failOnce-- > 0 ? mode : Mode.FETCH_OK;
        }
        if (mode == Mode.FETCH_ALWAYS_FAILS) {
            return budgets.alwaysFails-- > 0 ? mode : Mode.FETCH_OK;
        }
        if (mode == Mode.FETCH_EMPTY) {
            return budgets.empty-- > 0 ? mode : Mode.FETCH_OK;
        }
        if (mode == Mode.STALLS_UNTIL_ABORT) {
            return budgets.stalls-- > 0 ? mode : Mode.FETCH_OK;
        }
        return mode;
    }

    /** Occasionally surrounds a value with whitespace, to exercise trimming. */
    private static String padRandomly(String value, Random random) {
        switch (random.nextInt(4)) {
            case 0:
                return " " + value;
            case 1:
                return value + "  ";
            default:
                return value;
        }
    }

    /** Returns one of the options, or {@code null} to mean "key absent". */
    private static String maybeText(Random random, String... options) {
        int roll = random.nextInt(options.length + 1);
        return roll == options.length ? null : options[roll];
    }

    @SafeVarargs
    private static <T> T pickOne(Random random, T... options) {
        return options[random.nextInt(options.length)];
    }

    private static String pickCreatedAtRaw(Random random, long millis) {
        switch (random.nextInt(4)) {
            case 0:
                return null;
            case 1:
                return "not-a-number";
            case 2:
                return "";
            default:
                return Long.toString(millis);
        }
    }

    /**
     * A JPEG or WebP thumbnail, carried as a {@code thumbData} data URL and decoded
     * by the real {@link WidgetCacheStore#decodeDataUrl}, so mixed-format sequences
     * travel the same path the Firestore fetch does.
     */
    private static ThumbPayloads.Payload payloadFor(String snapId, int step, Random random) {
        String label = "img:" + snapId + ":" + step + ":" + random.nextInt(1_000_000);
        return ThumbPayloads.random(random, label);
    }

    private static byte[] decodedBytes(ThumbPayloads.Payload payload, List<String> trace) {
        byte[] decoded = WidgetCacheStore.decodeDataUrl(payload.dataUrl);
        check(Arrays.equals(decoded, payload.bytes), trace,
                "decodeDataUrl did not return the " + payload.format + " bytes verbatim");
        return decoded;
    }

    // --- assertions ---

    private static void check(boolean condition, List<String> trace, String message) {
        if (condition) {
            return;
        }
        StringBuilder report = new StringBuilder(message).append("\n  trace:");
        for (String entry : trace) {
            report.append("\n    ").append(entry);
        }
        throw new AssertionError(report.toString());
    }

    private static void assertCoverage(Coverage coverage) {
        List<String> gaps = new ArrayList<>();
        if (coverage.commits == 0) {
            gaps.add("no payload was ever committed");
        }
        if (coverage.idempotentNoOps == 0) {
            gaps.add("no re-delivery of the persisted snapId was exercised (16.5)");
        }
        if (coverage.rollbacksOverExistingImage == 0) {
            gaps.add("no rollback over an existing cached image was exercised (16.4)");
        }
        if (coverage.discardedFetchFailures == 0) {
            gaps.add("no payload was discarded after a failed fetch");
        }
        if (coverage.blankPayloadsIgnored == 0) {
            gaps.add("no blank-snapId payload was exercised");
        }
        if (coverage.staleRejections == 0) {
            gaps.add("no older snap was rejected by the age guard");
        }
        if (coverage.clears == 0) {
            gaps.add("no cache clear was exercised");
        }
        if (coverage.abortedStalls == 0) {
            gaps.add("no stalled fetch was aborted within the push deadline");
        }
        if (coverage.credentialSkips == 0) {
            gaps.add("no push on a device without a stored credential was exercised");
        }
        if (coverage.generationRejections == 0) {
            gaps.add("no push was rejected after a mid-fetch sign-out clear");
        }
        if (coverage.jpegCommits == 0 || coverage.webpCommits == 0) {
            gaps.add("sequences were not mixed JPEG/WebP (jpeg=" + coverage.jpegCommits
                    + ", webp=" + coverage.webpCommits + ")");
        }
        if (coverage.formatSwitches == 0) {
            gaps.add("no commit replaced an image of the other format");
        }
        if (coverage.idempotentOverWebp == 0) {
            gaps.add("no re-delivery over a cached WebP image was exercised");
        }
        if (coverage.webpRejectedOverExistingImage == 0) {
            gaps.add("no failed WebP payload over an existing image was exercised");
        }
        if (!gaps.isEmpty()) {
            throw new AssertionError("the run passed vacuously: " + gaps);
        }
    }

    // --- helpers ---

    /** Stores a credential, so the push path is exercised past the signed-out gate. */
    private static void seedCredential(FakeSharedPreferences prefs) {
        prefs.edit()
                .putString(SnapMessagingService.KEY_ID_TOKEN, SEEDED_ID_TOKEN)
                .putLong(SnapMessagingService.KEY_ID_TOKEN_EXPIRES_AT, Long.MAX_VALUE)
                .putString(SnapMessagingService.KEY_REFRESH_TOKEN, SEEDED_REFRESH_TOKEN)
                .commit();
    }

    /** The whole persisted widget state: the five prefs keys plus the cached image. */
    private static final class Snapshot {

        final String snapId;
        final String senderName;
        final String caption;
        final String imagePath;
        final long createdAtMs;
        /** Cached image bytes, or {@code null} when the file is absent. */
        final byte[] image;

        Snapshot(String snapId, String senderName, String caption, String imagePath,
                long createdAtMs, byte[] image) {
            this.snapId = snapId;
            this.senderName = senderName;
            this.caption = caption;
            this.imagePath = imagePath;
            this.createdAtMs = createdAtMs;
            this.image = image;
        }

        static Snapshot of(FakeContext context) {
            FakeSharedPreferences prefs = context.prefs(SnapWidgetProvider.PREFS_NAME);
            File image = new File(context.getFilesDir(), SnapWidgetProvider.IMAGE_FILE_NAME);
            return new Snapshot(
                    prefs.getString(SnapWidgetProvider.KEY_LAST_SNAP_ID, ""),
                    prefs.getString(SnapWidgetProvider.KEY_SENDER_NAME, ""),
                    prefs.getString(SnapWidgetProvider.KEY_CAPTION, ""),
                    prefs.getString(SnapWidgetProvider.KEY_IMAGE_PATH, ""),
                    prefs.getLong(SnapWidgetProvider.KEY_CREATED_AT_MS, 0L),
                    readBytes(image));
        }

        boolean sameAs(Snapshot other) {
            return snapId.equals(other.snapId)
                    && senderName.equals(other.senderName)
                    && caption.equals(other.caption)
                    && imagePath.equals(other.imagePath)
                    && createdAtMs == other.createdAtMs
                    && Arrays.equals(image, other.image);
        }

        String describe() {
            return "{snapId='" + snapId + "', sender='" + senderName + "', caption='" + caption
                    + "', createdAtMs=" + createdAtMs
                    + ", imagePath='" + (imagePath.isEmpty() ? "" : "<filesDir>/"
                            + new File(imagePath).getName()) + "'"
                    + ", image=" + describeImage(image) + "}";
        }

        private static String describeImage(byte[] image) {
            if (image == null) {
                return "absent";
            }
            String format = ThumbPayloads.looksLikeWebp(image) ? "webp"
                    : ThumbPayloads.looksLikeJpeg(image) ? "jpeg" : "unknown";
            return format + "[" + image.length + " bytes, hash="
                    + Integer.toHexString(Arrays.hashCode(image)) + "]";
        }
    }

    /** Drives the service's fetch seam according to the generated {@link Mode}. */
    private static final class ScriptedFetcher implements SnapMessagingService.ThumbFetcher {

        private final Mode mode;
        private final SnapMessagingService.SnapThumb thumb;

        /** Incremented on the service's fetch worker thread. */
        volatile int attempts;

        /** Number of abort() calls, from the service's calling thread. */
        volatile int aborts;

        /** Notifier calls recorded when the first fetch began; -1 until then. */
        volatile int notificationsAtFirstFetch = -1;

        private final java.util.concurrent.CountDownLatch stall =
                new java.util.concurrent.CountDownLatch(1);

        /** Runs inside each fetch, before it returns; {@code null} for none. */
        private final Runnable duringFetch;

        ScriptedFetcher(Mode mode, SnapMessagingService.SnapThumb thumb, Runnable duringFetch) {
            this.mode = mode;
            this.thumb = thumb;
            this.duringFetch = duringFetch;
        }

        @Override
        public void abort() {
            aborts++;
            stall.countDown();
        }

        /** Test cleanup: frees a stalled worker without counting as an abort. */
        void release() {
            stall.countDown();
        }

        @Override
        public SnapMessagingService.SnapThumb fetch(String snapId) throws Exception {
            if (attempts == 0) {
                notificationsAtFirstFetch = SnapNotifier.callCount();
            }
            attempts++;
            if (duringFetch != null) {
                duringFetch.run();
            }
            switch (mode) {
                case STALLS_UNTIL_ABORT:
                    awaitAbortIgnoringInterrupts();
                    throw new IOException("stalled fetch released");
                case FETCH_ALWAYS_FAILS:
                    throw new IOException("simulated permanent fetch failure");
                case FETCH_FAIL_ONCE:
                    if (attempts == 1) {
                        throw new IOException("simulated transient fetch failure");
                    }
                    return thumb;
                case FETCH_EMPTY:
                    return new SnapMessagingService.SnapThumb(new byte[0], "", "", 0L);
                default:
                    return thumb;
            }
        }

        /** Blocks like socket I/O: interrupts do not end the wait, only abort() does. */
        private void awaitAbortIgnoringInterrupts() {
            long releaseAt = System.currentTimeMillis() + STALL_SAFETY_RELEASE_MS;
            boolean interrupted = false;
            try {
                while (stall.getCount() > 0) {
                    long left = releaseAt - System.currentTimeMillis();
                    if (left <= 0L) {
                        return;
                    }
                    try {
                        stall.await(left, java.util.concurrent.TimeUnit.MILLISECONDS);
                    } catch (InterruptedException e) {
                        interrupted = true;
                    }
                }
            } finally {
                if (interrupted) {
                    Thread.currentThread().interrupt();
                }
            }
        }
    }

    private static byte[] readBytes(File file) {
        if (!file.isFile()) {
            return null;
        }
        try {
            return Files.readAllBytes(file.toPath());
        } catch (IOException e) {
            throw new AssertionError("could not read the cached image: " + e.getMessage());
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
