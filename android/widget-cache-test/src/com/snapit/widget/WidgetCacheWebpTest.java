package com.snapit.widget;

import java.io.File;
import java.io.IOException;
import java.nio.file.Files;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Base64;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Random;

/**
 * WebP transport through the widget cache (Requirements 2.9, 2.11).
 *
 * <ol>
 *   <li><em>Verbatim bytes</em> — a Firestore snap document whose {@code thumbData}
 *       is {@code data:image/webp;base64,...} goes through the real
 *       {@link SnapMessagingService#parseSnapDocument} and
 *       {@link SnapMessagingService#handleSnapPayload}, and the cached file equals
 *       the base64-decoded WebP bytes exactly.</li>
 *   <li><em>MIME and extension</em> — {@link WidgetCacheStore#mimeTypeOf} and
 *       {@link WidgetCacheStore#extensionFor} agree with the JS
 *       {@code mimeOfDataUrl} cases in {@code src/utils/downloadImage.test.js}, and
 *       with the JS rule on seeded randomized data URLs.</li>
 * </ol>
 *
 * <p>The harness fakes {@code BitmapFactory}, so this proves byte transport only.
 */
public final class WidgetCacheWebpTest {

    private static final int CASES = 25;
    private static final long DEFAULT_SEED = 20250902L;

    private WidgetCacheWebpTest() {
    }

    public static void main(String[] args) throws Exception {
        long seed = Long.getLong("widgetcache.seed", DEFAULT_SEED);
        List<String> failures = new ArrayList<>();

        checkMimeAndExtension(failures);
        int agreed = checkMimeAgreement(new Random(seed ^ 0x6D696D65L), failures);
        int cached = checkCachedBytesEqualDecodedWebp(new Random(seed), failures);

        if (!failures.isEmpty()) {
            System.out.println("FAILED (seed " + seed + ")");
            for (String f : failures) {
                System.out.println("  " + f);
            }
            System.exit(1);
        }
        System.out.println("PASSED mimeTypeOf/extensionFor cases, " + agreed
                + " randomized JS-rule agreements, and " + cached
                + " WebP cache round-trips (seed " + seed + ")");
    }

    // --- MIME and extension, same inputs as downloadImage.test.js ---

    private static void checkMimeAndExtension(List<String> failures) {
        Object[][] cases = {
            {"data:image/webp;base64,AAAA", "image/webp", "webp"},
            {"data:IMAGE/PNG;base64,AAAA", "image/png", "png"},
            {"data:image/jpeg;base64,AAAA", "image/jpeg", "jpg"},
            {"data:image/gif;base64,AAAA", "image/jpeg", "jpg"},
            {"https://example.com/a.webp", "image/jpeg", "jpg"},
            {"", "image/jpeg", "jpg"},
            {null, "image/jpeg", "jpg"},
        };
        for (Object[] c : cases) {
            String input = (String) c[0];
            String mime = WidgetCacheStore.mimeTypeOf(input);
            String ext = WidgetCacheStore.extensionFor(mime);
            if (!c[1].equals(mime)) {
                failures.add("mimeTypeOf(" + quote(input) + ") = " + mime + ", expected " + c[1]);
            }
            if (!c[2].equals(ext)) {
                failures.add("extensionFor(" + mime + ") = " + ext + ", expected " + c[2]);
            }
        }
        String[][] extCases = {
            {"image/webp", "webp"}, {"IMAGE/WEBP", "webp"}, {"image/png", "png"},
            {"image/jpeg", "jpg"}, {"image/gif", "jpg"}, {"", "jpg"}, {null, "jpg"},
        };
        for (String[] c : extCases) {
            String ext = WidgetCacheStore.extensionFor(c[0]);
            if (!c[1].equals(ext)) {
                failures.add("extensionFor(" + quote(c[0]) + ") = " + ext + ", expected " + c[1]);
            }
        }
        // Generated payloads must classify as their own format.
        Random random = new Random(7L);
        for (ThumbPayloads.Format format : ThumbPayloads.Format.values()) {
            String url = ThumbPayloads.of(format, random, "mime").dataUrl;
            if (!format.mime.equals(WidgetCacheStore.mimeTypeOf(url))) {
                failures.add("generated " + format + " payload classified as "
                        + WidgetCacheStore.mimeTypeOf(url));
            }
        }
    }

    // --- MIME and extension, randomized agreement with the JS rule ---

    private static final int MIME_CASES = 200;
    private static final String[] SUBTYPES = {
        "jpeg", "webp", "png", "gif", "svg+xml", "bmp", "x-icon", "jpg",
    };

    /**
     * Generates data URLs with random letter case, a mix of allowlisted and other
     * subtypes, with and without {@code ;base64,}, and checks the Java pair against
     * the rule {@code mimeOfDataUrl}/{@code snapFileName} implement in JS: a
     * case-insensitive {@code ^data:(image/[a-z]+);base64,} whose lower-cased MIME is
     * jpeg/webp/png keeps it, anything else is {@code image/jpeg} / {@code jpg}.
     */
    private static int checkMimeAgreement(Random random, List<String> failures) {
        int checked = 0;
        for (int i = 0; i < MIME_CASES; i++) {
            String sub = SUBTYPES[random.nextInt(SUBTYPES.length)];
            boolean base64 = random.nextBoolean();
            String url = randomCase(random, "data:image/") + randomCase(random, sub)
                    + (base64 ? randomCase(random, ";base64,") : ",") + "AAAA";
            String expectedMime = "image/jpeg";
            String expectedExt = "jpg";
            if (base64) {
                switch (sub) {
                    case "jpeg":
                        expectedMime = "image/jpeg";
                        expectedExt = "jpg";
                        break;
                    case "webp":
                        expectedMime = "image/webp";
                        expectedExt = "webp";
                        break;
                    case "png":
                        expectedMime = "image/png";
                        expectedExt = "png";
                        break;
                    default:
                        break;
                }
            }
            String mime = WidgetCacheStore.mimeTypeOf(url);
            String ext = WidgetCacheStore.extensionFor(mime);
            if (!expectedMime.equals(mime) || !expectedExt.equals(ext)) {
                failures.add("agreement case " + i + ": " + quote(url) + " -> " + mime + "/" + ext
                        + ", expected " + expectedMime + "/" + expectedExt);
            }
            checked++;
        }
        return checked;
    }

    private static String randomCase(Random random, String s) {
        StringBuilder sb = new StringBuilder(s.length());
        for (char ch : s.toCharArray()) {
            sb.append(random.nextBoolean() ? Character.toUpperCase(ch) : ch);
        }
        return sb.toString();
    }

    // --- cached bytes equal decoded WebP bytes ---

    private static int checkCachedBytesEqualDecodedWebp(Random random, List<String> failures)
            throws IOException {
        int done = 0;
        File filesDir = Files.createTempDirectory("snapit-widget-webp").toFile();
        try {
            FakeContext context = new FakeContext(filesDir);
            FakeSharedPreferences prefs = context.prefs(SnapWidgetProvider.PREFS_NAME);
            prefs.edit()
                    .putString(SnapMessagingService.KEY_ID_TOKEN, "id-token")
                    .putLong(SnapMessagingService.KEY_ID_TOKEN_EXPIRES_AT, Long.MAX_VALUE)
                    .putString(SnapMessagingService.KEY_REFRESH_TOKEN, "refresh-token")
                    .commit();
            File image = new File(filesDir, SnapWidgetProvider.IMAGE_FILE_NAME);

            for (int i = 0; i < CASES; i++) {
                // Alternate formats so each WebP commit may replace a JPEG and vice versa;
                // only the WebP cases are asserted here.
                ThumbPayloads.Format format = i % 2 == 0
                        ? ThumbPayloads.Format.WEBP : ThumbPayloads.Format.JPEG;
                ThumbPayloads.Payload payload = ThumbPayloads.of(format, random, "case-" + i);
                byte[] expected = Base64.getDecoder().decode(
                        payload.dataUrl.substring(payload.dataUrl.indexOf(',') + 1));
                if (!Arrays.equals(expected, payload.bytes)) {
                    failures.add("case " + i + ": generator data URL does not round-trip");
                    continue;
                }
                String doc = "{\"fields\":{"
                        + "\"thumbData\":{\"stringValue\":\"" + payload.dataUrl + "\"},"
                        + "\"senderName\":{\"stringValue\":\"Ada\"},"
                        + "\"caption\":{\"stringValue\":\"hi\"}}}";
                SnapMessagingService.ThumbFetcher fetcher =
                        snapId -> SnapMessagingService.parseSnapDocument(doc);
                Map<String, String> data = new LinkedHashMap<>();
                data.put(SnapMessagingService.DATA_SNAP_ID, "webp-" + i);
                data.put(SnapMessagingService.DATA_CREATED_AT,
                        Long.toString(1_700_000_000_000L + i));

                SnapNotifier.reset();
                boolean committed = SnapMessagingService.handleSnapPayload(context, data, fetcher);
                if (!committed) {
                    failures.add("case " + i + " (" + format + "): payload was not committed");
                    continue;
                }
                byte[] cached = Files.readAllBytes(image.toPath());
                if (!Arrays.equals(cached, expected)) {
                    failures.add("case " + i + " (" + format + "): cached " + cached.length
                            + " bytes differ from the decoded " + expected.length + " bytes");
                    continue;
                }
                if (format == ThumbPayloads.Format.WEBP) {
                    if (!ThumbPayloads.looksLikeWebp(cached)) {
                        failures.add("case " + i + ": cached file lost its RIFF/WEBP header");
                        continue;
                    }
                    done++;
                }
            }
        } finally {
            deleteRecursively(filesDir);
        }
        if (done == 0) {
            failures.add("no WebP payload was cached");
        }
        return done;
    }

    private static String quote(String s) {
        return s == null ? "null" : "'" + s + "'";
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
