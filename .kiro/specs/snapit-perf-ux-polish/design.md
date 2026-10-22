# Design Document

## Overview

SnapIt is cheap to run only while two people stay inside the Firebase Spark limits, and it feels fast only if the first screen loads before the user gives up. Today every app open re-downloads the archive thumbnails (default memory cache), the archive listener asks for 50 snaps when retention never keeps more than 30, thumbnails are encoded as JPEG up to 96 KB, and four overlays that appear only after a user action ship in the initial route. On top of that the UI has drifted: 9–11 px text, ad-hoc buttons and dialogs, full-screen spinners, and `ink-400`/`ink-500` greys that fail WCAG AA on the surfaces they are used on.

This design makes the app cheaper and faster first, then polishes it, then proves both.

Goals:

- Enforce the gzip bundle budgets with a script instead of a comment.
- Cut billed reads and egress per open: persistent Firestore cache, history limits aligned to `SNAP_QUOTA`, WebP encoding, smaller caps.
- Shrink the initial route by lazy-loading the four overlays and dropping the unused Auth popup resolver from bootstrap.
- Remove avoidable render and paint cost (re-renders, hover scaling, blanket `backdrop-blur`).
- Give the UI one set of tokens and seven shared primitives, then migrate every screen to them with accessibility built in.
- Size every control on one scale and make every screen fit 320–1280 px wide in portrait and landscape.

Fixed decisions (from the requirements):

| | Decision | Consequence in this design |
|---|---|---|
| D1 | Polish, not redesign | Same `ink` surfaces and `brand`/`blush` accent; only token values for `ink-300`/`ink-400`/`ink-500` move, and only lighter. |
| D2 | Performance first | R1–R5 land before R6–R10, R12, and R13; R11 closes. |
| D3 | No schema or rule changes | `snaps`, `snapImages`, `snapReactions`, `circles` unchanged; `firestore.rules` has no image-format constraint, so WebP needs no rule change. |
| D4 | No router, no state library | Tabs stay `activeTab` state in `App.jsx`; overlays stay conditional renders. |
| D5 | No new runtime dependencies | Focus trap, size check, and WebP probe are hand-written. |
| D6 | Backward-compatible images | Readers accept any `data:image/*;base64,` URL; JPEG snaps already stored keep rendering everywhere. |
| D7 | Refactors preserve behaviour | `CameraSnap` split and screen migrations are gated by the existing suites. |

Sequencing:

1. **R1** Size_Check and the recorded baseline, before anything else changes.
2. **R2–R5** performance (bootstrap, service limits, encoder, lazy overlays, images, renders).
3. **R6–R10, R12, R13** UI (tokens, primitives, screen migration, accessibility, motion, control sizing and responsive layout, back navigation and offline feedback).
4. **R11** full suite, device pass, before/after record.

**Pre-measurement observation.** The `dist/` build currently on disk already measures about 271 KB gzip for the Initial_Route (`index` 40.6 KB + `vendor-react` 45.3 KB + `vendor-firebase` 177.7 KB + CSS 6.8 KB, `gzip -9`), over the 250 KB budget before any change. The persistent cache adds Firestore persistence code to the eager `vendor-firebase` chunk. R3 therefore has to remove more than it looks like it should, so 3.2 defines an ordered, automatic fallback; see [Bundle budget arithmetic](#bundle-budget-arithmetic).

---

## Architecture

```mermaid
graph TD
    subgraph Build["Build & verification"]
        VITE["vite.config.js<br/>manualChunks"]
        SIZE["scripts/size-check.mjs<br/>(fs, path, zlib)"]
        BASE[".kiro/specs/snapit-perf-ux-polish/<br/>perf-baseline.md"]
        VITE -->|dist/index.html + dist/assets| SIZE
        SIZE -->|--json| BASE
    end

    subgraph Shell["App shell (src/App.jsx)"]
        APP["App<br/>useCallback handlers"]
        LAZY["LazyTab / LazyOverlay<br/>importWithTimeout + LazyLoadErrorBoundary"]
        NAV["BottomNav (memo)"]
        TABT["TabTransition<br/>keyed wrapper + CSS keyframes"]
        APP --> NAV
        APP --> TABT
        APP --> LAZY
        LAZY -.->|on demand| AUTHM["AuthModal"]
        LAZY -.->|on demand| SURP["SurpriseOverlay"]
        LAZY -.->|on demand| PMP["ProfileMenuPanel"]
        LAZY -.->|tabs| GAL["SnapGallery / CircleManager / LoveComposer"]
        TABT --> CAM["CameraSnap (memo)<br/>+ src/components/camera/*"]
        CAM -.->|on demand| CROP["CropEditor"]
        TABT --> HSW["HomeScreenWidget (memo)<br/>ReactionBar (memo)"]
    end

    subgraph UI["Design system"]
        TW["tailwind.config.js<br/>fontSize, radius, shadow, ink tokens"]
        CSS["src/index.css<br/>theme(), focus-visible, reduced-motion"]
        PRIM["src/components/ui/<br/>Button, IconButton, Card, Sheet,<br/>Modal, Skeleton, EmptyState, useFocusTrap, sizes.js"]
        TW --> CSS
        TW --> PRIM
    end

    subgraph Data["Data layer"]
        FB["src/firebase.js<br/>initializeFirestore(persistentLocalCache)<br/>initializeAuth(no popup resolver)"]
        SVC["src/utils/firebaseService.js<br/>history limits = SNAP_QUOTA<br/>includeMetadataChanges"]
        LOVE["src/utils/loveService.js<br/>cache-first, 30 min freshness"]
        LOVE --> FB
        PRUNE["src/utils/prune.js<br/>SNAP_QUOTA = 30"]
        IMG["src/utils/imageOptimizer.js<br/>WebP probe, 48 KB / 400 KB caps"]
        RX["src/hooks/useSnapReactions.js<br/>optimistic + rollback"]
        DL["src/utils/downloadImage.js<br/>MIME-aware filename"]
        WC["src/utils/widgetCache.js"]
        SVC --> FB
        SVC --> PRUNE
        SVC --> IMG
        RX --> SVC
    end

    subgraph Native["Android (com.snapit.widget)"]
        WCP["WidgetCachePlugin<br/>saveImage: MIME from payload"]
        WCS["WidgetCacheStore<br/>decodeDataUrl, mimeTypeOf"]
        SMS["SnapMessagingService<br/>FCM REST thumb fetch"]
        SWP["SnapWidgetProvider<br/>BitmapFactory (JPEG + WebP)"]
        HARN["android/widget-cache-test<br/>+ WebP payload case"]
        WCP --> WCS
        SMS --> WCS
        WCS --> SWP
        HARN -.-> WCS
        HARN -.-> SMS
    end

    APP --> SVC
    APP --> RX
    CAM --> SVC
    GAL --> SVC
    GAL --> DL
    DL --> WCP
    WC --> WCP
    PRIM -.-> APP
    PRIM -.-> GAL
```

Solid arrows are static imports; dotted arrows from `LAZY` and `CAM` are dynamic imports that create separate chunks.

---

## Components and Interfaces

### 1. Size_Check (Requirement 1)

**File:** `scripts/size-check.mjs` (new, Node built-ins only). **Script:** `"size": "node scripts/size-check.mjs"`.

`test:all` becomes:

```json
"test:all": "npm run lint && npm test && npm run test:rules && npm run test:integration && npm run test:widget-cache && npm run build && npm run size"
```

**Initial_Route classification.** Vite emits exactly three eager reference forms into `dist/index.html` (confirmed against the current build):

```html
<script type="module" crossorigin src="/assets/index-dOiyyq2A.js"></script>
<link rel="modulepreload" crossorigin href="/assets/vendor-react-Ds7D3P6J.js">
<link rel="stylesheet" crossorigin href="/assets/index-CaSEE_G4.css">
```

Everything else in `dist/assets` is reachable only through a dynamic `import()` and is lazy.

```js
// scripts/size-check.mjs
import { readFileSync, readdirSync } from 'node:fs';
import { join, basename } from 'node:path';
import { gzipSync, constants } from 'node:zlib';

export const BUDGET_INITIAL = 250 * 1024;
export const BUDGET_TOTAL = 600 * 1024;

/** Pure: asset basenames index.html loads eagerly. */
export function parseInitialAssets(html) {
  const refs = new Set();
  const tagRe = /<(script|link)\b[^>]*>/gi;
  for (const [tag, name] of html.matchAll(tagRe)) {
    const attr = (k) => (tag.match(new RegExp(`\\b${k}\\s*=\\s*["']([^"']+)["']`, 'i')) || [])[1];
    if (name.toLowerCase() === 'script' && attr('src')) refs.add(basename(attr('src')));
    if (name.toLowerCase() === 'link') {
      const rel = (attr('rel') || '').toLowerCase();
      if ((rel === 'modulepreload' || rel === 'stylesheet') && attr('href')) refs.add(basename(attr('href')));
    }
  }
  return refs;
}

/** Pure: rows + totals from { name -> Buffer } and the initial set. */
export function measure(files, initialSet) {
  const rows = Object.entries(files)
    .filter(([n]) => /\.(js|css)$/.test(n))
    .map(([name, buf]) => ({
      name,
      raw: buf.length,
      gzip: gzipSync(buf, { level: constants.Z_BEST_COMPRESSION }).length,
      initial: initialSet.has(name),
    }))
    .sort((a, b) => Number(b.initial) - Number(a.initial) || b.gzip - a.gzip);
  const sum = (rs) => rs.reduce((n, r) => n + r.gzip, 0);
  return { rows, initialGzip: sum(rows.filter((r) => r.initial)), totalGzip: sum(rows) };
}

/** Pure: exit code. */
export const exitCodeFor = ({ initialGzip, totalGzip }) =>
  initialGzip > BUDGET_INITIAL || totalGzip > BUDGET_TOTAL ? 1 : 0;
```

`main()` reads `dist/index.html` and `dist/assets/*`, prints a fixed-width table (`file | raw | gzip | initial ✓`), then two summary lines (`Initial route  262.1 KB / 250.0 KB  OVER`, `Total  …`), and exits with `exitCodeFor`. Missing `dist/index.html` exits `2` with "run `npm run build` first". `--json` prints `{ initialGzip, totalGzip, rows }` for the baseline record. An `initial` reference that does not exist in `dist/assets` is an error (exit `2`), so a parser regression cannot silently under-count.

Gzip level 9 is used so the numbers line up with `gzip -9` and with the figures already recorded in the `snapit-optimization` spec.

**Baseline.** Before any other requirement lands, `npm run build && npm run size -- --json` is run and the result is recorded in `.kiro/specs/snapit-perf-ux-polish/perf-baseline.md` (shape in [Data Models](#baseline-record)). The `vite.config.js` budget comment is updated to point at `npm run size`; `chunkSizeWarningLimit` stays as a raw-size tripwire.

### 2. Free-tier read and egress efficiency (Requirement 2)

#### 2.1 Firestore bootstrap (`src/firebase.js`)

The browser uses `memoryLocalCache`: with the persistent cache, a hidden or backgrounded page can close the SDK's IndexedDB connection mid-transaction ("The database connection is closing") and live listeners stop. The native app (one WebView) uses `persistentLocalCache` with `persistentSingleTabManager`.

```js
import { Capacitor } from '@capacitor/core';
import {
  initializeFirestore, getFirestore, connectFirestoreEmulator,
  persistentLocalCache, persistentSingleTabManager, memoryLocalCache,
} from 'firebase/firestore';

function createFirestore(app) {
  const usePersistentCache = Capacitor.isNativePlatform() && typeof indexedDB !== 'undefined';
  try {
    return initializeFirestore(app, {
      localCache: usePersistentCache
        ? persistentLocalCache({ tabManager: persistentSingleTabManager({}) })
        : memoryLocalCache(),
    });
  } catch (error) {
    // `failed-precondition`: already initialised (Vite HMR re-evaluating this module).
    if (error && error.code === 'failed-precondition') return getFirestore(app);
    console.warn('[firebase] Persistent cache unavailable, using memory cache:', error);
    return initializeFirestore(app, { localCache: memoryLocalCache() });
  }
}

const db = createFirestore(app);
```

- **Fallback paths.** Missing IndexedDB (Node integration tests, some private-mode browsers) is detected up front and goes straight to `memoryLocalCache` without a warning, since nothing failed. A synchronous throw takes the `catch`. An *asynchronous* IndexedDB failure (quota, corrupted store, another tab holding an exclusive lock) is handled inside the SDK, which logs once and continues on memory; no user-visible error in either case (2.2).
- **Emulator.** `connectFirestoreEmulator(db, host, port)` is called on the returned instance, before any read, exactly as today (2.3). The rules and integration suites run in Node, so they take the memory branch and their behaviour is unchanged.
- **Warm reopen (2.4).** With a persistent cache, `onSnapshot` listeners first emit from cache (`metadata.fromCache === true`), then resume against the server with the stored resume token. Within Firestore's 30-minute window the server bills only changed documents. `useLatestSnap`/`useWidgetSync` already distinguish `fromServer`, and `useWidgetSync` never clears on a cache-sourced null, so cache-first emission needs no hook change for R2; the metadata-change listener options and the hook's dedupe belong to R13.4 (section 12.3).
- **One-shot reads.** `fetchRecentSnaps` (`getDocs`) always bills every returned document, regardless of cache, and `useSurprise` calls it on every open. To meet 2.4 it becomes cache-first:

```js
export async function fetchRecentSnaps(circleId, limitN) {
  // ...auth / circle guards unchanged...
  const q = query(collection(db, 'snaps'), where('circleId', '==', circleId),
                  orderBy('createdAt', 'desc'), limit(clampHistoryLimit(limitN)));
  const cached = await getDocsFromCache(q).catch(() => null);
  const snapshot = cached && !cached.empty ? cached : await withTimeout(getDocs(q), /* unchanged */);
  return snapshot.docs.map(fromFirestoreSnap);
}
```

The history listener keeps the cache warm, so the cached set is current whenever the archive has been opened recently. `loveService` reads (`loveNotes`, `loveNoteBodies`, `memories`) are made cache-first with an explicit freshness window in 2.6 (2.13).

#### 2.2 History limits aligned to `SNAP_QUOTA` (`firebaseService.js`, `SnapGallery.jsx`)

```js
import { pruneCircle, SNAP_QUOTA } from './prune';

/** Retention never keeps more than SNAP_QUOTA, so no read asks for more. */
export function clampHistoryLimit(limitN) {
  const requested = Number.isFinite(limitN) && limitN > 0 ? Math.floor(limitN) : SNAP_QUOTA;
  return Math.max(1, Math.min(requested, SNAP_QUOTA));
}
```

`SNAP_HISTORY_MAX` is deleted. `subscribeSnapHistory` and `fetchRecentSnaps` both use `clampHistoryLimit`. In `SnapGallery.jsx`, `HISTORY_LIMIT = 50` becomes `import { SNAP_QUOTA } from '../utils/prune'` and is passed directly. `firebaseService.js` already imports `pruneCircle` from `./prune`, so no new import edge is introduced. `useSurprise`'s `SNAP_POOL_SIZE = 50` is clamped to 30 by the service and is left alone.

#### 2.3 Image encoder (`src/utils/imageOptimizer.js`)

New constants and a one-time encoder probe:

```js
export const THUMB_MAX_BYTES = 48 * 1024;   // 49,152  (was 96 KB)
export const FULL_MAX_BYTES = 400 * 1024;   // 409,600 (was 640 KB)
const INITIAL_QUALITY = 0.85;               // was 0.92; ladder 0.85, 0.78, 0.71, 0.64, 0.57, 0.50

/** Requirement 2.10 switch. 'auto' = WebP when available; 'jpeg' = force JPEG thumbnails. */
export const THUMB_FORMAT = 'auto';

let webpEncodeSupported; // undefined until probed

/** True iff this runtime's canvas really encodes WebP. Probed once, then cached. */
export function supportsWebpEncode(createCanvas = () => document.createElement('canvas')) {
  if (webpEncodeSupported === undefined) {
    try {
      const c = createCanvas();
      c.width = 1; c.height = 1;
      webpEncodeSupported = c.toDataURL('image/webp').startsWith('data:image/webp');
    } catch {
      webpEncodeSupported = false;
    }
  }
  return webpEncodeSupported;
}

/** Test seam only. */
export function resetWebpProbe() { webpEncodeSupported = undefined; }

/** Pure: which MIME to request for a tier. */
export function outputMimeFor(tier, webp = supportsWebpEncode()) {
  if (tier === 'thumb' && THUMB_FORMAT === 'jpeg') return 'image/jpeg';
  return webp ? 'image/webp' : 'image/jpeg';
}
```

`encodeToTarget(img, { maxDimension, targetBytes, canvas, mime })` takes the MIME from its caller instead of the `OUTPUT_MIME` constant. After each `toDataURL(mime, q)` it checks the returned prefix: if a browser silently returns PNG or JPEG for an unsupported type, the encode result is still accepted only if it is within cap, and its real MIME is whatever the prefix says. The hard post-condition is unchanged and still holds per attempt: a result is returned only when `estimateBase64Bytes(encoded) <= targetBytes`, otherwise the function rejects after both scale tiers. `makeSnapPayload` passes `outputMimeFor('full')` and `outputMimeFor('thumb')`. The 480 px / 1920 px limits and `SCALE_FLOOR` are unchanged. The publish-side re-check in `firebaseService.publishSnap` (lines ~1147–1155) already compares against the imported constants, so it tightens automatically.

The doc comment block about budgets is rewritten to the new numbers: a cold archive load is at most 30 × 48 KB ≈ 1.4 MB decoded (≈ 1.9 MB base64 egress), down from up to 50 × 96 KB ≈ 6.4 MB base64.

**Read paths (2.12, D6).** Nothing reads the MIME. `<img src>` takes any data URL, `securityValidator.validateDataUrl` already allows `image/webp`, and `WidgetCacheStore.decodeDataUrl` strips everything up to `base64,`. Existing JPEG snaps are untouched.

#### 2.4 Widget WebP path (2.9, 2.10)

Both widget writers end in `WidgetCacheStore.decodeDataUrl` → bytes on disk → `SnapWidgetProvider` `BitmapFactory.decodeFile`. `BitmapFactory` sniffs the container, not the file name, and decodes lossy WebP (with or without alpha) on every API level ≥ 18; `minSdkVersion` is 24. So no native decode change is needed, and `IMAGE_FILE_NAME = "widget_snap.jpg"` stays (renaming it would orphan every existing cache file).

Harness change (`android/widget-cache-test/`): the payload generator gains a WebP variant whose `thumbData` is `data:image/webp;base64,<RIFF....WEBPVP8 header + body>`, and the atomicity/idempotence assertions run over mixed JPEG/WebP sequences. A dedicated case asserts the cached file bytes equal the decoded WebP bytes exactly. The harness fakes `BitmapFactory`, so the transport cases prove byte transport only.

**Payload well-formedness check (2.14).** The JVM cannot run `BitmapFactory`, but it can prove that what the app actually emits is a format `BitmapFactory` decodes on every supported API level. A fixture `android/widget-cache-test/fixtures/thumb-webp.b64` holds one thumbnail captured from Chromium's canvas (`canvas.toDataURL('image/webp', 0.85)` on a 480 px frame; Android System WebView ships the same libwebp encoder). `WebpPayloadCheck` (harness source, pure Java) decodes the base64 and asserts:

- `RIFF` magic, little-endian RIFF size equal to file length − 8, `WEBP` form type;
- first chunk `VP8 ` (lossy), `VP8L` (lossless), or `VP8X` with the animation flag clear followed by `ALPH`/`VP8 ` or `VP8L`;
- for `VP8 `: key-frame bit clear, start code `9d 01 2a`, 14-bit width and height non-zero with the longest edge ≤ 480; for `VP8L`: signature `0x2f` and the same dimension rule.

Still lossy, lossless, and alpha WebP decode through `BitmapFactory` from API 18; `minSdkVersion` is 24, and only animated WebP would need `ImageDecoder`, which the animation-flag check excludes. The same validator runs over the synthetic WebP payloads from 4.3 so the generator cannot drift into malformed bytes.

**Release gate.** The real decode is a device check recorded in `perf-baseline.md` as an explicit `Widget WebP decode (release gate): PASS | FAIL` line. FAIL blocks release until `THUMB_FORMAT` is set to `'jpeg'` (2.10, 2.14); that one constant is the only change needed, and the full image stays WebP.

#### 2.5 MIME-aware save to gallery (2.11)

The JS half of the save lives in `src/utils/downloadImage.js` (not `widgetCache.js`); the native half is `WidgetCachePlugin.saveImage`.

```js
// src/utils/downloadImage.js
const EXT_BY_MIME = { 'image/jpeg': 'jpg', 'image/webp': 'webp', 'image/png': 'png' };

/** Pure: MIME of a data URL, or 'image/jpeg' when absent/unknown. */
export function mimeOfDataUrl(dataUrl) {
  const m = /^data:(image\/[a-z]+);base64,/i.exec(typeof dataUrl === 'string' ? dataUrl : '');
  const mime = m ? m[1].toLowerCase() : '';
  return EXT_BY_MIME[mime] ? mime : 'image/jpeg';
}

export function snapFileName(snap, dataUrl) {
  // ...base unchanged...
  return sanitizeFileName(`${base}.${EXT_BY_MIME[mimeOfDataUrl(dataUrl)]}`);
}
```

`SnapGallery.downloadSnap` passes the payload it is about to save: `snapFileName(selectedSnap, fullImage || selectedSnap.imageUrl)`.

Native, in `WidgetCacheStore` (compiled by the harness, so testable on a plain JVM):

```java
/** MIME of a data URL; "image/jpeg" when absent or not in the allowlist. */
static String mimeTypeOf(String dataUrl) { /* parse "data:<mime>;base64," against {jpeg, webp, png} */ }
static String extensionFor(String mime) { /* jpeg->jpg, webp->webp, png->png */ }
```

`WidgetCachePlugin.saveImage` uses `mimeTypeOf(dataUrl)` for `MediaColumns.MIME_TYPE` and `extensionFor(...)` for the default filename instead of the hardcoded `"image/jpeg"` / `".jpg"`. A caller-supplied filename whose extension disagrees with the payload has its extension replaced, so the gallery never lists a WebP as `.jpg`.

#### 2.6 Cache-first `loveService` reads (2.13)

`useSurprise` calls `fetchLoveNotes` and `fetchMemories` on every open, and `LoveComposer` calls `fetchMyLoveNotes` and `fetchMemories` on mount and after each write. Each is a `getDocs` that bills every returned document (up to `FETCH_LIMIT` = 60), and `attachReadableBodies` adds one `getDoc` per readable note. None of them benefits from the persistent cache today.

```js
// src/utils/loveService.js
export const CACHE_FRESH_MS = 30 * 60 * 1000;
const FRESH_PREFIX = 'snapit.loveRead';

/** `queryKey`: 'loveNotes', `loveNotes.author.${uid}`, or 'memories'. */
const freshKey = (circleId, queryKey) => `${FRESH_PREFIX}.${circleId}.${queryKey}`;

/** Cache-first one-shot read. `now` is a test seam. */
export async function readCacheFirst(q, circleId, queryKey, message, now = Date.now) {
  const key = freshKey(circleId, queryKey);
  const last = Number(safeGet(key));                  // localStorage, null-safe
  if (Number.isFinite(last) && now() - last < CACHE_FRESH_MS) {
    const cached = await getDocsFromCache(q).catch(() => null);
    if (cached && !cached.empty) return cached;
  }
  const snapshot = await withTimeout(getDocs(q), message);
  if (!snapshot.metadata?.fromCache) safeSet(key, String(now()));
  return snapshot;
}
```

- **Keyed per query, not per collection.** `fetchLoveNotes` (whole circle) and `fetchMyLoveNotes` (`authorId == uid`) read the same collection. A cache query returns whatever matching documents happen to be cached and cannot tell whether that set is complete, so a server read of the author-scoped query must not mark the circle-wide query fresh. The key is `circleId` + query identity.
- **Empty is a miss.** An empty cache result falls through to the server. This covers the memory-cache fallback (2.2) after a restart, where `localStorage` still holds a recent timestamp but the cache is empty, at the cost of one read for a circle that truly has no notes.
- **Only server results set the clock.** `getDocs` falls back to the cache when offline; `metadata.fromCache` keeps that from being recorded as a server read.
- **Bodies.** In `attachReadableBodies`, each readable body is read `getDocFromCache(ref).catch(() => getDoc(ref))`. A body is written once and never updated, and a locked body is refused by the rules until `unlockAt`, so it can never be in the cache early; the first read after unlock misses the cache and goes to the server. The client-clock `isBodyReadable` gate is unchanged.
- **Freshness where it matters.** The author's own writes (`createLoveNote`, `cancelLoveNote`, `createMemory`, `deleteMemory`) are in the local cache as soon as they are issued, so `LoveComposer`'s refetch after a write shows the change from cache. A partner's new, cancelled, or deleted note or memory reaches this device within 30 minutes of the last server read; see Risks.
- **No timing dependency.** Surprise selection uses `unlockAt` and `createdAt` from the documents and the client clock; nothing reads server time, so a cached read selects the same surprise the server read would have.
- **What pops up on open (note).** Unseen romantic notes first; otherwise one sweet line (full audience: cute or motivational, built-in or partner-written, no motivational 19:00–07:00, recent lines avoided; sweet-only audience: partner-written lines only), or nothing when the pool is empty. Photos never pop up on open and older romantic notes are not drawn; they stay in the Lovebox inbox. `fetchRecentSnaps` is read only to name the author.
- `fetchRecentSnaps` keeps the 2.1 rule (cache when non-empty, no clock), because the history and latest-snap listeners keep the `snaps` cache current.

#### Bundle budget arithmetic

| Item | Effect on Initial_Route (gzip) | Status |
|---|---|---|
| On-disk build today | ≈ 271 KB | Measured with `gzip -9` |
| `persistentLocalCache` + tab manager | adds IndexedDB persistence code to `vendor-firebase` | Measured by the 1.2 baseline and the 5.9 build |
| Lazy `AuthModal`, `SurpriseOverlay`, `CropEditor`, `ProfileMenuPanel` | removes their app code and the lucide icons only they use from `index-*.js` | Measured by 5.9 |
| `initializeAuth` without a resolver (3.4) | removes nothing on its own while other code references popup code (3.2) | Measured by 5.9 |
| Lever 1: `@firebase/installations` → `vendor-firebase-messaging` | ≈ 3.7 KB (esbuild-minified ESM, `gzip -9`) | Confirmed eager: the `firebaseinstallations.googleapis.com` endpoint string is in today's `vendor-firebase-*.js` and not in the messaging chunk |
| Lever 2: native-only `FirebaseAuthentication` proxy | removes the auth plugin web implementation's `firebase/auth` surface (popup, redirect, phone/reCAPTCHA, linking) from `vendor-firebase` except what app code still calls | Measured by 5.9 |
| Lever 3: option (b) | removes `signInWithPopup` and `browserPopupRedirectResolver` | Measured by 5.9 |

The persistence cost is intrinsic to R2.1; it cannot be deferred because Firestore must be initialised with its cache before the first read. Task 5.9 applies the levers in order, re-measuring after each, and stops at the first build within budget (3.2). If all three are applied and the Initial_Route still exceeds 250 KB, work stops and the per-chunk numbers are reported; the budget is never raised.

### 3. Smaller initial load (Requirement 3)

#### 3.1 Lazy overlays (`src/App.jsx`)

`LazyTab` already owns the timeout, error boundary, and retry. It gains two optional props so overlays can reuse it without a full-screen spinner:

```jsx
function LazyTab({ loader, label, children, fallback, errorFallback }) {
  // ...attempt / retry / LazyComponent unchanged...
  return (
    <LazyLoadErrorBoundary
      resetKey={attempt}
      fallback={errorFallback ? errorFallback(retry) : <TabLoadError label={label} onRetry={retry} />}
    >
      <Suspense fallback={fallback === undefined ? <TabSkeleton label={label} /> : fallback}>
        {children(LazyComponent)}
      </Suspense>
    </LazyLoadErrorBoundary>
  );
}

/** Overlay variant: nothing while loading (screen stays interactive), a small retry pill on failure. */
function LazyOverlay({ loader, label, children }) {
  return (
    <LazyTab loader={loader} label={label} fallback={null}
      errorFallback={(retry) => <OverlayLoadError label={label} onRetry={retry} />}>
      {children}
    </LazyTab>
  );
}
```

`OverlayLoadError` is a fixed pill above the bottom nav ("Couldn't open {label}" + Retry `Button`), so a failed overlay never blanks the current screen (3.3).

Mount rules (3.2, "not requested until about to be shown"):

| Overlay | Module | Requested when | Notes |
|---|---|---|---|
| `AuthModal` | `./components/AuthModal` | first `openAuthModal()` | A latch (`authModalRequested`) keeps it mounted after first open, and `isOpen` toggles it, so form state survives close/reopen exactly as today (`AuthModal` already returns `null` when `!isOpen`). |
| `SurpriseOverlay` | `./components/SurpriseOverlay` | `surprise` is non-null | (Note: `NeedYouButton` and the comfort flow were removed, and the overlay opens straight on its card with no teaser phase.) Mounted only while a surprise exists. |
| `ProfileMenu` dropdown | `./components/ProfileMenuPanel` | `open === true` | `ProfileMenu.jsx` keeps the avatar trigger, `open`, and outside-click handling; the panel body (`copied`, notification status, sign-out) moves to `ProfileMenuPanel.jsx`. Notification status is fetched in the panel's mount effect, as it is fetched on open today. |
| `CropEditor` | `./CropEditor` (from `CameraSnap`) | `cropMode && sourceFrame` | The Suspense fallback is a `Skeleton` sized to the photo box. Send stays hidden while `cropMode` is true, including during the load, which the existing test (`findByRole('group', { name: /crop shape/i })` + "Send not reachable") already expects. |

The four import factories are module-level constants next to `importSnapGallery`, so `LazyTab`'s `useMemo([loader, attempt])` stays stable.

**Idle prefetch (3.7).** A small helper runs a callback once the browser is idle after first paint:

```js
// src/utils/onIdle.js
/** Runs `cb` when idle; returns a cancel function. */
export function onIdle(cb, { timeout = 2000, fallbackMs = 1500 } = {}) {
  if (typeof window.requestIdleCallback === 'function') {
    const id = window.requestIdleCallback(cb, { timeout });
    return () => window.cancelIdleCallback(id);
  }
  const id = setTimeout(cb, fallbackMs);
  return () => clearTimeout(id);
}
```

| Chunk | Prefetched when | Site |
|---|---|---|
| `AuthModal` | idle after mount while `!authLoading && !user` | `App` effect keyed on the signed-out state |
| `ProfileMenuPanel` | idle after mount, always | `App` effect, once |
| `CropEditor` | idle after the first `capturedImage` of the mount | `CameraSnap` effect (moves into `useCapture` with 7.3) |

Each prefetch calls the same module-level factory with `.catch(() => {})`, so a failure is silent; the later on-demand `importWithTimeout(factory)` hits the module cache when the prefetch succeeded and retries the network when it did not. Nothing is requested during the initial render, so 3.2 and the Initial_Route (3.6) are unaffected.

#### 3.2 Auth bootstrap (`src/firebase.js`)

Current behaviour: `getAuth(app)` uses `[indexedDBLocalPersistence, browserLocalPersistence, browserSessionPersistence]` and registers `browserPopupRedirectResolver`. Sessions are durable across restarts because the WebView's IndexedDB persists. Native Google sign-in goes through `@capacitor-firebase/authentication` with `skipNativeAuth: true`, then `signInWithCredential(auth, …)` on the web SDK; email/password uses `signInWithEmailAndPassword` / `createUserWithEmailAndPassword`. None of those need a popup resolver.

```js
import { initializeAuth, indexedDBLocalPersistence, browserLocalPersistence,
         connectAuthEmulator, onAuthStateChanged } from 'firebase/auth';

// Same durable persistence order as getAuth(); no popup/redirect resolver.
const auth = initializeAuth(app, {
  persistence: [indexedDBLocalPersistence, browserLocalPersistence],
});
```

`browserSessionPersistence` is dropped: it is only ever the third fallback and is not durable, so a WebView with neither IndexedDB nor localStorage would lose the session either way. `initializeAuth` skips unavailable persistences, so Node integration tests fall back to in-memory as they do now. `connectAuthEmulator` is unchanged. Without the resolver, Auth also stops proactively loading the `/__/auth/iframe` on startup, which is a network request the APK never needed.

**Constraints found in the code.**

- `signInWithGoogle` has a browser branch, `signInWithPopup(auth, new GoogleAuthProvider())`. Without a resolver on the instance, that call throws `auth/argument-error`, so the default build keeps it working by passing the resolver explicitly: `signInWithPopup(auth, provider, browserPopupRedirectResolver)` (**option a**). `@firebase/auth` lands in `vendor-firebase` through `manualChunks`, so any reference keeps the popup code in the eager chunk.
- `signInWithGoogle` reaches the native plugin through `import('@capacitor-firebase/authentication')`. That package's `index.js` calls `registerPlugin('FirebaseAuthentication', { web: () => import('./web') })`, and its `web.js` (the lazy `web-*.js` chunk in today's build) imports `getAuth`, `signInWithPopup`, `signInWithRedirect`, `getRedirectResult`, and the phone/reCAPTCHA and account-linking APIs from `firebase/auth`. Rollup keeps those statements because a reachable chunk uses them, and places them in `vendor-firebase` (eager). So dropping our own popup branch alone would not remove the popup code.
- The Google button in `AuthModal` is rendered on every platform today; it is not hidden off-native.

**Automatic fallback (3.6, 3.8).** Task 5.9 builds and runs `npm run size`. While the Initial_Route exceeds 250 KB gzip it applies the next lever, rebuilds, and re-measures:

1. **`manualChunks`: `@firebase/installations` → `vendor-firebase-messaging`.** Only `@firebase/messaging` imports it (FCM is reached through the dynamic `import('firebase/messaging')`), but the `@firebase/` catch-all puts it in the eager chunk. No behaviour change.
2. **Native-only plugin proxy.** Replace the dynamic import with a lazily created `registerPlugin('FirebaseAuthentication')` from `@capacitor/core` (already a dependency), memoized in `firebaseService.js` and created only inside the `isNativePlatform()` branch. On Android, Capacitor routes the call to the same native implementation, so behaviour is identical; the plugin's web implementation leaves the module graph. `@capacitor-firebase/authentication` stays in `package.json` for its native code (`cap sync`).
3. **Option (b): drop browser Google sign-in.** Delete the `signInWithPopup` branch and every `browserPopupRedirectResolver` import, so nothing references it. Off-native, `signInWithGoogle` rejects with "Google sign-in is available in the app." and `AuthModal` renders neither the Google button nor the "or use email" divider while `!Capacitor.isNativePlatform()`; email/password stays. The APK is unaffected: it only uses native Google sign-in.

After lever 3, if the Initial_Route still exceeds 250 KB, work stops and the per-chunk numbers are reported. The budget is not raised.

**As built (note).** Lever 3 is not applied; browser Google popup sign-in stays. The popup is `src/utils/googlePopup.js` (`signInWithPopup`, `GoogleAuthProvider`, `browserPopupRedirectResolver` as named imports), reached by `import('./googlePopup')`, so only those exports are kept from `firebase/auth`. Browser Auth persistence is `[browserLocalPersistence, inMemoryPersistence]` (the SDK's IndexedDB connection closes while the page is hidden and rejects writes); native keeps `[indexedDBLocalPersistence, browserLocalPersistence]`. Other Initial_Route cuts: `re2js` stubbed, the surprise pipeline behind `import('../utils/surpriseLoader')` in `useSurprise`, and `HomeScreenWidget`/`ReactionBar` lazy. Initial_Route 240.1 KB gzip (see `perf-baseline.md`).

### 4. Lighter image rendering (Requirement 4)

Snap `<img>` sites and their attributes:

| Site | `loading` | `decoding` | Layout stability |
|---|---|---|---|
| `HomeScreenWidget` latest snap | `eager` | `async` | Container already has `aspect-ratio` style; add `width={480} height={640}` hints |
| `SnapGallery` tile | `lazy` | `async` | Inside `aspect-[3/4]`; add `width={360} height={480}` |
| `SnapGallery` detail (thumb, then full) | `eager` | `async` | Bounded box `max-h-[45dvh]` shaped by the image's own ratio `r` (measured from the thumbnail's `naturalWidth/naturalHeight` on load, `3/4` until then): `aspect-ratio: r`, `width: min(100%, calc(45dvh * r))`, `object-contain`; replaces `min-h-[10rem] max-h-[45dvh]` with no fixed-height letterbox |
| `SurpriseOverlay` `SurprisePhoto` | `lazy` | `async` | Wrapper gets `aspect-[3/4]` |
| `LoveComposer` attach-photo thumbs | `lazy` | `async` | Already fixed-size squares; add `width`/`height` |
| `CameraSnap` captured photo | `eager` | `async` | Box sized by `previewRatio`/`doodleSize`, unchanged |

All snaps are inline data URLs, so `loading="lazy"` saves decode and paint work rather than network bytes; `decoding="async"` keeps the decode off the main thread during scroll.

Removed transforms (4.4): `hover:scale-105` on gallery tiles, `group-hover:scale-105` on the `HomeScreenWidget` image. Hover feedback on tiles becomes `hover:border-brand-500/50` only.

Blur (4.5, 4.6): only the header and `BottomNav` keep blur, written with Tailwind 3.4's `supports-*` variant so the base is solid:

```jsx
<header className="... bg-ink-950 supports-[backdrop-filter]:bg-ink-950/80 supports-[backdrop-filter]:backdrop-blur-xl">
```

Every other `backdrop-blur*` (modal backdrops, `HomeScreenWidget` pills, gallery reaction badge, toast) and the `backdrop-filter` in `.glass-panel`/`.glass-pill` is removed. Without blur, light translucent fills over a photo lose legibility, so every pill and badge over a photo becomes dark translucent (4.7):

| Overlay on a photo | Today | After |
|---|---|---|
| `HomeScreenWidget` sender pill, caption pill; `CameraSnap` caption pill | `.glass-pill` (`white/10` + blur) | `.glass-pill` redefined as `black / 55%` with `white / 15%` border (6.4) |
| `HomeScreenWidget` time chip, expand button | `bg-black/40` + blur | `bg-black/55 border-white/15` |
| Gallery reaction badge | `bg-black/60` + `backdrop-blur-sm` | `bg-black/55 border-white/15` |

Modal scrims are set by the primitive (section 7): `bg-black/70` by default, `bg-black/90` for the photo viewer (Gallery detail), and transparent for `Sheet anchor="top-end"`. Blur removal does not raise them further.

### 5. Fewer re-renders (Requirement 5)

#### 5.1 Stable props in `App.jsx`

| Prop | Today | After |
|---|---|---|
| `ProfileMenu.onSignOut` | `handleLogout` (new each render) | `useCallback(async () => {...}, [showToast])` |
| `CameraSnap.onSnapSent` | `handleSnapSent` | `useCallback((snap) => {...}, [showToast])` |
| `CameraSnap.onRequestAuth`, `SignInPrompt.onSignIn`, header button | inline `() => setIsAuthModalOpen(true)` | `openAuthModal = useCallback(...)` (also sets the lazy latch) |
| `AuthModal.onClose` / `onAuthSuccess` | inline | `closeAuthModal = useCallback(...)` for both |
| `BottomNav.onSelect` | `setActiveTab` | `selectTab = useCallback((id) => setActiveTab(id), [])` |
| `HomeScreenWidget.onExpand` | inline | `expandToGallery = useCallback(() => setActiveTab('gallery'), [])` |
| `HomeScreenWidget.reactionBar` | new element each render | `useMemo(() => latestSnap ? <ReactionBar .../> : null, [latestSnap?.id, myReaction, partnerReactions, react, reactionPending])` |
| `SnapGallery.onToast` (new, see 10.2) | — | `showToast` (already stable from `useToast`) |

Memo boundaries (5.2): `BottomNav`, `ReactionBar`, and the new `GalleryTile` are wrapped in `React.memo`; `HomeScreenWidget` already is. `CameraSnap` is also wrapped in `React.memo`, which 5.4 requires even though 5.2 does not list it. `useSnapReactions` already memoizes `partnerReactions`; `react` is a stable `useCallback`. `user` from `useAuth` must keep identity between auth events, which the existing hook does.

`GalleryTile({ snap, reactions, onOpen })`: `onOpen` is the existing stable `openSnap`, `formatDate` moves to module scope. `reactionsBySnapId[snap.id]` is a fresh object per listener emission, so tiles re-render on reaction changes; that is a small, bounded cost (≤ 30 tiles) and is left as is.

#### 5.2 `CameraSnap` decomposition

`CameraSnap.jsx` (1,453 lines, 20 `useState`, 8 refs) becomes an orchestrator over hooks and presentational pieces in `src/components/camera/`. State moves as-is; no logic changes.

| Unit | Owns (existing state/refs) | Exposes |
|---|---|---|
| `useCameraStream({ enabled })` | `cameraStatus`, `cameraError`, `facingMode`, `previewRatio`, `streamRef`, `videoRef`, `mountedRef`; mount/re-attach effects | `stopStream`, `startCamera`, `flipCamera` |
| `useCapture({ videoRef, stopStream })` | `capturedImage`, `sourceFrame`, `cropRect`, `cropMode`, `isFlipped`, `isRecropping`, `doodleSize`, `flashEffect`, `canvasRef`, `flashTimerRef` | `acceptPhoto`, `takePhotoNative`, `takePhotoWeb`, `renderEdits`, `applyCrop`, `clearCrop`, `flipPhoto`, `setCropMode`, `retake` |
| `useDoodle({ enabled, doodleSize })` | `drawingMode`, `hasDoodle`, `drawingCanvasRef`, `isDrawing`; native touch-listener effect | `beginStrokeAt`, `extendStrokeTo`, `endStroke`, pointer handlers, `clearDrawing`, `setDrawingMode` |
| `useSendSnap({ user, circleId, onSnapSent, onRequestAuth, compose, reset })` | `isSending`, `securityError`, `caption`, `selectedFilter`, `sendingRef` | `sendSnap`, `setCaption`, `setSelectedFilter` |
| `CameraFrame` | — | Photo box: live `<video>`, native "Open camera" placeholder, error/retry, captured `<img>` + doodle `<canvas>`, flash overlay |
| `EditToolbar` | — | One `IconButton` row: crop, remove crop, flip photo, doodle, clear doodle (11.4) |
| `FilterPicker`, `CaptionField` | — | Presentational; `FilterPicker` is the scrolling chip row (11.4) |
| `CaptureControls` | — | Shutter + switch camera |
| `SendBar` | — | Retake + Send (with progress, 10.3) |

`composeCapturedImage` stays in `CameraSnap` (it reads from capture and doodle) and is passed into `useSendSnap` as `compose`. Accessible names used by the existing tests (`/crop photo/i`, `/send snap/i`, `/retake/i`, `/retry camera/i`, `/open camera/i`, `/switch to rear camera/i`, `/apply crop/i`, `/cancel/i`, alt `Snap`) are kept verbatim, as are the untested existing names "Remove crop and restore the full photo" and "Flip photo horizontally", and the existing `CameraSnap.test.jsx`, `CameraSnap.capture.test.jsx`, and `CameraSnap.native.test.jsx` run unmodified (5.5).

#### 5.3 Render-count test

`src/App.renderCount.test.jsx`:

- `vi.mock('./components/camera/CameraFrame', ...)` with a stub that increments a counter and renders a `<div>`. `CameraFrame` is not memoized, so any `CameraSnap` render increments it.
- Mock `useAuth`, `useCircle`, `useLatestSnap`, `useSurprise`, `useWidgetSync` to fixed values (signed in, in a circle), and `useSnapReactions` / `useToast` with controllable state exposed through `act`.
- Render `<App />` on the camera tab, record the count, then drive reaction changes and `showToast` calls, and assert the count is unchanged. A fast-check variant generates arbitrary sequences of those events (Property 13).

### 6. Design tokens (Requirement 6)

#### 6.1 Type scale (`tailwind.config.js`, `theme.fontSize` left at Tailwind's defaults)

`theme.fontSize` is neither replaced nor extended. Tailwind's default scale already starts at `xs` = 0.75 rem / 1 rem (12 / 16 px) and continues through `9xl`, so every step from `xs` to `4xl` stays available; `SurpriseOverlay` uses `text-4xl` for its emoji glyphs.

| Token | Size / line-height | Replaces |
|---|---|---|
| `text-xs` | 12 / 16 px | `text-[9px]`, `text-[10px]`, `text-[11px]`, `text-xs` |
| `text-sm` … `text-2xl` | 14 / 20 … 24 / 32 px | unchanged |
| `text-3xl`, `text-4xl` | 30 / 36, 36 / 40 px | unchanged (`text-4xl` emoji in `SurpriseOverlay`) |

Sizes are in `rem` so Android font scale (applied to the WebView as text zoom) scales them. The sub-12 px sizes in the app are arbitrary values, not theme steps, so 6.2 is enforced by removing them and by an ESLint `no-restricted-syntax` rule on JSX string literals matching `text-\[(9|10|11)px\]`.

#### 6.2 Radius and shadow

```js
borderRadius: { control: '0.75rem', card: '1.5rem', sheet: '1.75rem', pill: '9999px' },
boxShadow: {
  card: '0 8px 32px 0 rgb(0 0 0 / 0.37)',
  overlay: '0 24px 64px -12px rgb(0 0 0 / 0.6)',
  glow: '0 6px 20px -4px rgb(255 46 143 / 0.35)', // brand-500
},
```

`Card` uses `rounded-card shadow-card`, `Sheet`/`Modal` use `rounded-sheet shadow-overlay`, `Button` uses `rounded-pill` (primary adds `shadow-glow`), inputs and `IconButton` use `rounded-control`.

#### 6.3 `ink-300` / `ink-400` / `ink-500` contrast and roles

Roles after this change:

| Token | Role | Minimum |
|---|---|---|
| `ink-300` | Labels and emphasised secondary text | AA text (4.5:1); visibly lighter than `ink-400` (≥ 1.5:1 against it) |
| `ink-400` | Body, caption, helper, and placeholder text | AA text (4.5:1) |
| `ink-500` | Icons, borders, disabled states only | Non-text (3:1) |

Every `text-ink-500` and `placeholder-ink-500` used for words today moves to `ink-400`: the `App` footer, the Gallery empty-state message, `CircleManager` helper lines, `ProfileMenu` "1 of 2" and helper line, `CropEditor` zoom percentage and hint, `LoveComposer` counters, helper lines, italic placeholders and cancelled-note text, the `AuthModal` "or use email" divider, and every input placeholder. Icon-only uses (`ImageIcon` in the Gallery empty state, `ZoomIn` in `CropEditor`, the `LoveComposer` trash buttons' resting colour) keep `ink-500`.

Backgrounds these tokens actually sit on (from a usage scan of `src/`; none of them is used as a background):

| Background | Effective colour |
|---|---|
| Page `bg-ink-950` | `#000000` |
| Tiles, widget, profile panel `bg-ink-900` | `#0A0A0A` |
| `.glass-panel` (ink-800 @ 78 %) over black | `#101010` |
| `bg-ink-800` | `#141414` |
| `bg-white/5` over glass-panel | `#1C1C1C` |
| `bg-ink-700` | `#232323` |
| `bg-white/10` over glass-panel (worst case) | `#282828` |

New values, neutral hue kept (R = G = B), order kept (`300` > `400` > `500` in lightness):

| Token | Old | New | vs `#000` | vs `#0A0A0A` | vs `#101010` | vs `#141414` | vs `#1C1C1C` | vs `#232323` | vs `#282828` |
|---|---|---|---|---|---|---|---|---|---|
| `ink-300` | `#A3A3A3` | `#BDBDBD` | 11.18 | 10.54 | 10.13 | 9.81 | 9.07 | 8.37 | 7.85 |
| `ink-400` | `#757575` (4.56 … 3.20) | `#999999` | 7.37 | 6.95 | 6.68 | 6.47 | 5.98 | 5.52 | 5.17 |
| `ink-500` | `#4D4D4D` (2.48 … 1.74) | `#7A7A7A` | 4.89 | 4.61 | 4.43 | 4.29 | 3.97 | 3.66 | 3.43 |

Ratios are WCAG 2.x relative-luminance contrast, computed with the sRGB transfer function. Adjacent steps: `ink-300` vs `ink-400` is 1.52:1 (old `#A3A3A3` vs `#999999` would have been 1.13:1, indistinguishable), and `ink-400` vs `ink-500` is 1.51:1, so the three greys stay visibly distinct. `ink-400` is the placeholder colour on `bg-black/40` inputs (≥ 5.98). `ink-500` clears 3:1 on every background, which is what icons, borders, and disabled controls need; disabled text is exempt from 1.4.3 but meets 3:1 anyway. Text over photos (gallery tile footer) sits on a `from-black/80` gradient whose contrast depends on the photo; it is out of scope for the token check and covered by the manual pass.

#### 6.4 Global CSS (`src/index.css`)

```css
@layer base {
  body {
    background-color: theme('colors.ink.950');
    color: theme('colors.ink.50');
    font-family: theme('fontFamily.sans');
  }

  :focus-visible {
    outline: 2px solid theme('colors.brand.400');
    outline-offset: 2px;
  }
  :focus:not(:focus-visible) { outline: none; }

  /* Text fields: one indicator, the brand border. Buttons keep the ring above. */
  input:focus-visible, textarea:focus-visible, select:focus-visible {
    outline: none;
    border-color: theme('colors.brand.500');
  }
}

@layer components {
  /* Shared press feedback for raw touch controls (10.8). */
  .pressable { @apply transition-[opacity,transform] active:opacity-80 motion-safe:active:scale-[0.98]; }
}

/* Left/right safe-area padding (12.15). Each site sets its own base gutter. */
.safe-x {
  padding-left: calc(var(--safe-x-base, 0px) + env(safe-area-inset-left, 0px));
  padding-right: calc(var(--safe-x-base, 0px) + env(safe-area-inset-right, 0px));
}

@media (prefers-reduced-motion: reduce) {
  *, *::before, *::after {
    animation-duration: 0.01ms !important;
    animation-iteration-count: 1 !important;
    transition-duration: 0.01ms !important;
    scroll-behavior: auto !important;
  }
}

.glass-panel {
  background: theme('colors.ink.800 / 78%');
  border: 1px solid theme('colors.white / 8%');
  box-shadow: theme('boxShadow.card');
}
/* Pills over photos: dark translucent now that blur is gone (4.7). */
.glass-pill {
  background: theme('colors.black / 55%');
  border: 1px solid theme('colors.white / 15%');
}
::-webkit-scrollbar-track { background: theme('colors.ink.900 / 50%'); }
::-webkit-scrollbar-thumb { background: theme('colors.brand.500 / 32%'); border-radius: 4px; }
::-webkit-scrollbar-thumb:hover { background: theme('colors.brand.500 / 60%'); }
```

`theme()` with an alpha modifier is supported in Tailwind ≥ 3.3; the project pins `^3.4.3`. A unit test scans `src/index.css` for `#[0-9a-f]{3,8}\b` and `rgba?\(` and fails on any match (6.7). Component-level `focus:outline-none` classes on buttons are removed so the global ring is not suppressed; on inputs, `focus:outline-none focus:border-brand-500` is dropped in favour of the base rule above, so a focused field shows exactly one indicator (6.9). Text inputs match `:focus-visible` for both keyboard and pointer focus in Chromium, so the border appears on tap as well. `brand-400` against `#000` and `brand-500` against `bg-black/40` are well above the 3:1 non-text contrast minimum.

### 7. Shared UI primitives (Requirement 7)

All live in `src/components/ui/` with an `index.js` barrel. No dependencies beyond React and `lucide-react` (already a dependency).

```ts
// Props (JSDoc in source; TypeScript notation here for brevity)
Button:     { variant?: 'primary'|'secondary'|'ghost'|'danger'; size?: 'sm'|'md'|'lg' /* default 'md', section 11 */;
              fullWidth?: boolean|'mobile'; loading?: boolean; disabled?: boolean; icon?: ReactNode;
              type?: 'button'|'submit'; onClick?; children; ...rest }
IconButton: { 'aria-label': string /* required */; icon: ReactNode; variant?: 'ghost'|'solid';
              size?: 'sm'|'md'|'lg' /* default 'md' */; pressed?: boolean /* -> aria-pressed */; onClick?; ...rest }
Card:       { as?: ElementType; padding?: 'md'|'lg'; className?; children }
Modal:      { open: boolean; onClose(): void; labelledBy?: string; label?: string; initialFocusRef?;
              size?: 'sm'|'md'|'lg'; placement?: 'sheet'|'center' /* default 'sheet' */;
              scrim?: 'default'|'photo' /* /70 or /90 */; layer?: 'base'|'top' /* z-50 or z-[60] */;
              panelClassName?: string; children }
Sheet:      { open: boolean; onClose(): void; label: string; anchor?: 'bottom'|'top-end'; children }
Skeleton:   { shape?: 'rect'|'circle'|'text'; width?: string|number; height?: string|number;
              lines?: number; className? }
EmptyState: { icon: ComponentType; title: string; message: string; children?: ReactNode /* between message and action */;
              action?: { label: string; onClick(): void; icon?: ReactNode } }
ToastRegion: { message: string|null }   // section 9
```

Behaviour:

- **`Button`.** Height, padding, and glyph size from the size table in section 11 (never below 44 px), `rounded-pill`, variants: `primary` = brand→blush gradient + `shadow-glow`; `secondary` = `bg-white/10 border-white/15`; `ghost` = transparent, `hover:bg-white/5`; `danger` = `bg-red-500`. `loading` renders a `Loader2` spinner with `aria-hidden`, sets `aria-busy="true"` and `aria-disabled="true"`, and its click handler returns early, so repeated taps are ignored without removing the button from the tab order. `disabled` sets the native attribute. Pressed state: `active:brightness-90 motion-safe:active:scale-[0.97]`.
- **`IconButton`.** Square target from the same size table (44 px minimum) and the same pressed state. A dev-only `console.error` fires if `aria-label` is missing; the unit test asserts it.
- **`Card`.** `bg-ink-900 border border-white/10 rounded-card shadow-card`.
- **`Modal`.** Portal to `document.body`; `role="dialog" aria-modal="true"`; the backdrop closes on tap (a `pointerdown` that starts and ends on the backdrop, so a drag out of a text field does not close it); Escape closes; body scroll locked while open. `placement="sheet"` (default) is the responsive bottom sheet / centred dialog of 11.5; `placement="center"` is a centred dialog at every width. `scrim="default"` is `bg-black/70`; `scrim="photo"` is `bg-black/90`, used only by the Gallery detail viewer. `layer="top"` raises the backdrop to `z-[60]` (used by `SurpriseOverlay`, which must sit above every other overlay); `panelClassName` lets a caller add its own entrance animation (`SurpriseOverlay` keeps `animate-pop-in motion-reduce:animate-none`).
- **`Sheet`.** Same contract as `Modal`. `anchor="bottom"` is a bottom sheet with safe-area padding and the `bg-black/70` scrim; `anchor="top-end"` positions as a dropdown under its trigger (used by `ProfileMenuPanel`, preserving today's dropdown look) over a transparent full-screen backdrop that still closes on tap outside.
- **`Skeleton`.** `aria-hidden="true"`, `bg-white/5`, `motion-safe:animate-pulse`.
- **`EmptyState`.** Icon tile, `text-sm font-bold` title, `text-xs text-ink-400` message, optional `children`, and at most one `Button` (the prop is a single object, so two actions cannot be passed).

| Consumer | Primitive | `placement` / `anchor` | Scrim | Layer |
|---|---|---|---|---|
| `AuthModal` | `Modal size="md"` | `sheet` (responsive) | `/70` | base |
| Gallery detail | `Modal size="lg"` | `center` | `/90` (photo) | base |
| `SurpriseOverlay` | `Modal size="sm"` | `center` | `/70` | top |
| `ProfileMenuPanel` | `Sheet` | `top-end` | transparent | base |

**Dialog history stack** (`src/components/ui/dialogStack.js`, shared by `Modal` and `Sheet`, 7.9–7.11). The Android back button reaches the WebView as `popstate` (13.2), so dialogs close on it:

```js
const stack = [];          // open dialogs, bottom → top: { id, close, regionRef }
let expectedPops = 0;      // popstates caused by our own history.back()

export function pushDialog(entry) {
  stack.push(entry);
  history.pushState({ snapitDialog: entry.id }, '');
}

/** UI-initiated close: consume our own entry exactly once. */
export function popDialogFromUi(id) {
  const i = stack.findIndex((d) => d.id === id);
  if (i === -1) return;
  stack.splice(i, 1);
  expectedPops += 1;
  history.back();
}

let fallbackPop = null;    // App's tab-history handler (13.1)
export function setFallbackPopHandler(fn) { fallbackPop = fn; }

window.addEventListener('popstate', (event) => {
  if (expectedPops > 0) { expectedPops -= 1; return; }   // our own back(); close nothing
  const top = stack.pop();
  if (top) { top.close(); return; }                      // back button: top-most dialog only
  fallbackPop?.(event);                                  // no dialog: tab history
});

export const topDialog = () => stack[stack.length - 1] ?? null;
```

- On open the primitive calls `pushDialog`; `onClose` from Escape, backdrop, a close control, or the parent setting `open` false goes through `popDialogFromUi` before (or, for a parent-driven close, as) the unmount. A `popstate` with no expected pop closes only the top-most dialog, so nested dialogs close one per back press.
- This module owns the only `popstate` listener. When no dialog is open it forwards the event to the handler `App` registers with `setFallbackPopHandler` (section 12), so a back press never both closes a dialog and changes tab.
- `topDialog()` is also the toast host lookup (9.3/9.6, section 9).
- The focus trap, Escape, and focus return are unchanged; history is an additional close path that feeds the same `onClose`.

**Focus trap** (`src/components/ui/useFocusTrap.js`), shared by `Modal` and `Sheet`:

```js
const TABBABLE = 'a[href],button:not([disabled]),input:not([disabled]),select:not([disabled]),' +
  'textarea:not([disabled]),[tabindex]:not([tabindex="-1"])';

export function useFocusTrap(containerRef, { active, onEscape, initialFocusRef }) {
  useEffect(() => {
    if (!active || !containerRef.current) return undefined;
    const container = containerRef.current;
    const opener = document.activeElement;
    const tabbables = () => [...container.querySelectorAll(TABBABLE)]
      .filter((el) => !el.closest('[inert],[aria-hidden="true"]'));

    (initialFocusRef?.current || tabbables()[0] || container).focus();

    const onKeyDown = (e) => {
      if (e.key === 'Escape') { e.stopPropagation(); onEscape?.(); return; }
      if (e.key !== 'Tab') return;
      const items = tabbables();
      if (items.length === 0) { e.preventDefault(); container.focus(); return; }
      const first = items[0], last = items[items.length - 1];
      const inside = container.contains(document.activeElement);
      if (e.shiftKey && (document.activeElement === first || !inside)) { e.preventDefault(); last.focus(); }
      else if (!e.shiftKey && (document.activeElement === last || !inside)) { e.preventDefault(); first.focus(); }
    };
    document.addEventListener('keydown', onKeyDown, true);
    return () => {
      document.removeEventListener('keydown', onKeyDown, true);
      if (opener instanceof HTMLElement && opener.isConnected) opener.focus();
    };
  }, [active, containerRef, onEscape, initialFocusRef]);
}
```

The container has `tabIndex={-1}` so the empty-dialog case still has a focus target. Tabbables are re-queried per keypress because dialog content changes (e.g. `AuthModal` mode switch).

### 8. Consistent screens (Requirement 8)

Migration map:

| Screen | Ad-hoc element today | Primitive |
|---|---|---|
| `App.jsx` | Header "Sign Up / Login" pill, `SignInPrompt` and `TabLoadError` gradient buttons | `Button variant="primary"` |
| | `LoadingState` (spinner), `TabLoading` (spinner) | `Skeleton` layouts (below) |
| | `SignInPrompt` icon + title + text + button | `EmptyState` |
| | Toast `<div>` | `ToastRegion` with `role="status"`, portalled and dialog-hosted (9.3, 9.6, section 9), styled by tokens |
| | `!partnerUid` paragraph under the widget | Removed; the no-partner `EmptyState` replaces it |
| `CameraSnap` | Shutter, Send, Retake, crop/remove crop/flip/doodle/clear doodle pills, retry camera | `IconButton` (shutter, flip camera, crop, remove crop, flip photo, doodle, clear doodle), `Button` (Send, Retake, Retry) |
| | Main panel `glass-panel rounded-3xl` | `Card` |
| `CropEditor` | Apply / Cancel / shape buttons | `Button`, shape group as `Button variant="ghost"` with `aria-pressed` |
| `SnapGallery` | Outer `glass-panel` | `Card` |
| | Clickable tile `<div onClick>` | `GalleryTile` = `<button>` (9.1) |
| | Detail overlay `fixed inset-0 …` | `Modal size="lg" placement="center" scrim="photo"` |
| | Close `X`, Save, Delete, Cancel, confirm Delete | `IconButton aria-label="Close"`, `Button secondary` / `danger` / `ghost` |
| | Loading spinner, empty text block | `Skeleton` grid, `EmptyState` |
| `CircleManager` | Card wrappers, Copy / Join / Create buttons | `Card`, `Button` |
| `LoveComposer` | Wrapper, tab picker, Save buttons | `Card`, `Button variant="ghost"` with `aria-pressed`, `Button primary` |
| `AuthModal` | Hand-built overlay (no backdrop close, no trap) | `Modal` (gains Escape, backdrop close, trap, focus return) |
| | Mode toggle, Google, submit, randomize, show-password | `Button`, `IconButton aria-label="Show password"` |
| `ProfileMenu` / `ProfileMenuPanel` | Dropdown `role="dialog"` div with manual outside-click | `Sheet anchor="top-end"`; trigger is an `IconButton` |
| | Copy invite code, notifications, sign out | `Button` |
| `SurpriseOverlay` | Own overlay (`z-[60]`, `bg-black/85`), own Escape handler, own focus-on-open | `Modal placement="center" layer="top" panelClassName="animate-pop-in motion-reduce:animate-none"` (its Escape effect and focus code are removed; the test's backdrop-click and dismiss-name assertions still hold) |

Skeleton shapes (8.2):

| Loading state | Skeleton |
|---|---|
| Auth/circle bootstrap (`LoadingState`) | One `rounded-card` block `aspect-[3/4] max-w-sm` (shape of the Latest/Camera box); no header bar, because the real header already renders outside `<main>` |
| Archive history (`loading`) | 3/4/5-column grid (section 11.3) of six `aspect-[3/4] rounded-card` rects matching the tile grid |
| Archive detail full image | No skeleton: the thumbnail is shown at once (below) |
| Lazy tab (`TabSkeleton`) | `Card`-shaped block with a title `text` line and three `text` lines |
| Lazy `CropEditor` | `rect` filling the photo box |

Empty states (8.3–8.5), each with exactly one action:

| Condition | Title / message | Action |
|---|---|---|
| Gallery, circle has no snaps (`snaps.length === 0` after load) | "No snaps yet" / "Photos you and your partner send will be kept here." | "Open camera" → `onOpenCamera()` (new prop, `App` passes `useCallback(() => setActiveTab('camera'))`) |
| Latest tab, `!partnerUid` | "Waiting for your partner" / "Share this code so they can join. Their photos will show up here and on your widget." plus the code itself (`circle.inviteCode`, `font-mono tracking-widest text-ink-200`, selectable) | When `typeof navigator.share === 'function'`: "Share invite code" → `navigator.share({ text })`. Otherwise "Copy invite code" → `navigator.clipboard.writeText(code)` + toast "Invite code copied"; on clipboard failure the toast repeats the code |

`EmptyState` gains an optional `children` slot rendered between the message and the action, used here for the code; it still takes at most one action. 8.3 and 8.5 describe the same condition in this app (a circle's archive is empty exactly when it has no snaps), so one `EmptyState` satisfies both. The `!partnerUid` paragraph that `App.jsx` renders under the widget today ("Share your invite code so your partner can join…") is removed, and the `HomeScreenWidget` is not rendered in the no-partner case (its "Waiting for partner" placeholder is kept for the paired-but-no-snap case).

**Gallery detail image (8.6).** The `<img>` renders `fullImage || selectedSnap.imageUrl` from the first frame, so the thumbnail is visible immediately and is swapped for the full image when `loadFullImage` resolves. While `fullImageLoading`, a small pill (`absolute bottom-2 right-2`, `bg-black/55 border-white/15 text-xs`, `Loader2` + "Loading full quality", `role="status"`) sits over the image without blocking it. If the full image fails, the thumbnail stays and the pill becomes "Full quality unavailable". The box sizing is in the section 4 table.

### 9. Accessibility (Requirement 9)

- **Gallery tiles (9.1).** `GalleryTile` renders `<button type="button" className="... aspect-[3/4]">` containing the `<img>`. Alt text: `` `Photo from ${snap.senderName || 'your partner'}, ${getTimeAgo(snap.createdAt)}` `` (reusing `snapModel.getTimeAgo`). The visible footer text gets `aria-hidden` to avoid double announcement. The same alt pattern is applied to the `HomeScreenWidget` image and the detail image.
- **Camera controls (9.2).** Accessible names: shutter "Take photo", native "Open camera" (existing), switch camera "Switch to rear/front camera" (existing), flip photo "Flip photo horizontally" (existing), crop "Crop photo" (existing), remove crop "Remove crop and restore the full photo" (existing), filters: a `role="radiogroup" aria-label="Filter"` of `role="radio"` buttons named by filter label, doodle "Draw on photo" with `aria-pressed`, clear doodle "Clear doodle" (today an unnamed trash icon), send "Send snap" (existing), retake "Retake" (existing).
- **Toast (9.3, 9.6).** `ToastRegion` (`src/components/ui/ToastRegion.jsx`) owns the live region. Two constraints decide where it lives: it must paint above every overlay (`SurpriseOverlay` is `z-[60]`), and Chromium prunes everything outside an open `aria-modal` dialog from the accessibility tree, so a body-level region would be silent to TalkBack while any dialog is open. Choice: **the top-most open dialog hosts the region; otherwise a body-level region does.**
  - No dialog open: `ToastRegion` portals a persistent `<div role="status" aria-live="polite" aria-atomic="true" className="fixed z-[70] …">` to `document.body`, appended as its last child, so it sits above every overlay by both z-index and DOM order.
  - Dialog open: every `Modal`/`Sheet` renders its own empty persistent live region (same attributes, `fixed z-[70]` inside its portal) at mount and registers it as `regionRef` in the dialog stack. `ToastRegion` writes the current message into `topDialog().regionRef` and leaves the body region empty. Because the dialog's region already exists before the toast text arrives, the change is announced; a region created at the same moment as its text would not be.
  - Visual position and styling are identical in both hosts (`.safe-toast-bottom`, centred, tokens), so the move is invisible.
- **Touch targets (9.4).** `Button`/`IconButton` enforce 44 × 44. Remaining raw controls get `min-h-11 min-w-11`: `BottomNav` tabs, `ReactionBar` emoji, `HomeScreenWidget` expand, `ProfileMenu` trigger, `CropEditor` handles (hit area extended with a transparent pseudo-element where the visible handle is smaller).
- **200 % font scale (9.5).** Text containers use `min-h-*` instead of fixed `h-*`; the header subtitle allows wrapping (`text-balance`); `BottomNav` grows in height and `.pb-nav`/`.safe-toast-bottom` derive from a CSS variable `--nav-h` set from the nav's measured height via `ResizeObserver`, so content clearance follows the real bar; the profile panel uses `max-h-[calc(100dvh-5rem)] overflow-y-auto`; nothing uses `whitespace-nowrap` on sentence text. Verified on device in R11.2.
- **Navigation labels at enlarged font (9.5 exception, 12.13).** Labels are `text-xs leading-tight`, one word each, no `truncate`. A `px`/`rem` cap such as `min(0.75rem, 14px)` is not used because WebView text zoom scales both terms, so it would not hold. Instead the same `ResizeObserver` that sets `--nav-h` checks each label (`scrollWidth > clientWidth`, or more than one line); if any label does not fit, the nav sets `data-compact`, and every label switches to `sr-only`, leaving icon-only tabs whose accessible name is still the label. At default font scale at 320 px every label fits (≥ 76 px per tab), so 12.13 holds and the fallback never triggers there.

### 10. Motion and feedback (Requirement 10)

#### 10.1 Tab transition

```jsx
<div key={activeTab} className="motion-safe:animate-tab-in">{/* current tab body */}</div>
```

```js
// tailwind.config.js
animation: { 'tab-in': 'tabIn 180ms cubic-bezier(0.2, 0, 0, 1)' },
keyframes: { tabIn: { '0%': { opacity: '0', transform: 'translateY(4px)' }, '100%': { opacity: '1', transform: 'none' } } },
```

Tabs are already conditionally rendered on `activeTab`, so keying the wrapper does not add any unmount/remount that does not already happen. `motion-safe:` plus the global reduced-motion rule give 10.6.

#### 10.2 Optimistic reaction with rollback (`src/hooks/useSnapReactions.js`)

Two facts from the code shape this. Firestore applies a local write to its cache at once and the `subscribeSnapReactions` listener echoes it before the server acknowledges; with the persistent cache (2.1) a queued write also survives an app restart. And `setSnapReaction` / `clearSnapReaction` wrap the write in `withTimeout` (12 s), whose rejection is a plain `Error` with no `code` and, as its own comment says, does not mean the write was dropped. So a timeout or `unavailable` is "saved locally, not yet synced", and only a server refusal is a real failure.

The hook gains an overlay for the caller's own latest choice, a serialized write loop, and an `onToast` option:

```js
const DEFINITIVE = new Set(['permission-denied', 'not-found', 'invalid-argument']);
export const isDefinitiveFailure = (err) => DEFINITIVE.has(err?.code);

export function useSnapReactions(snapId, circleId, { onToast } = {}) {
  const [server, setServer] = useState({});                 // from the listener
  const [optimistic, setOptimistic] = useState(undefined);  // undefined = none; null = cleared; string = emoji
  const inFlightRef = useRef(false);                        // one write at a time
  const queuedRef = useRef(undefined);                      // latest choice tapped during a write
  // ...subscription unchanged, writes into setServer; a snapId change resets optimistic and both refs;
  // when the listener's value for uid equals the overlay, the overlay is dropped...

  const write = useCallback(async (value) => {
    inFlightRef.current = true;
    setPending(true);
    const snapAtStart = snapId;
    try {
      if (value === null) await clearSnapReaction(snapId);
      else await setSnapReaction(snapId, circleId, value);
      if (stale(snapAtStart)) return;
      setOptimistic(undefined);                             // the listener already holds it
    } catch (err) {
      if (stale(snapAtStart)) return;
      setError(toError(err));
      if (isDefinitiveFailure(err)) {
        queuedRef.current = undefined;
        setOptimistic(undefined);                           // latency compensation reverts → previous value
        onToastRef.current?.('Could not save your reaction. Please try again.');
      } else {
        // Timeout / unavailable: the SDK still holds the write. Keep the overlay until the listener matches.
        onToastRef.current?.("Saved — will sync when you're back online");
      }
    } finally {
      if (!stale(snapAtStart)) {
        inFlightRef.current = false;
        const queued = queuedRef.current;
        queuedRef.current = undefined;
        if (queued !== undefined && queued !== value) write(queued); else setPending(false);
      }
    }
  }, [snapId, circleId]);

  const react = useCallback((emoji) => {
    // ...existing guards...
    const uid = auth.currentUser.uid;
    const shown = optimisticRef.current !== undefined ? optimisticRef.current : (serverRef.current[uid] ?? null);
    const next = shown === emoji ? null : emoji;            // toggle, as today
    setOptimistic(next);                                    // display updates on every tap
    if (inFlightRef.current) { queuedRef.current = next; return; }
    write(next);
  }, [write]);

  const reactions = useMemo(() => {
    if (optimistic === undefined) return server;
    const uid = auth.currentUser?.uid;
    const merged = { ...server };
    if (optimistic === null) delete merged[uid]; else merged[uid] = optimistic;
    return merged;
  }, [server, optimistic]);
  // myReaction / partnerReactions derived from `reactions` as today
}
```

- The bar is never disabled or dimmed for a write (10.3): `App` and `SnapGallery` stop passing `disabled={reactionPending}` to `ReactionBar`. Taps during a write update the display at once and collapse into one queued write of the latest choice ("latest wins"), so at most one write is in flight.
- Rollback on a definitive failure is "drop the overlay": the displayed value becomes whatever the listener holds, and Firestore's latency compensation reverts its own local echo when the server rejects the write, so the display returns to the pre-tap value (10.4, Property 9).
- On a timeout or any other code, the reaction stays displayed and the toast says it will sync (10.7). If the queued write is later rejected by the server, the listener reverts the value; no second toast is shown for that background outcome.
- `stale(snapAtStart)` is true after unmount or a snap change, replacing the old `opRef` check.
- `pending` is still returned (true while a write is in flight) for tests and callers that want it.
- The module comment saying "No optimistic local state" is replaced with the reason the overlay and the write loop exist.
- Toast wiring: `App` passes `{ onToast: showToast }`; `SnapGallery` gains an `onToast` prop that `App` sets to `showToast`, and passes it to its own `useSnapReactions`. `useCircleReactions` stays read-only.

#### 10.3 Send progress (`useSendSnap` / `SendBar`)

`isSending` already exists. Two additions:

- A `sendingRef` checked and set synchronously at the top of `sendSnap`, because two taps inside one React batch both see `isSending === false`. The second call returns immediately.
- `SendBar` renders the Send action as `<Button variant="primary" loading={isSending}>` with label "Sending…", so the spinner, `aria-busy`, and click-blocking come from the primitive (7.1). The accessible name still matches `/send snap/i` when idle, and the existing tests do not assert on the sending label.

#### 10.4 Press feedback on raw controls (10.8)

`Button` and `IconButton` already carry a pressed state (section 7). The raw touch controls that are not primitives (`GalleryTile`, `ReactionBar` emoji, `BottomNav` tabs, the `HomeScreenWidget` expand button) add the shared `.pressable` class from `src/index.css` (6.4): `active:opacity-80 motion-safe:active:scale-[0.98]`. The `ReactionBar` buttons drop their `hover:scale-110` so the two transforms do not fight. Under Reduced_Motion only the opacity change remains (10.6).

### 11. Control sizing and responsive layout (Requirement 12)

**Breakpoints.** `tailwind.config.js` has no `screens` override, so Tailwind's defaults apply: `sm` 640, `md` 768, `lg` 1024 px. Every phone in portrait (320–412 px) is below `sm`; 740×360 landscape and tablets are at `sm` or above. No screens are added; short landscape is targeted by height with the arbitrary variant `[@media(max-height:499px)]:` (Tailwind ≥ 3.4).

#### 11.1 Size tokens (`src/components/ui/sizes.js`)

Tailwind's default spacing already has the steps (`11` = 44 px, `12` = 48 px, `14` = 56 px), so the tokens are one class map rather than a config change:

```js
// src/components/ui/sizes.js
/** One size scale for every control primitive. Heights are minimums so labels can wrap at 200 % font. */
export const CONTROL_SIZES = {
  sm: { button: 'min-h-11 min-w-11 px-4 gap-2 text-sm',     square: 'min-h-11 min-w-11', icon: 18 },
  md: { button: 'min-h-12 min-w-12 px-5 gap-2 text-sm',     square: 'min-h-12 min-w-12', icon: 20 },
  lg: { button: 'min-h-14 min-w-14 px-6 gap-2.5 text-base', square: 'min-h-14 min-w-14', icon: 24 },
};
export const DEFAULT_SIZE = 'md';
export const SHUTTER = { box: 'size-[4.5rem]', icon: 28 }; // 72 px
/** Pixel values behind the classes (Property 15). */
export const CONTROL_MIN_PX = { sm: 44, md: 48, lg: 56, shutter: 72 };
```

| Size | Min height / square | Glyph | Padding (Button) | Used for |
|---|---|---|---|---|
| `sm` | 44 px (`min-h-11`) | 18 px | `px-4` | Header account control, filter chips, camera edit `IconButton`s (crop, remove crop, flip photo, doodle, clear doodle), Copy invite, Randomize, inline secondary actions |
| `md` (default) | 48 px (`min-h-12`) | 20 px | `px-5` | Save in the detail view, detail Cancel/Delete confirm pair, tab picker segments, nav tabs |
| `lg` | 56 px (`min-h-14`) | 24 px | `px-6` | Primary action per screen (12.4) and its pair partner: Retake beside Send snap, `AuthModal` Google beside submit |
| shutter | 72 px (`size-[4.5rem]`) | 28 px | — | Web camera shutter only (was `w-16 h-16`) |

#### 11.2 `Button` / `IconButton` size and width

- `size` selects a row of `CONTROL_SIZES`; an unknown value falls back to `md`. The `icon` element is cloned with `size` from the row and `aria-hidden`, overriding a caller-supplied `size`, so glyphs cannot drift per call site (12.3).
- `fullWidth`: `false` (default, content width), `true` (`w-full`), or `'mobile'` (`w-full sm:w-auto`, 12.6).
- `'mobile'` is used by the primary button of every form, sheet, and dialog: `AuthModal` submit and Google, `CircleManager` Join and Create, and `LoveComposer` "Leave it for her" (today `w-full` at every width).
- The detail view's delete confirmation is a pair, not a single primary: Cancel (`ghost`) and Delete (`danger`) sit in `grid grid-cols-2 gap-2 sm:flex sm:justify-end`, both `md` with `fullWidth="mobile"`, so below `sm` they share one row at equal width (12.6).
- Primary actions at `lg` (12.4): Send snap (`SendBar`), `AuthModal` submit, `EmptyState` action, Join, Create (keeps its neutral `secondary` variant), "Leave it for her". Pair partners share the size: Retake is `lg` beside Send snap, and `AuthModal` Google is `lg` beside submit.
- Gaps (12.5): every row of adjacent controls uses `gap-2` or more instead of `space-x-*`. Rows that need it today: filter chips (`space-x-2 gap-y-1.5`), `AuthModal` and `LoveComposer` segmented controls (`p-1`, `gap-0`/`gap-1`), the camera-error Retry beside its message, and the detail view's Save beside the filter badge.

#### 11.3 Screen layout

| Screen | Today | After |
|---|---|---|
| App root, `index.html` `body` | `min-h-screen` (`100vh`) | `min-h-dvh` |
| Header | Logo + title + account pill (`px-3 py-1.5 text-xs`); subtitle `hidden sm:block` | Account control `Button size="sm" aria-label="Sign Up / Login"` showing "Sign in" below `sm` and "Sign Up / Login" from `sm` (two spans, one `sm:hidden`, one `hidden sm:inline`), so the label fits at 320 px and the accessible name is stable; logo `shrink-0`; title block `min-w-0`, no `truncate`; groups separated by `gap-2`; subtitle also `[@media(max-height:499px)]:hidden` |
| `<main>` | `p-4 md:p-8` | `pt-4 safe-x [--safe-x-base:0.5rem] sm:[--safe-x-base:1rem] md:[--safe-x-base:2rem] md:pt-8`, so phones lose 8 px of gutter per side and the Gallery grid gets the width |
| `BottomNav` | Four `flex-1` tabs, `text-[10px]` labels | Tabs `min-h-12`; labels `text-xs leading-tight` (R6), single words, no `truncate`; ≥ 76 px per tab at 320 px; icon-only fallback at enlarged font (section 9) |
| Latest | Column of `max-w-sm` items; `ReactionBar` overlaid on the photo's bottom edge | Wrapper `w-full max-w-md mx-auto`; the widget card keeps `max-w-sm` but is height-bounded (11.8); `ReactionBar` below the photo (11.8) |
| Camera | Card `max-w-2xl p-5`, box `≤ 24rem` wide | Card `max-w-md p-3 sm:p-5`; `[@media(max-height:499px)]:max-w-2xl` with the side layout (11.4) |
| Circle | `CircleManager` `max-w-md mx-auto` | `LoveComposer` wrapper matches; Join and Create rows `flex-col sm:flex-row gap-2` so the input and its button stack below `sm` |
| Gallery | Card `max-w-4xl p-6`; `grid-cols-2 sm:grid-cols-3 md:grid-cols-4 gap-4`; footer with sender, caption, date | Card `p-2 sm:p-6`; `grid-cols-3 sm:grid-cols-4 lg:grid-cols-5 gap-2 sm:gap-3`; tiles `w-full aspect-[3/4]` from the `1fr` column (the `width`/`height` attributes from 6.1 are intrinsic hints only). Below `sm` a tile is photo-only plus the reaction badge (top-left) and a compact time chip (bottom-right, `bg-black/55 border-white/15 text-xs`, `getTimeAgo(createdAt)` with " ago" dropped and "Just now" shown as "now", e.g. "3d"); the sender name and caption footer is `hidden sm:block`, and the full date stays in the alt text and the detail view. Tiles are about 90 px wide at 320 px (was 80 px with the old padding) |
| Gallery detail | Hand-built overlay `max-w-lg` | `Modal size="lg" placement="center" scrim="photo"` (11.5); thumbnail-first image box bounded by `max-h-[45dvh]` (section 4, 8.6) |
| `AuthModal` | Hand-built overlay `max-w-md` | `Modal size="md"` (11.5); inputs `min-h-11` |

#### 11.4 Camera box

`CAMERA_CHROME_REM = 25` is a fixed guess at everything that is not the photo box. At 740×360 `100dvh − 25rem` is negative, so the box collapses. It is replaced by measured chrome:

- `--header-h` and `--nav-h` are set on `:root` from `ResizeObserver` on the header and `BottomNav` (the same mechanism 9.5 adds for `--nav-h`). `src/index.css` declares fallbacks (`--header-h: 4rem; --nav-h: 4.5rem;`) for the first paint.
- `--controls-h` is set on the camera `Card` from a `ResizeObserver` on the block below the box (edit rows, filters, caption, `CaptureControls`/`SendBar`).
- `--camera-pad` is the fixed vertical padding between header, box, and nav (main top padding `pt-4`, the tab wrapper `py-3`, `Card` `p-3 sm:p-5`): `[--camera-pad:4rem] sm:[--camera-pad:5rem]`, and `3rem` in short landscape where the wrapper becomes `py-1` and the `Card` `p-3`.
- `--camera-box-min` is the floor: `min(45dvh, 30rem)` in portrait, so a long caption or the keyboard never squeezes the photo to a thumbnail, and `10rem` under `[@media(max-height:499px)]:`, where 45 % of a 360 px viewport would push the controls off screen.

```js
// src/components/camera/layout.js
export const MAX_BOX_WIDTH_REM = 24;   // moved from CameraSnap, unchanged
export const MAX_BOX_HEIGHT_REM = 30;  // moved from CameraSnap, unchanged
export const CAMERA_BOX_MIN_REM = 10;  // 160 px: short-landscape floor
export const PORTRAIT_FLOOR_DVH = 45;  // portrait floor = min(45dvh, MAX_BOX_HEIGHT_REM)
export const SHORT_VIEWPORT_PX = 500;  // below this height the short-landscape layout applies

/** CSS for `--camera-box-min`, set on the camera Card (the 10rem variant is a Tailwind class). */
export const CAMERA_BOX_MIN_CSS = `min(${PORTRAIT_FLOOR_DVH}dvh, ${MAX_BOX_HEIGHT_REM}rem)`;

/** CSS height of the box. The bottom safe-area inset is subtracted because `--nav-h` excludes it.
 *  `--camera-controls-h` is 0 when the controls sit beside the box;
 *  `--camera-box-frozen` is set only while the caption input is focused (12.19). */
export const CAMERA_BOX_HEIGHT_CSS =
  `var(--camera-box-frozen, clamp(var(--camera-box-min), calc(100dvh - var(--header-h) - var(--nav-h)` +
  ` - env(safe-area-inset-bottom, 0px) - var(--camera-controls-h) - var(--camera-pad)), ${MAX_BOX_HEIGHT_REM}rem))`;

/** Pure px mirror of the floor. */
export function cameraBoxMin({ viewportH, remPx = 16 }) {
  return viewportH < SHORT_VIEWPORT_PX
    ? CAMERA_BOX_MIN_REM * remPx
    : Math.min((PORTRAIT_FLOOR_DVH / 100) * viewportH, MAX_BOX_HEIGHT_REM * remPx);
}

/** Pure px mirror of CAMERA_BOX_HEIGHT_CSS without the freeze (Property 16). */
export function cameraBoxHeight({ viewportH, headerH, navH, insetBottom = 0, controlsH, padH, minH, maxH }) {
  return Math.min(maxH, Math.max(minH, viewportH - headerH - navH - insetBottom - controlsH - padH));
}
```

The box keeps today's width-from-height approach, because `aspect-ratio` cannot honour both a definite width and a `max-height`:

```js
width: `min(100%, ${MAX_BOX_WIDTH_REM}rem, calc(${CAMERA_BOX_HEIGHT_CSS} * ${boxRatio}))`
```

**Post-capture controls (12.18).** Below the box, in order:

1. `EditToolbar`: one `flex justify-center gap-2` row of `IconButton size="sm"`: Crop (`aria-label="Crop photo"`), Remove crop (only when cropped, "Remove crop and restore the full photo"), Flip photo ("Flip photo horizontally", `pressed={isFlipped}`), Doodle ("Draw on photo", `pressed={drawingMode}`), Clear doodle (only while drawing, "Clear doodle"). The rows are icon-only at every width: five 44 px targets plus four 8 px gaps need 252 px, and at 320 px the Card's content box is 280 px (main `px-2`, Card `p-3`), which leaves no room for a label under each glyph. `title` attributes keep the existing hover hints.
2. While `isRecropping`, a one-line `role="status"` "Updating…" (`text-xs text-ink-400`). The old hint "Cropping or flipping clears any doodle. “Full photo” brings the whole frame back." is removed. Instead, the first time per app session that crop, remove crop, or flip is applied while `hasDoodle` is true, `CameraSnap` calls a new `onToast` prop (`App` passes the stable `showToast`) with "Cropping or flipping clears your doodle"; a module-level flag keeps it to once.
3. `FilterPicker`: `role="radiogroup" aria-label="Filter"`, a single row `flex gap-2 overflow-x-auto overscroll-x-contain snap-x snap-mandatory [scrollbar-width:none]` of `shrink-0 snap-start` chips (`min-h-11`), with an edge fade from `[mask-image:linear-gradient(to_right,transparent,black_1rem,black_calc(100%-1rem),transparent)]` applied only while the row overflows (`data-overflow` set by a `ResizeObserver`). The four current presets fit at 320 px, so the scroller is a guarantee rather than the normal case. The row scrolls; the page does not (12.7).
4. `CaptionField`.
5. `SendBar` (Retake + Send snap, both `lg`), the only sticky element: `sticky bottom-[var(--nav-h)] [html[data-kb-open]_&]:bottom-0 z-10 -mx-3 px-3 sm:-mx-5 sm:px-5 py-2 bg-ink-900 border-t border-white/10`, so Send stays visible at the bottom of the camera card above the nav even when the controls are taller than the viewport (12.10). Under the short-landscape variant it is `static` at the end of the side column, which is pinned in view while the edit rows scroll. At default font scale nothing scrolls; at enlarged font scales the header, nav, and controls grow, the box sits on its floor, and the camera card scrolls vertically while Send stays visible (12.10).

**Caption focus freeze (12.19).** On the caption input's `focus`, `CameraSnap` reads the box's current `getBoundingClientRect().height` and sets `--camera-box-frozen: <px>` on the Card; on `blur` it removes the property. While set, neither the keyboard shrinking `dvh` nor `--controls-h` changing can relayout the box; the 11.6 hook still scrolls the caption into view.

**Short landscape (12.11).** Under `[@media(max-height:499px)]:` the `Card` becomes `flex-row gap-4`: the box on the left, and on the right a column whose edit rows (toolbar, status, filters, caption) scroll in an `overflow-y-auto` region while `CaptureControls`/`SendBar` stay pinned at its end. The `Card` sets `[--camera-controls-h:var(--controls-h)] [@media(max-height:499px)]:[--camera-controls-h:0px]`, since the controls no longer stack under the box. At 740×360 that leaves about 360 − 65 (header) − 64 (nav) − 48 (pad) ≈ 183 px for the box, above the 160 px floor. `CropEditor`, which replaces the box, swaps its `100dvh − 27rem` term (negative below 432 px tall) for the same clamp, and its Apply/Cancel row moves beside the frame under the same variant.

#### 11.5 `Modal` / `Sheet` responsive switch

| | Below `sm` | `sm` and up |
|---|---|---|
| `Modal placement="sheet"` (default; `AuthModal`) | Backdrop `flex items-end`; panel `w-full rounded-t-sheet`, bottom padding `env(safe-area-inset-bottom)`, left/right padding `.safe-x` | Backdrop `sm:items-center sm:p-4`; panel `sm:rounded-sheet` and `sm:max-w-sm` / `md` / `lg` per `size` |
| `Modal placement="center"` (`SurpriseOverlay`, Gallery detail) | Backdrop `flex items-center justify-center p-4 safe-x`; panel `w-full rounded-sheet max-w-sm` / `md` / `lg` per `size` | Same |
| `Sheet anchor="bottom"` | Same as `Modal` below `sm` | Centred dialog, `sm:max-w-md` |
| `Sheet anchor="top-end"` | Dropdown under its trigger at every width, `w-[min(20rem,calc(100vw-2rem))]`, max height from 9.5 | Same |

Both panels use `max-h-[calc(100dvh-var(--kb-inset,0px)-1rem)] overflow-y-auto overscroll-contain`, and the backdrop adds `pb-[var(--kb-inset,0px)]`, so a dialog with a focused input sits above the keyboard and scrolls internally (12.12, 12.14). The focus trap, Escape, and backdrop behaviour from section 7 are unchanged.

#### 11.6 Keyboard handling (`src/hooks/useVisualViewportInset.js`)

`@capacitor/keyboard` is not installed and is not added (D5).

**Resize mode (12.14).** The `MainActivity` entry in `AndroidManifest.xml` sets no `windowSoftInputMode` today, so the system picks pan or resize per window. It gains `android:windowSoftInputMode="adjustResize"`. This is effective under Capacitor 8.5's edge-to-edge handling, checked in `@capacitor/android`'s `SystemBars` plugin (default `insetsHandling: "css"`, which `capacitor.config.json` does not override):

- `targetSdkVersion` is 36, so Android 15+ enforces edge-to-edge and does not resize the window itself. `SystemBars` installs a `WindowInsets` listener on the WebView's parent that, on API 35+, sets bottom padding to the IME inset while the keyboard is visible, so the WebView shrinks. `adjustResize` keeps the system from also panning the window, so the two cannot stack.
- On API 24–34 Capacitor does not call `setDecorFitsSystemWindows(false)`; the window fits system windows and `adjustResize` resizes it. `SystemBars` also has an inset pass-through path on these versions (WebView ≥ 140 with `viewport-fit=cover`, which `index.html` sets) that pads by the IME inset; the device pass checks that the keyboard gap is not doubled there (Risks).

So the WebView resizes on every supported version and the hook's resize path (drop against `baseline`) is the one that fires on the device. The `--kb-inset` path stays for runtimes that do not resize (desktop and mobile browsers, `insetsHandling: "disable"`). The hook covers both cases:

```js
/** Pure: px the keyboard covers when the layout viewport did not resize. */
export function keyboardInset({ innerHeight, vvHeight, vvOffsetTop }) {
  return Math.max(0, Math.round(innerHeight - vvHeight - vvOffsetTop));
}

export function useVisualViewportInset() {
  useEffect(() => {
    const vv = window.visualViewport;
    const root = document.documentElement;
    if (!vv) { root.style.setProperty('--kb-inset', '0px'); return undefined; }
    let baseline = window.innerHeight;   // tallest innerHeight at the current width
    let width = window.innerWidth;
    let frame = 0;
    const update = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        if (window.innerWidth !== width) { width = window.innerWidth; baseline = window.innerHeight; }
        baseline = Math.max(baseline, window.innerHeight);
        const inset = keyboardInset({ innerHeight: window.innerHeight, vvHeight: vv.height, vvOffsetTop: vv.offsetTop });
        const el = document.activeElement;
        const typing = el instanceof HTMLElement && el.matches('input, textarea, [contenteditable="true"]');
        const open = typing && (inset > 80 || baseline - window.innerHeight > 150);
        root.style.setProperty('--kb-inset', `${inset}px`);
        root.toggleAttribute('data-kb-open', open);
        if (open && el.getBoundingClientRect().bottom > vv.offsetTop + vv.height - 8) {
          el.scrollIntoView({ block: 'center' });
        }
      });
    };
    vv.addEventListener('resize', update);
    vv.addEventListener('scroll', update);
    document.addEventListener('focusin', update);
    update();
    return () => {
      cancelAnimationFrame(frame);
      vv.removeEventListener('resize', update);
      vv.removeEventListener('scroll', update);
      document.removeEventListener('focusin', update);
    };
  }, []);
}
```

- Non-resizing WebView: `innerHeight` stays, `visualViewport.height` shrinks, and `--kb-inset` is the covered height. Resizing WebView: `dvh` already shrinks, `--kb-inset` is 0, and the drop against `baseline` marks the keyboard open. The 80/150 px thresholds ignore URL-bar and pinch-zoom noise; `typing` keeps a rotation from reading as a keyboard.
- `App` calls the hook once. `BottomNav` adds `[html[data-kb-open]_&]:hidden`, so the nav never covers a focused field (caption, join code, `LoveComposer`, sign-in).
- Without `visualViewport`, `--kb-inset` is 0 and behaviour is today's.

#### 11.7 Removing `vh`

| Site | Today | After |
|---|---|---|
| `index.html` `body` | `min-h-screen` | `min-h-dvh` |
| `App.jsx` root | `min-h-screen` | `min-h-dvh` |
| `SurpriseOverlay` `SurprisePhoto` | `max-h-[45vh]` | `max-h-[45dvh]` |
| `CameraSnap` box | `calc((100dvh - 25rem) * r)` | 11.4 |
| `CropEditor` frame | `calc((100dvh - 27rem) * r)` | 11.4 clamp |

`SnapGallery` already uses `dvh`. Comments in `CameraSnap` and `SnapGallery` that mention `100vh` explain why `dvh` is used and stay; the scan test strips comments before matching.

#### 11.8 Latest view: bounded photo, reaction bar below (12.16, 12.17)

The Latest photo is height-bounded with the same clamp shape as the camera box, so the reaction bar under it stays on screen in landscape:

```js
// src/components/camera/layout.js (shared)
export const LATEST_BOX_MAX_REM = 32;  // max-w-sm (24rem) at 3:4
export const LATEST_BOX_HEIGHT_CSS =
  `clamp(${CAMERA_BOX_MIN_REM}rem, calc(100dvh - var(--header-h) - var(--nav-h)` +
  ` - var(--latest-below-h) - var(--latest-pad)), ${LATEST_BOX_MAX_REM}rem)`;
```

- `HomeScreenWidget` at `size="large"` takes `width: min(100%, 24rem, calc(LATEST_BOX_HEIGHT_CSS * boxRatio))` instead of `w-full max-w-sm`, keeping its `aspect-ratio` from the measured image.
- The Latest wrapper sets `[--latest-below-h:4rem]` (one 44 px reaction row plus `gap-3`) and `[--latest-pad:3rem]` (main `pt-4` + wrapper `py-6` minus the overlap with the nav clearance) and `[@media(max-height:499px)]:[--latest-pad:2rem]` with `py-3`.
- `HomeScreenWidget` renders `reactionBar` after the photo box in a `flex flex-col items-center gap-3` wrapper instead of absolutely positioned over the photo's bottom edge. The photo box keeps `overflow-hidden`; the bar is outside it, so its 44 px targets (12.4) never cover the photo. The caption pill's offset is always `bottom-3` (the `bottom-12` used to clear the overlaid bar is removed).
- (Note: `NeedYouButton` was removed; the Lovebox inbox "Little things" sits below the bar and may scroll in short landscape; the bar itself does not.)

#### 11.9 Left/right safe-area insets (12.15)

Landscape cutouts sit on the left or right edge. `.safe-x` (6.4) adds `env(safe-area-inset-left/right)` to a per-site base gutter:

| Site | Base gutter |
|---|---|
| Header | `[--safe-x-base:1rem]` (replaces `px-4`) |
| `<main>` | `0.5rem` / `sm:1rem` / `md:2rem` (11.3) |
| `BottomNav` `ul` | `[--safe-x-base:0.5rem]` (replaces `px-2`) |
| Toast region | centred; `max-w-[calc(100%-2rem-env(safe-area-inset-left,0px)-env(safe-area-inset-right,0px))]` |
| Bottom sheets and centred `Modal` backdrops | `.safe-x` on the panel (sheet) or backdrop (centred), base `0px` / `1rem` |

On a device without cutouts every inset is 0, so the layout matches today's gutters except the intentional `<main>` change.

### 12. Navigation and feedback resilience (Requirement 13)

#### 12.1 Hardware back reaches the WebView (`MainActivity.java`, 13.2)

`MainActivity` extends Capacitor's `BridgeActivity` and `@capacitor/app` is not installed. Capacitor core registers no back handler of its own (only the App plugin does), so today the back button finishes the activity whatever the in-app state, and no `history` entry the web layer pushes is ever consumed. Adding `@capacitor/app` would be a new runtime dependency (D5), so `MainActivity` registers its own callback after `super.onCreate`:

```java
getOnBackPressedDispatcher().addCallback(this, new OnBackPressedCallback(true) {
    @Override
    public void handleOnBackPressed() {
        WebView webView = getBridge() != null ? getBridge().getWebView() : null;
        if (webView != null && webView.canGoBack()) {
            webView.goBack();              // fires popstate for same-document entries
            return;
        }
        setEnabled(false);                 // nothing left in WebView history: default exit
        getOnBackPressedDispatcher().onBackPressed();
        setEnabled(true);
    }
});
```

`OnBackPressedDispatcher` comes with `androidx.activity`, already on the classpath through AppCompat, and also serves Android 14+ predictive back. `history.pushState` entries are same-document, so `goBack()` never reloads the page.

`@capacitor/app` registers its own back callback, which would compete with this one. `src/nativeDeps.guard.test.js` reads `package.json` and fails if `@capacitor/app` appears in `dependencies` or `devDependencies`, with the message "`@capacitor/app` adds a back handler that competes with the OnBackPressedCallback in MainActivity.java (13.2); remove that callback first or do not add the plugin."

#### 12.2 Tab history (`App.jsx`, 13.1)

Tab history is kept one entry deep, so back from any non-Camera tab lands on Camera and back from Camera exits:

```js
const activeTabRef = useRef(INITIAL_TAB);
activeTabRef.current = activeTab;

const selectTab = useCallback((id) => {
  const current = activeTabRef.current;
  if (current === id) return;
  if (current === 'camera') history.pushState({ snapitTab: id }, '');  // leaving Camera: one entry
  else if (id === 'camera') history.back();                            // back to Camera: consume it
  else history.replaceState({ snapitTab: id }, '');                    // between other tabs: no new entry
  setActiveTab(id);
}, []);

useEffect(() => {
  // Only reached when no dialog is open (dialogStack forwards it, section 7).
  setFallbackPopHandler(() => setActiveTab('camera'));
  return () => setFallbackPopHandler(null);
}, []);
```

- The `history.back()` from selecting Camera produces a `popstate` that the fallback handler answers with `setActiveTab('camera')`, which is already the state, so no flag is needed.
- `expandToGallery` goes through `selectTab`. `BottomNav.onSelect` already receives `selectTab` (5.1).
- If the bottom nav disappears (sign-out, leaving the circle) while a tab entry exists, at most one extra back press is spent consuming it.
- Dialog entries (section 7) stack above the tab entry, so back closes dialogs first, then returns to Camera, then exits.

#### 12.3 Offline and reconnecting banner (`src/hooks/useOnlineStatus.js`, `src/hooks/useConnectionBanner.js`, 13.3, 13.4)

**Why the listeners need metadata changes.** `useLatestSnap` exposes `fromServer` (`!snapshot.metadata.fromCache`), but `subscribeLatestSnap` registers `onSnapshot` without `includeMetadataChanges`, so after a warm reopen the SDK delivers the cached snapshot (`fromCache: true`) and then raises nothing when the server confirms unchanged data. `fromServer` can stay false indefinitely while fully online, so neither a staleness banner nor `useWidgetSync`'s `replaceNewer` can rely on it today.

**Listener change (13.4, `firebaseService.js`).** Both `subscribeLatestSnap` and `subscribeSnapHistory` subscribe with `onSnapshot(q, { includeMetadataChanges: true }, next, fail)`.

- Latest: the callback stays `(snap, error, meta)` and `meta` gains fields: `{ fromServer, fromCache, hasPendingWrites }` from `snapshot.metadata`.
- History: the callback becomes `(snaps, error, meta)` with `meta = { fromCache, hasPendingWrites }`; `SnapGallery` ignores the third argument. A metadata-only snapshot (`snapshot.docChanges().length === 0` after the first delivery; `docChanges()` excludes metadata-only changes by default) re-delivers the same `lastSnaps` array reference, so `setSnaps`, `setLoading(false)`, and `setHistoryError(null)` all bail out and the grid does not re-render.
- Metadata changes are not billed reads, so 2.4 is unaffected.

**Dedupe (`useLatestSnap`).** The client SDK exposes no public `updateTime` on a `DocumentSnapshot`, and snaps are never updated in place (there is no `updateDoc` on `snaps`; edits are delete + new snap), so a snap version is identified by `id` + `createdAt` time. On each delivery the hook keeps the previous `snap` object when that key is unchanged (`setSnap((prev) => sameVersion(prev, next) ? prev : next)`), and sets `fromServer`, `fromCache` only when they change. Results:

- A metadata-only callback that changes nothing the hook exposes (repeated `fromCache`, a `hasPendingWrites` flip) causes no re-render and no widget sync.
- The cache → server transition flips `fromServer` to true once, so `useWidgetSync` runs exactly one sync with `replaceNewer: true` for that transition. That sync is the intended server confirmation (it replaces a widget photo the partner has deleted since); it is not a duplicate. A server-confirmed `null` now actually arrives on warm reopen, so `useWidgetSync`'s existing clear-on-server-null path becomes reachable as designed.
- The hook additionally returns `fromCache`: true only when the most recent delivery was cache-sourced; false before the first delivery and whenever no listener is running (no circle, no partner).

**Banner (13.3).** `useOnlineStatus` is below. A small hook `useConnectionBanner({ online, listening, fromCache })` in `src/hooks/useConnectionBanner.js` returns `'offline'`, `'reconnecting'`, or `null`:

- `!online` → `'offline'` ("Offline — showing saved photos").
- `online && listening && fromCache` continuously for ≥ 5 s → `'reconnecting'` ("Reconnecting — showing saved photos"). The 5 s timer starts on the first cache-sourced delivery and is cleared by any server-sourced delivery, by the listener stopping, or by unmount. `listening` is true while `useLatestSnap` has an active subscription (circle and partner known).
- Otherwise `null`; a server snapshot hides the banner at once.

The 5 s grace means a normal warm open, where the server confirms within a second or two, never shows the banner.

```js
export function useOnlineStatus() {
  const [online, setOnline] = useState(() => typeof navigator === 'undefined' || navigator.onLine !== false);
  useEffect(() => {
    const up = () => setOnline(true);
    const down = () => setOnline(false);
    window.addEventListener('online', up);
    window.addEventListener('offline', down);
    return () => { window.removeEventListener('online', up); window.removeEventListener('offline', down); };
  }, []);
  return online;
}
```

`App` renders, at the top of `<main>` while the banner state is non-null, `<div role="status" className="mx-auto max-w-md mb-3 flex items-center gap-2 px-3 py-2 rounded-control bg-amber-500/10 border border-amber-500/30 text-amber-300 text-xs">` with a `WifiOff` icon (`aria-hidden`) and the text for the state. It is in flow, not an overlay, so nothing is covered, and it unmounts when the state returns to `null`.

---

## Data Models

**No Firestore schema change (D3).** Documents, fields, indexes (`firestore.indexes.json`), and `firestore.rules` are unchanged.

| Document | Field | Before | After |
|---|---|---|---|
| `snaps/{id}` | `thumbData` | `data:image/jpeg;base64,…` ≤ 96 KB decoded | `data:image/webp;base64,…` ≤ 48 KB, or `data:image/jpeg;base64,…` ≤ 48 KB when the probe is false or `THUMB_FORMAT === 'jpeg'` |
| `snapImages/{id}` | full image | `data:image/jpeg;base64,…` ≤ 640 KB | `data:image/webp` or `data:image/jpeg`, ≤ 400 KB |

Older snaps keep their JPEG payloads and sizes until retention removes them. Readers treat the field as an opaque `data:image/*` URL.

**Native widget cache.** SharedPreferences keys and `widget_snap.jpg` unchanged; the file may now hold WebP bytes.

**Read freshness (2.6).** `localStorage` keys `snapit.loveRead.<circleId>.<queryKey>` (`loveNotes`, `loveNotes.author.<uid>`, `memories`) hold the epoch-ms time of the last server-sourced read of that query. Client-only; nothing in Firestore changes.

<a id="baseline-record"></a>
**Baseline record** (`.kiro/specs/snapit-perf-ux-polish/perf-baseline.md`): one Markdown table per measurement point (`before`, `after`), with the raw JSON underneath.

```json
{
  "point": "before",
  "initialGzip": 0,
  "totalGzip": 0,
  "rows": [{ "name": "vendor-firebase-XXXX.js", "raw": 0, "gzip": 0, "initial": true }],
  "bytesPerSnap": { "sample": 0, "thumbAvg": 0, "fullAvg": 0 },
  "readsPerOpen": { "coldCache": 0, "warmCache": 0, "method": "" }
}
```

`bytesPerSnap` is `estimateBase64Bytes` averaged over the circle's retained snaps. `readsPerOpen` is measured on one device with the Firebase console Usage tab (or server-sourced `docChanges()` counts in a debug build), for an open after clearing app data (cold) and a reopen within 30 minutes (warm). The measuring scripts are throwaway and live outside the repository.

---

## Correctness Properties

*A property is a characteristic that should hold across all valid executions. Each one below is implemented as a single property-based test.*

### Property 1: Encoder never exceeds its cap

*For any* source dimensions (1–8000 px per side), any tier (`thumb`, `full`), any output MIME (`image/webp`, `image/jpeg`), and any simulated encoder whose output size is an arbitrary non-increasing function of quality and scale, `encodeToTarget` either resolves with `bytes <= targetBytes` and `dimensions` within the tier's longest-edge limit, or rejects; it never resolves above the cap.

**Validates: Requirements 2.7, 2.8**

### Property 2: Output MIME is WebP exactly when the probe is true

*For any* probe result and any `THUMB_FORMAT` value, `outputMimeFor('full')` is `image/webp` iff the probe is true, and `outputMimeFor('thumb')` is `image/webp` iff the probe is true and `THUMB_FORMAT !== 'jpeg'`; otherwise `image/jpeg`.

**Validates: Requirements 2.6, 2.10**

### Property 3: The WebP probe runs at most once

*For any* number of calls to `supportsWebpEncode` (and `makeSnapPayload`) after a reset, the canvas factory is invoked at most once and every call returns the same value.

**Validates: Requirements 2.6**

### Property 4: History limit never exceeds `SNAP_QUOTA`

*For any* `limitN` (including `NaN`, `±Infinity`, negatives, zero, fractions, and values above 30), `clampHistoryLimit(limitN)` is an integer in `[1, SNAP_QUOTA]`, and the `limit()` passed to the query in both `subscribeSnapHistory` and `fetchRecentSnaps` equals it.

**Validates: Requirements 2.5**

### Property 5: Size_Check classifies initial vs lazy exactly

*For any* generated `index.html` containing an arbitrary mix of `<script src>`, `<link rel="modulepreload">`, `<link rel="stylesheet">`, unrelated `<link>` tags (`icon`, `preconnect`), attribute orders, and quote styles, and any set of asset files, `parseInitialAssets` returns exactly the basenames referenced by the three eager forms; `measure` marks those rows `initial`, `initialGzip` equals the sum of their gzip sizes, and `totalGzip` equals the sum over all `.js`/`.css` rows.

**Validates: Requirements 1.2, 1.3, 1.5**

### Property 6: Size_Check exit code matches the budgets

*For any* `initialGzip` and `totalGzip`, `exitCodeFor` returns non-zero iff `initialGzip > 250 KB` or `totalGzip > 600 KB`.

**Validates: Requirements 1.4**

### Property 7: Saved file MIME and extension match the payload

*For any* data URL whose MIME is in {jpeg, webp, png} (any letter case), `mimeOfDataUrl` returns that MIME and `snapFileName` ends with its extension; for any other or malformed input it returns `image/jpeg` / `.jpg`. The Java `mimeTypeOf`/`extensionFor` pair agrees with the JS pair on the same generated inputs (harness).

**Validates: Requirements 2.11**

### Property 8: Widget cache stores WebP bytes verbatim

*For any* sequence of JPEG and WebP thumbnail payloads with injected fetch and commit failures, the existing atomicity and idempotence invariants hold, and after each committed WebP payload the cached file's bytes equal the base64-decoded payload exactly.

**Validates: Requirements 2.9**

### Property 9: Optimistic reaction settles to the server outcome

*For any* initial server reaction map, any sequence of tap emojis (including taps issued while a write is in flight), and any write outcome per write (resolve, definitive reject with `permission-denied`/`not-found`/`invalid-argument`, or non-definitive reject: timeout without a code or `unavailable`): the displayed `myReaction` equals the toggled value immediately after every tap; the `ReactionBar` is never disabled by a write; at most one write is in flight at any time and the last write issued carries the latest choice; after a definitive reject the display equals the listener's (pre-tap) value and `onToast` receives the failure message exactly once; after a non-definitive reject the display keeps the chosen value and `onToast` receives "Saved — will sync when you're back online" exactly once.

**Validates: Requirements 10.3, 10.4, 10.7**

### Property 10: Every token text/background pair meets AA

*For any* pair in the declared usage matrix (the seven backgrounds in 6.3, with alpha surfaces composited over their real base), the WCAG 2.x contrast ratio computed from `tailwind.config.js` values is ≥ 4.5 for the text tokens `ink-300` and `ink-400` and ≥ 3 for the non-text token `ink-500`; and `ink-300` against `ink-400` is ≥ 1.5.

**Validates: Requirements 6.4, 6.8**

### Property 11: Focus trap keeps focus inside

*For any* dialog with 0–8 tabbable children (some disabled) and *any* sequence of Tab and Shift+Tab presses, `document.activeElement` is always inside the dialog container.

**Validates: Requirements 7.4**

### Property 12: Closing returns focus to the opener

*For any* opener element and any close path (Escape, backdrop tap, close button, `open` set false), after the `Modal` or `Sheet` closes, focus is on the opener if it is still connected.

**Validates: Requirements 7.5**

### Property 13: Camera does not re-render on reaction or toast changes

*For any* sequence of reaction-state and toast-state changes in `App` while the camera tab is active, the `CameraSnap` render count does not change.

**Validates: Requirements 5.1, 5.2, 5.4**

### Property 14: A loading Button ignores every tap

*For any* number of clicks on a `Button` with `loading` (or `disabled`), `onClick` is called zero times; and *for any* number of `sendSnap` invocations issued before the first settles, `publishSnap` is called once.

**Validates: Requirements 7.1, 10.5**

### Property 15: Control sizes match the size table

*For any* `Button` or `IconButton` size (`sm`, `md`, `lg`, or omitted) and variant, the rendered min height is ≥ 44 px and matches the size table: the element carries exactly one `min-h-N` class, N × 4 px (Tailwind's spacing scale) equals `CONTROL_MIN_PX` for that size (omitted = `md`), and the icon glyph renders at that size's glyph px.

**Validates: Requirements 12.1, 12.2, 12.3**

### Property 16: Camera box fits the viewport

*For any* viewport height (300–1400 px) and header, nav, bottom safe-area inset, controls, and padding heights (with controls 0 and the short padding whenever the viewport is below 500 px), with `minH = cameraBoxMin({ viewportH })` (160 px below 500 px, otherwise `min(0.45 × viewportH, 480)`), `cameraBoxHeight` returns a value in `[minH, maxH]`; whenever the viewport minus that chrome is at least `minH`, the box height plus the chrome is ≤ the viewport height; and in portrait the box is never shorter than `min(0.45 × viewportH, 480)`.

**Validates: Requirements 12.10, 12.11**

### Property 17: Back closes the top-most dialog, and UI closes consume exactly one entry

*For any* sequence of operations over up to four dialogs (open, UI close of any open dialog, and back presses as `popstate`), the dialog stack after each step matches a reference stack model: a back press with no pending self-caused pop closes exactly the top-most open dialog (or, when none is open, calls the fallback handler once); every UI close calls `history.back()` exactly once and its resulting `popstate` closes nothing; and the number of dialog history entries equals the number of open dialogs.

**Validates: Requirements 7.9, 7.10, 7.11, 13.1**

---

## Error Handling

| Failure | Handling | User sees |
|---|---|---|
| IndexedDB missing | Memory cache chosen up front | Nothing |
| Persistent cache init throws synchronously | `catch` → one `console.warn` → `memoryLocalCache` | Nothing |
| Persistent cache fails asynchronously (quota, lock, corruption) | SDK falls back to memory and logs | Nothing; app works, warm reopen just costs more reads |
| `initializeFirestore` called twice (HMR) | `failed-precondition` → `getFirestore(app)` | Nothing |
| `getDocsFromCache` throws or is empty | Falls through to `getDocs` with the existing timeout | Unchanged |
| `loveService` freshness key missing, older than 30 min, or `localStorage` unavailable | Server `getDocs`; the time is recorded only for a server-sourced result | Unchanged |
| `getDocFromCache` misses for a note body | `getDoc` from the server, as today | Unchanged |
| WebP probe throws | Treated as unsupported → JPEG | Nothing |
| Encoder cannot reach cap | Rejects with measured vs allowed size (unchanged message) | Existing send error |
| Native save with unknown MIME | `image/jpeg` / `.jpg` default | Saved as today |
| Lazy chunk fails or exceeds 10 s | `LazyLoadErrorBoundary` → `TabLoadError` (tabs) or `OverlayLoadError` pill (overlays); retry recreates the lazy component | Current screen stays; "Couldn't open …" + Retry |
| Reaction write rejected with `permission-denied` / `not-found` / `invalid-argument` | Overlay dropped, queued write discarded, `error` set, `onToast` | Reaction reverts; "Could not save your reaction. Please try again." |
| Reaction write times out or fails with `unavailable` (or any other code) | Overlay kept until the listener matches; the SDK keeps the queued write (persisted) | Reaction stays; "Saved — will sync when you're back online" |
| Snap changes during a reaction write | `stale(snapAtStart)` → result ignored, refs reset | Nothing |
| Back pressed with a dialog open | `dialogStack` closes the top-most dialog only | That dialog closes |
| Back pressed on a non-Camera tab | Fallback pop handler → `setActiveTab('camera')` | Camera tab |
| Back pressed on Camera with nothing open | `canGoBack()` false → callback disabled → default | App exits |
| Device offline | `useOnlineStatus` false | "Offline — showing saved photos" banner until `online` |
| Online, but the latest-snap listener stays cache-sourced ≥ 5 s | `useConnectionBanner` → `'reconnecting'` | "Reconnecting — showing saved photos" until a server snapshot |
| Second Send tap while sending | `sendingRef` guard + `Button loading` | Spinner; tap ignored |
| Web Google sign-in without resolver | Resolver passed explicitly (option a); after 5.9 lever 3, the button is not rendered off-native and `signInWithGoogle` rejects | Unchanged, or email/password only in a desktop browser after lever 3 |
| `navigator.share` unavailable or rejected | Clipboard fallback; clipboard failure shows the code in a toast | Code copied or shown |
| `window.visualViewport` unavailable | `--kb-inset` set to `0px`, `data-kb-open` never set | Today's keyboard behaviour |
| Viewport shorter than the camera chrome plus the 10 rem floor | Box stays at the floor | The screen scrolls a little; nothing is clipped |
| Size_Check: `dist/` missing or an eager ref not on disk | Exit 2 with a specific message | Build fails loudly |

---

## Testing Strategy

**Unit tests (Vitest + Testing Library, jsdom).**

- `scripts/size-check.test.mjs`: parser against the real `dist/index.html` shape, missing-file exit 2, table formatting.
- `imageOptimizer.test.js` / `imageOptimizer.cap.test.js`: the existing cap tests stay; their canvas mock gains a `mime` argument so both formats are exercised. New examples: ladder starts at 0.85, caps are 48 KB / 400 KB, `resetWebpProbe` between cases.
- `firebase.test.js` (new): with `firebase/firestore` mocked, asserts `persistentLocalCache` + `persistentSingleTabManager` on native with IndexedDB, memory on the web and when IndexedDB is missing, one warning on throw, `getFirestore` on `failed-precondition`, `connectFirestoreEmulator` on the returned instance; `initializeAuth` called with `[indexedDBLocalPersistence, browserLocalPersistence]` on native and `[browserLocalPersistence, inMemoryPersistence]` on the web, and no `popupRedirectResolver`.
- `firebaseService.listeners.test.js`: limit assertions changed from 50 to `SNAP_QUOTA`; new cache-first case for `fetchRecentSnaps`. The `onSnapshot` fake accepts the options argument (`(q, optionsOrNext, next, fail)`, recording the options), and `fakeSnapshot` gains `metadata.hasPendingWrites` and `docChanges()`; new cases assert `{ includeMetadataChanges: true }` on the latest and history listeners, the extended `meta`, and that a metadata-only history snapshot re-delivers the same array.
- `loveService.test.js`: fresh + non-empty cache skips `getDocs`; stale, missing, or empty cache and a throwing `getDocsFromCache` call `getDocs`; only a server-sourced result writes the key; the author-scoped and circle-wide queries use different keys; bodies read cache-first with `getDoc` fallback.
- `useLatestSnap.test.jsx` / `useWidgetSync.test.jsx`: a re-delivery with the same `id` + `createdAt` keeps the snap object and causes no extra `syncWidgetCache`; the cache → server flip causes exactly one sync with `replaceNewer: true`; `fromCache` is false before the first delivery and with no partner.
- `useConnectionBanner.test.js` (new): with fake timers, `'offline'` while offline; `'reconnecting'` only after 5 s of continuous `fromCache` while online and listening; hidden at once on a server delivery and while not listening.
- `nativeDeps.guard.test.js` (new): `@capacitor/app` absent from `package.json`, with the MainActivity message (12.1).
- `downloadImage.test.js` (new): filename and MIME for each format.
- `src/components/ui/*.test.jsx`: one file per primitive covering 7.1–7.7 (variants, 44 px classes, loading blocks clicks, `aria-label` required, dialog roles, Escape/backdrop close, focus return, `aria-hidden` skeleton, single action).
- `App.renderCount.test.jsx` (5.3), `App.lazy.test.jsx`: overlay chunks are not imported until shown (spy on the import factories), timeout + retry path for an overlay.
- `useSnapReactions.test.js` (new): optimistic display, bar never disabled, serialized latest-wins writes, rollback only on definitive codes, "will sync" toast on timeout/`unavailable`.
- `src/components/ui/dialogStack.test.js` (new): Property 17 plus examples (nested close order, UI close consumes one entry, fallback handler only with no dialog). `src/App.history.test.jsx` (new): tab entries per 12.2. `useOnlineStatus.test.js` (new): initial value and `online`/`offline` events; banner renders with `role="status"` and hides on reconnect.
- `ToastRegion.test.jsx` (new): body-level region is the last child of `document.body` when no dialog is open; with a dialog open the message renders in that dialog's region and the body region is empty.
- `tokens.test.js`: contrast matrix (Property 10), `fontSize` minimum, no hex/rgba in `index.css`, no `text-[9|10|11px]` in `src/` (file scan).
- `layout.test.js` (new, R12): `Button`/`IconButton` size classes and `md` default, `fullWidth="mobile"` renders `w-full sm:w-auto`, gallery grid carries `grid-cols-3 sm:grid-cols-4 lg:grid-cols-5`, `keyboardInset` examples, and a scan of `src/` and `index.html` with comments stripped for `100vh`, `\d+vh\b`, `h-screen`, and `min-h-screen`.
- Existing suites unchanged in content except where a requirement changes the asserted behaviour: `SnapGallery.test.jsx` (limit 50 → 30; alt text `Snap History` → sender + relative time; tiles found by role `button`) and `HomeScreenWidget.test.jsx` (alt `Live Snap` → sender + relative time). `CameraSnap*.test.jsx` run unmodified (5.5).

**Property-based tests (fast-check, already a dev dependency).** One test per property above, each with `{ numRuns: 100 }` or more, tagged in the test name:

```js
it('Feature: snapit-perf-ux-polish, Property 4: history limit never exceeds SNAP_QUOTA', () => {
  fc.assert(fc.property(fc.oneof(fc.double(), fc.integer(), fc.constantFrom(NaN, Infinity, -Infinity)),
    (n) => { const k = clampHistoryLimit(n); return Number.isInteger(k) && k >= 1 && k <= SNAP_QUOTA; }),
    { numRuns: 200 });
});
```

Property 8 lives in the Java harness and uses its existing seeded generator, with its sequence count meeting the same ≥ 100 floor.

**Rules and integration.** `npm run test:rules` and `npm run test:integration` run unchanged. They import the bootstrap in Node, where the memory-cache branch and in-memory Auth persistence are taken, so they double as the regression check for 2.3 and 3.5 (email/password sign-in through the emulator).

**Widget cache.** `npm run test:widget-cache` gains the WebP payload variant and the `mimeTypeOf`/`extensionFor` checks (Properties 7 and 8), and `WebpPayloadCheck` over the captured canvas fixture and the synthetic WebP payloads (2.4).

**Size.** `npm run size` runs last in `test:all`, so any change that breaks a budget fails the chain.

**Manual device checklist (R11.2),** on a low-end Android device with the release APK:

1. Fresh install → email/password sign-up; sign out; native Google sign-in.
2. Send a snap → confirm the payload is WebP (debug log) and the partner's widget updates via push with the app closed, then via foreground sync. Record `Widget WebP decode (release gate): PASS | FAIL` in `perf-baseline.md`; on FAIL set `THUMB_FORMAT = 'jpeg'` and repeat this step before release.
3. Partner's existing JPEG snap still shows on the widget, Latest, Archive, and detail.
4. Archive: scroll, open detail, save to gallery → file is `.webp` with the right MIME in the Photos app.
5. React, then react with airplane mode on → reaction shows at once, the bar stays enabled, and after the timeout the toast reads "Saved — will sync when you're back online"; the "Offline — showing saved photos" banner shows; turn airplane mode off → the banner hides (or reads "Reconnecting — showing saved photos" until the first server snapshot if that takes over 5 s) and the partner's device receives the reaction. A normal warm open on Wi-Fi shows no banner.
6. Open each overlay (sign-in, profile, crop, surprise) on a throttled connection → current screen stays usable while loading.
7. Accessibility → Remove animations on: no tab, press, or pulse motion. Font size 200 %: every screen without clipping, overlap, or horizontal scroll. TalkBack: tiles, camera controls, toast announcements.
8. Viewport and orientation (R12.7), on the device and in Chrome device mode: widths 320, 360, 390, 412, 768, and 1024 px in portrait and 740×360 landscape. On every screen: no horizontal scroll, no clipped or overlapping controls, header and nav labels whole at 320 px; on the camera the shutter and Send are visible without scrolling, with controls beside the photo at 740×360; sign-in is a bottom sheet below 640 px and centred above, while the surprise and the archive photo viewer are centred at every width; the Latest reaction bar is visible under the photo at 740×360; with a cutout on the left or right in landscape, no header, nav, toast, or sheet content sits under it; the Send bar stays visible while the caption field is focused and the photo box does not resize when the keyboard opens; the keyboard does not cover the focused field (sign-in, caption, join code, `LoveComposer`), hides the nav, and leaves no doubled blank gap above itself (`adjustResize` plus `SystemBars` IME padding, 11.6).
9. Hardware back: with the Gallery detail open, back closes it; with `ProfileMenuPanel` open on top of nothing, back closes it; on Archive/Latest/Circle, back returns to Camera; on Camera, back exits. TalkBack announces a toast raised while the sign-in sheet is open.
10. Latest hero A/B: the same photo sent once with a WebP 0.85 thumbnail and once with the old JPEG 0.92 thumbnail (from a pre-change build), viewed in the Latest tab where the 480 px thumbnail is upscaled to the hero width; compare side by side for banding, blocking, and colour shift, and record the result in `perf-baseline.md`. It is informational, not a release gate: the 48 KB cap (2.7) is fixed, and WebP is the better format at that cap (see Risks).
11. Record cold and warm reads per open and bytes per snap into `perf-baseline.md` (`after`).

---

## Risks

Accepted risks only; each has its mitigation.

- **Initial-route budget.** The on-disk build is already ~271 KB gzip and the persistent cache adds to the eager Firebase chunk. Mitigation: 5.9 applies three ordered levers automatically (installations chunk, native-only plugin proxy, option b) and re-measures after each (3.2). Residual: if all three still leave the Initial_Route above 250 KB, work stops with per-chunk numbers; the budget is never raised.
- **Browser Google sign-in under lever 3.** A desktop browser (`vite dev`) loses Google sign-in and keeps email/password. Accepted because the APK uses only native Google sign-in; the button is hidden off-native so no dead control is shown (3.8).
- **Tests that must change.** R2.5, R9.1, and R13.4 change behaviour that `SnapGallery.test.jsx`, `HomeScreenWidget.test.jsx`, and the `firebaseService.listeners.test.js` fakes assert today (limit 50, alt text, `onSnapshot(q, next, fail)` shape). Those are updated to the new requirement in the tasks that cause them; all other existing tests stay as they are.
- **Partner changes to notes and memories reach a device up to 30 minutes late.** With 2.13, a partner's new, cancelled, or deleted note or memory is invisible on this device until the freshness window lapses. Accepted: the surprise is chosen once per open and was already deliverable before the change, the author's own writes are local and show at once, and locked bodies are never cached before the rules release them, so no early read is possible.
- **WebP on the widget.** The harness proves byte transport and payload well-formedness, not `BitmapFactory` decode. Mitigation: the device decode is a release gate in `perf-baseline.md`; FAIL means `THUMB_FORMAT = 'jpeg'`, a one-constant change (2.14).
- **Thumbnail quality at hero width.** The 48 KB cap (2.7) upscales a 480 px thumbnail in the Latest hero. Accepted: the cap is the egress requirement, and at a fixed byte cap WebP 0.85 holds detail better than JPEG; the A/B is recorded, not gated.
- **No persistent cache on the web.** The browser uses `memoryLocalCache`, so a web reload starts cold and cache-first reads miss and go to the server. The native app keeps the persistent cache with `persistentSingleTabManager`.
- **Keyboard heuristics.** `adjustResize` makes the WebView resize on every supported Android version (11.6), so the hook's resize path is the one used on device; its 80/150 px thresholds remain heuristics. Mitigation: the R11.2 device pass checks the focused field, the hidden nav, and that `SystemBars`' IME padding does not double the gap on API 24–34. `@capacitor/keyboard` is not added (D5).
- **Short landscape at enlarged font.** At 740×360 the camera box has about 23 px above its 160 px floor. With large text the header and nav grow, the box sits on its floor, and the camera card scrolls vertically. Accepted by 12.10: no scrolling is required at default font scale only, and the sticky Send bar stays visible at every scale; 9.5 (no clipping) still holds.
- **Grey hierarchy.** `ink-300` moves to `#BDBDBD` so it stays 1.52:1 above `ink-400`; it is now closer to `ink-200` (`#CFCFCF`), which is only used for emphasised text on dark surfaces. `ink-500` at `#7A7A7A` is no longer a text colour; the `tokens.test.js` scan rejects `placeholder-ink-500` and the role table in 6.3 assigns any future text to `ink-400`.
- **Back button routing.** The `MainActivity` callback is native code covered only by the device pass (R11.2). Mitigation: `nativeDeps.guard.test.js` fails if `@capacitor/app`, whose back callback would compete with it, is ever added (13.2).
- **Staleness signal accuracy.** "Reconnecting" relies on Firestore raising a `fromCache: false` metadata change once the listener is current, which `includeMetadataChanges` guarantees (13.4). A server that is slow but reachable for more than 5 s also shows "Reconnecting"; accepted, because the photos shown are in fact unconfirmed.
