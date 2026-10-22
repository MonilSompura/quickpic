package com.snapit.widget;

import java.io.File;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.util.LinkedHashMap;
import java.util.Map;
import java.util.TreeMap;

/**
 * Push routing on the {@code type} key in {@link SnapMessagingService#handlePayload}.
 *
 * <ul>
 *   <li>No type, or {@code type=snap}: the snap path, unchanged (notification, fetch,
 *       commit).</li>
 *   <li>{@code reaction}, {@code note}, {@code memory}, {@code unlock}: one
 *       notification with the relay's title and body; no fetch, no cache write.</li>
 *   <li>An unknown type, a signed-out device, or a missing title: nothing.</li>
 * </ul>
 *
 * <p>Run with {@code WIDGETCACHE_SUITE=WidgetCacheEventRoutingTest npm run test:widget-cache}.
 */
public final class WidgetCacheEventRoutingTest {

    private WidgetCacheEventRoutingTest() {
    }

    private interface Case {
        void run(FakeContext context) throws Exception;
    }

    public static void main(String[] args) {
        System.out.println("Push routing on type (native)");
        Map<String, Case> cases = new LinkedHashMap<>();
        cases.put("a push with no type is a snap", c -> snapRouted(c, null));
        cases.put("type=snap is a snap", c -> snapRouted(c, SnapMessagingService.TYPE_SNAP));
        for (String type : new String[] {
                SnapMessagingService.TYPE_REACTION,
                SnapMessagingService.TYPE_NOTE,
                SnapMessagingService.TYPE_MEMORY,
                SnapMessagingService.TYPE_UNLOCK}) {
            cases.put("type=" + type + " posts the relay text and touches nothing else",
                    c -> eventRouted(c, type));
        }
        cases.put("an unknown type does nothing", WidgetCacheEventRoutingTest::unknownType);
        cases.put("a signed-out device posts no event", WidgetCacheEventRoutingTest::signedOut);
        cases.put("an event with no title posts nothing", WidgetCacheEventRoutingTest::noTitle);
        cases.put("an event title is made single-line and capped",
                WidgetCacheEventRoutingTest::titleSanitized);

        int failures = 0;
        for (Map.Entry<String, Case> entry : cases.entrySet()) {
            File filesDir = null;
            try {
                filesDir = Files.createTempDirectory("snapit-event-routing").toFile();
                SnapNotifier.reset();
                entry.getValue().run(new FakeContext(filesDir));
                System.out.println("PASS  " + entry.getKey());
            } catch (AssertionError | Exception failure) {
                failures++;
                System.out.println("FAIL  " + entry.getKey());
                System.out.println("      " + failure.getMessage());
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

    private static void snapRouted(FakeContext context, String type) throws Exception {
        seedCredential(context);
        Map<String, String> data = new LinkedHashMap<>();
        if (type != null) {
            data.put(SnapMessagingService.DATA_TYPE, type);
        }
        data.put(SnapMessagingService.DATA_SNAP_ID, "snap-1");
        data.put(SnapMessagingService.DATA_SENDER_NAME, "Monil");
        data.put(SnapMessagingService.DATA_CAPTION, "hi");
        data.put(SnapMessagingService.DATA_CREATED_AT, "1700000000000");
        CountingFetcher fetcher = new CountingFetcher();

        boolean result = SnapMessagingService.handlePayload(context, data, fetcher);

        check(result, "snap push was not committed");
        check(fetcher.calls == 1, "fetcher called " + fetcher.calls + " time(s)");
        check(SnapNotifier.callCount() == 1, "snap notifier called " + SnapNotifier.callCount());
        check("snap-1".equals(SnapNotifier.lastSnapId()), SnapNotifier.describeLastCall());
        check(SnapNotifier.eventCallCount() == 0, "event notifier called for a snap");
        check("snap-1".equals(WidgetCacheStore.persistedSnapId(WidgetCacheStore.prefs(context))),
                "snap not persisted");
    }

    private static void eventRouted(FakeContext context, String type) throws Exception {
        seedCredential(context);
        FakeSharedPreferences prefs = context.prefs(SnapWidgetProvider.PREFS_NAME);
        Map<String, Object> prefsBefore = prefs.contents();
        Map<String, String> filesBefore = files(context.getFilesDir());
        CountingFetcher fetcher = new CountingFetcher();

        boolean result = SnapMessagingService.handlePayload(context,
                event(type, "Monil reacted ❤️ to your photo", "b"), fetcher);

        check(result, "event push returned false");
        check(SnapNotifier.eventCallCount() == 1, "event notifier called "
                + SnapNotifier.eventCallCount() + " time(s)");
        check(type.equals(SnapNotifier.lastEventType()), "type " + SnapNotifier.lastEventType());
        check("Monil reacted ❤️ to your photo".equals(SnapNotifier.lastEventTitle()),
                "title " + SnapNotifier.lastEventTitle());
        check("b".equals(SnapNotifier.lastEventBody()), "body " + SnapNotifier.lastEventBody());
        check("e1".equals(SnapNotifier.lastEventId()), "eventId " + SnapNotifier.lastEventId());
        check(SnapNotifier.callCount() == 0, "snap notifier called for an event");
        check(fetcher.calls == 0, "fetcher called for an event");
        check(prefs.contents().equals(prefsBefore), "prefs changed");
        check(files(context.getFilesDir()).equals(filesBefore), "files changed");
    }

    private static void unknownType(FakeContext context) throws Exception {
        seedCredential(context);
        CountingFetcher fetcher = new CountingFetcher();
        Map<String, String> data = event("poke", "Hello", "");
        data.put(SnapMessagingService.DATA_SNAP_ID, "snap-1");
        check(!SnapMessagingService.handlePayload(context, data, fetcher), "returned true");
        assertNothingPosted(fetcher);
    }

    private static void signedOut(FakeContext context) throws Exception {
        CountingFetcher fetcher = new CountingFetcher();
        check(!SnapMessagingService.handlePayload(context,
                event(SnapMessagingService.TYPE_NOTE, "💌 Monil left you a note", ""), fetcher),
                "returned true");
        assertNothingPosted(fetcher);
    }

    private static void noTitle(FakeContext context) throws Exception {
        seedCredential(context);
        CountingFetcher fetcher = new CountingFetcher();
        check(!SnapMessagingService.handlePayload(context,
                event(SnapMessagingService.TYPE_MEMORY, "  ", "body"), fetcher), "returned true");
        assertNothingPosted(fetcher);
    }

    private static void titleSanitized(FakeContext context) throws Exception {
        seedCredential(context);
        StringBuilder longTitle = new StringBuilder("a\n\tb ");
        for (int i = 0; i < 200; i++) {
            longTitle.append("😍");
        }
        SnapMessagingService.handlePayload(context,
                event(SnapMessagingService.TYPE_REACTION, longTitle.toString(), ""),
                new CountingFetcher());
        String title = SnapNotifier.lastEventTitle();
        check(title != null && title.startsWith("a b 😍"), "title " + title);
        check(title.codePointCount(0, title.length())
                == SnapMessagingService.MAX_EVENT_TITLE_LENGTH, "not capped: " + title.length());
        check(!Character.isHighSurrogate(title.charAt(title.length() - 1)), "split surrogate");
    }

    private static void assertNothingPosted(CountingFetcher fetcher) {
        check(SnapNotifier.eventCallCount() == 0, "event notifier called");
        check(SnapNotifier.callCount() == 0, "snap notifier called");
        check(fetcher.calls == 0, "fetcher called");
    }

    private static Map<String, String> event(String type, String title, String body) {
        Map<String, String> data = new LinkedHashMap<>();
        data.put(SnapMessagingService.DATA_TYPE, type);
        data.put(SnapMessagingService.DATA_EVENT_ID, "e1");
        data.put(SnapMessagingService.DATA_TITLE, title);
        data.put(SnapMessagingService.DATA_BODY, body);
        return data;
    }

    private static void seedCredential(FakeContext context) {
        context.prefs(SnapWidgetProvider.PREFS_NAME).edit()
                .putString(SnapMessagingService.KEY_ID_TOKEN, "id-token")
                .putLong(SnapMessagingService.KEY_ID_TOKEN_EXPIRES_AT, 0L)
                .commit();
    }

    /** Returns a fixed thumbnail and counts calls. */
    private static final class CountingFetcher implements SnapMessagingService.ThumbFetcher {
        int calls;

        @Override
        public SnapMessagingService.SnapThumb fetch(String snapId) {
            calls++;
            return new SnapMessagingService.SnapThumb(
                    ("img:" + snapId).getBytes(StandardCharsets.UTF_8), "", "", 0L);
        }
    }

    private static Map<String, String> files(File dir) throws IOException {
        Map<String, String> out = new TreeMap<>();
        File[] entries = dir.listFiles();
        if (entries != null) {
            for (File file : entries) {
                out.put(file.getName(),
                        new String(Files.readAllBytes(file.toPath()), StandardCharsets.ISO_8859_1));
            }
        }
        return out;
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

    private static void check(boolean condition, String message) {
        if (!condition) {
            throw new AssertionError(message);
        }
    }
}
