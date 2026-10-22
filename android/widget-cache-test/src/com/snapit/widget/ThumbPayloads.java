package com.snapit.widget;

import java.io.ByteArrayOutputStream;
import java.nio.charset.StandardCharsets;
import java.util.Base64;
import java.util.Random;

/**
 * Synthetic thumbnail payloads for the harness suites: JPEG-shaped and WebP-shaped
 * byte arrays plus the {@code thumbData} data URLs the app writes to Firestore.
 *
 * <p>The WebP variant is a well-formed lossy container: {@code RIFF} with a
 * little-endian size equal to file length − 8, {@code WEBP} form type, one
 * {@code VP8 } chunk holding a key-frame tag, start code {@code 9d 01 2a}, and
 * non-zero 14-bit dimensions with the longest edge ≤ {@link #MAX_EDGE}. The body
 * after the frame header is random, so it is not decodable image data; the
 * harness fakes {@code BitmapFactory} and these payloads prove byte transport only.
 */
final class ThumbPayloads {

    /** Longest thumbnail edge the app emits. */
    static final int MAX_EDGE = 480;

    private ThumbPayloads() {
    }

    /** Container format of a generated payload. */
    enum Format {
        JPEG("image/jpeg"),
        WEBP("image/webp");

        final String mime;

        Format(String mime) {
            this.mime = mime;
        }
    }

    /** A generated payload: its format, raw bytes and the data URL carrying them. */
    static final class Payload {
        final Format format;
        final byte[] bytes;
        final String dataUrl;

        Payload(Format format, byte[] bytes) {
            this.format = format;
            this.bytes = bytes;
            this.dataUrl = dataUrl(format, bytes);
        }
    }

    /** A payload of a random format. */
    static Payload random(Random random, String label) {
        Format format = random.nextBoolean() ? Format.JPEG : Format.WEBP;
        return of(format, random, label);
    }

    static Payload of(Format format, Random random, String label) {
        return new Payload(format,
                format == Format.WEBP ? webpBytes(random, label) : jpegBytes(random, label));
    }

    /** {@code data:<mime>;base64,<body>}, the shape of {@code snaps/{id}.thumbData}. */
    static String dataUrl(Format format, byte[] bytes) {
        return "data:" + format.mime + ";base64," + Base64.getEncoder().encodeToString(bytes);
    }

    /** SOI + APP0 marker, a label, random filler, EOI. */
    static byte[] jpegBytes(Random random, String label) {
        ByteArrayOutputStream out = new ByteArrayOutputStream();
        out.write(0xFF);
        out.write(0xD8);
        out.write(0xFF);
        out.write(0xE0);
        writeLabelAndFiller(out, random, label);
        out.write(0xFF);
        out.write(0xD9);
        return out.toByteArray();
    }

    /** A lossy {@code RIFF/WEBP/VP8 } container with random dimensions and body. */
    static byte[] webpBytes(Random random, String label) {
        int width = 1 + random.nextInt(MAX_EDGE);
        int height = 1 + random.nextInt(MAX_EDGE);
        ByteArrayOutputStream body = new ByteArrayOutputStream();
        writeLabelAndFiller(body, random, label);
        return webpBytes(width, height, body.toByteArray());
    }

    /** A lossy {@code RIFF/WEBP/VP8 } container around {@code frameBody}. */
    static byte[] webpBytes(int width, int height, byte[] frameBody) {
        if (width < 1 || height < 1 || width > 0x3FFF || height > 0x3FFF) {
            throw new IllegalArgumentException("VP8 dimensions out of range: " + width + "x" + height);
        }
        ByteArrayOutputStream frame = new ByteArrayOutputStream();
        // 3-byte frame tag: bit 0 = 0 (key frame), version 0, show_frame = 1,
        // first-partition size in bits 5..23.
        int partitionSize = frameBody.length;
        int tag = (1 << 4) | ((partitionSize & 0x7FFFF) << 5);
        frame.write(tag & 0xFF);
        frame.write((tag >>> 8) & 0xFF);
        frame.write((tag >>> 16) & 0xFF);
        frame.write(0x9D);
        frame.write(0x01);
        frame.write(0x2A);
        writeLe16(frame, width);   // scale bits (top 2) left at 0
        writeLe16(frame, height);
        frame.write(frameBody, 0, frameBody.length);
        byte[] vp8 = frame.toByteArray();

        ByteArrayOutputStream out = new ByteArrayOutputStream();
        int chunkPadded = vp8.length + (vp8.length & 1);
        int riffSize = 4 /* WEBP */ + 8 /* chunk header */ + chunkPadded;
        writeAscii(out, "RIFF");
        writeLe32(out, riffSize);
        writeAscii(out, "WEBP");
        writeAscii(out, "VP8 ");
        writeLe32(out, vp8.length);
        out.write(vp8, 0, vp8.length);
        if ((vp8.length & 1) != 0) {
            out.write(0);
        }
        return out.toByteArray();
    }

    /** True when {@code bytes} starts with {@code RIFF....WEBP}. */
    static boolean looksLikeWebp(byte[] bytes) {
        return bytes != null && bytes.length >= 12
                && bytes[0] == 'R' && bytes[1] == 'I' && bytes[2] == 'F' && bytes[3] == 'F'
                && bytes[8] == 'W' && bytes[9] == 'E' && bytes[10] == 'B' && bytes[11] == 'P';
    }

    /** True when {@code bytes} starts with the JPEG SOI marker. */
    static boolean looksLikeJpeg(byte[] bytes) {
        return bytes != null && bytes.length >= 2
                && (bytes[0] & 0xFF) == 0xFF && (bytes[1] & 0xFF) == 0xD8;
    }

    private static void writeLabelAndFiller(ByteArrayOutputStream out, Random random,
            String label) {
        writeAscii(out, label);
        // Full byte range, so base64 padding and every alphabet character occur.
        byte[] filler = new byte[random.nextInt(64)];
        random.nextBytes(filler);
        out.write(filler, 0, filler.length);
    }

    private static void writeAscii(ByteArrayOutputStream out, String s) {
        byte[] b = s.getBytes(StandardCharsets.US_ASCII);
        out.write(b, 0, b.length);
    }

    private static void writeLe16(ByteArrayOutputStream out, int v) {
        out.write(v & 0xFF);
        out.write((v >>> 8) & 0xFF);
    }

    private static void writeLe32(ByteArrayOutputStream out, int v) {
        out.write(v & 0xFF);
        out.write((v >>> 8) & 0xFF);
        out.write((v >>> 16) & 0xFF);
        out.write((v >>> 24) & 0xFF);
    }
}
