package com.snapit.widget;

import java.io.File;
import java.io.IOException;
import java.nio.file.Files;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Random;

/**
 * Feature: snapit-perf-ux-polish, Property 8: Widget cache stores WebP bytes verbatim
 *
 * <p><strong>Validates: Requirements 2.9</strong>
 *
 * <p>For any sequence of JPEG and WebP thumbnail payloads with injected fetch and
 * commit failures, the atomicity and idempotence invariants hold, and after each
 * committed WebP payload the cached file's bytes equal the base64-decoded payload
 * exactly.
 *
 * <p>Each step delivers one payload through one of the two real write paths:
 *
 * <ul>
 *   <li><em>Plugin</em> — what {@code WidgetCachePlugin.updateCache} does: the
 *       {@code imageDataUrl} is decoded by {@link WidgetCacheStore#decodeDataUrl}
 *       and, when non-empty, handed to {@link WidgetCacheStore#commitSnap}. A
 *       fetch failure is a data URL with no decodable body, which the plugin
 *       rejects before committing.</li>
 *   <li><em>Push</em> — {@link SnapMessagingService#handleSnapPayload} with a
 *       fetcher that returns the Firestore document through the real
 *       {@link SnapMessagingService#parseSnapDocument}. Fetch failures are a
 *       non-retryable error, a transient error that the retry recovers from, and
 *       a transient error on every attempt.</li>
 * </ul>
 *
 * <p>Commit failures are injected at both commit points on either path: the temp
 * image write and the metadata commit. Re-delivery of the persisted snap is mixed
 * in to cover idempotence.
 *
 * <p>After every step: a successful commit leaves the cached file equal to the
 * decoded payload bytes (and, for WebP, to the generator's RIFF/WEBP bytes) with
 * the metadata naming the snap; any other outcome leaves the cached file and every
 * metadata key exactly as before. No {@code .tmp} or {@code .bak} file survives.
 *
 * <p>The harness fakes {@code BitmapFactory}, so this proves byte transport only.
 *
 * <p>Options: {@code -Dwidgetcache.sequences=N}, {@code -Dwidgetcache.seed=N}.
 */
public final class WidgetCacheWebpVerbatimTest {

    private static final int DEFAULT_SEQUENCES = 120;
    private static final long DEFAULT_SEED = 20250917L;
    private static final int MAX_STEPS = 8;

    /** Retryable failures sleep through the real backoff, so they are capped. */
    private static final int BUDGET_FAIL_ONCE = 10;
    private static final int BUDGET_ALWAYS_FAILS = 3;

    private WidgetCacheWebpVerbatimTest() {
    }

    private enum Path { PLUGIN, PUSH }

    private enum Mode {
        /** The payload is delivered intact and the commit goes through. */
        OK,
        /** Push only: the first fetch throws a retryable error, the retry succeeds. */
        FETCH_FAIL_ONCE,
        /** Plugin: undecodable data URL. Push: a non-retryable fetch error. */
        FETCH_FAILS,
        /** Push only: every fetch attempt throws a retryable error. */
        FETCH_ALWAYS_FAILS,
        /** The temp image cannot be written. */
        IMAGE_WRITE_FAILS,
        /** The image is published but the metadata commit fails. */
        PREFS_COMMIT_FAILS,
        /** The persisted snap is delivered again; nothing may change. */
        REDELIVERY
    }

    private static final class Budgets {
        int failOnce = BUDGET_FAIL_ONCE;
        int alwaysFails = BUDGET_ALWAYS_FAILS;
    }

    private static final class Coverage {
        int webpCommitsPlugin;
        int webpCommitsPush;
        int jpegCommits;
        int webpOverJpeg;
        int jpegOverWebp;
        int webpFetchFailures;
        int webpCommitFailures;
        int failuresOverWebp;
        int redeliveriesOverWebp;
        int retriedWebpCommits;
    }

    public static void main(String[] args) throws Exception {
        int sequences = Integer.getInteger("widgetcache.sequences", DEFAULT_SEQUENCES);
        long seed = Long.getLong("widgetcache.seed", DEFAULT_SEED);

        System.out.println("Feature: snapit-perf-ux-polish, "
                + "Property 8: Widget cache stores WebP bytes verbatim");
        System.out.println("Validates: Requirements 2.9");
        System.out.println("sequences=" + sequences + " maxSteps=" + MAX_STEPS + " seed=" + seed);

        Budgets budgets = new Budgets();
        Coverage coverage = new Coverage();
        long startedAt = System.currentTimeMillis();
        for (int sequence = 0; sequence < sequences; sequence++) {
            long sequenceSeed = seed * 31L + sequence;
            try {
                runSequence(new Random(sequenceSeed), sequence, budgets, coverage);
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
        System.out.println("  webpCommitsPlugin=" + coverage.webpCommitsPlugin
                + " webpCommitsPush=" + coverage.webpCommitsPush
                + " retriedWebpCommits=" + coverage.retriedWebpCommits
                + " jpegCommits=" + coverage.jpegCommits
                + " webpOverJpeg=" + coverage.webpOverJpeg
                + " jpegOverWebp=" + coverage.jpegOverWebp);
        System.out.println("  webpFetchFailures=" + coverage.webpFetchFailures
                + " webpCommitFailures=" + coverage.webpCommitFailures
                + " failuresOverWebp=" + coverage.failuresOverWebp
                + " redeliveriesOverWebp=" + coverage.redeliveriesOverWebp);
    }

    private static void runSequence(Random random, int sequence, Budgets budgets,
            Coverage coverage) throws IOException {
        File filesDir = Files.createTempDirectory("snapit-widget-webp-verbatim").toFile();
        FakeContext context = new FakeContext(filesDir);
        FakeSharedPreferences prefs = context.prefs(SnapWidgetProvider.PREFS_NAME);
        prefs.edit()
                .putString(SnapMessagingService.KEY_ID_TOKEN, "id-token")
                .putLong(SnapMessagingService.KEY_ID_TOKEN_EXPIRES_AT, Long.MAX_VALUE)
                .putString(SnapMessagingService.KEY_REFRESH_TOKEN, "refresh-token")
                .commit();
        List<String> trace = new ArrayList<>();
        try {
            int steps = 2 + random.nextInt(MAX_STEPS - 1);
            for (int step = 0; step < steps; step++) {
                runStep(context, prefs, random, budgets, coverage, trace, sequence, step);
            }
        } finally {
            deleteRecursively(filesDir);
        }
    }

    private static void runStep(FakeContext context, FakeSharedPreferences prefs, Random random,
            Budgets budgets, Coverage coverage, List<String> trace, int sequence, int step) {
        Snapshot before = Snapshot.of(context);
        Path path = random.nextBoolean() ? Path.PLUGIN : Path.PUSH;
        Mode mode = pickMode(random, path, before, budgets);
        // WebP-biased, so most steps exercise the property under test.
        ThumbPayloads.Format format = random.nextInt(100) < 65
                ? ThumbPayloads.Format.WEBP : ThumbPayloads.Format.JPEG;

        String snapId = mode == Mode.REDELIVERY ? before.snapId : "snap-" + sequence + "-" + step;
        // Strictly increasing, so the age guard never decides the outcome.
        long createdAtMs = 1_700_000_000_000L + step * 1_000L + random.nextInt(1_000);
        ThumbPayloads.Payload payload = ThumbPayloads.of(format, random, snapId);
        byte[] decoded = WidgetCacheStore.decodeDataUrl(payload.dataUrl);
        check(Arrays.equals(decoded, payload.bytes), trace,
                "decodeDataUrl did not return the " + format + " bytes verbatim");

        File filesDir = context.getFilesDir();
        File image = new File(filesDir, SnapWidgetProvider.IMAGE_FILE_NAME);
        File tmp = new File(filesDir, SnapWidgetProvider.IMAGE_FILE_NAME + ".tmp");
        File bak = new File(filesDir, SnapWidgetProvider.IMAGE_FILE_NAME + ".bak");

        trace.add("step " + step + " path=" + path + " mode=" + mode + " format=" + format
                + " snapId='" + snapId + "' bytes=" + payload.bytes.length
                + " before=" + before.describe());

        if (mode == Mode.IMAGE_WRITE_FAILS && !tmp.mkdirs()) {
            throw new AssertionError("could not stage the image-write failure");
        }
        if (mode == Mode.PREFS_COMMIT_FAILS) {
            prefs.failNextCommit = true;
        }

        boolean result;
        try {
            result = path == Path.PLUGIN
                    ? deliverViaPlugin(context, snapId, createdAtMs, payload, mode)
                    : deliverViaPush(context, snapId, createdAtMs, payload, mode);
        } finally {
            prefs.failNextCommit = false;
        }

        boolean expectSuccess = mode == Mode.OK || mode == Mode.FETCH_FAIL_ONCE;
        check(result == expectSuccess, trace,
                "delivery returned " + result + ", expected " + expectSuccess);
        check(!tmp.exists(), trace, "a temp image file survived the step");
        check(!bak.exists(), trace, "a backup image file survived the step");

        Snapshot after = Snapshot.of(context);
        if (expectSuccess) {
            check(Arrays.equals(after.image, decoded), trace,
                    "cached file is not the decoded payload: " + Snapshot.describeImage(after.image)
                            + " vs " + Snapshot.describeImage(decoded));
            check(after.snapId.equals(snapId), trace,
                    "metadata names '" + after.snapId + "', expected '" + snapId + "'");
            check(after.imagePath.equals(image.getAbsolutePath()), trace,
                    "image path is '" + after.imagePath + "'");
            check(after.createdAtMs == createdAtMs, trace,
                    "createdAtMs is " + after.createdAtMs + ", expected " + createdAtMs);
            if (format == ThumbPayloads.Format.WEBP) {
                check(ThumbPayloads.looksLikeWebp(after.image), trace,
                        "cached WebP lost its RIFF/WEBP header");
                if (path == Path.PLUGIN) {
                    coverage.webpCommitsPlugin++;
                } else {
                    coverage.webpCommitsPush++;
                }
                if (mode == Mode.FETCH_FAIL_ONCE) {
                    coverage.retriedWebpCommits++;
                }
                if (ThumbPayloads.looksLikeJpeg(before.image)) {
                    coverage.webpOverJpeg++;
                }
            } else {
                coverage.jpegCommits++;
                if (ThumbPayloads.looksLikeWebp(before.image)) {
                    coverage.jpegOverWebp++;
                }
            }
        } else {
            check(after.sameAs(before), trace,
                    "state changed after a failed delivery\n  actual:   " + after.describe()
                            + "\n  expected: " + before.describe());
            boolean overWebp = ThumbPayloads.looksLikeWebp(before.image);
            if (mode == Mode.REDELIVERY) {
                if (overWebp) {
                    coverage.redeliveriesOverWebp++;
                }
            } else {
                if (overWebp) {
                    coverage.failuresOverWebp++;
                }
                if (format == ThumbPayloads.Format.WEBP) {
                    if (mode == Mode.IMAGE_WRITE_FAILS || mode == Mode.PREFS_COMMIT_FAILS) {
                        coverage.webpCommitFailures++;
                    } else {
                        coverage.webpFetchFailures++;
                    }
                }
            }
        }
    }

    private static Mode pickMode(Random random, Path path, Snapshot before, Budgets budgets) {
        int roll = random.nextInt(100);
        Mode mode;
        if (roll < 40) {
            mode = Mode.OK;
        } else if (roll < 52) {
            mode = path == Path.PUSH ? Mode.FETCH_FAIL_ONCE : Mode.OK;
        } else if (roll < 64) {
            mode = Mode.FETCH_FAILS;
        } else if (roll < 67) {
            mode = path == Path.PUSH ? Mode.FETCH_ALWAYS_FAILS : Mode.FETCH_FAILS;
        } else if (roll < 79) {
            mode = Mode.IMAGE_WRITE_FAILS;
        } else if (roll < 91) {
            mode = Mode.PREFS_COMMIT_FAILS;
        } else {
            mode = Mode.REDELIVERY;
        }
        if (mode == Mode.REDELIVERY && before.snapId.isEmpty()) {
            mode = Mode.OK;
        }
        if (mode == Mode.FETCH_FAIL_ONCE) {
            if (budgets.failOnce == 0) {
                mode = Mode.OK;
            } else {
                budgets.failOnce--;
            }
        }
        if (mode == Mode.FETCH_ALWAYS_FAILS) {
            if (budgets.alwaysFails == 0) {
                mode = Mode.FETCH_FAILS;
            } else {
                budgets.alwaysFails--;
            }
        }
        return mode;
    }

    /** Mirrors {@code WidgetCachePlugin.updateCache}: decode, reject empty, commit. */
    private static boolean deliverViaPlugin(FakeContext context, String snapId,
            long createdAtMs, ThumbPayloads.Payload payload, Mode mode) {
        String dataUrl = mode == Mode.FETCH_FAILS
                ? "data:" + payload.format.mime + ";base64," : payload.dataUrl;
        byte[] imageBytes = WidgetCacheStore.decodeDataUrl(dataUrl);
        if (imageBytes == null || imageBytes.length == 0) {
            return false;
        }
        return WidgetCacheStore.commitSnap(context, snapId, "Ada", "hi", createdAtMs,
                imageBytes, "", false);
    }

    private static boolean deliverViaPush(FakeContext context, String snapId, long createdAtMs,
            ThumbPayloads.Payload payload, Mode mode) {
        String doc = "{\"fields\":{"
                + "\"thumbData\":{\"stringValue\":\"" + payload.dataUrl + "\"},"
                + "\"senderName\":{\"stringValue\":\"Ada\"},"
                + "\"caption\":{\"stringValue\":\"hi\"}}}";
        int[] attempts = {0};
        SnapMessagingService.ThumbFetcher fetcher = id -> {
            attempts[0]++;
            switch (mode) {
                case FETCH_FAILS:
                    throw new SnapMessagingService.NonRetryableFetchException("simulated 403");
                case FETCH_ALWAYS_FAILS:
                    throw new IOException("simulated transient failure");
                case FETCH_FAIL_ONCE:
                    if (attempts[0] == 1) {
                        throw new IOException("simulated transient failure");
                    }
                    return SnapMessagingService.parseSnapDocument(doc);
                default:
                    return SnapMessagingService.parseSnapDocument(doc);
            }
        };
        Map<String, String> data = new LinkedHashMap<>();
        data.put(SnapMessagingService.DATA_SNAP_ID, snapId);
        data.put(SnapMessagingService.DATA_SENDER_NAME, "Ada");
        data.put(SnapMessagingService.DATA_CAPTION, "hi");
        data.put(SnapMessagingService.DATA_CREATED_AT, Long.toString(createdAtMs));
        SnapNotifier.reset();
        return SnapMessagingService.handleSnapPayload(context, data, fetcher);
    }

    private static void assertCoverage(Coverage coverage) {
        List<String> missing = new ArrayList<>();
        if (coverage.webpCommitsPlugin == 0) {
            missing.add("webpCommitsPlugin");
        }
        if (coverage.webpCommitsPush == 0) {
            missing.add("webpCommitsPush");
        }
        if (coverage.retriedWebpCommits == 0) {
            missing.add("retriedWebpCommits");
        }
        if (coverage.jpegCommits == 0) {
            missing.add("jpegCommits");
        }
        if (coverage.webpOverJpeg == 0) {
            missing.add("webpOverJpeg");
        }
        if (coverage.jpegOverWebp == 0) {
            missing.add("jpegOverWebp");
        }
        if (coverage.webpFetchFailures == 0) {
            missing.add("webpFetchFailures");
        }
        if (coverage.webpCommitFailures == 0) {
            missing.add("webpCommitFailures");
        }
        if (coverage.failuresOverWebp == 0) {
            missing.add("failuresOverWebp");
        }
        if (coverage.redeliveriesOverWebp == 0) {
            missing.add("redeliveriesOverWebp");
        }
        if (!missing.isEmpty()) {
            System.out.println("FAILED coverage: never exercised " + missing);
            System.exit(1);
        }
    }

    private static void check(boolean condition, List<String> trace, String message) {
        if (!condition) {
            StringBuilder sb = new StringBuilder(message);
            sb.append("\ntrace:");
            for (String line : trace) {
                sb.append("\n  ").append(line);
            }
            throw new AssertionError(sb.toString());
        }
    }

    /** Every metadata key the cache writes, plus the cached image bytes. */
    private static final class Snapshot {
        final String snapId;
        final String senderName;
        final String caption;
        final String imagePath;
        final String reactions;
        final long createdAtMs;
        final byte[] image;

        Snapshot(String snapId, String senderName, String caption, String imagePath,
                String reactions, long createdAtMs, byte[] image) {
            this.snapId = snapId;
            this.senderName = senderName;
            this.caption = caption;
            this.imagePath = imagePath;
            this.reactions = reactions;
            this.createdAtMs = createdAtMs;
            this.image = image;
        }

        static Snapshot of(FakeContext context) {
            FakeSharedPreferences prefs = context.prefs(SnapWidgetProvider.PREFS_NAME);
            return new Snapshot(
                    prefs.getString(SnapWidgetProvider.KEY_LAST_SNAP_ID, ""),
                    prefs.getString(SnapWidgetProvider.KEY_SENDER_NAME, ""),
                    prefs.getString(SnapWidgetProvider.KEY_CAPTION, ""),
                    prefs.getString(SnapWidgetProvider.KEY_IMAGE_PATH, ""),
                    prefs.getString(SnapWidgetProvider.KEY_REACTIONS, ""),
                    prefs.getLong(SnapWidgetProvider.KEY_CREATED_AT_MS, 0L),
                    readBytes(new File(context.getFilesDir(), SnapWidgetProvider.IMAGE_FILE_NAME)));
        }

        boolean sameAs(Snapshot other) {
            return snapId.equals(other.snapId)
                    && senderName.equals(other.senderName)
                    && caption.equals(other.caption)
                    && imagePath.equals(other.imagePath)
                    && reactions.equals(other.reactions)
                    && createdAtMs == other.createdAtMs
                    && Arrays.equals(image, other.image);
        }

        String describe() {
            return "{snapId='" + snapId + "', createdAtMs=" + createdAtMs
                    + ", image=" + describeImage(image) + "}";
        }

        static String describeImage(byte[] image) {
            if (image == null) {
                return "absent";
            }
            String format = ThumbPayloads.looksLikeWebp(image) ? "webp"
                    : ThumbPayloads.looksLikeJpeg(image) ? "jpeg" : "unknown";
            return format + "[" + image.length + " bytes, hash="
                    + Integer.toHexString(Arrays.hashCode(image)) + "]";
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
