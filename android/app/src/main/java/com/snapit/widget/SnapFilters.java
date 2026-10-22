package com.snapit.widget;

import java.util.ArrayList;
import java.util.Collections;
import java.util.HashMap;
import java.util.List;
import java.util.Map;

/**
 * Native twin of the photo filter CSS in {@code src/index.css} ({@code .filter-warm},
 * {@code .filter-vintage}, {@code .filter-mono}).
 *
 * <p>A snap's filter is not baked into its image. It travels as {@code filterStyle}
 * metadata and the app applies it with a CSS {@code filter} chain, so the widget has
 * to apply the same chain to the bitmap it draws. {@link #TABLE} holds that chain per
 * style and MUST match the CSS rules function for function; change both together.
 *
 * <p>Each CSS filter function becomes the 4x5 matrix that Android's
 * {@code ColorMatrix} uses (row-major; RGB in 0-255, offsets in column 5), following
 * the Filter Effects Module Level 1 definitions, applied in CSS order with the first
 * function applying first.
 *
 * <p>A browser clamps every channel to 0-255 after each function, and sepia, saturate
 * and contrast all push some pixels out of range, so one composed matrix (which clamps
 * only at the end) would visibly change the highlights. {@link #passes} therefore
 * returns one matrix per draw pass, and the renderer clamps between passes by drawing
 * each one into an 8-bit bitmap. Consecutive functions share a pass only when the
 * earlier ones cannot leave the 0-255 range, which makes skipping that clamp exact.
 *
 * <p>Pure Java with no Android dependency, so the math is testable on a plain JVM.
 */
final class SnapFilters {

    // --- Filter styles (must match VALID_FILTER_STYLES in src/utils/snapModel.js) ---
    static final String NORMAL = "normal";
    static final String WARM = "warm";
    static final String VINTAGE = "vintage";
    static final String MONO = "mono";

    /** A CSS filter function. */
    enum Function {
        SEPIA,
        SATURATE,
        /** Amount in degrees. */
        HUE_ROTATE,
        GRAYSCALE,
        CONTRAST,
        BRIGHTNESS
    }

    /** One CSS filter function and its argument. */
    static final class Step {
        final Function function;
        final float amount;

        Step(Function function, float amount) {
            this.function = function;
            this.amount = amount;
        }
    }

    /**
     * The CSS filter chain per style, in CSS order. {@link #NORMAL} and unknown styles
     * have no entry and mean "no filter".
     */
    static final Map<String, Step[]> TABLE;

    /** The draw passes per style in {@link #TABLE}. */
    private static final Map<String, float[][]> PASSES;

    /** Slack for float rounding when deciding whether a matrix stays in 0-255. */
    private static final float RANGE_EPSILON = 0.01f;

    static {
        Map<String, Step[]> table = new HashMap<>();
        table.put(WARM, new Step[] {
            new Step(Function.SEPIA, 0.3f),
            new Step(Function.SATURATE, 1.4f),
            new Step(Function.HUE_ROTATE, -10f),
        });
        table.put(VINTAGE, new Step[] {
            new Step(Function.SEPIA, 0.5f),
            new Step(Function.CONTRAST, 1.2f),
            new Step(Function.BRIGHTNESS, 0.9f),
        });
        table.put(MONO, new Step[] {
            new Step(Function.GRAYSCALE, 1f),
            new Step(Function.CONTRAST, 1.2f),
        });
        TABLE = Collections.unmodifiableMap(table);

        Map<String, float[][]> passes = new HashMap<>();
        for (Map.Entry<String, Step[]> entry : table.entrySet()) {
            passes.put(entry.getKey(), toPasses(entry.getValue()));
        }
        PASSES = passes;
    }

    private SnapFilters() {
    }

    /** {@code style} when it is a known filter, otherwise {@link #NORMAL}. */
    static String normalize(String style) {
        return style != null && TABLE.containsKey(style) ? style : NORMAL;
    }

    /**
     * A copy of the 4x5 color matrices for {@code style}, one per draw pass in order,
     * with a clamp to 0-255 after each; {@code null} for {@link #NORMAL} and unknown
     * styles, which draw the image unchanged.
     */
    static float[][] passes(String style) {
        float[][] passes = style == null ? null : PASSES.get(style);
        if (passes == null) {
            return null;
        }
        float[][] copy = new float[passes.length][];
        for (int i = 0; i < passes.length; i++) {
            copy[i] = passes[i].clone();
        }
        return copy;
    }

    /**
     * Groups {@code steps} into draw passes. A pass ends after any function whose
     * output can leave 0-255, because the browser clamps there; functions that keep
     * every pixel in range are folded into the next one.
     */
    static float[][] toPasses(Step[] steps) {
        List<float[]> passes = new ArrayList<>();
        float[] pending = null;
        for (Step step : steps) {
            float[] matrix = matrixFor(step);
            pending = pending == null ? matrix : concat(matrix, pending);
            if (!staysInRange(pending)) {
                passes.add(pending);
                pending = null;
            }
        }
        if (pending != null) {
            passes.add(pending);
        }
        return passes.toArray(new float[0][]);
    }

    /** Composes {@code steps} into one matrix so the first one applies first. */
    static float[] compose(Step[] steps) {
        float[] result = identity();
        for (Step step : steps) {
            result = concat(matrixFor(step), result);
        }
        return result;
    }

    /**
     * True when the RGB rows of {@code matrix} map every 0-255 input to 0-255, so no
     * clamp is needed after it. An affine map reaches its extremes at the corners of
     * the input cube: the offset plus the positive (or negative) coefficients x 255.
     */
    static boolean staysInRange(float[] matrix) {
        for (int row = 0; row < 3; row++) {
            float max = matrix[row * 5 + 4];
            float min = max;
            for (int col = 0; col < 4; col++) {
                float weight = matrix[row * 5 + col] * 255f;
                if (weight > 0f) {
                    max += weight;
                } else {
                    min += weight;
                }
            }
            if (min < -RANGE_EPSILON || max > 255f + RANGE_EPSILON) {
                return false;
            }
        }
        return true;
    }

    /** The 4x5 matrix for one filter function. */
    static float[] matrixFor(Step step) {
        switch (step.function) {
            case SEPIA:
                return sepia(step.amount);
            case SATURATE:
                return saturate(step.amount);
            case HUE_ROTATE:
                return hueRotate(step.amount);
            case GRAYSCALE:
                return grayscale(step.amount);
            case CONTRAST:
                return contrast(step.amount);
            case BRIGHTNESS:
                return brightness(step.amount);
            default:
                throw new IllegalArgumentException("Unknown filter function " + step.function);
        }
    }

    /** {@code sepia(amount)}; the amount is clamped to 0-1 as the spec requires. */
    static float[] sepia(float amount) {
        double a = 1d - clamp01(amount);
        return rgb(
                0.393 + 0.607 * a, 0.769 - 0.769 * a, 0.189 - 0.189 * a,
                0.349 - 0.349 * a, 0.686 + 0.314 * a, 0.168 - 0.168 * a,
                0.272 - 0.272 * a, 0.534 - 0.534 * a, 0.131 + 0.869 * a);
    }

    /** {@code saturate(amount)}. */
    static float[] saturate(float amount) {
        double s = Math.max(0f, amount);
        return rgb(
                0.213 + 0.787 * s, 0.715 - 0.715 * s, 0.072 - 0.072 * s,
                0.213 - 0.213 * s, 0.715 + 0.285 * s, 0.072 - 0.072 * s,
                0.213 - 0.213 * s, 0.715 - 0.715 * s, 0.072 + 0.928 * s);
    }

    /** {@code hue-rotate(degrees)}. */
    static float[] hueRotate(float degrees) {
        double radians = Math.toRadians(degrees);
        double c = Math.cos(radians);
        double s = Math.sin(radians);
        return rgb(
                0.213 + c * 0.787 - s * 0.213,
                0.715 - c * 0.715 - s * 0.715,
                0.072 - c * 0.072 + s * 0.928,
                0.213 - c * 0.213 + s * 0.143,
                0.715 + c * 0.285 + s * 0.140,
                0.072 - c * 0.072 - s * 0.283,
                0.213 - c * 0.213 - s * 0.787,
                0.715 - c * 0.715 + s * 0.715,
                0.072 + c * 0.928 + s * 0.072);
    }

    /** {@code grayscale(amount)}; the amount is clamped to 0-1 as the spec requires. */
    static float[] grayscale(float amount) {
        double a = 1d - clamp01(amount);
        return rgb(
                0.2126 + 0.7874 * a, 0.7152 - 0.7152 * a, 0.0722 - 0.0722 * a,
                0.2126 - 0.2126 * a, 0.7152 + 0.2848 * a, 0.0722 - 0.0722 * a,
                0.2126 - 0.2126 * a, 0.7152 - 0.7152 * a, 0.0722 + 0.9278 * a);
    }

    /** {@code contrast(c)}: {@code c*x + (0.5 - 0.5c)*255} per channel. */
    static float[] contrast(float amount) {
        float c = Math.max(0f, amount);
        float offset = (0.5f - 0.5f * c) * 255f;
        return new float[] {
            c, 0, 0, 0, offset,
            0, c, 0, 0, offset,
            0, 0, c, 0, offset,
            0, 0, 0, 1, 0,
        };
    }

    /** {@code brightness(b)}: {@code b*x} per channel. */
    static float[] brightness(float amount) {
        float b = Math.max(0f, amount);
        return new float[] {
            b, 0, 0, 0, 0,
            0, b, 0, 0, 0,
            0, 0, b, 0, 0,
            0, 0, 0, 1, 0,
        };
    }

    /** {@code after x before}: the result applies {@code before} first. */
    static float[] concat(float[] after, float[] before) {
        float[] out = new float[20];
        for (int row = 0; row < 4; row++) {
            for (int col = 0; col < 5; col++) {
                float sum = 0f;
                for (int k = 0; k < 4; k++) {
                    sum += after[row * 5 + k] * before[k * 5 + col];
                }
                if (col == 4) {
                    sum += after[row * 5 + 4];
                }
                out[row * 5 + col] = sum;
            }
        }
        return out;
    }

    static float[] identity() {
        return new float[] {
            1, 0, 0, 0, 0,
            0, 1, 0, 0, 0,
            0, 0, 1, 0, 0,
            0, 0, 0, 1, 0,
        };
    }

    /** A 4x5 matrix with the given 3x3 RGB block, alpha passed through, no offsets. */
    private static float[] rgb(double rr, double rg, double rb,
            double gr, double gg, double gb,
            double br, double bg, double bb) {
        return new float[] {
            (float) rr, (float) rg, (float) rb, 0, 0,
            (float) gr, (float) gg, (float) gb, 0, 0,
            (float) br, (float) bg, (float) bb, 0, 0,
            0, 0, 0, 1, 0,
        };
    }

    private static double clamp01(float value) {
        return Math.max(0d, Math.min(1d, value));
    }
}
