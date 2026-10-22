# Widget-cache property harness

Runs **Property 14: Widget cache updates are atomic and idempotent**
(Requirements 16.4, 16.5) against the real `SnapMessagingService` and
`SnapWidgetProvider` sources on a plain JVM.

```bash
npm run test:widget-cache

# fewer sequences / a specific seed / the service's own logging
npm run test:widget-cache -- -Dwidgetcache.sequences=10
npm run test:widget-cache -- -Dwidgetcache.seed=42
npm run test:widget-cache -- -Dwidgetcache.verboseLog=true
```

Requires a JDK on `PATH` (`javac` + `java`) and nothing else — no Android SDK,
no Gradle, no network.

## What it checks

`WidgetCacheAtomicityTest` generates sequences of up to six snap payloads and
feeds each one to the real
`SnapMessagingService.handleSnapPayload(context, data, fetcher)`, using the
package-visible `ThumbFetcher` seam to script fetch outcomes. Failures are
injected at both commit points — the image write and the metadata commit — and
after every step it asserts:

- **Atomicity** — the persisted snapshot (all five prefs keys plus the cached
  image bytes) either fully reflects the payload or equals the previous snapshot
  byte for byte.
- **Idempotence** — a payload whose `snapId` matches the persisted one returns
  `false`, never invokes the fetcher, and changes nothing.
- **No debris** — no `.tmp` or `.bak` file survives a step, and prefs never point
  at a missing image.

The run also asserts non-zero coverage counters (commits, idempotent no-ops,
rollbacks over an existing image, discarded fetch failures, ignored blank
payloads), so it cannot pass vacuously. Both properties were mutation-checked:
removing the rollback in `WidgetCacheStore.writeAtomically` and removing the
`snapId` idempotence guard each make it fail within the first generated sequence.

Thumbnails come from `ThumbPayloads`, which generates JPEG-shaped and
well-formed lossy WebP (`RIFF`/`WEBP`/`VP8 `) payloads as `thumbData` data URLs.
The atomicity suite runs over mixed JPEG/WebP sequences and asserts both formats
commit, replace each other, and survive re-delivery. `WidgetCacheWebpTest`
asserts the cached file equals the decoded WebP bytes exactly (through the real
`parseSnapDocument`), and checks `WidgetCacheStore.mimeTypeOf`/`extensionFor`
against the same inputs as `src/utils/downloadImage.test.js`.
`WidgetCacheWebpVerbatimTest` (Property 8) runs seeded mixed JPEG/WebP sequences
through both the plugin path (`decodeDataUrl` + `commitSnap`) and the push path
(`handleSnapPayload`), with injected fetch, image-write, and metadata-commit
failures, and asserts every successful commit caches the decoded bytes exactly
while every failure leaves the file and metadata unchanged. `BitmapFactory`
is faked, so these prove byte transport only.

`WebpPayloadCheck` closes that gap on the format side: it validates that a payload
is a still WebP `BitmapFactory` decodes on every supported API level (RIFF size,
`VP8 `/`VP8L`/non-animated `VP8X`, key frame or `0x2f` signature, longest edge
≤ 480 px). It runs over `fixtures/thumb-webp.b64`, a 480×360 thumbnail captured
from Chrome's `canvas.toDataURL('image/webp', 0.85)` (base64 body only), and over
every synthetic WebP shape from `ThumbPayloads`, and rejects an animated `VP8X`
and truncated RIFFs.

`SnapFiltersTest` checks the widget's photo filters (`SnapFilters`) against an
independent implementation of the CSS Filter Effects math: mid-grey, pure red and
white per filter, plus a colour sweep, with the browser's clamp after every
function. It also checks that `filterStyle` reaches the cache prefs through
`commitSnap` and through the push path's `parseSnapDocument`. `Canvas` and `Paint`
are faked, so the draw passes themselves are not executed here.

## Sources under test

`run.sh` compiles `WidgetCacheStore`, `SnapMessagingService`,
`SnapWidgetProvider`, and `SnapFilters` against the fakes in `./fakes`.

`MainActivity`, `WidgetCachePlugin`, and `WidgetRefreshWorker` are deliberately
excluded: they hold no cache logic (plugin registration, a WorkManager enqueue, a
repaint) and each would drag in a dependency worth faking only for glue —
Capacitor's `Plugin`/`PluginCall`, `androidx.work`, and Firebase Messaging's token
API. `MainActivity` used to be on the list, which is why the harness stopped
compiling the moment it gained an `android.os.Bundle` import and a call into
`WidgetRefreshWorker`. A minimal `MainActivity` stub lives in `./fakes` because
`SnapWidgetProvider` needs the class literal for its tap-to-open `PendingIntent`.

The files dir is a real temp directory, so the temp write, `fsync`, backup move,
and rename all execute for real. Sequences are seeded, and a failure prints the
seed plus the full payload trace for replay.

## Why not Gradle / Robolectric

This environment has no Android SDK (`ANDROID_HOME`/`ANDROID_SDK_ROOT` unset, no
`android.jar`, no Firebase artifacts in the Gradle cache), so
`./gradlew test` and any Robolectric or instrumented test cannot run at all.
Instead, `fakes/` holds hand-written stand-ins for the handful of Android,
Firebase, and `org.json` types the widget-cache sources touch, and `run.sh`
compiles the **real** production sources against them.

### Tradeoffs to be aware of

- The fakes model the platform contracts the service relies on, not the platform
  itself. Anything that depends on real Android behaviour — `RemoteViews`
  rendering, bitmap decoding, `SharedPreferences`' XML file format, multi-process
  prefs — is out of scope here.
- `FakeSharedPreferences` treats a failed `commit()` as "nothing persisted". Real
  Android applies the batch to memory first and then reports the disk result, so
  a `false` there can leave memory ahead of disk. The stricter model matches what
  the service's rollback is written against (what the widget reads back after a
  process restart).
- Rename atomicity is the host filesystem's, not Android's. Both are POSIX
  renames within one directory, so the guarantee is the same in kind.
- The fetch-retry paths sleep through the service's real backoff (500 ms, then
  1000 ms), so those modes are capped per run to keep the suite around 15 s.

Once an Android SDK is available, the same assertions are worth re-running as a
Robolectric test under `android/app/src/test/`. This harness is the executable
substitute, not a replacement for on-device verification.
