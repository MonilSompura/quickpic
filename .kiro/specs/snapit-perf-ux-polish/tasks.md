# Implementation Plan: SnapIt Performance and UX Polish

## Overview

This plan converts the SnapIt Performance and UX Polish design into incremental coding steps. Work is sequenced strictly: **R1** (the Size_Check script and the recorded baseline) lands before anything else changes, then **R2–R5** (Firestore cache and limits, WebP encoding, lazy overlays and Auth bootstrap, image rendering, re-renders), then **R6–R10**, **R12**, and **R13** (tokens, shared primitives, screen migration, accessibility, motion, control sizing and responsive layout, back navigation and offline feedback), and finally **R11** (full suite and the before/after record).

Within the performance phase the bootstrap and service changes come first because the encoder, the widget path, and the lazy overlays build on them. The size check is re-run after the lazy overlays and the Auth change; while the Initial_Route is over 250 KB, 5.9 applies the design's three levers in order, and work stops with the measured numbers only if all three are not enough. Within the UI phase tokens come before primitives, and primitives before the screens that consume them.

Property-based tests use `fast-check` with at least 100 runs and are tagged `Feature: snapit-perf-ux-polish, Property N: <title>`. Each sits immediately after the code it covers. Existing tests stay unchanged except `SnapGallery.test.jsx` and `HomeScreenWidget.test.jsx`, whose limit and alt-text assertions change with R2.5 and R9.1, and the `firebaseService.listeners.test.js` `onSnapshot` fake, whose call shape changes with R13.4; `CameraSnap*.test.jsx` must pass unmodified.

Tasks marked with `*` are optional test tasks and may be skipped for a faster MVP. All other tasks are core implementation.

## Tasks

- [x] 1. Bundle budgets and baseline
  - [x] 1.1 Create `scripts/size-check.mjs` and wire the scripts
    - Use only `node:fs`, `node:path`, `node:zlib`; export `BUDGET_INITIAL` (250 KB), `BUDGET_TOTAL` (600 KB), and pure `parseInitialAssets(html)`, `measure(files, initialSet)`, `exitCodeFor({ initialGzip, totalGzip })`
    - `parseInitialAssets` collects basenames from `<script src>`, `<link rel="modulepreload">`, and `<link rel="stylesheet">` only; `measure` gzips `.js`/`.css` at `Z_BEST_COMPRESSION`, marks `initial` rows, sorts initial first then by gzip
    - `main()` prints the per-file table (`file | raw | gzip | initial`) and two summary lines with budget and `OVER`/`OK`; exits with `exitCodeFor`; exits `2` when `dist/index.html` is missing ("run `npm run build` first") or an eager reference is not on disk; `--json` prints `{ initialGzip, totalGzip, rows }`
    - Add `"size": "node scripts/size-check.mjs"` and extend `test:all` to `... && npm run build && npm run size`; add no dependency
    - Update the budget comment in `vite.config.js` to point at `npm run size`; keep `chunkSizeWarningLimit`
    - _Requirements: 1.1, 1.2, 1.3, 1.4, 1.5, 1.6_
  - [x] 1.2 Record the baseline in `perf-baseline.md`
    - Run `npm run build && npm run size -- --json` before any other change and write `.kiro/specs/snapit-perf-ux-polish/perf-baseline.md` with a `before` table (Initial_Route gzip, total gzip, per-chunk raw/gzip/initial) and the raw JSON underneath, using the baseline record shape from the design
    - Leave `bytesPerSnap` and `readsPerOpen` as empty fields for the user to fill from the device
    - _Requirements: 1.7, 11.3_
  - [x] 1.3 Write property test for initial-vs-lazy classification
    - `Feature: snapit-perf-ux-polish, Property 5: Size_Check classifies initial vs lazy exactly`
    - Generate HTML with mixed eager tags, unrelated `<link>` tags (`icon`, `preconnect`), attribute orders, and quote styles; assert exact basenames, `initial` marks, and both sums
    - _Requirements: 1.2, 1.3, 1.5_
  - [x] 1.4 Write property test for the exit code
    - `Feature: snapit-perf-ux-polish, Property 6: Size_Check exit code matches the budgets`
    - _Requirements: 1.4_
  - [x] 1.5 Write unit tests in `scripts/size-check.test.mjs`
    - Parser against the real `dist/index.html` shape, exit `2` on missing `dist/` and on a missing eager file, table formatting
    - _Requirements: 1.2, 1.4, 1.5_

- [x] 2. Firestore cache and history limits
  - [x] 2.1 Add `createFirestore` to `src/firebase.js`
    - `initializeFirestore` with `persistentLocalCache({ tabManager: persistentMultipleTabManager() })` when `indexedDB` exists, `memoryLocalCache()` otherwise with no warning
    - On a synchronous throw: `failed-precondition` returns `getFirestore(app)`; anything else logs one `console.warn` and initializes with `memoryLocalCache()`
    - Call `connectFirestoreEmulator` on the returned instance exactly as today
    - Note: as built, the persistent cache is native-only with `persistentSingleTabManager`; the web uses `memoryLocalCache()`
    - _Requirements: 2.1, 2.2, 2.3_
  - [x] 2.2 Write unit tests for the Firestore bootstrap in `src/firebase.test.js`
    - With `firebase/firestore` mocked: persistent cache + multi-tab manager when IndexedDB exists, memory when not, one warning on throw, `getFirestore` on `failed-precondition`, emulator connected on the returned instance
    - _Requirements: 2.1, 2.2, 2.3_
  - [x] 2.3 Align history limits to `SNAP_QUOTA`
    - In `firebaseService.js` import `SNAP_QUOTA` from `./prune`, add exported `clampHistoryLimit(limitN)` returning an integer in `[1, SNAP_QUOTA]` (non-finite or non-positive input defaults to `SNAP_QUOTA`), delete `SNAP_HISTORY_MAX`, and use the clamp in `subscribeSnapHistory` and `fetchRecentSnaps`
    - In `SnapGallery.jsx` replace `HISTORY_LIMIT = 50` with `SNAP_QUOTA` from `../utils/prune`; leave `useSurprise`'s `SNAP_POOL_SIZE` alone
    - Update `firebaseService.listeners.test.js` limit assertions from 50 to `SNAP_QUOTA`
    - Update `SnapGallery.test.jsx` limit assertion from 50 to 30
    - _Requirements: 2.5_
  - [x] 2.4 Write property test for the history clamp
    - `Feature: snapit-perf-ux-polish, Property 4: History limit never exceeds SNAP_QUOTA`
    - Include `NaN`, `±Infinity`, negatives, zero, fractions, and values above 30; assert the `limit()` passed to both queries equals the clamp
    - _Requirements: 2.5_
  - [x] 2.5 Make `fetchRecentSnaps` cache-first
    - Try `getDocsFromCache(q)`; use it when it succeeds and is non-empty, otherwise fall through to `getDocs` with the existing timeout; guards unchanged
    - _Requirements: 2.4_
  - [x] 2.6 Write unit test for the cache-first read
    - In `firebaseService.listeners.test.js`: cached non-empty skips `getDocs`; empty or throwing cache calls `getDocs`
    - _Requirements: 2.4_
  - [x] 2.7 Make `loveService` reads cache-first with a 30-minute freshness window
    - In `src/utils/loveService.js` add exported `CACHE_FRESH_MS = 30 * 60 * 1000` and `readCacheFirst(q, circleId, queryKey, message, now = Date.now)`: when `localStorage` key `snapit.loveRead.<circleId>.<queryKey>` holds a time younger than `CACHE_FRESH_MS`, try `getDocsFromCache(q)` and return it if non-empty; otherwise (stale, missing, empty, or any cache error) `withTimeout(getDocs(q), message)` and write `now()` only when `metadata.fromCache` is false; `localStorage` access is null-safe
    - Route `fetchLoveNotes` (`queryKey` `loveNotes`), `fetchMyLoveNotes` (`loveNotes.author.<authorUid>`), and `fetchMemories` (`memories`) through it; guards, limits, ordering, and timeout messages unchanged
    - In `attachReadableBodies` read each readable body with `getDocFromCache(ref)`, falling back to `getDoc(ref)` on any error; `isBodyReadable` unchanged
    - Rewrite the "ONE-SHOT READS, NOT LISTENERS" module comment to state the cache-first rule and why the key is per query
    - _Requirements: 2.13_
  - [x] 2.8 Write unit tests for cache-first `loveService` reads in `loveService.test.js`
    - Fresh + non-empty cache skips `getDocs`; stale, missing, or empty cache and a rejecting `getDocsFromCache` call `getDocs`; only a server-sourced result writes the key; `fetchMyLoveNotes` and `fetchLoveNotes` use different keys; a body cache miss calls `getDoc`; a locked note's body is never requested
    - _Requirements: 2.13_

- [x] 3. WebP encoding and tighter caps
  - [x] 3.1 Update `src/utils/imageOptimizer.js`
    - Set `THUMB_MAX_BYTES = 48 * 1024`, `FULL_MAX_BYTES = 400 * 1024`, `INITIAL_QUALITY = 0.85`; keep 480 px / 1920 px limits and `SCALE_FLOOR`
    - Add exported `THUMB_FORMAT = 'auto'`, `supportsWebpEncode(createCanvas)` (probe once, cache, throw means unsupported), `resetWebpProbe()`, and pure `outputMimeFor(tier, webp)`
    - `encodeToTarget` takes `mime` from its caller instead of `OUTPUT_MIME`, reads the real MIME from the returned prefix, and keeps the hard post-condition per attempt; `makeSnapPayload` passes `outputMimeFor('full')` / `outputMimeFor('thumb')`
    - Rewrite the budget doc comment to the new numbers
    - Extend the canvas mock in `imageOptimizer.test.js` / `imageOptimizer.cap.test.js` with a `mime` argument; existing cap tests stay
    - _Requirements: 2.6, 2.7, 2.8, 2.10, 2.12_
  - [x] 3.2 Write property test for the encoder cap
    - `Feature: snapit-perf-ux-polish, Property 1: Encoder never exceeds its cap`
    - _Requirements: 2.7, 2.8_
  - [x] 3.3 Write property test for output MIME selection
    - `Feature: snapit-perf-ux-polish, Property 2: Output MIME is WebP exactly when the probe is true`
    - _Requirements: 2.6, 2.10_
  - [x] 3.4 Write property test for the single probe
    - `Feature: snapit-perf-ux-polish, Property 3: The WebP probe runs at most once`
    - _Requirements: 2.6_
  - [x] 3.5 Write unit tests for encoder examples
    - Ladder starts at 0.85, caps are 48 KB / 400 KB, a browser returning JPEG for a WebP request is accepted within cap, `resetWebpProbe` between cases
    - _Requirements: 2.6, 2.7_

- [x] 4. MIME-aware save and widget WebP path
  - [x] 4.1 Add MIME helpers to `src/utils/downloadImage.js`
    - Add `EXT_BY_MIME`, exported pure `mimeOfDataUrl(dataUrl)` (case-insensitive, defaults to `image/jpeg`), and make `snapFileName(snap, dataUrl)` use the payload's extension
    - In `SnapGallery.downloadSnap` call `snapFileName(selectedSnap, fullImage || selectedSnap.imageUrl)`
    - _Requirements: 2.11_
  - [x] 4.2 Add native MIME handling
    - In `WidgetCacheStore.java` add static `mimeTypeOf(String dataUrl)` (allowlist jpeg/webp/png, default `image/jpeg`) and `extensionFor(String mime)`
    - In `WidgetCachePlugin.saveImage` use them for `MediaColumns.MIME_TYPE` and the default filename; replace a caller-supplied extension that disagrees with the payload
    - Keep `IMAGE_FILE_NAME = "widget_snap.jpg"` and the `BitmapFactory` decode path unchanged
    - _Requirements: 2.9, 2.11, 2.12_
  - [x] 4.3 Add WebP payloads to the widget-cache harness
    - In `android/widget-cache-test/` add a WebP payload variant (`data:image/webp;base64,` + RIFF/WEBPVP8 header), run the atomicity and idempotence assertions over mixed JPEG/WebP sequences, and add a case asserting cached bytes equal the decoded WebP bytes
    - Add `mimeTypeOf`/`extensionFor` checks against the same inputs the JS tests use
    - _Requirements: 2.9, 2.11_
  - [x] 4.4 Write property test for saved file MIME and extension
    - `Feature: snapit-perf-ux-polish, Property 7: Saved file MIME and extension match the payload`
    - JS side in `downloadImage.test.js`; Java agreement in the harness
    - _Requirements: 2.11_
  - [x] 4.5 Write property test for verbatim WebP bytes in the harness
    - `Feature: snapit-perf-ux-polish, Property 8: Widget cache stores WebP bytes verbatim`
    - Use the harness's seeded generator with at least 100 sequences and injected fetch/commit failures
    - _Requirements: 2.9_
  - [x] 4.6 Add the WebP payload well-formedness check to the harness
    - Commit `android/widget-cache-test/fixtures/thumb-webp.b64`: one thumbnail captured from Chromium's `canvas.toDataURL('image/webp', 0.85)` on a 480 px frame (base64 body only)
    - Add `WebpPayloadCheck` to the harness sources: RIFF magic and size = length − 8, `WEBP` form type; first chunk `VP8 `, `VP8L`, or `VP8X` with the animation flag clear; `VP8 ` key frame with start code `9d 01 2a`, or `VP8L` signature `0x2f`; non-zero dimensions with the longest edge ≤ 480
    - Run it over the fixture and over every synthetic WebP payload from 4.3; reject a hand-made animated `VP8X` and a truncated RIFF
    - _Requirements: 2.9, 2.14_

- [ ] 5. Smaller initial load
  - [x] 5.1 Extend `LazyTab` and add `LazyOverlay` in `src/App.jsx`
    - `LazyTab` gains optional `fallback` and `errorFallback(retry)` props; timeout, error boundary, and retry unchanged
    - Add `LazyOverlay` (`fallback={null}`) and `OverlayLoadError` (fixed pill above the nav: "Couldn't open {label}" + Retry)
    - Declare the four import factories as module-level constants next to `importSnapGallery`
    - _Requirements: 3.1, 3.3_
  - [x] 5.2 Extract `NeedYouButton`
    - Move it to `src/components/NeedYouButton.jsx`, re-export from `SurpriseOverlay.jsx`, and import it in the Latest tab from the new file
    - Note: superseded; `NeedYouButton`, the comfort flow and the surprise teaser were later removed
    - _Requirements: 3.2_
  - [x] 5.3 Split `ProfileMenu` into trigger and `ProfileMenuPanel`
    - `ProfileMenu.jsx` keeps the avatar trigger, `open`, and outside-click handling; `ProfileMenuPanel.jsx` owns `copied`, notification status (fetched in its mount effect), and sign-out
    - Lazy-load the panel through `LazyOverlay` only when `open === true`
    - _Requirements: 3.1, 3.2_
  - [x] 5.4 Lazy-load `AuthModal` and `SurpriseOverlay` in `App.jsx`
    - `AuthModal`: an `authModalRequested` latch set by the first `openAuthModal()` keeps it mounted; `isOpen` toggles it so form state survives close/reopen
    - `SurpriseOverlay`: mounted through `LazyOverlay` only while `surprise` is non-null (comfort removed)
    - No full-screen spinner while overlay chunks load
    - _Requirements: 3.1, 3.2, 3.3_
  - [x] 5.5 Lazy-load `CropEditor` in `CameraSnap`
    - Load only when `cropMode && sourceFrame`, with a `Skeleton`-sized photo-box fallback; Send stays hidden while `cropMode` is true, including during the load
    - _Requirements: 3.1, 3.2, 3.3, 5.5_
  - [x] 5.6 Switch Auth to `initializeAuth`
    - `initializeAuth(app, { persistence: [indexedDBLocalPersistence, browserLocalPersistence] })` with no `popupRedirectResolver`; `connectAuthEmulator` unchanged
    - In `signInWithGoogle`'s browser branch call `signInWithPopup(auth, provider, browserPopupRedirectResolver)` (option a); native and email/password flows unchanged
    - Note: as built, native keeps `[indexedDBLocalPersistence, browserLocalPersistence]` and the web uses `[browserLocalPersistence, inMemoryPersistence]`; the web popup lives in `src/utils/googlePopup.js` behind a dynamic import
    - _Requirements: 3.4, 3.5_
  - [x] 5.7 Write unit tests for the Auth bootstrap
    - In `src/firebase.test.js`: `initializeAuth` called with `[indexedDBLocalPersistence, browserLocalPersistence]` and no resolver; `signInWithPopup` receives `browserPopupRedirectResolver`
    - _Requirements: 3.4, 3.5_
  - [x] 5.8 Write unit tests for lazy overlays in `src/App.lazy.test.jsx`
    - Spy on the import factories: none called on first render; with idle callbacks held, each called only when its overlay is shown; after flushing idle, `ProfileMenuPanel` and (signed out) `AuthModal` are prefetched and a rejected prefetch is silent; timeout and retry path for an overlay; current screen stays rendered while loading and on failure
    - _Requirements: 3.1, 3.2, 3.3, 3.7_
  - [x] 5.9 Re-measure the Initial_Route and apply the fallback levers
    - Run `npm run build && npm run size`; if the Initial_Route is at most 250 KB gzip, stop here. Otherwise apply the levers below one at a time, re-running `npm run build && npm run size` after each and stopping at the first build within budget
    - Lever 1: in `vite.config.js` `manualChunks`, route `/node_modules/@firebase/installations` to `vendor-firebase-messaging` (before the `@firebase/` catch-all) and update the chunk comment; confirm `firebaseinstallations.googleapis.com` is no longer in `vendor-firebase-*.js`
    - Lever 2: in `signInWithGoogle` replace `import('@capacitor-firebase/authentication')` with a memoized `registerPlugin('FirebaseAuthentication')` from `@capacitor/core`, created only inside the `isNativePlatform()` branch; keep the package in `package.json`; confirm no `web-*.js` chunk from the plugin remains in `dist/assets`
    - Lever 3 (option b): delete the `signInWithPopup` branch and every `browserPopupRedirectResolver` import so nothing references it; off-native `signInWithGoogle` rejects with "Google sign-in is available in the app."; in `AuthModal` render the Google button and the "or use email" divider only when `Capacitor.isNativePlatform()`; email/password and native Google unchanged
    - If lever 3 is applied, replace the 5.7 `signInWithPopup` assertion in `src/firebase.test.js` with one that off-native `signInWithGoogle` rejects without calling `signInWithPopup`, and add to `AuthModal.test.jsx` (with `@capacitor/core` mocked per case) that no "Continue with Google" button renders when not native and that it renders when native
    - If the Initial_Route is still above 250 KB after lever 3, stop and report the per-chunk numbers; do not change the budget
    - Note: as built, levers 1–2 plus the `googlePopup` split, the `re2js` stub, the lazy surprise pipeline and lazy `HomeScreenWidget`/`ReactionBar` bring the Initial_Route to 240.1 KB gzip; lever 3 is not applied and browser Google sign-in stays
    - _Requirements: 3.5, 3.6, 3.8_
  - [x] 5.10 Prefetch overlay chunks on idle
    - Create `src/utils/onIdle.js` (`requestIdleCallback` with `{ timeout: 2000 }`, `setTimeout` 1500 ms fallback, returns a cancel function)
    - In `App.jsx`: after mount, prefetch `ProfileMenuPanel` once, and `AuthModal` while `!authLoading && !user`; each calls the module-level factory with `.catch(() => {})` and cancels on unmount
    - In `CameraSnap.jsx`: after the first `capturedImage` of the mount, prefetch `CropEditor` the same way
    - Nothing is requested during the initial render
    - _Requirements: 3.2, 3.7_

- [x] 6. Lighter image rendering
  - [x] 6.1 Set loading, decoding, and size attributes on every snap `<img>`
    - `HomeScreenWidget` latest snap: `eager`, `async`, `width={480} height={640}`
    - `SnapGallery` tile: `lazy`, `async`, `width={360} height={480}` inside `aspect-[3/4]`
    - `SnapGallery` detail: `eager`, `async`; box `max-h-[45dvh]` with `aspect-ratio` and `width: min(100%, calc(45dvh * r))` from the thumbnail's measured ratio (`3/4` until known), `object-contain`; no fixed-height letterbox
    - `SurpriseOverlay` `SurprisePhoto`: `lazy`, `async`, wrapper `aspect-[3/4]`
    - `LoveComposer` attach-photo thumbs: `lazy`, `async`, explicit `width`/`height`
    - `CameraSnap` captured photo: `eager`, `async`, box sizing unchanged
    - _Requirements: 4.1, 4.2, 4.3_
  - [x] 6.2 Remove hover scaling and restrict blur
    - Remove `hover:scale-105` on gallery tiles and `group-hover:scale-105` on the `HomeScreenWidget` image; tiles use `hover:border-brand-500/50`
    - Header and `BottomNav`: solid `bg-ink-950` base with `supports-[backdrop-filter]:bg-ink-950/80 supports-[backdrop-filter]:backdrop-blur-xl`
    - Remove every other `backdrop-blur*` and the `backdrop-filter` in `.glass-panel`/`.glass-pill`
    - Pills and badges over photos become dark translucent: `.glass-pill` → `rgba(0,0,0,0.55)` background with `rgba(255,255,255,0.15)` border (rewritten on `theme()` in 9.2); `HomeScreenWidget` time chip and expand button `bg-black/40` → `bg-black/55 border-white/15`; gallery reaction badge `bg-black/60` → `bg-black/55 border-white/15`; this covers the `HomeScreenWidget` sender and caption pills and the `CameraSnap` caption pill through `.glass-pill`
    - Existing hand-built modal backdrops (`AuthModal`, gallery detail, `SurpriseOverlay`) drop their blur only; their final scrim opacity is set by the primitive in 10.4
    - _Requirements: 4.4, 4.5, 4.6, 4.7_

- [x] 7. Fewer re-renders
  - [x] 7.1 Stabilize props in `App.jsx`
    - `useCallback` for `handleLogout`, `handleSnapSent`, `openAuthModal` (also sets the lazy latch), `closeAuthModal` (both `onClose` and `onAuthSuccess`), `selectTab`, `expandToGallery`
    - `useMemo` the `HomeScreenWidget.reactionBar` element on `[latestSnap?.id, myReaction, partnerReactions, react, reactionPending]`
    - Replace every inline arrow passed to a memoized child
    - _Requirements: 5.1_
  - [x] 7.2 Add memo boundaries
    - Wrap `BottomNav`, `ReactionBar`, and `CameraSnap` in `React.memo`; keep `HomeScreenWidget` memoized
    - Extract `GalleryTile({ snap, reactions, onOpen })` from `SnapGallery` wrapped in `React.memo`, with `formatDate` moved to module scope
    - _Requirements: 5.2_
  - [x] 7.3 Extract camera hooks into `src/components/camera/`
    - `useCameraStream({ enabled })`, `useCapture({ videoRef, stopStream })`, `useDoodle({ enabled, doodleSize })`, `useSendSnap({ user, circleId, onSnapSent, onRequestAuth, compose, reset })`, moving state, refs, and effects as-is per the design table
    - Keep `composeCapturedImage` in `CameraSnap` and pass it to `useSendSnap` as `compose`
    - _Requirements: 5.3, 5.5_
  - [x] 7.4 Extract camera presentational components
    - `CameraFrame`, `EditToolbar`, `FilterPicker`, `CaptionField`, `CaptureControls`, `SendBar` in `src/components/camera/`; `CameraSnap.jsx` becomes the orchestrator
    - `EditToolbar` holds crop, remove crop, flip photo, doodle, and clear doodle in one row (still raw buttons here; they become `IconButton`s in 11.2); `FilterPicker` holds the filter chips
    - Keep accessible names verbatim (`/crop photo/i`, `/send snap/i`, `/retake/i`, `/retry camera/i`, `/open camera/i`, `/switch to rear camera/i`, `/apply crop/i`, `/cancel/i`, "Remove crop and restore the full photo", "Flip photo horizontally", alt `Snap`)
    - `CameraSnap.test.jsx`, `CameraSnap.capture.test.jsx`, and `CameraSnap.native.test.jsx` must pass with no edits
    - _Requirements: 5.3, 5.5_
  - [x] 7.5 Write property test for camera render count in `src/App.renderCount.test.jsx`
    - `Feature: snapit-perf-ux-polish, Property 13: Camera does not re-render on reaction or toast changes`
    - Mock `./components/camera/CameraFrame` with a counting stub; mock `useAuth`, `useCircle`, `useLatestSnap`, `useSurprise`, `useWidgetSync`; drive reaction and toast changes through controllable `useSnapReactions` / `useToast`
    - _Requirements: 5.1, 5.2, 5.4_

- [x] 8. Checkpoint - Ensure all tests pass, ask the user if questions arise.

- [x] 9. Design tokens
  - [x] 9.1 Define tokens in `tailwind.config.js`
    - Leave `theme.fontSize` unset so Tailwind's default scale applies (`xs` 12/16 px is the smallest step, `4xl` and above stay available for `SurpriseOverlay`'s `text-4xl` emoji); do not replace or extend it
    - Add `borderRadius` (`control`, `card`, `sheet`, `pill`) and `boxShadow` (`card`, `overlay`, `glow`)
    - Set `ink-300` to `#BDBDBD`, `ink-400` to `#999999`, and `ink-500` to `#7A7A7A`
    - Add the `tab-in` animation and `tabIn` keyframes
    - _Requirements: 6.1, 6.3, 6.4, 6.8, 10.1_
  - [x] 9.2 Rewrite `src/index.css` on `theme()`
    - Base `body` colours and font via `theme()`; `.glass-panel`, `.glass-pill`, and scrollbar rules via `theme()` with alpha modifiers; no hex or `rgb(a)` literals
    - Global `:focus-visible` outline in `brand-400` and `:focus:not(:focus-visible) { outline: none; }`
    - `input, textarea, select` `:focus-visible`: `outline: none` and `border-color: theme('colors.brand.500')`, so a focused field has one indicator; buttons keep the ring
    - `.glass-pill` as `theme('colors.black / 55%')` with a `theme('colors.white / 15%')` border
    - `.pressable` in `@layer components` (`@apply transition-[opacity,transform] active:opacity-80 motion-safe:active:scale-[0.98]`) and `.safe-x` (`--safe-x-base` + `env(safe-area-inset-left/right)`)
    - `prefers-reduced-motion: reduce` rule disabling animations, transitions, and smooth scroll
    - _Requirements: 4.7, 6.5, 6.6, 6.7, 6.9, 10.6, 10.8, 12.15_
  - [x] 9.3 Purge sub-12 px text and suppressed focus rings
    - Replace every `text-[9px]`, `text-[10px]`, `text-[11px]` in `src/` with `text-xs`
    - Add an ESLint `no-restricted-syntax` rule on JSX string literals matching `text-\[(9|10|11)px\]`
    - Remove component-level `focus:outline-none` from buttons; on inputs drop `focus:outline-none focus:border-brand-500` in favour of the 9.2 base rule
    - Migrate every `text-ink-500` used for words and every `placeholder-ink-500` to `ink-400` (`App` footer, Gallery empty-state message, `CircleManager` helper lines, `ProfileMenu` "1 of 2" and helper line, `CropEditor` zoom percentage and hint, `LoveComposer` counters, helper lines, italic placeholders and cancelled-note text, `AuthModal` divider, all input placeholders); keep `ink-500` only on icons, borders, and disabled states
    - _Requirements: 6.1, 6.2, 6.5, 6.8, 6.9_
  - [x] 9.4 Write property test for token contrast in `tokens.test.js`
    - `Feature: snapit-perf-ux-polish, Property 10: Every token text/background pair meets AA`
    - Compute WCAG 2.x ratios from `tailwind.config.js` against the seven backgrounds, compositing alpha surfaces over their base: `ink-300` and `ink-400` ≥ 4.5, `ink-500` ≥ 3, and `ink-300` vs `ink-400` ≥ 1.5
    - _Requirements: 6.4, 6.8_
  - [x] 9.5 Write unit tests for token scans in `tokens.test.js`
    - Resolved config (`resolveConfig`): smallest `fontSize` is 12 px and `4xl` exists; `src/index.css` has no `#[0-9a-f]{3,8}` or `rgba?\(`; no `text-[9|10|11px]` under `src/`; no `placeholder-ink-500` under `src/` (`text-ink-500` stays legal because icons take their colour from it)
    - _Requirements: 6.1, 6.2, 6.7, 6.8_

- [x] 10. Shared UI primitives
  - [x] 10.1 Implement `src/components/ui/useFocusTrap.js`
    - Focus `initialFocusRef`, first tabbable, or the container on activate; capture-phase keydown traps Tab/Shift+Tab with tabbables re-queried per keypress; Escape calls `onEscape`; cleanup returns focus to the connected opener
    - _Requirements: 7.4, 7.5_
  - [x] 10.2 Implement `Button` and `IconButton`
    - `Button`: `primary`/`secondary`/`ghost`/`danger`, `size` (final scale in 14.1), `icon`, at least `min-h-11 min-w-11`, `rounded-pill`, primary `shadow-glow`; `loading` shows an `aria-hidden` `Loader2`, sets `aria-busy` and `aria-disabled`, and ignores clicks while staying focusable; `disabled` sets the native attribute
    - `IconButton`: required `aria-label` (dev-only `console.error` when missing), `pressed` → `aria-pressed`, `size` (final scale in 14.1), at least a 44 px target, `rounded-control`
    - Both use `active:brightness-90 motion-safe:active:scale-[0.97]`
    - _Requirements: 7.1, 7.2, 9.4, 10.2, 10.6_
  - [x] 10.3 Implement `Card`, `Skeleton`, and `EmptyState`
    - `Card`: `bg-ink-900 border border-white/10 rounded-card shadow-card`, `as`, `padding`
    - `Skeleton`: `rect`/`circle`/`text` with `width`, `height`, `lines`; `aria-hidden="true"`, `bg-white/5`, `motion-safe:animate-pulse`
    - `EmptyState`: icon tile, title, message, optional `children` between message and action, and a single optional `action` object rendered as one `Button`
    - _Requirements: 6.3, 7.3, 7.6, 7.7_
  - [x] 10.4 Implement `Modal`, `Sheet`, `dialogStack`, and the `index.js` barrel
    - Portal to `document.body`, `role="dialog" aria-modal="true"`, container `tabIndex={-1}`, `useFocusTrap`, Escape closes, the backdrop closes on a pointerdown that starts and ends on it, body scroll locked while open
    - `Modal` sizes `sm`/`md`/`lg` with `rounded-sheet shadow-overlay`; `placement` `"sheet"` (default; responsive switch lands in 14.5) or `"center"` (centred at every width); `scrim` `"default"` = `bg-black/70`, `"photo"` = `bg-black/90`; `layer` `"base"` = `z-50`, `"top"` = `z-[60]`; `panelClassName` passthrough
    - `Sheet` anchors `bottom` (safe-area padding, `bg-black/70` scrim) and `top-end` (dropdown under its trigger over a transparent full-screen backdrop that still closes on tap outside)
    - Create `src/components/ui/dialogStack.js` per the design: `pushDialog` (`history.pushState`) on open, `popDialogFromUi` (`history.back()` once, counted in `expectedPops`) for every Escape/backdrop/close-control/parent close, one module-level `popstate` listener that skips self-caused pops, closes only the top-most dialog, and otherwise calls the handler set by `setFallbackPopHandler`; `topDialog()`
    - Each `Modal`/`Sheet` renders an empty persistent `role="status" aria-live="polite" aria-atomic="true"` region (`fixed z-[70]`) inside its portal at mount and registers it as `regionRef`
    - No `@capacitor/app`; no new dependency
    - _Requirements: 6.3, 7.4, 7.5, 7.9, 7.10, 7.11, 9.6, 12.12_
  - [x] 10.5 Write unit tests for the primitives in `src/components/ui/*.test.jsx`
    - One file per primitive: variants, 44 px classes, loading blocks clicks, missing `aria-label` logs, dialog roles, Escape and backdrop close, focus return, `aria-hidden` skeleton, single empty-state action
    - _Requirements: 7.1, 7.2, 7.3, 7.4, 7.5, 7.6, 7.7, 7.8_
  - [x] 10.6 Write property test for the focus trap
    - `Feature: snapit-perf-ux-polish, Property 11: Focus trap keeps focus inside`
    - _Requirements: 7.4_
  - [x] 10.7 Write property test for focus return
    - `Feature: snapit-perf-ux-polish, Property 12: Closing returns focus to the opener`
    - Cover Escape, backdrop tap, close button, `open` set false, and a `popstate` for both `Modal` and `Sheet`
    - _Requirements: 7.5_
  - [x] 10.8 Write property test for the dialog history stack in `src/components/ui/dialogStack.test.js`
    - `Feature: snapit-perf-ux-polish, Property 17: Back closes the top-most dialog, and UI closes consume exactly one entry`
    - Generate sequences of open / UI close / back over up to four dialogs against a reference stack model with a stubbed `history`; also examples for nested close order and the fallback handler firing only with no dialog open
    - _Requirements: 7.9, 7.10, 7.11, 13.1_

- [x] 11. Screen migration
  - [x] 11.1 Migrate `App.jsx`
    - Header "Sign Up / Login", `SignInPrompt`, and `TabLoadError` buttons → `Button variant="primary"`; `SignInPrompt` → `EmptyState`
    - `LoadingState` → one `rounded-card aspect-[3/4] max-w-sm` `Skeleton` with no fake header bar (the real header renders outside `<main>`); `TabLoading` → `TabSkeleton` (`Card` with title and three text lines) used as `LazyTab`'s default fallback
    - Pass `onOpenCamera` (`useCallback(() => setActiveTab('camera'))`) and `onToast={showToast}` to `SnapGallery`, and `onToast={showToast}` to `CameraSnap`
    - _Requirements: 8.1, 8.2_
  - [x] 11.2 Migrate `CameraSnap` and `CropEditor`
    - Shutter, flip camera → `IconButton`; `EditToolbar` → one `flex justify-center gap-2` row of `IconButton size="sm"`: crop "Crop photo", remove crop "Remove crop and restore the full photo" (only when cropped), flip photo "Flip photo horizontally" (`pressed`), doodle "Draw on photo" (`pressed`), clear doodle "Clear doodle" (only while drawing); icon-only, `title` hints kept
    - Send, Retake, Retry → `Button`; main panel → `Card`
    - Remove the "Cropping or flipping clears any doodle…" hint; keep a one-line `role="status"` "Updating…" only while `isRecropping`; the first time per app session that crop, remove crop, or flip is applied while `hasDoodle`, call `onToast('Cropping or flipping clears your doodle')` (module-level once flag)
    - `CropEditor` Apply/Cancel → `Button`; shape group → `Button variant="ghost"` with `aria-pressed`
    - Accessible names used by the tests unchanged; `CameraSnap*.test.jsx` unmodified
    - _Requirements: 5.5, 8.1, 12.18_
  - [x] 11.3 Migrate `SnapGallery`
    - Outer panel → `Card`; `GalleryTile` renders a `<button type="button">`; detail overlay → `Modal size="lg" placement="center" scrim="photo"` with `IconButton aria-label="Close"` and `Button` secondary/danger/ghost for Save, Delete, Cancel, confirm
    - Loading → six-tile `aspect-[3/4] rounded-card` `Skeleton` grid
    - Detail image: render `fullImage || selectedSnap.imageUrl` from the first frame (thumbnail at once, no skeleton), swap to the full image when loaded; while `fullImageLoading` show a small non-blocking `role="status"` pill "Loading full quality" (`Loader2`, `bg-black/55 border-white/15`) over the image; on failure keep the thumbnail and show "Full quality unavailable"
    - No snaps after load → `EmptyState` "No snaps yet" with one "Open camera" action calling `onOpenCamera`
    - Update `SnapGallery.test.jsx` to find tiles by role `button`
    - _Requirements: 8.1, 8.2, 8.3, 8.5, 8.6, 9.1, 12.12_
  - [x] 11.4 Migrate `CircleManager` and `LoveComposer`
    - `CircleManager` card wrappers → `Card`; Copy/Join/Create → `Button`
    - `LoveComposer` wrapper → `Card`; tab picker → `Button variant="ghost"` with `aria-pressed`; Save → `Button variant="primary"`
    - _Requirements: 8.1_
  - [x] 11.5 Migrate `AuthModal` to `Modal`
    - Replace the hand-built overlay with `Modal` (Escape, backdrop close, trap, focus return); mode toggle, Google, submit, randomize → `Button`; show-password → `IconButton aria-label="Show password"`
    - _Requirements: 7.4, 7.5, 8.1_
  - [x] 11.6 Migrate `ProfileMenu` and `ProfileMenuPanel` to `Sheet`
    - Trigger → `IconButton`; panel → `Sheet anchor="top-end"` replacing the manual dialog div and outside-click logic; copy invite code, notifications, sign out → `Button`
    - _Requirements: 8.1_
  - [x] 11.7 Migrate `SurpriseOverlay` to `Modal`
    - `Modal placement="center" layer="top" panelClassName="animate-pop-in motion-reduce:animate-none"`, so it stays centred at every width, keeps its pop-in, and stacks above every other overlay (`z-[60]`); scrim `bg-black/70`
    - Remove its own Escape effect and focus-on-open code; existing backdrop-click and dismiss-name assertions must still hold
    - _Requirements: 8.1, 12.12_
  - [x] 11.8 Add the no-partner empty state to the Latest view
    - When `!partnerUid`, show `EmptyState` "Waiting for your partner" with the invite code itself (`circle.inviteCode`, `font-mono tracking-widest`, selectable) in its `children`, and one action: "Share invite code" → `navigator.share({ text })` when `typeof navigator.share === 'function'`, otherwise "Copy invite code" → `navigator.clipboard.writeText(code)` + toast "Invite code copied"; on clipboard failure show the code in a toast
    - Remove the `!partnerUid` paragraph ("Share your invite code so your partner can join…") under the widget in `App.jsx`
    - Keep the existing `HomeScreenWidget` "Waiting for partner" placeholder for the paired-but-no-snap case
    - _Requirements: 8.4_
  - [x] 11.9 Write unit tests for empty states and skeletons
    - Gallery empty state has exactly one action that calls `onOpenCamera`; no-partner state shows the code, labels the action "Share invite code" only when `navigator.share` exists and "Copy invite code" otherwise, and the old paragraph is gone; detail view shows the thumbnail at once with the "Loading full quality" indicator and no skeleton; loading states render skeletons and no full-screen spinner
    - _Requirements: 8.2, 8.3, 8.4, 8.5, 8.6_
  - [x] 11.10 Route the hardware back button through history
    - `MainActivity.java`: after `super.onCreate`, register an `OnBackPressedCallback` that calls `getBridge().getWebView().goBack()` when `canGoBack()`, and otherwise disables itself, dispatches the default back (exit), and re-enables; no `@capacitor/app`, no new dependency
    - `App.jsx`: `activeTabRef`; `selectTab` pushes one entry when leaving Camera, calls `history.back()` when returning to Camera, and `replaceState` between other tabs; `expandToGallery` goes through `selectTab`; register `setFallbackPopHandler(() => setActiveTab('camera'))` on mount and clear it on unmount
    - _Requirements: 13.1, 13.2_
  - [x] 11.11 Write unit tests for tab history in `src/App.history.test.jsx`
    - Camera → Archive pushes one entry; Archive → Latest replaces; a `popstate` with no dialog open returns to Camera; selecting Camera from another tab calls `history.back()` once; a `popstate` with a dialog open closes the dialog and leaves the tab unchanged
    - _Requirements: 13.1_
  - [x] 11.12 Guard against a competing back handler
    - Create `src/nativeDeps.guard.test.js`: read `package.json` and fail if `@capacitor/app` is in `dependencies` or `devDependencies`, with the message "`@capacitor/app` adds a back handler that competes with the OnBackPressedCallback in MainActivity.java (13.2); remove that callback first or do not add the plugin."
    - _Requirements: 13.2_

- [x] 12. Accessibility
  - [x] 12.1 Add descriptive alt text to snap images
    - `GalleryTile`, `HomeScreenWidget`, and the detail image use `` `Photo from ${snap.senderName || 'your partner'}, ${getTimeAgo(snap.createdAt)}` ``; the tile's visible footer gets `aria-hidden`
    - Update `SnapGallery.test.jsx` alt assertion (`Snap History` → sender + relative time)
    - Update `HomeScreenWidget.test.jsx` alt assertion (`Live Snap` → sender + relative time)
    - _Requirements: 9.1_
  - [x] 12.2 Name every camera control
    - Shutter "Take photo"; doodle "Draw on photo" with `aria-pressed`; clear doodle "Clear doodle"; filters as `role="radiogroup" aria-label="Filter"` of `role="radio"` buttons named by label, laid out as one non-wrapping row `flex gap-2 overflow-x-auto overscroll-x-contain snap-x snap-mandatory [scrollbar-width:none]` of `shrink-0 snap-start` chips, with the edge-fade `mask-image` applied only while the row overflows (`data-overflow` from a `ResizeObserver`); existing names kept verbatim
    - _Requirements: 9.2, 12.18_
  - [x] 12.3 Make the toast a persistent live region above every overlay
    - Create `src/components/ui/ToastRegion.jsx`: with no dialog open, portal a persistent `<div role="status" aria-live="polite" aria-atomic="true">` (`fixed z-[70]`, `.safe-toast-bottom`, centred, tokens) to `document.body` as its last child; with a dialog open, write the message into `topDialog().regionRef` and leave the body region empty, so TalkBack still announces it while `aria-modal` hides the rest of the page
    - `App.jsx` renders `<ToastRegion message={toast} />` in place of the conditional toast `<div>`
    - _Requirements: 9.3, 9.6_
  - [x] 12.4 Enforce 44 px touch targets on remaining raw controls
    - `min-h-11 min-w-11` on `BottomNav` tabs, `ReactionBar` emoji, `HomeScreenWidget` expand, `ProfileMenu` trigger; extend `CropEditor` handle hit areas with a transparent pseudo-element
    - _Requirements: 9.4_
  - [x] 12.5 Make layouts hold at 200 % font scale
    - `min-h-*` instead of fixed `h-*` on text containers; allow wrapping on the header subtitle (no `truncate`, no `whitespace-nowrap` on sentence text)
    - Set `--nav-h` from the measured `BottomNav` height via `ResizeObserver` and derive `.pb-nav` / `.safe-toast-bottom` from it; profile panel `max-h-[calc(100dvh-5rem)] overflow-y-auto`
    - Nav fallback: the same observer checks each label (`scrollWidth > clientWidth` or more than one line); if any does not fit, set `data-compact` on the nav and render every label `sr-only`, leaving icon-only tabs named by their labels; no `px` font cap (WebView text zoom scales it too)
    - _Requirements: 9.5, 12.13_
  - [x] 12.6 Write unit tests for accessibility
    - Tiles are buttons with the new alt text; camera controls are found by their names; toast region has `role="status"`, stays mounted as the last child of `document.body`, and moves its text into an open dialog's region; listed raw controls carry `min-h-11 min-w-11`; nav labels become `sr-only` with `data-compact` and tabs keep their names
    - _Requirements: 9.1, 9.2, 9.3, 9.4, 9.5, 9.6_

- [x] 13. Motion and feedback
  - [x] 13.1 Add the CSS-only tab transition
    - Wrap the current tab body in `<div key={activeTab} className="motion-safe:animate-tab-in">` (`TabTransition`); no JavaScript animation library
    - _Requirements: 10.1, 10.6_
  - [x] 13.2 Make reactions optimistic with rollback in `src/hooks/useSnapReactions.js`
    - Add the `optimistic` overlay (`undefined` none, `null` cleared, string emoji), `serverRef`/`optimisticRef`, `inFlightRef`/`queuedRef`, exported `isDefinitiveFailure(err)` (`permission-denied`, `not-found`, `invalid-argument`), and the `{ onToast }` option; toggle as today against the displayed value
    - Serialize writes with the refs: a tap during a write updates the overlay and replaces the queued value; when the write settles, the latest queued choice is written next (latest wins); never more than one write in flight
    - Success: drop the overlay. Definitive failure: drop the overlay and the queue, set `error`, `onToast("Could not save your reaction. Please try again.")`. Timeout (no `code`) / `unavailable` / any other code: keep the overlay until the listener's value matches, `onToast("Saved — will sync when you're back online")`
    - Ignore results after unmount or a snap change (`stale(snapAtStart)`); derive `myReaction`/`partnerReactions` from the merged map; keep returning `pending`
    - Stop passing `disabled={reactionPending}` to `ReactionBar` in `App` and `SnapGallery`, and drop `reactionPending` from the 7.1 `useMemo` deps
    - Replace the "No optimistic local state" module comment with the reason for the overlay and the write loop
    - Wire `{ onToast: showToast }` in `App` and pass `onToast` through `SnapGallery` to its own `useSnapReactions`; `useCircleReactions` stays read-only
    - _Requirements: 10.3, 10.4, 10.7_
  - [x] 13.3 Write property test for optimistic reactions in `useSnapReactions.test.js`
    - `Feature: snapit-perf-ux-polish, Property 9: Optimistic reaction settles to the server outcome`
    - Mock the listener with Firestore-like local echo and revert-on-reject; generate tap sequences with overlapping writes and outcomes drawn from resolve, definitive codes, `unavailable`, and a code-less timeout error
    - _Requirements: 10.3, 10.4, 10.7_
  - [x] 13.4 Show send progress and ignore repeat taps
    - In `useSendSnap` check and set `sendingRef` synchronously at the top of `sendSnap`; a second call returns immediately
    - `SendBar` renders `<Button variant="primary" loading={isSending}>` labelled "Sending…" while sending; idle name still matches `/send snap/i`
    - _Requirements: 10.5_
  - [x] 13.5 Write property test for ignored taps while loading
    - `Feature: snapit-perf-ux-polish, Property 14: A loading Button ignores every tap`
    - Cover `Button` with `loading` or `disabled`, and repeated `sendSnap` calls before the first settles calling `publishSnap` once
    - _Requirements: 7.1, 10.5_
  - [x] 13.6 Add shared press feedback to raw touch controls
    - Add the `.pressable` class (from 9.2) to `GalleryTile`, each `ReactionBar` emoji button, the `BottomNav` tab buttons, and the `HomeScreenWidget` expand button; remove `ReactionBar`'s `hover:scale-110` so the transforms do not compete
    - _Requirements: 10.2, 10.6, 10.8_
  - [x] 13.7 Show the offline and reconnecting banner
    - Create `src/hooks/useOnlineStatus.js` (initial `navigator.onLine !== false`, `online`/`offline` listeners, cleanup)
    - Create `src/hooks/useConnectionBanner.js`: `useConnectionBanner({ online, listening, fromCache })` returns `'offline'` while `!online`; `'reconnecting'` once `online && listening && fromCache` has held continuously for 5000 ms (timer started on the first cache-sourced delivery, cleared by a server delivery, by `listening` turning false, and on unmount); otherwise `null`
    - In `App.jsx` pass `online`, `listening` (latest-snap subscription active: circle and partner known), and `fromCache` from `useLatestSnap`; while the state is non-null render at the top of `<main>` an in-flow `role="status"` banner (`WifiOff` `aria-hidden`, amber tokens, `rounded-control`, `max-w-md mx-auto`) reading "Offline — showing saved photos" or "Reconnecting — showing saved photos"; it unmounts when the state returns to `null`
    - _Requirements: 13.3_
  - [x] 13.8 Write unit tests for press feedback and the banner
    - `.pressable` present on the four raw control types; `useOnlineStatus` initial value and event handling
    - `useConnectionBanner.test.js` with fake timers: `'offline'` while offline; `'reconnecting'` only after 5 s of continuous `fromCache` while online and listening, not at 4.9 s; `null` at once on a server delivery and while not listening
    - Banner has `role="status"`, shows the right text for each state, and hides on `online` and on a server delivery
    - _Requirements: 10.8, 13.3_
  - [x] 13.9 Add metadata changes to the latest-snap and history listeners
    - In `firebaseService.js` subscribe with `onSnapshot(q, { includeMetadataChanges: true }, next, fail)` in `subscribeLatestSnap` and `subscribeSnapHistory`
    - `subscribeLatestSnap` passes `meta = { fromServer, fromCache, hasPendingWrites }`; `subscribeSnapHistory` passes `(snaps, null, { fromCache, hasPendingWrites })` and, for a metadata-only snapshot after the first delivery (`snapshot.docChanges().length === 0`), re-delivers the same `lastSnaps` array; `SnapGallery` is unchanged
    - In `useLatestSnap.js` keep the previous `snap` object when `id` and `createdAt` time are unchanged (snaps are never updated in place; the client SDK has no public `updateTime`), update `fromServer`/`fromCache` only when they change, and return `fromCache` (false before the first delivery and when not subscribed); `useWidgetSync` is unchanged
    - Update the `firebaseService.listeners.test.js` fakes for the new call shape: `onSnapshot` takes `(q, optionsOrNext, next, fail)`, records the options, and captures the real handlers; `fakeSnapshot` gains `metadata.hasPendingWrites` and `docChanges()`; existing assertions keep passing
    - Add listener cases: both listeners receive `{ includeMetadataChanges: true }`; latest `meta` carries all three fields; a metadata-only history snapshot re-delivers the identical array
    - Update the callback doc comments in `firebaseService.js` and `useLatestSnap.js` to describe the `meta` fields and the dedupe
    - _Requirements: 13.3, 13.4_
  - [x] 13.10 Write unit tests for listener dedupe and widget sync
    - `useLatestSnap.test.jsx`: same `id` + `createdAt` keeps the object identity; `fromCache` true after a cache delivery, false after a server one, false with no partner
    - `useWidgetSync.test.jsx`: re-rendering with the identical snap object triggers no extra `syncWidgetCache`; a `fromServer` false → true flip with the same snap triggers exactly one sync with `replaceNewer: true`
    - _Requirements: 13.4_

- [x] 14. Control sizing and responsive layout
  - [x] 14.1 Add size tokens and the `size` / `fullWidth` props
    - Create `src/components/ui/sizes.js` with `CONTROL_SIZES` (`sm`/`md`/`lg` = `min-h-11`/`min-h-12`/`min-h-14`, glyphs 18/20/24, padding), `DEFAULT_SIZE = 'md'`, `SHUTTER` (`size-[4.5rem]`, glyph 28), and `CONTROL_MIN_PX`
    - `Button` and `IconButton` take `size` from the map (unknown falls back to `md`) and clone `icon` with the row's glyph size and `aria-hidden`
    - `Button` gains `fullWidth`: `false` content width, `true` `w-full`, `'mobile'` `w-full sm:w-auto`
    - _Requirements: 12.1, 12.2, 12.3, 12.6_
  - [x] 14.2 Apply `lg` to primary actions and 8 px gaps across screens
    - `size="lg"`: Send snap and Retake in `SendBar`, `AuthModal` submit and Google, `EmptyState` action, `CircleManager` Join and Create (Create stays `secondary`), `LoveComposer` "Leave it for her"
    - `fullWidth="mobile"`: `AuthModal` submit and Google, Join, Create, "Leave it for her"
    - Detail-view delete confirmation: Cancel (`ghost`) and Delete (`danger`) in `grid grid-cols-2 gap-2 sm:flex sm:justify-end`, both `md` with `fullWidth="mobile"`
    - Web shutter uses `SHUTTER` (72 px); detail Save, the confirm pair, segmented-control segments use `md`; filter chips, camera edit `IconButton`s, Copy invite, Randomize, header account control use `sm`
    - Replace `space-x-*` between adjacent controls with `gap-2` or more: filter chips, `AuthModal` and `LoveComposer` segmented controls, camera-error Retry, detail Save beside the filter badge
    - _Requirements: 12.4, 12.5, 12.6_
  - [x] 14.3 Responsive containers and gallery columns
    - Latest wrapper `w-full max-w-md mx-auto`; camera `Card` `max-w-2xl` → `max-w-md`; `LoveComposer` wrapper `max-w-md mx-auto`; Join and Create rows `flex-col sm:flex-row gap-2`
    - `<main>`: `p-4 md:p-8` → `pt-4 md:pt-8` with `.safe-x` and `[--safe-x-base:0.5rem] sm:[--safe-x-base:1rem] md:[--safe-x-base:2rem]`, so phones get the width back
    - Gallery card `p-2 sm:p-6`; grid `grid-cols-3 sm:grid-cols-4 lg:grid-cols-5 gap-2 sm:gap-3`; tiles `w-full aspect-[3/4]`; loading skeleton grid uses the same columns
    - Tiles below `sm`: photo, reaction badge, and a compact time chip (bottom-right, `bg-black/55 border-white/15 text-xs`, `getTimeAgo` without " ago", "Just now" → "now"); the sender/caption footer is `hidden sm:block` and the chip is `sm:hidden`
    - _Requirements: 12.7, 12.8, 12.9_
  - [x] 14.4 Size the camera box from `dvh` and add the short-landscape layout
    - Create `src/components/camera/layout.js`: move `MAX_BOX_WIDTH_REM`/`MAX_BOX_HEIGHT_REM` unchanged, add `CAMERA_BOX_MIN_REM = 10`, `PORTRAIT_FLOOR_DVH = 45`, `SHORT_VIEWPORT_PX = 500`, `CAMERA_BOX_MIN_CSS`, `CAMERA_BOX_HEIGHT_CSS` (with the `--camera-box-frozen` override), and pure `cameraBoxMin` and `cameraBoxHeight`; delete `CAMERA_CHROME_REM`
    - Set `--header-h` on `:root` from a `ResizeObserver` on the header in `App.jsx` (next to the 12.5 `--nav-h` observer), declare `--header-h`/`--nav-h` fallbacks in `src/index.css`, and set `--controls-h` on the camera `Card` from the block below the box
    - Box width `min(100%, MAX_BOX_WIDTH_REM, CAMERA_BOX_HEIGHT_CSS × ratio)`; `Card` `p-3 sm:p-5` sets `[--camera-pad:4rem] sm:[--camera-pad:5rem]`, `[--camera-box-min:min(45dvh,30rem)]`, and `[--camera-controls-h:var(--controls-h)]`
    - `SendBar` is the only sticky element: `sticky bottom-[var(--nav-h)] [html[data-kb-open]_&]:bottom-0 z-10 bg-ink-900 border-t border-white/10` with negative margins matching the Card padding
    - Caption focus freeze: on caption `focus` set `--camera-box-frozen` on the Card to the box's current `getBoundingClientRect().height` in px; remove it on `blur`
    - Under `[@media(max-height:499px)]:` the `Card` becomes `flex-row gap-4 max-w-2xl p-3` with `--camera-pad: 3rem`, `--camera-box-min: 10rem`, and `--camera-controls-h: 0px`; the side column scrolls the edit rows and pins `CaptureControls`/`SendBar` (`static`) at its end
    - `CropEditor` frame uses the same clamp instead of `100dvh - 27rem`, with Apply/Cancel beside the frame under the same variant
    - `CameraSnap*.test.jsx` unmodified
    - _Requirements: 12.7, 12.10, 12.11, 12.15, 12.18, 12.19_
  - [x] 14.5 Switch `Modal` and `Sheet` between bottom sheet and dialog
    - `Modal placement="sheet"` (default) below `sm`: backdrop `items-end`, panel `w-full rounded-t-sheet` with safe-area bottom padding; at `sm`: `sm:items-center sm:p-4`, `sm:rounded-sheet`, `sm:max-w-sm`/`md`/`lg` per `size`
    - `Modal placement="center"`: backdrop `items-center justify-center p-4` and panel `rounded-sheet max-w-sm`/`md`/`lg` at every width (`SurpriseOverlay`, Gallery detail)
    - `Sheet anchor="bottom"` centres at `sm:max-w-md`; `anchor="top-end"` stays a dropdown `w-[min(20rem,calc(100vw-2rem))]`
    - Panels `max-h-[calc(100dvh-var(--kb-inset,0px)-1rem)] overflow-y-auto overscroll-contain`; backdrop `pb-[var(--kb-inset,0px)]`
    - _Requirements: 12.12, 12.14_
  - [x] 14.6 Make the header and bottom nav hold at 320 px
    - Header: logo `shrink-0`, title block `min-w-0` without `truncate`, `gap-2` between groups, account control `Button size="sm" aria-label="Sign Up / Login"` showing "Sign in" below `sm` (`sm:hidden`) and "Sign Up / Login" from `sm` (`hidden sm:inline`); subtitle also `[@media(max-height:499px)]:hidden`
    - `BottomNav`: tabs `min-h-12`, labels `text-xs leading-tight` with no `truncate`; at default font scale at 320 px no label triggers the 12.5 `data-compact` fallback
    - _Requirements: 12.5, 12.7, 12.13_
  - [x] 14.7 Add `useVisualViewportInset` and remove `vh`
    - Create `src/hooks/useVisualViewportInset.js` with pure `keyboardInset` and the hook from the design: `--kb-inset` and `data-kb-open` on `<html>`, `scrollIntoView` when the focused field is covered, listeners on `visualViewport` `resize`/`scroll` and `focusin`; no-op with `0px` when `visualViewport` is missing; do not add `@capacitor/keyboard`
    - Call the hook once in `App`; `BottomNav` adds `[html[data-kb-open]_&]:hidden`
    - In `android/app/src/main/AndroidManifest.xml` add `android:windowSoftInputMode="adjustResize"` to the `.MainActivity` `<activity>`; leave `configChanges` and the Capacitor `SystemBars` defaults unchanged
    - `min-h-screen` → `min-h-dvh` in `App.jsx` and `index.html`; `SurpriseOverlay` `max-h-[45vh]` → `max-h-[45dvh]`
    - _Requirements: 12.14, 12.15_
  - [x] 14.8 Write property test for control sizes
    - `Feature: snapit-perf-ux-polish, Property 15: Control sizes match the size table`
    - Generate size (including omitted) × variant for `Button` and `IconButton`; assert one `min-h-N` class with N × 4 equal to `CONTROL_MIN_PX`, ≥ 44, and the glyph size
    - _Requirements: 12.1, 12.2, 12.3_
  - [x] 14.9 Write property test for the camera box
    - `Feature: snapit-perf-ux-polish, Property 16: Camera box fits the viewport`
    - Viewport 300–1400 px, controls 0 and short padding below 500 px, `minH = cameraBoxMin({ viewportH })`; assert the result is in `[minH, maxH]`, box + chrome ≤ viewport whenever viewport − chrome ≥ `minH`, and the portrait box is never below `min(0.45 × viewportH, 480)`
    - _Requirements: 12.10, 12.11_
  - [x] 14.10 Write unit tests in `src/layout.test.js`
    - Size classes and `md` default; `fullWidth="mobile"` renders `w-full sm:w-auto`; gallery grid has `grid-cols-3 sm:grid-cols-4 lg:grid-cols-5`; `keyboardInset` examples
    - Header, `<main>`, nav, toast region, and sheets carry `.safe-x`; the Latest `ReactionBar` renders after the photo box (outside it) and the caption pill uses `bottom-3`; `Modal placement="center"` has no `items-end` class
    - Scan `src/` and `index.html` with comments stripped for `100vh`, `\d+vh\b`, `h-screen`, and `min-h-screen`
    - _Requirements: 12.1, 12.6, 12.9, 12.12, 12.14, 12.15, 12.16, 12.17_
  - [x] 14.11 Pad for left/right safe-area insets
    - Apply `.safe-x` with a per-site `--safe-x-base`: header (`1rem`, replacing `px-4`), `BottomNav` `ul` (`0.5rem`, replacing `px-2`), bottom-sheet panels and centred `Modal` backdrops; `<main>` already has it from 14.3
    - Toast region `max-w-[calc(100%-2rem-env(safe-area-inset-left,0px)-env(safe-area-inset-right,0px))]`
    - _Requirements: 12.15_
  - [x] 14.12 Bound the Latest photo and move the reaction bar below it
    - In `src/components/camera/layout.js` add `LATEST_BOX_MAX_REM = 32` and `LATEST_BOX_HEIGHT_CSS` (same clamp shape as the camera box, using `--header-h`, `--nav-h`, `--latest-below-h`, `--latest-pad`)
    - `HomeScreenWidget` `size="large"`: width `min(100%, 24rem, calc(LATEST_BOX_HEIGHT_CSS × boxRatio))`; render `reactionBar` after the photo box in a `flex flex-col items-center gap-3` wrapper instead of absolutely over the photo; caption pill always `bottom-3`
    - Latest wrapper in `App.jsx` sets `[--latest-below-h:4rem] [--latest-pad:3rem]` and `[@media(max-height:499px)]:[--latest-pad:2rem]` with `py-3`
    - `HomeScreenWidget.test.jsx` passes unchanged apart from the 12.1 alt-text update
    - _Requirements: 12.16, 12.17_

- [~] 15. Checkpoint - Ensure all tests pass, ask the user if questions arise.

- [x] 16. Verification records
  - [x] 16.1 Write the device checklist and before/after template into `perf-baseline.md`
    - Add the manual device checklist from the design (sign-in flows, send and widget receive, JPEG backward compatibility, archive save as `.webp`, reactions and the offline banner with airplane mode, overlays on a throttled connection, hardware back through dialogs and tabs, reduced motion, 200 % font including the icon-only nav fallback, TalkBack including a toast raised inside an open sheet, and the viewport/orientation matrix: 320, 360, 390, 412, 768, 1024 px portrait and 740×360 landscape)
    - Add the Latest hero A/B check: the same photo as a WebP 0.85 thumbnail and as the old JPEG 0.92 thumbnail, viewed at hero width where the 480 px thumbnail is upscaled, compared for banding, blocking, and colour shift
    - Add a before/after table for Initial_Route gzip, average decoded bytes per snap (thumbnail and full), and Firestore reads per open on cold and warm cache, with the measurement method, for the user to fill on the device
    - _Requirements: 11.2, 11.3, 12.7_
  - [x] 16.2 Record the after bundle sizes
    - Run `npm run build && npm run size -- --json` and add the `after` table and raw JSON to `perf-baseline.md` next to `before`
    - _Requirements: 11.1, 11.3_
  - [x] 16.3 Add the release gates to `perf-baseline.md`
    - Add a "Release gates" section with the line `Widget WebP decode (release gate): PASS | FAIL` for the device to fill, covering both the foreground-sync and FCM-push paths
    - Under it, the one-line fallback: "On FAIL, set `THUMB_FORMAT = 'jpeg'` in `src/utils/imageOptimizer.js`; that is the only change needed."
    - Record the 5.9 outcome (which levers were applied and the resulting Initial_Route gzip) and the Latest hero A/B result as information, not gates
    - _Requirements: 2.10, 2.14, 3.6, 11.2_
## Notes

- Tasks marked with `*` are optional test tasks and can be skipped for a faster MVP.
- Task 1.2 must run before any other code change so the baseline reflects the untouched app.
- Task 5.9 applies its levers in order and stops at the first build within budget; it is a hard stop only if the Initial_Route is still above 250 KB gzip after lever 3, and the budget is never changed.
- Waves only run tasks in parallel when they touch disjoint files; tasks that edit `App.jsx`, `SnapGallery.jsx`, `CameraSnap.jsx`, `HomeScreenWidget.jsx`, or `src/index.css` are serialized.
- Tasks 11.10 (`MainActivity.java`) and 14.7 (`AndroidManifest.xml`) are the only native changes outside the widget path; they are verified on the device pass, not by the JVM harness.
- The release is gated on the 16.3 `Widget WebP decode` line reading PASS.
- Manual steps are out of scope as tasks: installing the release APK, the device checklist, and filling the device-measured rows in `perf-baseline.md`.

## Task Dependency Graph

```json
{
  "waves": [
    { "id": 0, "tasks": ["1.1"] },
    { "id": 1, "tasks": ["1.2"] },
    { "id": 2, "tasks": ["1.3", "2.1", "3.1", "4.1", "4.2"] },
    { "id": 3, "tasks": ["1.4", "2.2", "2.3", "3.2", "4.3"] },
    { "id": 4, "tasks": ["1.5", "2.4", "3.3", "4.4"] },
    { "id": 5, "tasks": ["2.5", "3.4", "4.5"] },
    { "id": 6, "tasks": ["2.6", "2.7", "3.5", "4.6", "5.2"] },
    { "id": 7, "tasks": ["2.8", "5.1"] },
    { "id": 8, "tasks": ["5.3", "5.6"] },
    { "id": 9, "tasks": ["5.4", "5.5", "5.7"] },
    { "id": 10, "tasks": ["5.10"] },
    { "id": 11, "tasks": ["5.8"] },
    { "id": 12, "tasks": ["5.9"] },
    { "id": 13, "tasks": ["6.1"] },
    { "id": 14, "tasks": ["6.2"] },
    { "id": 15, "tasks": ["7.1"] },
    { "id": 16, "tasks": ["7.2"] },
    { "id": 17, "tasks": ["7.3"] },
    { "id": 18, "tasks": ["7.4"] },
    { "id": 19, "tasks": ["7.5"] },
    { "id": 20, "tasks": ["9.1"] },
    { "id": 21, "tasks": ["9.2", "9.3", "9.4"] },
    { "id": 22, "tasks": ["9.5", "10.1", "10.2"] },
    { "id": 23, "tasks": ["10.3", "10.4", "10.6"] },
    { "id": 24, "tasks": ["10.5", "10.7", "10.8"] },
    { "id": 25, "tasks": ["11.1", "11.2", "11.4", "11.5", "11.6", "11.7"] },
    { "id": 26, "tasks": ["11.3", "11.8"] },
    { "id": 27, "tasks": ["11.10"] },
    { "id": 28, "tasks": ["11.9", "11.11", "11.12"] },
    { "id": 29, "tasks": ["12.1", "12.2", "12.3"] },
    { "id": 30, "tasks": ["12.4"] },
    { "id": 31, "tasks": ["12.5"] },
    { "id": 32, "tasks": ["12.6"] },
    { "id": 33, "tasks": ["13.1", "13.4"] },
    { "id": 34, "tasks": ["13.2", "13.5"] },
    { "id": 35, "tasks": ["13.3", "13.6", "13.9"] },
    { "id": 36, "tasks": ["13.7", "13.10"] },
    { "id": 37, "tasks": ["13.8", "14.1"] },
    { "id": 38, "tasks": ["14.2", "14.5", "14.8"] },
    { "id": 39, "tasks": ["14.3"] },
    { "id": 40, "tasks": ["14.4"] },
    { "id": 41, "tasks": ["14.6", "14.9"] },
    { "id": 42, "tasks": ["14.7"] },
    { "id": 43, "tasks": ["14.11"] },
    { "id": 44, "tasks": ["14.12"] },
    { "id": 45, "tasks": ["14.10"] },
    { "id": 46, "tasks": ["16.1"] },
    { "id": 47, "tasks": ["16.2"] },
    { "id": 48, "tasks": ["16.3"] }
  ]
}
```
