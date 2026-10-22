package com.snapit.widget;

import java.io.File;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.HashMap;
import java.util.List;
import java.util.Map;

/**
 * The widget's native photo filters ({@link SnapFilters}) against the CSS Filter
 * Effects math, plus the plumbing that carries {@code filterStyle} into the cache.
 *
 * <p>The expected values come from an independent implementation of the spec
 * formulas below, applied one function at a time in CSS order with the browser's
 * clamp to 0-1 after each function. The native side is simulated as Android runs it:
 * each pass's matrix, then a clamp and a round to 8 bits (the {@code ARGB_8888}
 * bitmap it draws into). The filter parameters are read from
 * {@link SnapFilters#TABLE}, which {@code src/utils/filterParity.test.js} checks
 * against {@code src/index.css}.
 */
public final class SnapFiltersTest {

    /** Pixels checked per filter: mid-grey, pure red and white, as 0-255 RGB. */
    private static final int[][] PIXELS = {
        {128, 128, 128},
        {255, 0, 0},
        {255, 255, 255},
    };

    /** Allowed difference, in 8-bit levels, for the named pixels: rounding only. */
    private static final int PIXEL_TOLERANCE = 1;

    /** Allowed difference over the colour sweep, where per-pass rounding can stack. */
    private static final int SWEEP_TOLERANCE = 2;

    /** Spacing of the colour sweep along each channel. */
    private static final int SWEEP_STEP = 15;

    private SnapFiltersTest() {
    }

    public static void main(String[] args) throws Exception {
        List<String> failures = new ArrayList<>();
        int checked = checkNamedPixels(failures);
        int swept = checkColourSweep(failures);
        checkKnownMonoValues(failures);
        checkPassSplitting(failures);
        checkCompositionOrder(failures);
        checkNormalAndUnknown(failures);
        checkCachePersistsFilterStyle(failures);
        checkPushPathReadsFilterStyle(failures);

        if (!failures.isEmpty()) {
            System.out.println("FAILED");
            for (String f : failures) {
                System.out.println("  " + f);
            }
            System.exit(1);
        }
        System.out.println("PASSED " + checked + " named-pixel and " + swept + " swept-colour "
                + "comparisons with the CSS spec, known mono values, pass splitting, "
                + "composition order, normal/unknown styles, and filterStyle persistence "
                + "through the plugin and push paths");
    }

    // --- Native passes vs CSS spec ---

    private static int checkNamedPixels(List<String> failures) {
        int checked = 0;
        for (Map.Entry<String, SnapFilters.Step[]> entry : SnapFilters.TABLE.entrySet()) {
            float[][] passes = SnapFilters.passes(entry.getKey());
            for (int[] pixel : PIXELS) {
                int[] actual = applyPasses(passes, pixel);
                int[] expected = toBytes(specChain(entry.getValue(), pixel));
                if (maxDifference(actual, expected) > PIXEL_TOLERANCE) {
                    failures.add(entry.getKey() + " " + Arrays.toString(pixel) + ": native "
                            + Arrays.toString(actual) + ", CSS spec " + Arrays.toString(expected));
                }
                checked++;
            }
        }
        return checked;
    }

    private static int checkColourSweep(List<String> failures) {
        int checked = 0;
        for (Map.Entry<String, SnapFilters.Step[]> entry : SnapFilters.TABLE.entrySet()) {
            float[][] passes = SnapFilters.passes(entry.getKey());
            int worst = 0;
            int[] worstAt = null;
            for (int r = 0; r <= 255; r += SWEEP_STEP) {
                for (int g = 0; g <= 255; g += SWEEP_STEP) {
                    for (int b = 0; b <= 255; b += SWEEP_STEP) {
                        int[] pixel = {r, g, b};
                        int diff = maxDifference(applyPasses(passes, pixel),
                                toBytes(specChain(entry.getValue(), pixel)));
                        if (diff > worst) {
                            worst = diff;
                            worstAt = pixel;
                        }
                        checked++;
                    }
                }
            }
            if (worst > SWEEP_TOLERANCE) {
                failures.add(entry.getKey() + " sweep: off by " + worst + " levels at "
                        + Arrays.toString(worstAt));
            }
        }
        return checked;
    }

    /**
     * grayscale(1) contrast(1.2), worked by hand: grey 128 stays 128 (128.1), white
     * clips to 255, and red becomes 0.2126*255 = 54.21 then 1.2*54.21 - 25.5 = 39.56.
     */
    private static void checkKnownMonoValues(List<String> failures) {
        float[][] mono = SnapFilters.passes(SnapFilters.MONO);
        expectPixel(failures, "mono grey", mono, new int[] {128, 128, 128}, new int[] {128, 128, 128});
        expectPixel(failures, "mono white", mono, new int[] {255, 255, 255}, new int[] {255, 255, 255});
        expectPixel(failures, "mono red", mono, new int[] {255, 0, 0}, new int[] {40, 40, 40});
    }

    /**
     * grayscale cannot leave 0-255, so mono folds into one pass; warm and vintage
     * start with sepia, which can, so each function needs its own clamp. Folding must
     * not change the math: the passes multiplied together equal the plain composition.
     */
    private static void checkPassSplitting(List<String> failures) {
        Map<String, Integer> expectedPasses = new HashMap<>();
        expectedPasses.put(SnapFilters.MONO, 1);
        expectedPasses.put(SnapFilters.WARM, 3);
        expectedPasses.put(SnapFilters.VINTAGE, 3);
        for (Map.Entry<String, Integer> entry : expectedPasses.entrySet()) {
            float[][] passes = SnapFilters.passes(entry.getKey());
            if (passes.length != entry.getValue()) {
                failures.add(entry.getKey() + ": " + passes.length + " passes, expected "
                        + entry.getValue());
            }
            float[] product = SnapFilters.identity();
            for (float[] pass : passes) {
                product = SnapFilters.concat(pass, product);
            }
            float[] composed = SnapFilters.compose(SnapFilters.TABLE.get(entry.getKey()));
            for (int i = 0; i < 20; i++) {
                if (Math.abs(product[i] - composed[i]) > 1e-3f) {
                    failures.add(entry.getKey() + ": passes multiply to a different matrix at "
                            + i + " (" + product[i] + " vs " + composed[i] + ")");
                    break;
                }
            }
        }
    }

    /** CSS applies the first function first; brightness-then-contrast differs. */
    private static void checkCompositionOrder(List<String> failures) {
        SnapFilters.Step contrast = new SnapFilters.Step(SnapFilters.Function.CONTRAST, 2f);
        SnapFilters.Step brightness = new SnapFilters.Step(SnapFilters.Function.BRIGHTNESS, 0.5f);
        int[] grey = {128, 128, 128};
        // contrast(2) brightness(0.5): (2*128 - 127.5) * 0.5 = 64.25, or 65 after the
        // 8-bit round between passes (128.5 -> 129).
        int contrastFirst = applyPasses(
                SnapFilters.toPasses(new SnapFilters.Step[] {contrast, brightness}), grey)[0];
        // brightness(0.5) contrast(2): 2*64 - 127.5 = 0.5.
        int brightnessFirst = applyPasses(
                SnapFilters.toPasses(new SnapFilters.Step[] {brightness, contrast}), grey)[0];
        if (contrastFirst < 64 || contrastFirst > 65 || brightnessFirst > 1) {
            failures.add("composition order: contrast-then-brightness " + contrastFirst
                    + " (expected 64-65), brightness-then-contrast " + brightnessFirst
                    + " (expected 0 or 1)");
        }
    }

    private static void checkNormalAndUnknown(List<String> failures) {
        for (String style : new String[] {SnapFilters.NORMAL, "none", "", null}) {
            if (SnapFilters.passes(style) != null) {
                failures.add("passes(" + style + ") should be null (no filter)");
            }
            if (!SnapFilters.NORMAL.equals(SnapFilters.normalize(style))) {
                failures.add("normalize(" + style + ") = " + SnapFilters.normalize(style));
            }
        }
        float[][] copy = SnapFilters.passes(SnapFilters.WARM);
        copy[0][0] = 99f;
        if (SnapFilters.passes(SnapFilters.WARM)[0][0] == 99f) {
            failures.add("passes exposes its shared arrays");
        }
    }

    // --- filterStyle reaching the cache ---

    private static void checkCachePersistsFilterStyle(List<String> failures) throws Exception {
        FakeContext context = new FakeContext(Files.createTempDirectory("snapfilters").toFile());
        FakeSharedPreferences prefs = context.prefs(SnapWidgetProvider.PREFS_NAME);
        byte[] image = "img:a".getBytes(StandardCharsets.UTF_8);
        File imageFile = new File(context.getFilesDir(), SnapWidgetProvider.IMAGE_FILE_NAME);

        check(failures, WidgetCacheStore.commitSnap(context, "snap-a", "P", "", 1L, image, "",
                false, "vintage"), "plugin-style commit with vintage failed");
        expectStyle(failures, prefs, "vintage", "new snap");
        long modified = imageFile.lastModified();

        check(failures, !WidgetCacheStore.commitSnap(context, "snap-a", "P", "", 1L, image, "",
                false, null), "a null style on the persisted snap should be a no-op");
        expectStyle(failures, prefs, "vintage", "null style keeps the persisted one");

        check(failures, WidgetCacheStore.commitSnap(context, "snap-a", "P", "", 1L, image, "",
                false, "mono"), "a style change on the persisted snap was not written");
        expectStyle(failures, prefs, "mono", "style change on the persisted snap");
        check(failures, imageFile.exists() && imageFile.lastModified() == modified,
                "a style-only change rewrote the image");
        check(failures, "mono".equals(WidgetCacheStore.readState(context).filterStyle),
                "readState does not report the style");

        check(failures, WidgetCacheStore.commitSnap(context, "snap-b", "P", "", 2L, image, "",
                false, "sparkly"), "commit with an unknown style failed");
        expectStyle(failures, prefs, "normal", "unknown style");

        check(failures, WidgetCacheStore.commitSnap(context, "snap-c", "P", "", 3L, image),
                "legacy commit overload failed");
        expectStyle(failures, prefs, "normal", "legacy overload");

        WidgetCacheStore.clearSnap(context);
        check(failures, !prefs.contents().containsKey(SnapWidgetProvider.KEY_FILTER_STYLE),
                "clearSnap left " + SnapWidgetProvider.KEY_FILTER_STYLE + " behind");
    }

    private static void checkPushPathReadsFilterStyle(List<String> failures) throws Exception {
        String doc = "{\"fields\":{"
                + "\"thumbData\":{\"stringValue\":\"data:image/jpeg;base64,"
                + java.util.Base64.getEncoder().encodeToString(
                        "img:push".getBytes(StandardCharsets.UTF_8)) + "\"},"
                + "\"senderName\":{\"stringValue\":\"Partner\"},"
                + "\"filterStyle\":{\"stringValue\":\"warm\"}}}";
        SnapMessagingService.SnapThumb thumb = SnapMessagingService.parseSnapDocument(doc);
        check(failures, "warm".equals(thumb.filterStyle),
                "parseSnapDocument filterStyle = " + thumb.filterStyle);

        FakeContext context = new FakeContext(Files.createTempDirectory("snapfilters").toFile());
        FakeSharedPreferences prefs = context.prefs(SnapWidgetProvider.PREFS_NAME);
        prefs.edit()
                .putString(SnapMessagingService.KEY_ID_TOKEN, "id")
                .putLong(SnapMessagingService.KEY_ID_TOKEN_EXPIRES_AT, Long.MAX_VALUE)
                .commit();
        Map<String, String> data = new HashMap<>();
        data.put(SnapMessagingService.DATA_SNAP_ID, "snap-push");
        boolean handled = SnapMessagingService.handleSnapPayload(context, data, snapId -> thumb);
        check(failures, handled, "push payload was not committed");
        expectStyle(failures, prefs, "warm", "push path");
    }

    // --- Independent CSS spec math, RGB in 0-1, clamped after every function ---

    private static double[] specChain(SnapFilters.Step[] steps, int[] pixel) {
        double[] rgb = {pixel[0] / 255d, pixel[1] / 255d, pixel[2] / 255d};
        for (SnapFilters.Step step : steps) {
            rgb = specStep(step, rgb);
            for (int c = 0; c < 3; c++) {
                rgb[c] = Math.max(0d, Math.min(1d, rgb[c]));
            }
        }
        return rgb;
    }

    private static double[] specStep(SnapFilters.Step step, double[] in) {
        double r = in[0];
        double g = in[1];
        double b = in[2];
        double x = step.amount;
        switch (step.function) {
            case SEPIA: {
                double a = 1d - Math.min(1d, x);
                return new double[] {
                    (0.393 + 0.607 * a) * r + (0.769 - 0.769 * a) * g + (0.189 - 0.189 * a) * b,
                    (0.349 - 0.349 * a) * r + (0.686 + 0.314 * a) * g + (0.168 - 0.168 * a) * b,
                    (0.272 - 0.272 * a) * r + (0.534 - 0.534 * a) * g + (0.131 + 0.869 * a) * b,
                };
            }
            case SATURATE:
                return new double[] {
                    (0.213 + 0.787 * x) * r + (0.715 - 0.715 * x) * g + (0.072 - 0.072 * x) * b,
                    (0.213 - 0.213 * x) * r + (0.715 + 0.285 * x) * g + (0.072 - 0.072 * x) * b,
                    (0.213 - 0.213 * x) * r + (0.715 - 0.715 * x) * g + (0.072 + 0.928 * x) * b,
                };
            case HUE_ROTATE: {
                double cos = Math.cos(Math.toRadians(x));
                double sin = Math.sin(Math.toRadians(x));
                return new double[] {
                    (0.213 + cos * 0.787 - sin * 0.213) * r
                            + (0.715 - cos * 0.715 - sin * 0.715) * g
                            + (0.072 - cos * 0.072 + sin * 0.928) * b,
                    (0.213 - cos * 0.213 + sin * 0.143) * r
                            + (0.715 + cos * 0.285 + sin * 0.140) * g
                            + (0.072 - cos * 0.072 - sin * 0.283) * b,
                    (0.213 - cos * 0.213 - sin * 0.787) * r
                            + (0.715 - cos * 0.715 + sin * 0.715) * g
                            + (0.072 + cos * 0.928 + sin * 0.072) * b,
                };
            }
            case GRAYSCALE: {
                double a = 1d - Math.min(1d, x);
                return new double[] {
                    (0.2126 + 0.7874 * a) * r + (0.7152 - 0.7152 * a) * g + (0.0722 - 0.0722 * a) * b,
                    (0.2126 - 0.2126 * a) * r + (0.7152 + 0.2848 * a) * g + (0.0722 - 0.0722 * a) * b,
                    (0.2126 - 0.2126 * a) * r + (0.7152 - 0.7152 * a) * g + (0.0722 + 0.9278 * a) * b,
                };
            }
            case CONTRAST:
                return new double[] {
                    x * r + 0.5 - 0.5 * x, x * g + 0.5 - 0.5 * x, x * b + 0.5 - 0.5 * x,
                };
            case BRIGHTNESS:
                return new double[] {x * r, x * g, x * b};
            default:
                throw new IllegalArgumentException(String.valueOf(step.function));
        }
    }

    // --- Android semantics: each pass's matrix, then clamp and round to 8 bits ---

    private static int[] applyPasses(float[][] passes, int[] pixel) {
        int[] current = pixel.clone();
        for (float[] m : passes) {
            int[] next = new int[3];
            for (int row = 0; row < 3; row++) {
                double value = m[row * 5] * current[0] + m[row * 5 + 1] * current[1]
                        + m[row * 5 + 2] * current[2] + m[row * 5 + 3] * 255 + m[row * 5 + 4];
                next[row] = (int) Math.round(Math.max(0d, Math.min(255d, value)));
            }
            current = next;
        }
        return current;
    }

    private static int[] toBytes(double[] rgb01) {
        int[] out = new int[3];
        for (int c = 0; c < 3; c++) {
            out[c] = (int) Math.round(rgb01[c] * 255d);
        }
        return out;
    }

    private static int maxDifference(int[] a, int[] b) {
        int worst = 0;
        for (int c = 0; c < 3; c++) {
            worst = Math.max(worst, Math.abs(a[c] - b[c]));
        }
        return worst;
    }

    private static void expectPixel(List<String> failures, String label, float[][] passes,
            int[] pixel, int[] expected) {
        int[] actual = applyPasses(passes, pixel);
        if (!Arrays.equals(actual, expected)) {
            failures.add(label + ": " + Arrays.toString(actual) + ", expected "
                    + Arrays.toString(expected));
        }
    }

    private static void expectStyle(List<String> failures, FakeSharedPreferences prefs,
            String expected, String label) {
        String actual = prefs.getString(SnapWidgetProvider.KEY_FILTER_STYLE, "<absent>");
        if (!expected.equals(actual)) {
            failures.add(label + ": " + SnapWidgetProvider.KEY_FILTER_STYLE + " = " + actual
                    + ", expected " + expected);
        }
    }

    private static void check(List<String> failures, boolean condition, String message) {
        if (!condition) {
            failures.add(message);
        }
    }
}
