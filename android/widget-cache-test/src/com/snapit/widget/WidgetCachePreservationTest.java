package com.snapit.widget;

import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Base64;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Random;

/**
 * Feature: snapit-bug-sweep, Property 16: Preservation - Push and widget cache behavior
 *
 * <p><strong>Validates: Requirements 3.1, 3.2, 3.5, 3.6, 3.8, 3.16</strong>
 *
 * <p>Random step sequences restricted to inputs outside every bug condition: a
 * credential is always stored, {@code createdAtMs} never goes backwards across
 * different snaps (or is unknown), every fetch finishes well inside the push
 * deadline, and {@code auth_generation} is never touched. For those inputs the
 * push path and the widget cache must behave exactly as observed on the original
 * code:
 *
 * <ul>
 *   <li>a push for a new snap posts the notification exactly once, BEFORE the first
 *       fetch, whether or not the fetch then succeeds (3.1, 3.16);</li>
 *   <li>a re-delivery of the persisted snapId notifies nothing, fetches nothing and
 *       writes nothing (3.2);</li>
 *   <li>commit results, fetch attempt counts, rollback and the reactions-only update
 *       path match the oracle, with no {@code .tmp}/{@code .bak} debris (3.5, 3.6);</li>
 *   <li>through the real {@code FirestoreThumbFetcher}: a valid token reads with that
 *       bearer token; HTTP 401/403 abandons after one attempt; an expired ID token is
 *       replaced by one minted from the refresh token (and the rotated refresh token
 *       is kept); a refresh token the server rejects is discarded (3.8).</li>
 * </ul>
 *
 * <p>Notifier assertions use only {@link SnapNotifier#callCount()}, never the
 * notifier's arguments. Options: {@code -Dwidgetcache.sequences=N},
 * {@code -Dwidgetcache.seed=N}.
 */
public final class WidgetCachePreservationTest {

    private static final int DEFAULT_SEQUENCES = 80;
    private static final long DEFAULT_SEED = 20250316L;
    private static final int MAX_STEPS = 7;

    private static final String[] SNAP_ID_POOL = {"snap-a", "snap-b", "snap-c", "snap-d"};

    /** Caps on modes that sleep through the real retry backoff (0.5 s, then 1 s). */
    private static final int BUDGET_FETCH_FAIL_ONCE = 8;
    private static final int BUDGET_FETCH_ALWAYS_FAILS = 3;
    private static final int BUDGET_FETCH_EMPTY = 2;

    private static final String VALID_ID_TOKEN = "id-token";
    private static final String REFRESH_TOKEN = "refresh-token";

    private WidgetCachePreservationTest() {
    }

    private enum Kind {
        /** A push for a non-persisted snap, with a scripted fetcher. */
        PUSH_NEW,
        /** A push re-delivering the persisted snapId. */
        REDELIVER,
        /** A bridge commit for the persisted snap with new or identical reactions. */
        REACTIONS,
        /** A push for a non-persisted snap through the real fetcher on a stubbed network. */
        REAL_FETCH
    }

    private enum Mode {
        FETCH_OK, FETCH_FAIL_ONCE, FETCH_ALWAYS_FAILS, FETCH_EMPTY, NON_RETRYABLE,
        IMAGE_WRITE_FAILS, PREFS_COMMIT_FAILS
    }

    private enum Net {
        /** Valid stored ID token, Firestore GET 200. */
        VALID_TOKEN_OK,
        /** Firestore GET 401. */
        REJECT_401,
        /** Firestore GET 403. */
        REJECT_403,
        /** Expired ID token; secure-token mints a new one (and rotates the refresh token), GET 200. */
        MINT,
        /** Expired ID token; secure-token rejects the refresh token with HTTP 400. */
        REFRESH_REJECTED
    }

    private static final class Budgets {
        int failOnce = BUDGET_FETCH_FAIL_ONCE;
        int alwaysFails = BUDGET_FETCH_ALWAYS_FAILS;
        int empty = BUDGET_FETCH_EMPTY;
    }

    private static final class Coverage {
        int commits;
        int retriedCommits;
        int redeliveries;
        int reactionUpdates;
        int reactionNoOps;
        int rollbacks;
        int discardedFetchFailures;
        int nonRetryable;
        int realCommits;
        int rejected401or403;
        int mints;
        int refreshRejected;
    }

    /** Monotonic source of createdAt values, so no step is older than the persisted snap. */
    private static final class Clock {
        long now = 1_700_000_000_000L;

        long next(Random random) {
            now += random.nextInt(60_000);
            return now;
        }
    }

    public static void main(String[] args) throws Exception {
        int sequences = Integer.getInteger("widgetcache.sequences", DEFAULT_SEQUENCES);
        long seed = Long.getLong("widgetcache.seed", DEFAULT_SEED);

        System.out.println("Feature: snapit-bug-sweep, "
                + "Property 16: Preservation - Push and widget cache behavior");
        System.out.println("Validates: Requirements 3.1, 3.2, 3.5, 3.6, 3.8, 3.16");
        System.out.println("sequences=" + sequences + " maxSteps=" + MAX_STEPS + " seed=" + seed);

        Budgets budgets = new Budgets();
        Coverage coverage = new Coverage();
        long startedAt = System.currentTimeMillis();
        com.google.firebase.FirebaseApp.installForTest("test-project", "test-api-key");
        try {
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
        } finally {
            com.google.firebase.FirebaseApp.resetForTest();
        }

        assertCoverage(coverage);
        System.out.println("PASSED " + sequences + " sequences in "
                + (System.currentTimeMillis() - startedAt) + " ms");
        System.out.println("  commits=" + coverage.commits
                + " retriedCommits=" + coverage.retriedCommits
                + " redeliveries=" + coverage.redeliveries
                + " reactionUpdates=" + coverage.reactionUpdates
                + " reactionNoOps=" + coverage.reactionNoOps
                + " rollbacks=" + coverage.rollbacks
                + " discardedFetchFailures=" + coverage.discardedFetchFailures
                + " nonRetryable=" + coverage.nonRetryable
                + " realCommits=" + coverage.realCommits
                + " rejected401or403=" + coverage.rejected401or403
                + " mints=" + coverage.mints
                + " refreshRejected=" + coverage.refreshRejected);
    }

    private static void runSequence(Random random, Budgets budgets, Coverage coverage)
            throws Exception {
        File filesDir = Files.createTempDirectory("snapit-widget-preservation").toFile();
        FakeContext context = new FakeContext(filesDir);
        FakeSharedPreferences prefs = context.prefs(SnapWidgetProvider.PREFS_NAME);
        seedCredential(prefs);
        Clock clock = new Clock();
        List<String> trace = new ArrayList<>();
        try {
            int steps = 1 + random.nextInt(MAX_STEPS);
            for (int step = 0; step < steps; step++) {
                Snapshot before = Snapshot.of(context);
                Kind kind = pickKind(random, before);
                SnapNotifier.reset();
                switch (kind) {
                    case REDELIVER:
                        redeliver(context, before, random, coverage, trace, step);
                        break;
                    case REACTIONS:
                        reactions(context, before, random, coverage, trace, step);
                        break;
                    case REAL_FETCH:
                        realFetch(context, prefs, before, random, clock, coverage, trace, step);
                        break;
                    default:
                        pushNew(context, prefs, before, random, budgets, clock, coverage, trace,
                                step);
                        break;
                }
                checkNoDebris(context, prefs, trace);
            }
        } finally {
            deleteRecursively(filesDir);
        }
    }

    private static Kind pickKind(Random random, Snapshot before) {
        int roll = random.nextInt(100);
        boolean persisted = !before.snapId.isEmpty();
        if (persisted && roll < 20) {
            return Kind.REDELIVER;
        }
        if (persisted && roll < 38) {
            return Kind.REACTIONS;
        }
        if (roll < 62) {
            return Kind.REAL_FETCH;
        }
        return Kind.PUSH_NEW;
    }

    private static String freshSnapId(Random random, Snapshot before) {
        String id;
        do {
            id = SNAP_ID_POOL[random.nextInt(SNAP_ID_POOL.length)];
        } while (id.equals(before.snapId));
        return id;
    }

    // --- PUSH_NEW (scripted fetcher) ---

    private static void pushNew(FakeContext context, FakeSharedPreferences prefs, Snapshot before,
            Random random, Budgets budgets, Clock clock, Coverage coverage, List<String> trace,
            int step) {
        Mode mode = pickMode(random, budgets);
        String snapId = freshSnapId(random, before);
        long createdAt = clock.next(random);

        String pushSender = maybe(random, "Ada", " Grace ", "");
        String pushCaption = maybe(random, "hello", "  spaced  ", "");
        // Either the push carries the (monotonic) createdAt, or it is unusable and the
        // fetched one (monotonic, or unknown) is the fallback.
        String pushCreatedRaw = random.nextInt(3) == 0
                ? pickOne(random, null, "", "not-a-number", "0") : Long.toString(createdAt);
        long fetchedCreated = pickOne(random, createdAt, 0L, -5L);

        byte[] bytes = ("img:" + snapId + ":" + step + ":" + random.nextInt(1_000_000))
                .getBytes(StandardCharsets.UTF_8);
        String fetchedSender = pickOne(random, "Fetched Sender", "");
        String fetchedCaption = pickOne(random, "fetched caption", "");
        SnapMessagingService.SnapThumb thumb = new SnapMessagingService.SnapThumb(
                bytes, fetchedSender, fetchedCaption, fetchedCreated);
        ScriptedFetcher fetcher = new ScriptedFetcher(mode, thumb);

        Map<String, String> data = payload(snapId, pushSender, pushCaption, pushCreatedRaw);

        File tmpFile = new File(context.getFilesDir(), SnapWidgetProvider.IMAGE_FILE_NAME + ".tmp");
        if (mode == Mode.IMAGE_WRITE_FAILS && !tmpFile.mkdirs()) {
            throw new AssertionError("could not stage the image-write failure");
        }
        if (mode == Mode.PREFS_COMMIT_FAILS) {
            prefs.failNextCommit = true;
        }

        trace.add("step " + step + " PUSH_NEW mode=" + mode + " data=" + data
                + " before=" + before.describe());
        Tokens tokensBefore = Tokens.of(prefs);
        boolean result = SnapMessagingService.handleSnapPayload(context, data, fetcher);
        prefs.failNextCommit = false;
        if (mode == Mode.IMAGE_WRITE_FAILS && tmpFile.isDirectory()) {
            deleteRecursively(tmpFile);
        }

        boolean expectSuccess = mode == Mode.FETCH_OK || mode == Mode.FETCH_FAIL_ONCE;
        int expectedAttempts;
        switch (mode) {
            case FETCH_FAIL_ONCE:
                expectedAttempts = 2;
                break;
            case FETCH_ALWAYS_FAILS:
            case FETCH_EMPTY:
                expectedAttempts = SnapMessagingService.MAX_FETCH_ATTEMPTS;
                break;
            default:
                expectedAttempts = 1;
                break;
        }

        check(result == expectSuccess, trace,
                "handleSnapPayload returned " + result + ", expected " + expectSuccess);
        check(fetcher.attempts == expectedAttempts, trace,
                "fetcher called " + fetcher.attempts + " times, expected " + expectedAttempts);
        checkNotifiedOnceBeforeFetch(fetcher.notifierCountAtFirstFetch, trace);
        check(Tokens.of(prefs).equals(tokensBefore), trace, "stored tokens changed");

        Snapshot after = Snapshot.of(context);
        if (expectSuccess) {
            long eff = parseMillis(pushCreatedRaw) > 0 ? parseMillis(pushCreatedRaw) : fetchedCreated;
            Snapshot expected = new Snapshot(snapId, firstNonEmpty(pushSender, fetchedSender),
                    firstNonEmpty(pushCaption, fetchedCaption), imagePath(context),
                    Math.max(eff, 0L), "", bytes);
            check(after.sameAs(expected), trace, "committed state differs\n  actual:   "
                    + after.describe() + "\n  expected: " + expected.describe());
            coverage.commits++;
            if (mode == Mode.FETCH_FAIL_ONCE) {
                coverage.retriedCommits++;
            }
        } else {
            check(after.sameAs(before), trace, "state changed on a discarded push\n  before: "
                    + before.describe() + "\n  after:  " + after.describe());
            if (mode == Mode.NON_RETRYABLE) {
                coverage.nonRetryable++;
            } else if (mode == Mode.FETCH_ALWAYS_FAILS || mode == Mode.FETCH_EMPTY) {
                coverage.discardedFetchFailures++;
            } else if (before.image != null) {
                coverage.rollbacks++;
            }
        }
    }

    // --- REDELIVER ---

    private static void redeliver(FakeContext context, Snapshot before, Random random,
            Coverage coverage, List<String> trace, int step) {
        String raw = pickOne(random, before.snapId, " " + before.snapId, before.snapId + "  ");
        Map<String, String> data = payload(raw, maybe(random, "Ada", ""),
                maybe(random, "again", ""), Long.toString(before.createdAtMs));
        ScriptedFetcher fetcher = new ScriptedFetcher(Mode.FETCH_OK,
                new SnapMessagingService.SnapThumb("img:x".getBytes(StandardCharsets.UTF_8),
                        "", "", 0L));
        trace.add("step " + step + " REDELIVER data=" + data + " before=" + before.describe());

        boolean result = SnapMessagingService.handleSnapPayload(context, data, fetcher);

        check(!result, trace, "re-delivery returned true");
        check(fetcher.attempts == 0, trace, "re-delivery fetched " + fetcher.attempts + " times");
        check(SnapNotifier.callCount() == 0, trace,
                "re-delivery notified " + SnapNotifier.callCount() + " times");
        check(Snapshot.of(context).sameAs(before), trace, "re-delivery changed the cache");
        coverage.redeliveries++;
    }

    // --- REACTIONS ---

    private static void reactions(FakeContext context, Snapshot before, Random random,
            Coverage coverage, List<String> trace, int step) {
        String reactions = pickOne(random, before.reactions, "❤️", "🔥", "❤️🔥", "");
        byte[] otherBytes = ("img:other:" + step).getBytes(StandardCharsets.UTF_8);
        trace.add("step " + step + " REACTIONS reactions='" + reactions + "' before="
                + before.describe());

        boolean result = WidgetCacheStore.commitSnap(context, before.snapId, "Other sender",
                "other caption", before.createdAtMs, otherBytes, reactions);

        Snapshot after = Snapshot.of(context);
        boolean changed = !reactions.equals(before.reactions);
        check(result == changed, trace, "commitSnap returned " + result + ", expected " + changed);
        Snapshot expected = before.withReactions(reactions);
        check(after.sameAs(expected), trace, "reactions-only path wrote more than reactions\n"
                + "  actual:   " + after.describe() + "\n  expected: " + expected.describe());
        check(SnapNotifier.callCount() == 0, trace, "a bridge commit notified");
        if (changed) {
            coverage.reactionUpdates++;
        } else {
            coverage.reactionNoOps++;
        }
    }

    // --- REAL_FETCH (real FirestoreThumbFetcher, stubbed network) ---

    private static void realFetch(FakeContext context, FakeSharedPreferences prefs, Snapshot before,
            Random random, Clock clock, Coverage coverage, List<String> trace, int step)
            throws Exception {
        Net net = Net.values()[random.nextInt(Net.values().length)];
        String snapId = freshSnapId(random, before);
        long createdAt = clock.next(random);
        String pushSender = maybe(random, "Ada", "");
        String pushCaption = maybe(random, "hello", "");
        Map<String, String> data = payload(snapId, pushSender, pushCaption,
                Long.toString(createdAt));

        // Re-seed a credential each step (a previous step may have discarded the refresh
        // token). This never touches auth_generation.
        boolean expired = net == Net.MINT || net == Net.REFRESH_REJECTED;
        prefs.edit()
                .putString(SnapMessagingService.KEY_ID_TOKEN, VALID_ID_TOKEN)
                .putLong(SnapMessagingService.KEY_ID_TOKEN_EXPIRES_AT, expired
                        ? System.currentTimeMillis() - 3_600_000L : Long.MAX_VALUE)
                .putString(SnapMessagingService.KEY_REFRESH_TOKEN, REFRESH_TOKEN)
                .commit();
        Tokens tokensBefore = Tokens.of(prefs);

        byte[] bytes = ("real:" + snapId + ":" + step).getBytes(StandardCharsets.UTF_8);
        String docSender = "Doc Sender";
        String docCaption = "doc caption";
        String doc = "{\"fields\":{"
                + "\"thumbData\":{\"stringValue\":\"data:image/jpeg;base64,"
                + Base64.getEncoder().encodeToString(bytes) + "\"},"
                + "\"senderName\":{\"stringValue\":\"" + docSender + "\"},"
                + "\"caption\":{\"stringValue\":\"" + docCaption + "\"}}}";
        String minted = "id-minted-" + step;
        String rotated = "refresh-rotated-" + step;

        List<String> requests = new ArrayList<>();
        List<String> bearers = new ArrayList<>();
        int[] notifierAtFirstRequest = {-1};
        SnapMessagingService.FirestoreThumbFetcher.ConnectionOpener opener = url -> {
            if (notifierAtFirstRequest[0] < 0) {
                notifierAtFirstRequest[0] = SnapNotifier.callCount();
            }
            String host = url.getHost();
            requests.add(host);
            if (host.startsWith("securetoken")) {
                return net == Net.MINT
                        ? new StubConnection(url, 200, "{\"id_token\":\"" + minted
                                + "\",\"expires_in\":\"3600\",\"refresh_token\":\"" + rotated
                                + "\"}", null)
                        : new StubConnection(url, 400,
                                "{\"error\":{\"message\":\"TOKEN_EXPIRED\"}}", null);
            }
            int status = net == Net.REJECT_401 ? 401 : net == Net.REJECT_403 ? 403 : 200;
            return new StubConnection(url, status, doc, bearers);
        };
        SnapMessagingService.FirestoreThumbFetcher fetcher =
                new SnapMessagingService.FirestoreThumbFetcher(context, opener);

        trace.add("step " + step + " REAL_FETCH net=" + net + " data=" + data
                + " before=" + before.describe());
        long startedMs = System.currentTimeMillis();
        boolean result = SnapMessagingService.handleSnapPayload(context, data, fetcher);

        boolean expectSuccess = net == Net.VALID_TOKEN_OK || net == Net.MINT;
        List<String> expectedRequests;
        switch (net) {
            case MINT:
                expectedRequests = Arrays.asList("securetoken.googleapis.com",
                        "firestore.googleapis.com");
                break;
            case REFRESH_REJECTED:
                expectedRequests = Arrays.asList("securetoken.googleapis.com");
                break;
            default:
                // One GET only: 401/403 are not retried.
                expectedRequests = Arrays.asList("firestore.googleapis.com");
                break;
        }
        check(result == expectSuccess, trace,
                "handleSnapPayload returned " + result + ", expected " + expectSuccess);
        check(requests.equals(expectedRequests), trace,
                "requests " + requests + ", expected " + expectedRequests);
        checkNotifiedOnceBeforeFetch(notifierAtFirstRequest[0], trace);

        Tokens tokensAfter = Tokens.of(prefs);
        switch (net) {
            case MINT:
                check(bearers.equals(Arrays.asList("Bearer " + minted)), trace,
                        "Firestore GET authorized with " + bearers);
                check(minted.equals(tokensAfter.idToken) && rotated.equals(tokensAfter.refreshToken),
                        trace, "minted tokens not persisted: " + tokensAfter);
                check(tokensAfter.expiresAt >= startedMs + 3_600_000L
                                && tokensAfter.expiresAt <= System.currentTimeMillis() + 3_600_000L,
                        trace, "minted expiry " + tokensAfter.expiresAt + " is not now + 3600 s");
                coverage.mints++;
                break;
            case REFRESH_REJECTED:
                check(tokensAfter.refreshToken == null, trace,
                        "rejected refresh token kept: " + tokensAfter);
                check(VALID_ID_TOKEN.equals(tokensAfter.idToken)
                                && tokensAfter.expiresAt == tokensBefore.expiresAt, trace,
                        "ID token changed on a rejected refresh: " + tokensAfter);
                coverage.refreshRejected++;
                break;
            default:
                check(bearers.equals(Arrays.asList("Bearer " + VALID_ID_TOKEN)), trace,
                        "Firestore GET authorized with " + bearers);
                check(tokensAfter.equals(tokensBefore), trace, "stored tokens changed: "
                        + tokensBefore + " -> " + tokensAfter);
                if (net != Net.VALID_TOKEN_OK) {
                    coverage.rejected401or403++;
                }
                break;
        }

        Snapshot after = Snapshot.of(context);
        if (expectSuccess) {
            Snapshot expected = new Snapshot(snapId, firstNonEmpty(pushSender, docSender),
                    firstNonEmpty(pushCaption, docCaption), imagePath(context), createdAt, "",
                    bytes);
            check(after.sameAs(expected), trace, "committed state differs\n  actual:   "
                    + after.describe() + "\n  expected: " + expected.describe());
            coverage.realCommits++;
        } else {
            check(after.sameAs(before), trace, "state changed on an abandoned push\n  before: "
                    + before.describe() + "\n  after:  " + after.describe());
        }
    }

    // --- shared checks ---

    /** The new-snap notification is posted once, and before the first fetch attempt. */
    private static void checkNotifiedOnceBeforeFetch(int notifierCountAtFirstFetch,
            List<String> trace) {
        check(SnapNotifier.callCount() == 1, trace,
                "notifier called " + SnapNotifier.callCount() + " times, expected 1");
        check(notifierCountAtFirstFetch == 1, trace,
                "notifier count at the first fetch was " + notifierCountAtFirstFetch
                        + "; the notification must be posted before the fetch");
    }

    private static void checkNoDebris(FakeContext context, FakeSharedPreferences prefs,
            List<String> trace) {
        File dir = context.getFilesDir();
        check(!new File(dir, SnapWidgetProvider.IMAGE_FILE_NAME + ".tmp").exists(), trace,
                "a temp image file survived the step");
        check(!new File(dir, SnapWidgetProvider.IMAGE_FILE_NAME + ".bak").exists(), trace,
                "a backup image file survived the step");
        check(prefs.getString(SnapWidgetProvider.KEY_IMAGE_PATH, "").isEmpty()
                        || new File(dir, SnapWidgetProvider.IMAGE_FILE_NAME).exists(), trace,
                "prefs point at an image path that does not exist");
    }

    private static void assertCoverage(Coverage c) {
        List<String> gaps = new ArrayList<>();
        if (c.commits == 0) gaps.add("commits");
        if (c.retriedCommits == 0) gaps.add("retriedCommits");
        if (c.redeliveries == 0) gaps.add("redeliveries");
        if (c.reactionUpdates == 0) gaps.add("reactionUpdates");
        if (c.reactionNoOps == 0) gaps.add("reactionNoOps");
        if (c.rollbacks == 0) gaps.add("rollbacks");
        if (c.discardedFetchFailures == 0) gaps.add("discardedFetchFailures");
        if (c.nonRetryable == 0) gaps.add("nonRetryable");
        if (c.realCommits == 0) gaps.add("realCommits");
        if (c.rejected401or403 == 0) gaps.add("rejected401or403");
        if (c.mints == 0) gaps.add("mints");
        if (c.refreshRejected == 0) gaps.add("refreshRejected");
        if (!gaps.isEmpty()) {
            throw new AssertionError("the run passed vacuously; never exercised: " + gaps);
        }
    }

    // --- generators and helpers ---

    private static Mode pickMode(Random random, Budgets budgets) {
        int roll = random.nextInt(100);
        Mode mode;
        if (roll < 40) {
            mode = Mode.FETCH_OK;
        } else if (roll < 52) {
            mode = Mode.PREFS_COMMIT_FAILS;
        } else if (roll < 64) {
            mode = Mode.IMAGE_WRITE_FAILS;
        } else if (roll < 74) {
            mode = Mode.NON_RETRYABLE;
        } else if (roll < 86) {
            mode = Mode.FETCH_FAIL_ONCE;
        } else if (roll < 94) {
            mode = Mode.FETCH_ALWAYS_FAILS;
        } else {
            mode = Mode.FETCH_EMPTY;
        }
        if (mode == Mode.FETCH_FAIL_ONCE) {
            return budgets.failOnce-- > 0 ? mode : Mode.FETCH_OK;
        }
        if (mode == Mode.FETCH_ALWAYS_FAILS) {
            return budgets.alwaysFails-- > 0 ? mode : Mode.FETCH_OK;
        }
        if (mode == Mode.FETCH_EMPTY) {
            return budgets.empty-- > 0 ? mode : Mode.FETCH_OK;
        }
        return mode;
    }

    private static Map<String, String> payload(String snapId, String sender, String caption,
            String createdRaw) {
        Map<String, String> data = new LinkedHashMap<>();
        data.put(SnapMessagingService.DATA_SNAP_ID, snapId);
        if (sender != null) {
            data.put(SnapMessagingService.DATA_SENDER_NAME, sender);
        }
        if (caption != null) {
            data.put(SnapMessagingService.DATA_CAPTION, caption);
        }
        if (createdRaw != null) {
            data.put(SnapMessagingService.DATA_CREATED_AT, createdRaw);
        }
        return data;
    }

    private static void seedCredential(FakeSharedPreferences prefs) {
        prefs.edit()
                .putString(SnapMessagingService.KEY_ID_TOKEN, VALID_ID_TOKEN)
                .putLong(SnapMessagingService.KEY_ID_TOKEN_EXPIRES_AT, Long.MAX_VALUE)
                .putString(SnapMessagingService.KEY_REFRESH_TOKEN, REFRESH_TOKEN)
                .commit();
    }

    private static String imagePath(FakeContext context) {
        return new File(context.getFilesDir(), SnapWidgetProvider.IMAGE_FILE_NAME)
                .getAbsolutePath();
    }

    /** One of the options, or {@code null} meaning "key absent". */
    private static String maybe(Random random, String... options) {
        int roll = random.nextInt(options.length + 1);
        return roll == options.length ? null : options[roll];
    }

    @SafeVarargs
    private static <T> T pickOne(Random random, T... options) {
        return options[random.nextInt(options.length)];
    }

    private static long parseMillis(String value) {
        if (value == null || value.trim().isEmpty()) {
            return 0L;
        }
        try {
            return Long.parseLong(value.trim());
        } catch (NumberFormatException e) {
            return 0L;
        }
    }

    private static String firstNonEmpty(String preferred, String fallback) {
        String value = preferred == null ? "" : preferred.trim();
        return value.isEmpty() ? (fallback == null ? "" : fallback.trim()) : value;
    }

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

    /** The persisted snap: six prefs keys plus the cached image bytes. */
    private static final class Snapshot {
        final String snapId;
        final String senderName;
        final String caption;
        final String imagePath;
        final long createdAtMs;
        final String reactions;
        final byte[] image;

        Snapshot(String snapId, String senderName, String caption, String imagePath,
                long createdAtMs, String reactions, byte[] image) {
            this.snapId = snapId;
            this.senderName = senderName;
            this.caption = caption;
            this.imagePath = imagePath;
            this.createdAtMs = createdAtMs;
            this.reactions = reactions;
            this.image = image;
        }

        static Snapshot of(FakeContext context) {
            FakeSharedPreferences prefs = context.prefs(SnapWidgetProvider.PREFS_NAME);
            File image = new File(context.getFilesDir(), SnapWidgetProvider.IMAGE_FILE_NAME);
            byte[] bytes = null;
            if (image.isFile()) {
                try {
                    bytes = Files.readAllBytes(image.toPath());
                } catch (IOException e) {
                    throw new AssertionError("could not read the cached image: " + e);
                }
            }
            return new Snapshot(
                    prefs.getString(SnapWidgetProvider.KEY_LAST_SNAP_ID, ""),
                    prefs.getString(SnapWidgetProvider.KEY_SENDER_NAME, ""),
                    prefs.getString(SnapWidgetProvider.KEY_CAPTION, ""),
                    prefs.getString(SnapWidgetProvider.KEY_IMAGE_PATH, ""),
                    prefs.getLong(SnapWidgetProvider.KEY_CREATED_AT_MS, 0L),
                    prefs.getString(SnapWidgetProvider.KEY_REACTIONS, ""),
                    bytes);
        }

        Snapshot withReactions(String newReactions) {
            return new Snapshot(snapId, senderName, caption, imagePath, createdAtMs, newReactions,
                    image);
        }

        boolean sameAs(Snapshot o) {
            return snapId.equals(o.snapId) && senderName.equals(o.senderName)
                    && caption.equals(o.caption) && imagePath.equals(o.imagePath)
                    && createdAtMs == o.createdAtMs && reactions.equals(o.reactions)
                    && Arrays.equals(image, o.image);
        }

        String describe() {
            return "{snapId='" + snapId + "', sender='" + senderName + "', caption='" + caption
                    + "', createdAtMs=" + createdAtMs + ", reactions='" + reactions + "'"
                    + ", image=" + (image == null ? "absent"
                            : "'" + new String(image, StandardCharsets.UTF_8) + "'") + "}";
        }
    }

    /** The three stored credential keys. */
    private static final class Tokens {
        final String idToken;
        final long expiresAt;
        final String refreshToken;

        Tokens(String idToken, long expiresAt, String refreshToken) {
            this.idToken = idToken;
            this.expiresAt = expiresAt;
            this.refreshToken = refreshToken;
        }

        static Tokens of(FakeSharedPreferences prefs) {
            return new Tokens(prefs.getString(SnapMessagingService.KEY_ID_TOKEN, null),
                    prefs.getLong(SnapMessagingService.KEY_ID_TOKEN_EXPIRES_AT, 0L),
                    prefs.getString(SnapMessagingService.KEY_REFRESH_TOKEN, null));
        }

        @Override
        public boolean equals(Object other) {
            if (!(other instanceof Tokens)) {
                return false;
            }
            Tokens o = (Tokens) other;
            return java.util.Objects.equals(idToken, o.idToken) && expiresAt == o.expiresAt
                    && java.util.Objects.equals(refreshToken, o.refreshToken);
        }

        @Override
        public int hashCode() {
            return java.util.Objects.hash(idToken, expiresAt, refreshToken);
        }

        @Override
        public String toString() {
            return "{idToken=" + idToken + ", expiresAt=" + expiresAt + ", refreshToken="
                    + refreshToken + "}";
        }
    }

    /** Scripted fetch outcomes; records the notifier count at the first attempt. */
    private static final class ScriptedFetcher implements SnapMessagingService.ThumbFetcher {
        private final Mode mode;
        private final SnapMessagingService.SnapThumb thumb;
        volatile int attempts;
        volatile int notifierCountAtFirstFetch = -1;

        ScriptedFetcher(Mode mode, SnapMessagingService.SnapThumb thumb) {
            this.mode = mode;
            this.thumb = thumb;
        }

        @Override
        public SnapMessagingService.SnapThumb fetch(String snapId) throws Exception {
            if (attempts == 0) {
                notifierCountAtFirstFetch = SnapNotifier.callCount();
            }
            attempts++;
            switch (mode) {
                case FETCH_ALWAYS_FAILS:
                    throw new IOException("simulated permanent fetch failure");
                case FETCH_FAIL_ONCE:
                    if (attempts == 1) {
                        throw new IOException("simulated transient fetch failure");
                    }
                    return thumb;
                case FETCH_EMPTY:
                    return new SnapMessagingService.SnapThumb(new byte[0], "", "", 0L);
                case NON_RETRYABLE:
                    throw new SnapMessagingService.NonRetryableFetchException(
                            "simulated rejected credential");
                default:
                    return thumb;
            }
        }
    }

    /** Canned connection; optionally records the Authorization header it was sent. */
    private static final class StubConnection extends HttpURLConnection {
        private final int status;
        private final String body;
        private final List<String> bearers;

        StubConnection(URL url, int status, String body, List<String> bearers) {
            super(url);
            this.status = status;
            this.body = body;
            this.bearers = bearers;
        }

        @Override
        public int getResponseCode() {
            if (bearers != null) {
                bearers.add(getRequestProperty("Authorization"));
            }
            return status;
        }

        @Override
        public InputStream getInputStream() {
            return new ByteArrayInputStream(body.getBytes(StandardCharsets.UTF_8));
        }

        @Override
        public OutputStream getOutputStream() {
            return new ByteArrayOutputStream();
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
