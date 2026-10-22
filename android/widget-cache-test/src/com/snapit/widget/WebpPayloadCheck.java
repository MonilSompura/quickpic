package com.snapit.widget;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.Paths;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Base64;
import java.util.List;
import java.util.Random;
/**
 * Feature: snapit-perf-ux-polish, WebP payload well-formedness check
 *
 * <p><strong>Validates: Requirements 2.9, 2.14</strong>
 *
 * <p>The JVM cannot run {@code BitmapFactory}, so this proves the thumbnail bytes
 * are a format {@code BitmapFactory} decodes on every supported API level: a still
 * WebP. {@link #check(byte[])} accepts only
 *
 * <ul>
 *   <li>{@code RIFF} magic, little-endian RIFF size equal to file length − 8, and
 *       the {@code WEBP} form type;</li>
 *   <li>a first chunk of {@code VP8 } (lossy), {@code VP8L} (lossless), or
 *       {@code VP8X} with the animation flag clear, whose image data is an
 *       optional {@code ICCP}, then {@code ALPH} + {@code VP8 } or a lone
 *       {@code VP8 } / {@code VP8L};</li>
 *   <li>for {@code VP8 }: a key frame with start code {@code 9d 01 2a}; for
 *       {@code VP8L}: signature {@code 0x2f} and version 0;</li>
 *   <li>non-zero dimensions with the longest edge at most {@link #MAX_EDGE}, and a
 *       {@code VP8X} canvas equal to the bitstream's dimensions;</li>
 *   <li>chunks that tile the file exactly, each padded to an even length.</li>
 * </ul>
 *
 * <p>Run as a suite, it checks the Chromium-captured canvas fixture
 * {@code fixtures/thumb-webp.b64}, every synthetic WebP payload shape from
 * {@link ThumbPayloads}, and rejects a hand-made animated {@code VP8X}, a truncated
 * RIFF, and a few other malformed variants.
 *
 * <p>Options: {@code -Dwidgetcache.fixtures=DIR}, {@code -Dwidgetcache.sequences=N},
 * {@code -Dwidgetcache.seed=N}.
 */
public final class WebpPayloadCheck {
    static final int MAX_EDGE = ThumbPayloads.MAX_EDGE;
    private static final int VP8X_FLAG_ANIMATION = 0x02;
    private static final int VP8X_FLAG_ALPHA = 0x10;
    private static final int DEFAULT_PAYLOADS = 500;
    private static final long DEFAULT_SEED = 20250921L;
    private WebpPayloadCheck() {
    }
    /** Why a payload is not a well-formed still WebP. */
    static final class MalformedWebp extends Exception {
        MalformedWebp(String message) {
            super(message);
        }
    }
    /** What a well-formed payload carries. */
    static final class Info {
        final String bitstream;
        final int width;
        final int height;
        Info(String bitstream, int width, int height) {
            this.bitstream = bitstream;
            this.width = width;
            this.height = height;
        }
        @Override
        public String toString() {
            return bitstream.trim() + " " + width + "x" + height;
        }
    }
    /** Returns the payload's bitstream and dimensions, or throws why it is malformed. */
    static Info check(byte[] b) throws MalformedWebp {
        if (b == null || b.length < 12) {
            throw new MalformedWebp("shorter than the 12-byte RIFF header");
        }
        require(fourcc(b, 0).equals("RIFF"), "missing RIFF magic");
        long riffSize = le32(b, 4);
        require(riffSize == b.length - 8L,
                "RIFF size " + riffSize + " != file length - 8 (" + (b.length - 8) + ")");
        require(fourcc(b, 8).equals("WEBP"), "form type is not WEBP");
        List<int[]> chunks = new ArrayList<>(); // {offset of payload, size}
        List<String> ids = new ArrayList<>();
        int pos = 12;
        while (pos < b.length) {
            require(pos + 8 <= b.length, "truncated chunk header at " + pos);
            String id = fourcc(b, pos);
            long size = le32(b, pos + 4);
            long end = pos + 8L + size + (size & 1);
            require(end <= b.length, "chunk " + id + " overruns the file");
            ids.add(id);
            chunks.add(new int[] {pos + 8, (int) size});
            pos = (int) end;
        }
        require(!chunks.isEmpty(), "no chunks");
        String first = ids.get(0);
        switch (first) {
            case "VP8 ":
            case "VP8L":
                require(chunks.size() == 1, "simple format has chunks after " + first);
                return bitstream(b, first, chunks.get(0));
            case "VP8X":
                return extended(b, ids, chunks);
            default:
                throw new MalformedWebp("first chunk is '" + first + "'");
        }
    }
    private static Info extended(byte[] b, List<String> ids, List<int[]> chunks)
            throws MalformedWebp {
        int[] header = chunks.get(0);
        require(header[1] >= 10, "VP8X chunk shorter than 10 bytes");
        int flags = b[header[0]] & 0xFF;
        require((flags & VP8X_FLAG_ANIMATION) == 0, "VP8X animation flag is set");
        int canvasWidth = 1 + le24(b, header[0] + 4);
        int canvasHeight = 1 + le24(b, header[0] + 7);
        int i = 1;
        if (i < ids.size() && ids.get(i).equals("ICCP")) {
            i++;
        }
        require(i < ids.size(), "VP8X has no image data");
        boolean alph = ids.get(i).equals("ALPH");
        if (alph) {
            require((flags & VP8X_FLAG_ALPHA) != 0, "ALPH chunk without the VP8X alpha flag");
            i++;
            require(i < ids.size() && ids.get(i).equals("VP8 "), "ALPH not followed by VP8 ");
        }
        String id = ids.get(i);
        require(id.equals("VP8 ") || id.equals("VP8L"),
                "VP8X image data is '" + id + "', not a still bitstream");
        Info info = bitstream(b, id, chunks.get(i));
        require(info.width == canvasWidth && info.height == canvasHeight,
                "VP8X canvas " + canvasWidth + "x" + canvasHeight + " != bitstream "
                        + info.width + "x" + info.height);
        for (int j = i + 1; j < ids.size(); j++) {
            require(ids.get(j).equals("EXIF") || ids.get(j).equals("XMP "),
                    "unexpected chunk '" + ids.get(j) + "' after image data");
        }
        return info;
    }
    private static Info bitstream(byte[] b, String id, int[] chunk) throws MalformedWebp {
        int off = chunk[0];
        int size = chunk[1];
        int width;
        int height;
        if (id.equals("VP8 ")) {
            require(size >= 10, "VP8 chunk shorter than its 10-byte frame header");
            require((b[off] & 0x01) == 0, "VP8 frame is not a key frame");
            require((b[off] & 0x0E) >>> 1 <= 3, "VP8 version > 3");
            require((b[off + 3] & 0xFF) == 0x9D && (b[off + 4] & 0xFF) == 0x01
                    && (b[off + 5] & 0xFF) == 0x2A, "VP8 start code is not 9d 01 2a");
            width = le16(b, off + 6) & 0x3FFF;
            height = le16(b, off + 8) & 0x3FFF;
        } else {
            require(size >= 5, "VP8L chunk shorter than its 5-byte header");
            require((b[off] & 0xFF) == 0x2F, "VP8L signature is not 0x2f");
            long bits = le32(b, off + 1);
            width = 1 + (int) (bits & 0x3FFF);
            height = 1 + (int) ((bits >>> 14) & 0x3FFF);
            require(((bits >>> 29) & 0x7) == 0, "VP8L version is not 0");
        }
        require(width > 0 && height > 0, id.trim() + " has a zero dimension");
        require(Math.max(width, height) <= MAX_EDGE,
                id.trim() + " " + width + "x" + height + " exceeds " + MAX_EDGE + " px");
        return new Info(id, width, height);
    }
    // ---- suite ----
    public static void main(String[] args) throws Exception {
        int payloads = Integer.getInteger("widgetcache.sequences", DEFAULT_PAYLOADS);
        long seed = Long.getLong("widgetcache.seed", DEFAULT_SEED);
        Path fixtures = Paths.get(System.getProperty("widgetcache.fixtures", "fixtures"));
        System.out.println("Feature: snapit-perf-ux-polish, WebP payload well-formedness check");
        System.out.println("Validates: Requirements 2.9, 2.14");
        // 1. The Chromium canvas capture.
        byte[] fixture = readFixture(fixtures.resolve("thumb-webp.b64"));
        Info captured = expectValid("fixture thumb-webp.b64", fixture);
        require(Math.max(captured.width, captured.height) == MAX_EDGE,
                "fixture is not a " + MAX_EDGE + " px frame: " + captured);
        // 2. Every synthetic WebP payload shape from the generator.
        Random random = new Random(seed);
        for (int n = 0; n < payloads; n++) {
            ThumbPayloads.Payload p = ThumbPayloads.of(ThumbPayloads.Format.WEBP, random, "snap-" + n);
            expectValid("synthetic #" + n + " (seed " + seed + ")", p.bytes);
            byte[] fromUrl = WidgetCacheStore.decodeDataUrl(p.dataUrl);
            require(Arrays.equals(fromUrl, p.bytes), "synthetic #" + n + " data URL round trip");
        }
        int[][] edges = {{1, 1}, {MAX_EDGE, MAX_EDGE}, {MAX_EDGE, 1}, {1, MAX_EDGE}, {480, 360}, {360, 480}};
        for (int[] e : edges) {
            expectValid("synthetic " + e[0] + "x" + e[1] + " empty body", ThumbPayloads.webpBytes(e[0], e[1], new byte[0]));
            expectValid("synthetic " + e[0] + "x" + e[1] + " odd body", ThumbPayloads.webpBytes(e[0], e[1], new byte[1]));
        }
        // 3. Malformed payloads are rejected.
        expectRejected("animated VP8X", animatedVp8x(), "animation flag");
        expectRejected("truncated RIFF (fixture)", Arrays.copyOf(fixture, fixture.length - 100), "RIFF size");
        expectRejected("truncated RIFF (synthetic)", truncatedButConsistent(ThumbPayloads.webpBytes(480, 360, new byte[40])), "overruns");
        expectRejected("RIFF header only", Arrays.copyOf(fixture, 11), "12-byte");
        expectRejected("edge over 480", ThumbPayloads.webpBytes(MAX_EDGE + 1, 10, new byte[4]), "exceeds");
        byte[] interFrame = ThumbPayloads.webpBytes(100, 100, new byte[4]);
        interFrame[20] |= 0x01;
        expectRejected("VP8 inter frame", interFrame, "key frame");
        byte[] badStart = ThumbPayloads.webpBytes(100, 100, new byte[4]);
        badStart[23] = 0x00;
        expectRejected("VP8 bad start code", badStart, "start code");
        expectRejected("JPEG", ThumbPayloads.jpegBytes(new Random(1), "jpeg"), "RIFF magic");
        expectValid("hand-made still VP8L", vp8l(480, 270));
        byte[] badVp8l = vp8l(10, 10);
        badVp8l[20] = 0x2E;
        expectRejected("VP8L bad signature", badVp8l, "signature");
        System.out.println("fixture: " + captured + " (" + fixture.length + " bytes)");
        System.out.println("synthetic payloads checked: " + (payloads + edges.length * 2));
        System.out.println("PASSED");
    }
    private static Info expectValid(String label, byte[] bytes) {
        try {
            return check(bytes);
        } catch (MalformedWebp e) {
            throw new AssertionError(label + " rejected: " + e.getMessage());
        }
    }
    private static void expectRejected(String label, byte[] bytes, String reason) {
        try {
            Info info = check(bytes);
            throw new AssertionError(label + " accepted as " + info);
        } catch (MalformedWebp e) {
            if (!e.getMessage().contains(reason)) {
                throw new AssertionError(label + " rejected for the wrong reason: " + e.getMessage());
            }
            System.out.println("rejected " + label + ": " + e.getMessage());
        }
    }
    private static byte[] readFixture(Path path) throws IOException, MalformedWebp {
        String body = new String(Files.readAllBytes(path), StandardCharsets.US_ASCII).trim();
        require(!body.startsWith("data:"), "fixture must be the base64 body only");
        return Base64.getDecoder().decode(body);
    }
    /** VP8X with the animation flag, an ANIM chunk and one ANMF frame around a VP8 frame. */
    private static byte[] animatedVp8x() {
        byte[] still = ThumbPayloads.webpBytes(64, 48, new byte[6]);
        byte[] vp8Chunk = Arrays.copyOfRange(still, 12, still.length);
        Riff r = new Riff();
        r.chunk("VP8X", new byte[] {VP8X_FLAG_ANIMATION, 0, 0, 0, 63, 0, 0, 47, 0, 0});
        r.chunk("ANIM", new byte[6]);
        byte[] anmf = new byte[16 + vp8Chunk.length];
        anmf[6] = 63; // frame width - 1
        anmf[9] = 47; // frame height - 1
        System.arraycopy(vp8Chunk, 0, anmf, 16, vp8Chunk.length);
        r.chunk("ANMF", anmf);
        return r.bytes();
    }
    /** Drops the tail of the file but rewrites the RIFF size to match, so only the chunk walk catches it. */
    private static byte[] truncatedButConsistent(byte[] webp) {
        byte[] cut = Arrays.copyOf(webp, webp.length - 10);
        int size = cut.length - 8;
        cut[4] = (byte) size;
        cut[5] = (byte) (size >>> 8);
        cut[6] = (byte) (size >>> 16);
        cut[7] = (byte) (size >>> 24);
        return cut;
    }
    /** A simple-format VP8L header (signature, dimensions, version 0) with a dummy body. */
    private static byte[] vp8l(int width, int height) {
        long bits = (width - 1) | ((long) (height - 1) << 14);
        byte[] payload = {0x2F, (byte) bits, (byte) (bits >>> 8), (byte) (bits >>> 16), (byte) (bits >>> 24), 0};
        Riff r = new Riff();
        r.chunk("VP8L", payload);
        return r.bytes();
    }
    private static final class Riff {
        private final java.io.ByteArrayOutputStream body = new java.io.ByteArrayOutputStream();
        void chunk(String id, byte[] payload) {
            body.write(id.getBytes(StandardCharsets.US_ASCII), 0, 4);
            writeLe32(body, payload.length);
            body.write(payload, 0, payload.length);
            if ((payload.length & 1) != 0) {
                body.write(0);
            }
        }
        byte[] bytes() {
            java.io.ByteArrayOutputStream out = new java.io.ByteArrayOutputStream();
            out.write('R');
            out.write('I');
            out.write('F');
            out.write('F');
            writeLe32(out, 4 + body.size());
            out.write('W');
            out.write('E');
            out.write('B');
            out.write('P');
            byte[] b = body.toByteArray();
            out.write(b, 0, b.length);
            return out.toByteArray();
        }
        private static void writeLe32(java.io.ByteArrayOutputStream out, int v) {
            out.write(v & 0xFF);
            out.write((v >>> 8) & 0xFF);
            out.write((v >>> 16) & 0xFF);
            out.write((v >>> 24) & 0xFF);
        }
    }
    private static void require(boolean ok, String message) throws MalformedWebp {
        if (!ok) {
            throw new MalformedWebp(message);
        }
    }
    private static String fourcc(byte[] b, int off) {
        return new String(b, off, 4, StandardCharsets.US_ASCII);
    }
    private static int le16(byte[] b, int off) {
        return (b[off] & 0xFF) | (b[off + 1] & 0xFF) << 8;
    }
    private static int le24(byte[] b, int off) {
        return le16(b, off) | (b[off + 2] & 0xFF) << 16;
    }
    private static long le32(byte[] b, int off) {
        return (le24(b, off) | (long) (b[off + 3] & 0xFF) << 24) & 0xFFFFFFFFL;
    }
}
