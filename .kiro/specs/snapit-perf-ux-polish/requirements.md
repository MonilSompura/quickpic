# Requirements Document

## Introduction

SnapIt is a private photo-sharing app for two partners: React 18 + Vite + Tailwind inside a Capacitor 8 Android WebView, Firebase on the free Spark plan, and a Cloudflare Worker for push. Photos are base64 data URLs stored in Firestore: a thumbnail inline on `snaps/{id}` and a full image in `snapImages/{id}`. Retention keeps `SNAP_QUOTA` (30) snaps per circle.

On Spark, egress (10 GiB/month) and document reads (50K/day) are the binding limits. Firestore runs with the default memory cache, so every app open re-downloads the gallery thumbnails, and the archive listener loads up to 50 snaps even though retention never keeps more than 30. The UI has grown by accretion: sub-12px text, ad-hoc buttons and modals, full-screen spinners, and uneven accessibility.

This feature makes the app cheaper to run and faster to load first, then polishes the UI. The decisions are fixed:

- **D1 — Polish, not redesign.** Keep the dark `ink` surfaces with the `brand`/`blush` pink accent.
- **D2 — Performance first, then UI.** Requirements 1–5 land before the UI requirements 6–10, 12, and 13.
- **D3 — No Firestore schema or security-rule changes.**
- **D4 — No router and no state library.**
- **D5 — No new runtime dependencies.** Dev-only tooling is allowed only where stated.
- **D6 — Backward-compatible images.** Existing JPEG snaps keep rendering in the app, the archive, and the native widget.
- **D7 — Refactors preserve behaviour,** proven by the existing test suites.

Out of scope: a light theme, haptics, splitting `firebaseService.js`, and moving images to Firebase Storage (requires Blaze). Cloudflare R2 migration remains deferred as recorded in the `free-tier-usage-audit` spec.

## Glossary

- **SnapIt_App**: The React application running inside the Capacitor Android WebView.
- **App_Shell**: The root component (`src/App.jsx`) that composes hooks, tabs, header, bottom navigation, and toasts.
- **Firebase_Bootstrap**: The Firebase initialization module (`src/firebase.js`).
- **Firebase_Service**: The Firestore service layer (`src/utils/firebaseService.js`).
- **Image_Optimizer**: The image sizing and encoding module (`src/utils/imageOptimizer.js`).
- **Widget_Cache_Bridge**: The WebView-to-native cache bridge (`src/utils/widgetCache.js`) and its native counterparts (`WidgetCachePlugin`, `WidgetCacheStore`, `SnapMessagingService`, `SnapWidgetProvider`).
- **Native_Widget**: The Android home screen widget, which decodes the cached thumbnail with `BitmapFactory`.
- **Size_Check**: The Node script run by `npm run size` that measures gzip sizes of the production build.
- **Initial_Route**: The JavaScript and CSS the browser loads before first render: `index.html` plus every chunk it references eagerly, excluding dynamically imported chunks.
- **Lazy_Loader**: The existing `LazyTab` + `importWithTimeout` + `LazyLoadErrorBoundary` pattern in `App.jsx` (10-second timeout, retry control).
- **Camera_Component**: The capture and send screen (`src/components/CameraSnap.jsx`).
- **Gallery**: The archive screen (`src/components/SnapGallery.jsx`).
- **Design_Tokens**: The type scale, radius, shadow, and colour values defined in `tailwind.config.js` and consumed through Tailwind classes or `theme()`.
- **UI_Primitives**: The shared components under `src/components/ui/`: `Button`, `IconButton`, `Card`, `Sheet`, `Modal`, `Skeleton`, `EmptyState`.
- **Toast_Manager**: The toast hook (`src/hooks/useToast.js`) and its rendered element.
- **Reduced_Motion**: The user preference reported by `prefers-reduced-motion: reduce`.
- **SNAP_QUOTA**: The retained-snap limit per circle exported by `src/utils/prune.js` (30).
- **Test_Suite**: `npm test`, `npm run test:rules`, `npm run test:integration`, `npm run test:widget-cache`, and `npm run lint`, chained by `npm run test:all`.

## Requirements

### Requirement 1: Measurable Bundle Budgets

**User Story:** As a maintainer, I want bundle budgets enforced by a script, so that load-time regressions fail the build instead of shipping.

**Rationale:** The budgets (≤250 KB gzip initial route, ≤600 KB gzip total) already exist in the `snapit-optimization` spec but are only noted in a `vite.config.js` comment; Rollup's `chunkSizeWarningLimit` measures raw size, not gzip.

#### Acceptance Criteria

1. THE Size_Check SHALL be a Node script that uses only Node built-ins (`fs`, `path`, `zlib`) and adds no dependency to `package.json`.
2. WHEN `npm run size` runs after `vite build`, THE Size_Check SHALL compute the gzip size of the Initial_Route by parsing `dist/index.html` for its eagerly referenced scripts, module preloads, and stylesheets.
3. WHEN `npm run size` runs, THE Size_Check SHALL compute the total gzip size of all JavaScript and CSS files in `dist/assets`.
4. IF the Initial_Route gzip size exceeds 250 KB or the total gzip size exceeds 600 KB, THEN THE Size_Check SHALL print each measured size beside its budget and exit with a non-zero status.
5. THE Size_Check SHALL print a per-file table of raw and gzip sizes, marking which files belong to the Initial_Route.
6. THE `test:all` script SHALL run `npm run size` after `npm run build`.
7. THE repository SHALL record the baseline Initial_Route gzip size, total gzip size, and per-chunk sizes measured before any other requirement in this spec is implemented.

### Requirement 2: Free-Tier Read and Egress Efficiency

**User Story:** As the owner of a Spark-plan project, I want each app open and each snap to cost as few reads and bytes as possible, so that two people can use the app daily without approaching the free-tier limits.

**Rationale:** Egress and reads are the binding Spark limits. Without a persistent cache every open re-downloads up to 50 thumbnails at up to 96 KB each; retention means at most 30 can exist.

#### Acceptance Criteria

1. THE Firebase_Bootstrap SHALL initialize Firestore with `initializeFirestore`: on native a `persistentLocalCache` using `persistentSingleTabManager`, and in the browser a `memoryLocalCache` (the SDK closes IndexedDB when a page is hidden, which stops live listeners).
2. IF IndexedDB is unavailable or the persistent cache fails to initialize, THEN THE Firebase_Bootstrap SHALL fall back to `memoryLocalCache`, log one warning, and continue startup without surfacing an error to the user.
3. WHERE the emulator configuration is set, THE Firebase_Bootstrap SHALL connect the Firestore instance to the emulator exactly as the current memory-cache instance does.
4. WHEN the SnapIt_App is reopened on a warm cache within Firestore's 30-minute listener-resume window, THE Firebase_Service SHALL incur billed reads only for snap, reaction, and circle documents that changed since the last session.
5. THE Firebase_Service SHALL clamp `subscribeSnapHistory` and the one-shot history read to `SNAP_QUOTA` imported from `src/utils/prune.js` instead of the separate constant 50, and THE Gallery SHALL request the same limit.
6. WHEN encoding a new snap, THE Image_Optimizer SHALL encode as `image/webp` if `canvas.toDataURL('image/webp')` returns a `data:image/webp` URL, and SHALL otherwise encode as `image/jpeg`.
7. THE Image_Optimizer SHALL cap the thumbnail at 48 KB and the full image at 400 KB decoded, keep the 480 px and 1920 px longest-edge limits, and start the quality ladder at 0.85.
8. THE Image_Optimizer SHALL keep its hard post-condition that no payload above its cap is ever returned.
9. THE Native_Widget SHALL display a WebP thumbnail delivered through either the foreground Widget_Cache_Bridge or the FCM REST fetch, and `npm run test:widget-cache` SHALL cover a WebP payload.
10. IF any widget path cannot decode WebP on a supported Android version, THEN THE Image_Optimizer SHALL encode the thumbnail as JPEG while the full image may remain WebP.
11. WHEN a snap is saved to the device gallery, THE Widget_Cache_Bridge SHALL write the file with the MIME type and extension of the actual payload instead of the hardcoded `image/jpeg` and `.jpg`.
12. THE SnapIt_App SHALL continue to render existing JPEG snaps in the latest view, the Gallery, the detail view, and the Native_Widget.
13. WHEN `loveService` runs a one-shot query (`fetchLoveNotes`, `fetchMyLoveNotes`, `fetchMemories`), THE SnapIt_App SHALL read it with `getDocsFromCache` IF the last successful server read of that same query (timestamp in `localStorage`, keyed by circle id and query) is younger than 30 minutes and the cached result is non-empty, and SHALL otherwise read it with `getDocs` and record the time; any cache error SHALL fall back to the server read; a readable note body SHALL be read with `getDocFromCache`, falling back to `getDoc`.
14. THE release SHALL be gated on the widget WebP device check recorded as PASS in `perf-baseline.md`, and IF it is recorded as FAIL, THEN `THUMB_FORMAT` SHALL be set to `'jpeg'` before release; `npm run test:widget-cache` SHALL also verify that a captured canvas WebP thumbnail is a well-formed still WebP (RIFF/`WEBP` container with a `VP8 `, `VP8L`, or non-animated `VP8X` bitstream) whose longest edge is at most 480 px.

### Requirement 3: Smaller Initial Load

**User Story:** As a user on a low-end phone, I want the app to open quickly, so that I can send a photo without waiting for code I am not using.

**Rationale:** `AuthModal`, `SurpriseOverlay`, `CropEditor`, and `ProfileMenu` are imported eagerly even though each appears only after a user action or a specific state. `getAuth` registers the browser popup/redirect resolver, which the Capacitor build never uses.

#### Acceptance Criteria

1. THE App_Shell SHALL load `AuthModal`, `SurpriseOverlay`, `CropEditor`, and the `ProfileMenu` dropdown through the Lazy_Loader, keeping its 10-second timeout and retry control.
2. THE App_Shell SHALL not request a lazy chunk during initial render, and SHALL otherwise request it only when the component is about to be shown or through the idle prefetch in 3.7.
3. WHILE a lazy overlay chunk is loading, THE App_Shell SHALL keep the current screen interactive and SHALL not show a full-screen spinner.
4. THE Firebase_Bootstrap SHALL initialize Auth with `initializeAuth` and only the persistence it needs (native: IndexedDB then `localStorage`; browser: `localStorage` then memory), and SHALL not pass `browserPopupRedirectResolver`; the browser Google popup passes it explicitly from a dynamically imported module.
5. THE existing email/password and native Google sign-in flows SHALL keep working after the Auth change.
6. THE Initial_Route SHALL be at most 250 KB gzip as reported by the Size_Check.
7. WHEN the browser is idle after first paint (`requestIdleCallback`, with a `setTimeout` fallback), THE App_Shell SHALL prefetch the `AuthModal` chunk while signed out and the `ProfileMenuPanel` chunk always, and THE Camera_Component SHALL prefetch the `CropEditor` chunk after the first capture; a failed prefetch SHALL be silent and SHALL not affect the later on-demand load.
8. (Not triggered: the Initial_Route is 240.1 KB gzip with browser Google popup sign-in kept; see `perf-baseline.md`.) IF the Initial_Route still exceeds 250 KB gzip after the behaviour-preserving levers in the design, THEN THE Firebase_Service SHALL remove the browser `signInWithPopup` branch so that `browserPopupRedirectResolver` is referenced nowhere, THE `AuthModal` SHALL hide the Google button and its "or use email" divider WHILE `Capacitor.isNativePlatform()` is false, email/password sign-in SHALL remain in the browser, and native Google sign-in SHALL be unchanged.

### Requirement 4: Lighter Image Rendering

**User Story:** As a user scrolling the archive, I want images to load smoothly, so that the app does not stutter or jump.

#### Acceptance Criteria

1. THE SnapIt_App SHALL set `loading="lazy"` on every snap `<img>` except the latest snap shown above the fold and the Gallery detail image, which SHALL use `loading="eager"`.
2. THE SnapIt_App SHALL set `decoding="async"` on every snap `<img>`.
3. THE SnapIt_App SHALL give every snap `<img>` explicit `width` and `height` attributes or a container with a fixed aspect ratio, so that loading causes no layout shift.
4. THE Gallery tiles and the latest-snap preview SHALL not apply `hover:scale` or `group-hover:scale` transforms.
5. THE SnapIt_App SHALL limit `backdrop-blur` to the sticky header and the bottom navigation.
6. WHERE `backdrop-filter` is unsupported, THE header and bottom navigation SHALL render a solid `ink` background with no loss of legibility.
7. THE pills and badges drawn over photos (the `HomeScreenWidget` sender, time, and caption pills, the Camera_Component caption pill, and the Gallery reaction badge) SHALL use a dark translucent background of about `bg-black/55` with a `border-white/15` border instead of a light translucent one.

### Requirement 5: Fewer Re-renders

**User Story:** As a user, I want the camera to stay responsive, so that a reaction or toast elsewhere does not make it lag.

#### Acceptance Criteria

1. THE App_Shell SHALL wrap every handler passed as a prop (`handleLogout`, `handleSnapSent`, auth-modal open/close, tab selection, expand) in `useCallback`, and SHALL not pass inline arrow functions to memoized children.
2. THE `BottomNav`, `HomeScreenWidget`, `ReactionBar`, and Gallery tile components SHALL be wrapped in `React.memo`.
3. THE Camera_Component SHALL be split into hooks (camera stream, capture, send) and presentational subcomponents with no change in behaviour.
4. WHEN a reaction or toast state changes, THE Camera_Component SHALL not re-render, as verified by a render-count test.
5. THE existing Camera_Component tests SHALL pass unchanged after the split.

### Requirement 6: Design Tokens

**User Story:** As a maintainer, I want one source of truth for type, radius, shadow, and colour, so that screens stay consistent and readable.

**Rationale:** Text as small as `text-[9px]` appears in the Gallery, and `index.css` repeats palette hex values by hand.

#### Acceptance Criteria

1. THE Design_Tokens SHALL keep Tailwind's type steps from `xs` up to at least `4xl`, with `xs` = 12 px as the smallest step.
2. THE SnapIt_App source SHALL contain no `text-[9px]`, `text-[10px]`, or `text-[11px]` classes.
3. THE Design_Tokens SHALL define named radius and shadow tokens, and the UI_Primitives SHALL use them.
4. THE `ink-400` text colour SHALL meet a WCAG AA contrast ratio of at least 4.5:1, and THE `ink-500` colour SHALL meet a non-text contrast ratio of at least 3:1, against every background they are used on, adjusting the token values while keeping their neutral hue.
5. THE SnapIt_App SHALL show a global `focus-visible` ring in the brand colour on every interactive element other than text inputs and SHALL not show it for pointer focus.
6. WHILE Reduced_Motion is set, THE SnapIt_App SHALL disable animations and transitions globally.
7. THE `src/index.css` file SHALL reference palette values through `theme()` and SHALL contain no hardcoded hex colours.
8. THE SnapIt_App SHALL not use `ink-500` for body, caption, label, or placeholder text, and SHALL reserve it for icons, borders, and disabled states; THE `ink-300` token SHALL be lightened so that `ink-300` against `ink-400` has a contrast ratio of at least 1.5:1.
9. WHEN a text input, textarea, or select receives focus, THE SnapIt_App SHALL indicate it with a brand-coloured border and no additional outline ring.

### Requirement 7: Shared UI Primitives

**User Story:** As a maintainer, I want a small set of shared components, so that buttons, cards, and dialogs behave the same everywhere.

#### Acceptance Criteria

1. THE `Button` primitive SHALL support `primary`, `secondary`, `ghost`, and `danger` variants, a `loading` state that shows a spinner and blocks clicks, and a `disabled` state, with a touch target of at least 44×44 px.
2. THE `IconButton` primitive SHALL require an `aria-label` and SHALL have a touch target of at least 44×44 px.
3. THE `Card` primitive SHALL apply the surface, border, radius, and shadow Design_Tokens.
4. WHEN a `Sheet` or `Modal` opens, THE primitive SHALL set `role="dialog"` and `aria-modal="true"`, move focus inside, and trap Tab and Shift+Tab within it.
5. WHEN Escape is pressed or the backdrop is tapped, THE `Sheet` or `Modal` SHALL close, and WHEN it closes, THE primitive SHALL return focus to the element that opened it.
6. THE `Skeleton` primitive SHALL render a placeholder of a given shape and size and SHALL be hidden from assistive technology.
7. THE `EmptyState` primitive SHALL render an icon, a title, a short message, and at most one action.
8. THE UI_Primitives SHALL have unit tests covering the criteria above.
9. WHEN a `Sheet` or `Modal` opens, THE primitive SHALL push one browser history entry with `history.pushState`, and WHEN a `popstate` event arrives while it is the top-most open dialog, THE primitive SHALL close.
10. WHEN a `Sheet` or `Modal` is closed by Escape, the backdrop, a close control, or its parent, THE primitive SHALL call `history.back()` exactly once to consume its own entry, and that `popstate` SHALL not close any other dialog.
11. WHILE dialogs are nested, THE UI_Primitives SHALL close them top-most first, one per `popstate`.

### Requirement 8: Consistent Screens

**User Story:** As a user, I want every screen to look and behave alike, so that the app feels finished.

#### Acceptance Criteria

1. THE App_Shell, Camera_Component, Gallery, `CircleManager`, `LoveComposer`, `AuthModal`, `ProfileMenu`, and `SurpriseOverlay` SHALL use the UI_Primitives for buttons, cards, and dialogs.
2. WHILE content is loading, THE SnapIt_App SHALL show a `Skeleton` shaped like that content instead of a full-screen spinner.
3. WHEN a circle has no snaps, THE Gallery SHALL show an `EmptyState` whose action opens the camera.
4. WHEN the user has no partner, THE latest view SHALL show an `EmptyState` that displays the invite code itself and whose single action is "Copy invite code", or "Share invite code" using `navigator.share` WHERE `navigator.share` exists, and SHALL show no other invite paragraph.
5. WHEN the archive is empty, THE Gallery SHALL show an `EmptyState` with exactly one next action.
6. WHEN the Gallery detail view opens, THE Gallery SHALL show the snap's thumbnail at once instead of a `Skeleton`, swap to the full image when it has loaded, and show a small non-blocking "Loading full quality" indicator meanwhile.

### Requirement 9: Accessibility

**User Story:** As a user relying on TalkBack or large text, I want every control to be labelled and every layout to hold, so that I can use the app fully.

#### Acceptance Criteria

1. THE Gallery tiles SHALL be `<button>` elements, and each tile image SHALL have alt text naming the sender and the relative time.
2. THE camera, flip, filter, capture, crop, and send controls SHALL each have an accessible name.
3. THE Toast_Manager element SHALL have `role="status"` so that screen readers announce it politely.
4. THE SnapIt_App SHALL give every interactive element a touch target of at least 44×44 px.
5. WHEN Android font scale is set to 200%, THE SnapIt_App SHALL show no clipped, overlapping, or horizontally scrolling content on any screen, except that THE bottom navigation MAY render its tabs icon-only, keeping each label as the tab's accessible name, when a label would not fit its tab.
6. THE Toast_Manager live region SHALL render above every overlay, including `SurpriseOverlay`, and SHALL still be announced by TalkBack while an `aria-modal` dialog is open.

### Requirement 10: Motion and Feedback

**User Story:** As a user, I want taps and sends to respond immediately, so that I know the app heard me.

#### Acceptance Criteria

1. WHEN the active tab changes, THE App_Shell SHALL play a CSS-only transition with no JavaScript animation library.
2. THE `Button` and `IconButton` primitives SHALL show a visible pressed state.
3. WHEN the user reacts to a snap, THE SnapIt_App SHALL show the reaction immediately before the write completes, SHALL keep the reaction bar enabled and undimmed while the write is in flight, and SHALL issue reaction writes one at a time.
4. IF the reaction write fails with `permission-denied`, `not-found`, or `invalid-argument`, THEN THE SnapIt_App SHALL restore the previous reaction and show a toast explaining the failure.
5. WHILE a snap is being encoded and sent, THE send button SHALL show progress and SHALL ignore further taps.
6. WHILE Reduced_Motion is set, THE SnapIt_App SHALL show no tab transition, press animation, or other motion.
7. IF the reaction write times out or fails with `unavailable` or any other code not listed in 10.4, THEN THE SnapIt_App SHALL keep the reaction displayed and show the toast "Saved — will sync when you're back online".
8. THE Gallery tiles, `ReactionBar` buttons, bottom navigation tabs, and the `HomeScreenWidget` expand control SHALL show a pressed state from one shared press-feedback utility.

### Requirement 11: Verification

**User Story:** As a maintainer, I want before/after evidence, so that I know the changes helped and broke nothing.

#### Acceptance Criteria

1. THE Test_Suite SHALL pass in full, including unit, rules, integration, widget-cache, lint, build, and Size_Check.
2. THE release APK SHALL be installed and exercised on a real low-end Android device covering sign-in, send, receive on the widget, archive, reactions, the hardware back button, offline use, reduced-motion and 200% font settings, and the viewport widths and orientations listed in Requirement 12.7.
3. THE repository SHALL record before and after values for Initial_Route gzip size, average decoded bytes per snap (thumbnail and full), and Firestore reads per app open on a cold cache and on a warm cache.

### Requirement 12: Control Sizing and Responsive Layout

**User Story:** As a user on any phone size or orientation, I want controls that are easy to hit and screens that fit, so that nothing is cramped, cut off, or needs sideways scrolling.

**Rationale:** Buttons are sized ad hoc (`px-3 py-1` pills next to a 64 px shutter), the camera box is sized against a fixed 25 rem chrome guess that goes negative on a 360 px-tall landscape screen, the archive shows two columns on every phone, and the app shell uses `min-h-screen` (`100vh`). The manifest does not lock orientation, so landscape is reachable.

#### Acceptance Criteria

1. THE `Button` primitive SHALL offer sizes `sm`, `md`, and `lg` with minimum heights of 44, 48, and 56 px, and SHALL default to `md`.
2. THE `IconButton` primitive SHALL offer sizes `sm`, `md`, and `lg` with square targets of 44, 48, and 56 px, and THE camera shutter SHALL be 72 px.
3. THE UI_Primitives SHALL render icon glyphs at 18, 20, and 24 px for `sm`, `md`, and `lg`, and SHALL take heights, glyph sizes, and padding from one shared size token set.
4. THE primary action on each screen (Send snap, the `AuthModal` submit, the `EmptyState` action, Join and Create circle, and the `LoveComposer` save "Leave it for her") SHALL use size `lg`, and buttons presented as a pair SHALL share one size: Retake with Send snap (`lg`), and `AuthModal` Google sign-in with its submit (`lg`).
5. THE SnapIt_App SHALL leave a gap of at least 8 px between adjacent interactive targets, including segmented controls and chip rows.
6. WHILE the viewport is narrower than the `sm` breakpoint (640 CSS px, Tailwind's default), THE primary buttons in forms, sheets, and dialogs SHALL span the full width of their container, except a paired confirm/cancel (the Gallery detail Cancel and Delete), which SHALL share a two-column row; at `sm` and above they SHALL size to their content.
7. THE SnapIt_App SHALL support viewports 320–1280 CSS px wide in portrait and landscape, and at widths 320, 360, 390, 412, 768, and 1024 px and at 740×360 landscape SHALL show no horizontal scrolling and no clipped or overlapping controls.
8. WHILE the viewport is at least `sm` wide, THE Camera, Latest, and Circle content SHALL be centred within `max-w-md` (28 rem).
9. THE Gallery grid SHALL show 3 columns below `sm`, 4 from `sm`, and 5 from `lg` (1024 CSS px), with tile size derived from the column width rather than fixed pixel sizes; below `sm` each tile SHALL show only the photo, its reaction badge, and a compact relative-time chip (for example "3d"), and the sender name and caption SHALL appear on tiles from `sm`.
10. THE Camera_Component SHALL bound the photo box height by the dynamic viewport height minus the header, bottom navigation, and camera controls, with a floor of `min(45dvh, the box's maximum height)` in portrait and 10 rem WHILE the viewport height is below 500 CSS px, and SHALL keep the Send bar sticky at the bottom of the camera card. At default font scale, Send SHALL be visible without scrolling in portrait and landscape; at enlarged font scales the camera card MAY scroll vertically, and the sticky Send bar SHALL stay visible.
11. WHILE the viewport height is below 500 CSS px, THE Camera_Component SHALL place the capture, edit, and send controls beside the photo box instead of below it.
12. THE `Modal` SHALL take `placement` `"sheet"` (default) or `"center"`. WHILE the viewport is narrower than `sm`, a `Modal` with `placement="sheet"` and the bottom `Sheet` SHALL render as a full-width bottom sheet, and at `sm` and above they SHALL render as a centred dialog; a `Modal` with `placement="center"` (`SurpriseOverlay` and the Gallery detail view) SHALL render as a centred dialog at every width; in all cases their height SHALL stay within `100dvh` and their content SHALL scroll internally.
13. WHILE the viewport is 320 CSS px wide at default font scale, THE header SHALL show the logo, title, and account control with visible labels and no overlap, with the account control labelled "Sign in" below `sm` and "Sign Up / Login" from `sm`, and THE bottom navigation SHALL show every tab label in full without truncation; the icon-only navigation fallback in 9.5 applies only at enlarged font scales. WHILE the viewport height is below 500 CSS px, THE header SHALL hide its subtitle.
14. WHEN the on-screen keyboard opens, THE SnapIt_App SHALL keep the focused input visible above the keyboard using `window.visualViewport` with no new dependency, and THE bottom navigation SHALL not cover the focused input; THE `MainActivity` SHALL declare `android:windowSoftInputMode="adjustResize"`, so that the WebView shrinks when the keyboard opens on every supported Android version, and the `window.visualViewport` handling SHALL remain for runtimes that do not resize.
15. THE SnapIt_App SHALL size full-height layouts with `dvh` units and `env(safe-area-inset-*)`, and SHALL not use `100vh`, `vh` units, `h-screen`, or `min-h-screen`; THE header, main content, bottom navigation, toast, and bottom sheets SHALL also pad by `env(safe-area-inset-left)` and `env(safe-area-inset-right)` so that landscape cutouts cover no content.
16. THE latest view SHALL bound the latest photo's height by the dynamic viewport height minus the header, bottom navigation, and the reaction bar row, so that the reaction bar stays visible without scrolling in portrait and landscape.
17. THE latest view SHALL place the `ReactionBar` below the photo rather than over it, and the caption pill SHALL sit at the photo's bottom edge.
18. WHILE a photo is captured, THE Camera_Component SHALL show crop, remove crop, flip photo, doodle, and clear doodle as one row of `IconButton`s named by `aria-label` (visible short labels only where they fit), SHALL show the filters as a single horizontally scrolling chip row that does not wrap (the row scrolls within itself; the page does not), and SHALL show no persistent doodle-clearing hint line.
19. WHILE the caption input is focused, THE Camera_Component SHALL keep the photo box at the height it had before focus, so that the on-screen keyboard causes no relayout of the box.

### Requirement 13: Navigation and Feedback Resilience

**User Story:** As a user on Android, I want the back button and a dropped connection to behave predictably, so that I never lose my place or wonder whether the app is broken.

**Rationale:** `MainActivity` extends Capacitor's `BridgeActivity` without `@capacitor/app`, so the hardware back button finishes the activity regardless of in-app state. Offline, the persistent cache serves saved photos with no indication that they may be stale.

#### Acceptance Criteria

1. WHEN the active tab changes away from Camera, THE App_Shell SHALL record the change in browser history, and WHEN back is pressed on the Latest, Circle, or Archive tab with no dialog open, THE App_Shell SHALL return to the Camera tab; WHEN back is pressed on the Camera tab with no dialog open, THE SnapIt_App SHALL exit.
2. THE Android back button SHALL be routed to WebView history from `MainActivity` with no new dependency (no `@capacitor/app`), and SHALL fall through to the default exit only when the WebView cannot go back; a unit test SHALL fail if `@capacitor/app` is added to `package.json`.
3. WHILE `navigator.onLine` is false, THE App_Shell SHALL show a small non-blocking banner with `role="status"` reading "Offline — showing saved photos"; WHILE `navigator.onLine` is true and the latest-snap listener has reported `fromCache` continuously for at least 5 seconds, THE banner SHALL read "Reconnecting — showing saved photos"; WHEN a server-sourced latest-snap snapshot arrives, or no latest-snap listener is running, THE banner SHALL hide unless `navigator.onLine` is false.
4. THE Firebase_Service SHALL register the latest-snap and history listeners with `includeMetadataChanges: true` and pass `fromCache` and `hasPendingWrites` to their callbacks, and a metadata-only snapshot SHALL cause no Gallery re-render and no widget sync other than the single sync caused by the change to server-confirmed.
