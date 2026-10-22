# Performance baseline

Measured with `npm run build && npm run size -- --json` (gzip level 9). Budgets: Initial_Route 250 KB, total 600 KB.

## before

| Metric | Bytes (gzip) | KB | Budget | Status |
|---|---:|---:|---:|---|
| Initial_Route | 272768 | 266.4 | 250.0 | OVER |
| Total | 292285 | 285.4 | 600.0 | OK |

| Chunk | Raw (B) | Raw (KB) | Gzip (B) | Gzip (KB) | Initial |
|---|---:|---:|---:|---:|:---:|
| vendor-firebase-BbhSSLSc.js | 744129 | 726.7 | 178608 | 174.4 | ✓ |
| vendor-react-Ds7D3P6J.js | 141825 | 138.5 | 45364 | 44.3 | ✓ |
| index-Dompols0.js | 142603 | 139.3 | 42048 | 41.1 | ✓ |
| index-CaSEE_G4.css | 36595 | 35.7 | 6748 | 6.6 | ✓ |
| vendor-firebase-messaging-C5TsVdLD.js | 33599 | 32.8 | 6420 | 6.3 | |
| SnapGallery-DaMbA92P.js | 10361 | 10.1 | 3783 | 3.7 | |
| LoveComposer-vk4rbe0D.js | 10874 | 10.6 | 3727 | 3.6 | |
| web-4WmVk5gp.js | 12718 | 12.4 | 2914 | 2.8 | |
| CircleManager-DWnU8W4h.js | 5942 | 5.8 | 2095 | 2.0 | |
| index-D-UqEfQd.js | 1024 | 1.0 | 578 | 0.6 | |

Device measurements (fill in from the device):

| Metric | Value |
|---|---|
| bytesPerSnap.sample | |
| bytesPerSnap.thumbAvg | |
| bytesPerSnap.fullAvg | |
| readsPerOpen.coldCache | |
| readsPerOpen.warmCache | |
| readsPerOpen.method | |

```json
{
  "point": "before",
  "initialGzip": 272768,
  "totalGzip": 292285,
  "rows": [
    { "name": "vendor-firebase-BbhSSLSc.js", "raw": 744129, "gzip": 178608, "initial": true },
    { "name": "vendor-react-Ds7D3P6J.js", "raw": 141825, "gzip": 45364, "initial": true },
    { "name": "index-Dompols0.js", "raw": 142603, "gzip": 42048, "initial": true },
    { "name": "index-CaSEE_G4.css", "raw": 36595, "gzip": 6748, "initial": true },
    { "name": "vendor-firebase-messaging-C5TsVdLD.js", "raw": 33599, "gzip": 6420, "initial": false },
    { "name": "SnapGallery-DaMbA92P.js", "raw": 10361, "gzip": 3783, "initial": false },
    { "name": "LoveComposer-vk4rbe0D.js", "raw": 10874, "gzip": 3727, "initial": false },
    { "name": "web-4WmVk5gp.js", "raw": 12718, "gzip": 2914, "initial": false },
    { "name": "CircleManager-DWnU8W4h.js", "raw": 5942, "gzip": 2095, "initial": false },
    { "name": "index-D-UqEfQd.js", "raw": 1024, "gzip": 578, "initial": false }
  ],
  "bytesPerSnap": { "sample": null, "thumbAvg": null, "fullAvg": null },
  "readsPerOpen": { "coldCache": null, "warmCache": null, "method": "" }
}
```

## after

| Metric | Bytes (gzip) | KB | Budget | Status |
|---|---:|---:|---:|---|
| Initial_Route | 292804 | 285.9 | 250.0 | OVER |
| Total | 326542 | 318.9 | 600.0 | OK |

| Chunk | Raw (B) | Raw (KB) | Gzip (B) | Gzip (KB) | Initial |
|---|---:|---:|---:|---:|:---:|
| vendor-firebase-rbCfgmhi.js | 785136 | 766.7 | 195043 | 190.5 | ✓ |
| vendor-react-ebxS2RN4.js | 141833 | 138.5 | 45368 | 44.3 | ✓ |
| index-Bczmhdpi.js | 131978 | 128.9 | 43464 | 42.4 | ✓ |
| index-BPPEiQB3.css | 46984 | 45.9 | 8929 | 8.7 | ✓ |
| vendor-firebase-messaging-NKkui5CJ.js | 53103 | 51.9 | 8884 | 8.7 | |
| SnapGallery-Bi8UqQkp.js | 10530 | 10.3 | 4212 | 4.1 | |
| LoveComposer-DgC7TtL4.js | 10473 | 10.2 | 3746 | 3.7 | |
| AuthModal-DJJIbiGb.js | 10093 | 9.9 | 3565 | 3.5 | |
| CropEditor-CbaM_8Um.js | 8260 | 8.1 | 3326 | 3.2 | |
| SurpriseOverlay-Zy_b7H1L.js | 9241 | 9.0 | 3133 | 3.1 | |
| ProfileMenuPanel-Bac19KXX.js | 7265 | 7.1 | 2729 | 2.7 | |
| CircleManager-9MFiQ4gG.js | 5448 | 5.3 | 2045 | 2.0 | |
| Modal-Do7sTbDd.js | 1303 | 1.3 | 681 | 0.7 | |
| user-plus-BIG4xRFV.js | 478 | 0.5 | 333 | 0.3 | |
| mail-CqHHSEdl.js | 384 | 0.4 | 300 | 0.3 | |
| lock-Jm8_HH_l.js | 375 | 0.4 | 292 | 0.3 | |
| x-Du91amYg.js | 323 | 0.3 | 252 | 0.2 | |
| check-BmBmXwh4.js | 288 | 0.3 | 240 | 0.2 | |

Device measurements (fill in from the device):

| Metric | Value |
|---|---|
| bytesPerSnap.sample | |
| bytesPerSnap.thumbAvg | |
| bytesPerSnap.fullAvg | |
| readsPerOpen.coldCache | |
| readsPerOpen.warmCache | |
| readsPerOpen.method | |

```json
{
  "point": "after",
  "initialGzip": 292804,
  "totalGzip": 326542,
  "rows": [
    { "name": "vendor-firebase-rbCfgmhi.js", "raw": 785136, "gzip": 195043, "initial": true },
    { "name": "vendor-react-ebxS2RN4.js", "raw": 141833, "gzip": 45368, "initial": true },
    { "name": "index-Bczmhdpi.js", "raw": 131978, "gzip": 43464, "initial": true },
    { "name": "index-BPPEiQB3.css", "raw": 46984, "gzip": 8929, "initial": true },
    { "name": "vendor-firebase-messaging-NKkui5CJ.js", "raw": 53103, "gzip": 8884, "initial": false },
    { "name": "SnapGallery-Bi8UqQkp.js", "raw": 10530, "gzip": 4212, "initial": false },
    { "name": "LoveComposer-DgC7TtL4.js", "raw": 10473, "gzip": 3746, "initial": false },
    { "name": "AuthModal-DJJIbiGb.js", "raw": 10093, "gzip": 3565, "initial": false },
    { "name": "CropEditor-CbaM_8Um.js", "raw": 8260, "gzip": 3326, "initial": false },
    { "name": "SurpriseOverlay-Zy_b7H1L.js", "raw": 9241, "gzip": 3133, "initial": false },
    { "name": "ProfileMenuPanel-Bac19KXX.js", "raw": 7265, "gzip": 2729, "initial": false },
    { "name": "CircleManager-9MFiQ4gG.js", "raw": 5448, "gzip": 2045, "initial": false },
    { "name": "Modal-Do7sTbDd.js", "raw": 1303, "gzip": 681, "initial": false },
    { "name": "user-plus-BIG4xRFV.js", "raw": 478, "gzip": 333, "initial": false },
    { "name": "mail-CqHHSEdl.js", "raw": 384, "gzip": 300, "initial": false },
    { "name": "lock-Jm8_HH_l.js", "raw": 375, "gzip": 292, "initial": false },
    { "name": "x-Du91amYg.js", "raw": 323, "gzip": 252, "initial": false },
    { "name": "check-BmBmXwh4.js", "raw": 288, "gzip": 240, "initial": false }
  ],
  "bytesPerSnap": { "sample": null, "thumbAvg": null, "fullAvg": null },
  "readsPerOpen": { "coldCache": null, "warmCache": null, "method": "" }
}
```

## Before / after (fill in on the device)

| Metric | Before | After | Method |
|---|---:|---:|---|
| Initial_Route gzip (B) | 272768 | 245898 | `npm run build && npm run size -- --json` → `initialGzip` |
| Avg decoded bytes per snap, thumbnail | | | `estimateBase64Bytes` averaged over the circle's retained snaps (throwaway script outside the repo); note sample size |
| Avg decoded bytes per snap, full | | | Same as above, full image field |
| Firestore reads per open, cold cache | | | Clear app data, open once; Firebase console Usage tab (or server-sourced `docChanges()` count in a debug build) |
| Firestore reads per open, warm cache | | | Reopen within 30 min of the cold open; same counter |

## Release gates

Fill on the device with the release APK. PASS means the widget renders a WebP snap on both paths: foreground sync (app open) and FCM push (app closed).

Widget WebP decode (release gate): PASS | FAIL

On FAIL, set `THUMB_FORMAT = 'jpeg'` in `src/utils/imageOptimizer.js`; that is the only change needed.

### Information (not gates)

Initial_Route levers (5.9):

- Lever 1: `vite.config.js` `manualChunks` routes `@firebase/installations` to `vendor-firebase-messaging`; `firebaseinstallations.googleapis.com` appears only in that chunk, not in `vendor-firebase-*.js`.
- Lever 2: `signInWithGoogle` reaches the native bridge through a memoized `registerPlugin('FirebaseAuthentication')`; no `web-*.js` chunk remains in `dist/assets`.
- Lever 3 (option b) is not used: browser Google sign-in is kept. The popup lives in `src/utils/googlePopup.js` (named `firebase/auth` imports, reached by dynamic import), so the rest of the `firebase/auth` surface tree-shakes out of `vendor-firebase`.
- `re2js` is aliased to `src/vendorStubs/re2js.js` (Firestore Pipelines only).
- The surprise pipeline (`surpriseLoader`: engine, `loveService`, `partnerInbox`, sweet messages) is a dynamic import from `useSurprise`; `HomeScreenWidget` and `ReactionBar` are lazy (Lovebox only).

Resulting Initial_Route: 245898 B gzip (240.1 KB; was 287.5 KB before these steps), within the 250 KB budget. Initial chunks: `vendor-firebase` 148020, `vendor-react` 45368, `index` 43385, CSS 9125. Total 321345 B gzip. The budget is unchanged.

Latest hero A/B: pending; see the Latest hero A/B table under the device checklist.

## Device checklist

Low-end Android device, release APK. Viewport rows also in Chrome device mode.

- [ ] Sign-in: fresh install → email/password sign-up; sign out; native Google sign-in.
- [ ] Send: payload is WebP (debug log); partner widget updates via push with the app closed, then via foreground sync.
- [ ] JPEG backward compatibility: partner's existing JPEG snap shows on the widget, Latest, Archive, and detail.
- [ ] Archive: scroll, open detail, save to gallery → `.webp` file with the right MIME in Photos.
- [ ] Reactions offline: react online, then in airplane mode → reaction shows at once, bar stays enabled, toast "Saved — will sync when you're back online"; "Offline — showing saved photos" banner shows.
- [ ] Back online: banner hides (or reads "Reconnecting — showing saved photos" if the first server snapshot takes over 5 s); partner receives the reaction. Warm open on Wi-Fi shows no banner.
- [ ] Overlays on a throttled connection: sign-in, profile, crop, surprise each load while the current screen stays usable.
- [ ] Hardware back: Gallery detail open → closes it; `ProfileMenuPanel` open → closes it; Archive/Latest/Circle → Camera; Camera → exits.
- [ ] Dialog hand-off: close the profile sheet and immediately open sign-in → next Back closes sign-in.
- [ ] Rapid tab taps: tap Camera then another tab quickly → app lands on the last tapped tab and Back still behaves as above.
- [ ] Reduced motion (Remove animations on): no tab, press, or pulse motion.
- [ ] 200 % font: every screen without clipping, overlap, or horizontal scroll; bottom nav falls back to icon-only (`data-compact`) when a label doesn't fit, with tabs still named.
- [ ] TalkBack: tiles, camera controls, and toasts are announced, including a toast raised while the sign-in sheet is open.
- [ ] Gesture navigation: on the camera, Send stays visible above the gesture nav bar, not under it.

### Viewport / orientation matrix

Pass per cell: no horizontal scroll, no clipped or overlapping controls; header and nav labels whole at 320 px; camera shutter and Send visible without scrolling; sign-in a bottom sheet below 640 px and centred above; surprise and archive viewer centred at every width; keyboard doesn't cover the focused field (sign-in, caption, join code, `LoveComposer`), hides the nav, leaves no doubled gap; Send bar stays visible and photo box doesn't resize with the caption focused.

| Screen | 320 | 360 | 390 | 412 | 768 | 1024 | 740×360 land. |
|---|:-:|:-:|:-:|:-:|:-:|:-:|:-:|
| Camera | [ ] | [ ] | [ ] | [ ] | [ ] | [ ] | [ ] |
| Latest | [ ] | [ ] | [ ] | [ ] | [ ] | [ ] | [ ] |
| Archive | [ ] | [ ] | [ ] | [ ] | [ ] | [ ] | [ ] |
| Circle | [ ] | [ ] | [ ] | [ ] | [ ] | [ ] | [ ] |
| Sign-in / overlays | [ ] | [ ] | [ ] | [ ] | [ ] | [ ] | [ ] |

At 740×360 also: camera controls beside the photo; Latest reaction bar visible under the photo; with a left/right cutout, no header, nav, toast, or sheet content sits under it.

### Latest hero A/B (informational, not a gate)

Same photo sent once with a WebP 0.85 thumbnail and once with the old JPEG 0.92 thumbnail (pre-change build), viewed side by side in the Latest tab where the 480 px thumbnail is upscaled to hero width.

| Artifact | WebP 0.85 | JPEG 0.92 | Notes |
|---|---|---|---|
| Banding | | | |
| Blocking | | | |
| Colour shift | | | |
| Thumbnail bytes | | | |
