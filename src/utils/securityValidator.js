/**
 * Security Validator Utility
 * Provides client-side and pre-upload security checks:
 * 1. File MIME type & size verification
 * 2. Base64 payload validation
 * 3. Text sanitization (XSS prevention)
 * 4. Password security requirements
 */

export const MAX_FILE_SIZE_BYTES = 5 * 1024 * 1024; // 5 MB

/**
 * MIME types accepted for a publishable image data URL.
 *
 * Per Requirement 2.7 (Property 8) this is EXACTLY {JPEG, PNG, WebP}. It is now
 * the ONLY image gate: the former `validateImageFile` / `ALLOWED_MIME_TYPES` pair
 * guarded a gallery file picker that no longer exists, since snaps must be live
 * camera captures. Camera captures are always encoded as JPEG by `takePhoto`, so
 * this check is a defensive post-condition rather than a filter on user input.
 */
export const ALLOWED_DATA_URL_MIME_TYPES = ['image/jpeg', 'image/png', 'image/webp'];

/**
 * Validates a base64 Data URL payload (e.g. from camera capture) as a UX guard
 * ahead of publishing. The authoritative enforcement lives in the Firestore
 * security rules; this check gives fast client-side feedback.
 *
 * Contract (Requirement 2.7 / design Property 8): reports valid EXACTLY when the
 * decoded size is at or below the 5 MB cap AND the MIME type is one of JPEG,
 * PNG, or WebP. Any disallowed MIME type is reported invalid regardless of size
 * (the MIME check runs before the size check, so an oversized GIF is still
 * rejected as an invalid format rather than as an oversized image).
 *
 * @param {string} dataUrl 
 * @returns {{ valid: boolean, error?: string, mimeType?: string }}
 */
export function validateDataUrl(dataUrl) {
  if (!dataUrl || typeof dataUrl !== 'string') {
    return { valid: false, error: 'Invalid or missing image data string' };
  }

  // Verify data URL header format. Only JPEG, PNG, and WebP are allowed;
  // any other MIME type fails here regardless of the payload size.
  const match = dataUrl.match(/^data:(image\/(?:jpeg|png|webp));base64,/i);
  if (!match) {
    return { 
      valid: false, 
      error: 'Invalid image format encoding. Must be a valid JPEG, PNG, or WEBP base64 string.' 
    };
  }

  const mimeType = match[1];

  // Compute the exact decoded binary size from the base64 payload. Each group
  // of 4 base64 chars decodes to 3 bytes; trailing '=' padding chars each drop
  // one decoded byte. This makes the size boundary agree with the real image.
  const base64Data = dataUrl.split(',')[1] || '';
  const paddingChars = (base64Data.match(/=+$/) || [''])[0].length;
  const decodedSizeBytes = Math.floor((base64Data.length * 3) / 4) - paddingChars;

  if (decodedSizeBytes > MAX_FILE_SIZE_BYTES) {
    const sizeMb = (decodedSizeBytes / (1024 * 1024)).toFixed(2);
    return { 
      valid: false, 
      error: `Captured image size (${sizeMb} MB) exceeds maximum limit of 5 MB.` 
    };
  }

  return { valid: true, mimeType };
}

/**
 * Characters that could begin or end an HTML/XML tag. These are the only
 * characters that can turn plain text into markup, so they are the only ones
 * this function removes.
 */
const TAG_DELIMITERS = /[<>]/g;

/**
 * Non-whitespace C0/C1 control characters, which have no place in a caption and
 * are removed outright. The whitespace controls (`\t\n\v\f\r`, U+0009–U+000D)
 * are deliberately excluded here so they survive to the whitespace-collapsing
 * step below and become a single space rather than vanishing — otherwise
 * `line\none` would sanitize to `lineone`.
 */
// Matching control characters is precisely the purpose of this pattern: they are
// stripped from user-supplied text, so the rule does not apply here.
// eslint-disable-next-line no-control-regex
const CONTROL_CHARS = /[\u0000-\u0008\u000E-\u001F\u007F-\u009F]/g;

/** Runs of whitespace, collapsed so a caption stays single-line. */
const WHITESPACE_RUNS = /\s+/g;

/**
 * Sanitizes free-text input (captions, display names, circle names) as a UX
 * guard (Requirement 2.6 / design Property 7).
 *
 * WHAT IT DOES: removes the tag delimiters `<` and `>`, strips control
 * characters, collapses whitespace runs to a single space, and trims. Nothing
 * else is altered.
 *
 * WHAT IT DELIBERATELY DOES NOT DO: HTML-entity encoding. This function used to
 * escape `& < > " ' /` into entities (`&amp;`, `&#x27;`, `&#x2F;`, …). That was
 * both redundant and actively destructive:
 *
 *  - Redundant, because every render path is JSX text (`{snap.caption}`) and
 *    React escapes text nodes on output. There is no `dangerouslySetInnerHTML`
 *    anywhere in this app, so entity-encoding buys no additional safety.
 *  - Destructive, because the encoded form is what gets PERSISTED to Firestore,
 *    and nothing ever decodes it. A caption typed as `Mom's dinner 7/4` was
 *    stored and displayed as `Mom&#x27;s dinner 7&#x2F;4`. Apostrophes and
 *    slashes are extremely common in captions and names, so essentially every
 *    real user hit this. The native widget, which renders the same stored
 *    string through `RemoteViews`, showed the raw entities too.
 *
 * Removing only `<` and `>` keeps the "no markup can be formed" guarantee while
 * leaving human text intact.
 *
 * IDEMPOTENT: sanitizing an already-sanitized value returns it unchanged, so
 * the old defect-A9 footgun (double-escaped ampersands when a value was
 * sanitized twice) is structurally gone. Callers no longer have to track
 * whether a given string has already been through this function.
 *
 * DO NOT apply to email addresses (defect A7). Per Requirement 5.4, email
 * addresses MUST reach Firebase Auth exactly as entered. This function would
 * collapse internal whitespace and strip control characters, which is still not
 * something an address should be subjected to.
 *
 * @param {unknown} str
 * @returns {string} the sanitized text, or '' for empty/non-string input
 */
export function sanitizeInput(str) {
  if (str === null || str === undefined || str === '') return '';
  return String(str)
    .replace(TAG_DELIMITERS, '')
    .replace(CONTROL_CHARS, '')
    .replace(WHITESPACE_RUNS, ' ')
    .trim();
}

/**
 * Sanitizes a filename to strip path separators and unsafe characters.
 *
 * Now used when naming a snap for download from the archive: the sender's display
 * name feeds into the filename, and that is free text which could otherwise carry
 * a path separator or a character the filesystem rejects.
 *
 * @param {string} fileName
 * @returns {string} a safe filename, falling back to a timestamped default
 */
export function sanitizeFileName(fileName) {
  if (!fileName) return `snap_${Date.now()}.jpg`;
  // Strip paths and allow only safe alphanumeric chars, dashes, underscores, and dots
  const baseName = fileName.replace(/^.*[\\/]/, '');
  const safe = baseName.replace(/[^a-zA-Z0-9_.-]/g, '_');
  return safe === '' ? `snap_${Date.now()}.jpg` : safe;
}

/**
 * Validates user registration password requirements
 * @param {string} password 
 * @returns {{ valid: boolean, score: number, message: string }}
 */
export function validatePassword(password) {
  if (!password || password.length < 6) {
    return { 
      valid: false, 
      score: 1, 
      message: 'Password must be at least 6 characters long' 
    };
  }

  let score = 1;
  if (password.length >= 8) score++;
  if (/[A-Z]/.test(password)) score++;
  if (/[0-9]/.test(password)) score++;
  if (/[^A-Za-z0-9]/.test(password)) score++;

  if (score < 2) {
    return { valid: true, score: 2, message: 'Weak password' };
  } else if (score < 4) {
    return { valid: true, score: 3, message: 'Moderate password' };
  } else {
    return { valid: true, score: 4, message: 'Strong password' };
  }
}
