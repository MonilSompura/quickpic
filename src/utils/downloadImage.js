/**
 * Saving a snap out of the app.
 *
 * Two very different environments have to be supported, and the naive approach
 * works in only one of them:
 *
 *  - **In the packaged Android app**, the web idiom (an `<a download>` pointing at
 *    a `data:` or `blob:` URL) does NOTHING. A Capacitor WebView registers no
 *    `DownloadListener`, so the click is swallowed silently — a download button
 *    that looks like it worked and saved nothing. The native `WidgetCache.saveImage`
 *    bridge method writes through `MediaStore` instead, which puts the photo in the
 *    device gallery under Pictures/QuickPic.
 *  - **In a browser**, there is no native bridge, so the anchor is exactly right.
 *
 * `saveImageToDevice` tries the native path first and falls back to the anchor, so
 * each environment gets the mechanism that actually works there.
 *
 * Total: never throws. Returns a result describing what happened so the caller can
 * show honest feedback rather than assuming success.
 */

import { sanitizeFileName } from './securityValidator';

/**
 * Locates the native widget bridge, if this is running inside the APK.
 *
 * @returns {{ saveImage?: Function }|null}
 */
function getNativePlugin() {
  if (typeof window === 'undefined' || !window) {
    return null;
  }
  const plugin =
    window.Capacitor && window.Capacitor.Plugins && window.Capacitor.Plugins.WidgetCache;
  return plugin || null;
}

/** File extension for each image MIME type a snap payload may carry. */
const EXT_BY_MIME = { 'image/jpeg': 'jpg', 'image/webp': 'webp', 'image/png': 'png' };

/**
 * Pure: the MIME type of a data URL, or `image/jpeg` when absent or unknown.
 *
 * @param {string} dataUrl
 * @returns {string}
 */
export function mimeOfDataUrl(dataUrl) {
  const m = /^data:(image\/[a-z]+);base64,/i.exec(typeof dataUrl === 'string' ? dataUrl : '');
  const mime = m ? m[1].toLowerCase() : '';
  return EXT_BY_MIME[mime] ? mime : 'image/jpeg';
}

/**
 * Builds a safe, descriptive filename for a snap.
 *
 * The sender's display name is free text, so it is run through
 * `sanitizeFileName` — a name containing a slash would otherwise produce a path
 * rather than a filename. The extension follows the payload's MIME type, so a
 * WebP snap is never saved as `.jpg`.
 *
 * @param {{ senderName?: string, createdAt?: string }} snap
 * @param {string} [dataUrl] the payload being saved
 * @returns {string}
 */
export function snapFileName(snap, dataUrl) {
  const sender = snap && typeof snap.senderName === 'string' ? snap.senderName : '';
  const parsed = snap && snap.createdAt ? Date.parse(snap.createdAt) : Number.NaN;
  const stamp = Number.isNaN(parsed)
    ? String(Date.now())
    : new Date(parsed).toISOString().slice(0, 19).replace(/[:T]/g, '-');

  const base = ['quickpic', sender, stamp].filter(Boolean).join('-');
  return sanitizeFileName(`${base}.${EXT_BY_MIME[mimeOfDataUrl(dataUrl)]}`);
}

/**
 * Converts a base64 data URL into a Blob, for the browser download path.
 *
 * A very large `data:` URL assigned straight to `href` can be rejected or truncated
 * by some browsers, so the bytes are decoded and handed over as an object URL.
 *
 * @param {string} dataUrl
 * @returns {Blob|null}
 */
function dataUrlToBlob(dataUrl) {
  const match = /^data:([^;]+);base64,(.*)$/s.exec(dataUrl);
  if (!match) {
    return null;
  }
  try {
    const binary = atob(match[2]);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) {
      bytes[i] = binary.charCodeAt(i);
    }
    return new Blob([bytes], { type: match[1] });
  } catch {
    return null;
  }
}

/**
 * Saves an image to the device.
 *
 * @param {string} dataUrl a `data:image/...;base64,...` URL
 * @param {string} filename desired filename
 * @returns {Promise<{ saved: boolean, method: 'native'|'browser', reason?: string }>}
 */
export async function saveImageToDevice(dataUrl, filename) {
  if (typeof dataUrl !== 'string' || dataUrl === '') {
    return { saved: false, method: 'browser', reason: 'no-image' };
  }

  // 1. Native gallery save (the APK).
  const plugin = getNativePlugin();
  if (plugin && typeof plugin.saveImage === 'function') {
    try {
      await plugin.saveImage({ imageDataUrl: dataUrl, filename });
      return { saved: true, method: 'native' };
    } catch (error) {
      // The one expected rejection is Android 9 or older, where MediaStore needs a
      // storage permission this app does not request. Anything else is a genuine
      // failure. Either way, try the browser path before giving up.
      console.warn('Native gallery save unavailable; falling back to a download:', error);
    }
  }

  // 2. Browser download.
  if (typeof document === 'undefined') {
    return { saved: false, method: 'browser', reason: 'no-dom' };
  }

  const blob = dataUrlToBlob(dataUrl);
  if (!blob) {
    return { saved: false, method: 'browser', reason: 'undecodable' };
  }

  let objectUrl;
  try {
    objectUrl = URL.createObjectURL(blob);
    const anchor = document.createElement('a');
    anchor.href = objectUrl;
    anchor.download = filename;
    anchor.rel = 'noopener';
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
    return { saved: true, method: 'browser' };
  } catch (error) {
    console.warn('Image download failed:', error);
    return { saved: false, method: 'browser', reason: 'error' };
  } finally {
    if (objectUrl) {
      // Revoke on the next tick: revoking synchronously can cancel the download
      // that the click just started.
      setTimeout(() => URL.revokeObjectURL(objectUrl), 10000);
    }
  }
}
