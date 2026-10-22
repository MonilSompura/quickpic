# Bugfix Requirements Document

## Introduction

SnapIt is a private two-person Capacitor/React Android photo-sharing app operating on the Firebase Spark plan and a Cloudflare Worker Free plan. Its current runtime stores compressed thumbnail and full-image base64 payloads in Firestore, maintains realtime listeners, registers FCM tokens, invokes the `snapit-notify.monilds.workers.dev` notification relay after a publish, refreshes a native Android widget through FCM and foreground cache sync, and schedules a WorkManager repaint. These paths can interact through retries, lifecycle events, replay, cleanup, and image loading, so an individually reasonable operation can multiply into unexpected reads, writes, deletes, network calls, or retained bytes.

This bugfix is an evidence-based usage audit, not an implementation change. It must trace every authored and shipped path capable of contacting Firebase Auth, Firestore, FCM, Cloudflare Workers, Google endpoints, or any other server; account for storage growth and cleanup; distinguish confirmed waste from safe or intentional behavior; and quantify worst-case amplification against the applicable free tiers. The existing `snapit-optimization` requirements, design, and completed work provide historical intent, but current source and runtime behavior are authoritative where those documents differ.

Cloudflare R2 migration is intentionally deferred. No R2 bucket exists, and this bugfix must neither provision R2 nor replace Firestore image storage. The audit must record R2 migration as separately tracked future work, including why base64-in-Firestore remains a cost concern, without treating the deferred migration as part of the present fix.

## Bug Analysis

### Current Behavior (Defect)

The codebase contains several deliberate safeguards, but it does not yet have a complete, evidence-backed resource-usage model. As a result, maintainers cannot reliably tell which paths are safe, which are merely expensive by design, and which can repeatedly consume free-tier allowances.

1.1 WHEN the SnapIt repository and packaged runtime are evaluated for free-tier usage THEN the system does not provide a line-by-line scope manifest proving that every authored source file, runtime configuration, native Android path, Firebase function, Cloudflare Worker path, generated application bundle, and relevant security-rule access has been examined, with third-party dependencies and generated build caches explicitly separated from executable SnapIt behavior.

1.2 WHEN any code path can contact Firebase Auth, Firestore, FCM, Cloudflare, Google identity/key endpoints, or another server THEN the system does not provide one end-to-end trace identifying the initiating user or lifecycle event, all downstream calls, payload size, listener lifetime, retry or replay behavior, deduplication boundary, cleanup behavior, and the free-tier meter affected by each step.

1.3 WHEN a user signs up, signs in, restores an existing session, launches the app, or receives an FCM token rotation THEN the system can enter multiple token-capture and registration paths, while idempotent array membership does not by itself prove that repeated token lookups and Firestore update attempts are free; stale tokens can also remain associated with prior sessions until a later send reports them dead.

1.4 WHEN the app authenticates, joins a circle, remains open, changes tabs, opens the archive, selects a snap, changes the selected snap, signs out, reconnects, remounts during development, or unmounts THEN the system does not provide a verified listener topology and lifecycle count for auth, circles, latest snaps, snap history, single-snap reactions, and circle-wide reactions, including initial reads, reconnect reads, security-rule dependent reads, teardown, overlap, and retained callbacks.

1.5 WHEN mount, snap delivery, reaction delivery, document visibility changes, and window focus occur close together THEN the system can request foreground widget synchronization through more than one trigger before an earlier bridge call settles, and the existing JavaScript and native idempotence protections have not been documented as a complete concurrent-amplification proof.

1.6 WHEN one snap is published THEN the system performs a compound flow that can include image encoding, one thumbnail-bearing Firestore write, one full-image Firestore write, a background pruning count or fallback query, cleanup deletes, a Cloudflare relay invocation, Worker-side Firestore reads, and one FCM send per destination token, but it does not state the minimum, typical, and worst-case calls, bytes, or quota units for that single user action.

1.7 WHEN a Firestore operation reaches its client timeout, connectivity is lost, the user retries, a publish is replayed, or two publishes occur rapidly THEN the system does not cancel already queued SDK work and does not provide a proven upper bound on duplicate snap documents, orphaned image or reaction documents, overlapping pruning jobs, repeated relay calls, or later completion of operations that the UI reported as timed out.

1.8 WHEN the notification relay receives the same authorized snap request repeatedly, or both the Firestore-triggered notification function and the Cloudflare relay are active for the same publish THEN the system has no documented per-snap idempotency or deployment-exclusivity guarantee preventing repeated Worker invocations, repeated Firestore document reads, duplicate FCM sends, and repeated stale-token cleanup attempts.

1.9 WHEN the Cloudflare relay processes one request THEN the system can verify signing keys, obtain or reuse a Google access token, read the snap, read its circle, read each recipient user document, issue one FCM HTTP request per distinct token, and optionally update token arrays, but the cache-hit behavior, cold-isolate behavior, token fan-out, failure behavior, and replay multiplier are not combined into a worst-case Worker and Firebase quota calculation.

1.10 WHEN the archive is opened, its realtime data changes, a detail view is opened repeatedly, several tiles are tapped quickly, a full-image read fails, or the same image is reopened THEN the system can load thumbnail-bearing history documents, a circle reaction query, a single-snap reaction listener, full-image documents, and thumbnail fallback documents without a documented cache or cancellation boundary, leaving image-download, Firestore-read, listener-redelivery, and network-byte amplification unquantified.

1.11 WHEN an FCM snap payload reaches Android and the snap is not already persisted THEN the system can attempt the Firestore REST thumbnail fetch up to three times, and a later delivery can repeat those attempts after a prior failure; the audit evidence does not yet separate immediate non-retryable credential failures, transient retryable failures, already-cached no-ops, notification-only outcomes, and the maximum resulting reads and bytes.

1.12 WHEN retention pruning, manual deletion, reaction clearing, stale-token cleanup, publish rollback, or partial failure occurs THEN the system does not provide a complete orphan and cleanup ledger covering count-query cost, fallback reads of large thumbnail documents, up to three document deletes per pruned snap, empty reaction documents, repeated no-op deletes, concurrent prunes, failed rollback, stale registration tokens, and the next event that repairs or permanently leaves each artifact.

1.13 WHEN Firestore security rules evaluate membership or sender restrictions for reads, queries, writes, deletes, reactions, and native thumbnail fetches THEN the system does not include rule-dependent document accesses and rejected requests in the usage accounting, so an operation described as one client read or write may understate the backend work and billed quota impact.

1.14 WHEN the repository contains both a Firebase notification function and a Cloudflare notification relay, while the deployed app embeds a relay URL and Firebase remains on Spark THEN the system does not provide a verified active-versus-dormant deployment matrix, making it possible to misclassify dead code as cost or to overlook duplicate production fan-out if deployment state changes.

1.15 WHEN images remain encoded as base64 in Firestore and realtime or archive queries return image-bearing documents THEN the system does not provide a measured storage-growth and transfer model that includes base64 expansion, document overhead, thumbnail listener redelivery, full-image on-demand reads, the retained-snap bound, failed cleanup, and the time or usage level at which Spark limits could be approached.

1.16 WHEN a suspected issue or optimization is reported THEN the system does not require a consistent finding record with source evidence, runtime trigger, reproduction or proof, confirmed-versus-hypothetical status, affected service and quota, amplification formula, severity, confidence, safe behavior comparison, and a bounded recommendation, which risks labeling intentional or local-only work as billable defects.

1.17 WHEN worst-case usage is estimated THEN the system does not define shared assumptions or scenario variables for two users, snaps per day, app launches, reconnects, archive opens, detail opens, retained snaps, recipient devices and tokens, retries, relay replays, failed cleanup, and days per billing period, so totals cannot be reproduced or compared with Firebase Spark and Cloudflare Worker Free allowances.

1.18 WHEN the prior optimization design's R2 proposal is compared with the current base64-in-Firestore implementation THEN the system does not have a current bugfix record stating that R2 is intentionally deferred, that no bucket exists, that no R2 implementation is authorized in this work, and that the migration must remain visible as future work rather than being silently assumed complete.

### Expected Behavior (Correct)

The audit result must be reproducible from evidence and must report safe behavior as deliberately as it reports defects. A finding is not confirmed merely because a call exists; its trigger, multiplicity, deduplication, and quota effect must be demonstrated.

2.1 WHEN the SnapIt repository and packaged runtime are evaluated for free-tier usage THEN the system SHALL produce a line-by-line scope manifest proving coverage of all authored web, Firebase, Cloudflare Worker, native Android, security-rule, deployment-configuration, test, and shipped generated-bundle surfaces that can influence runtime usage, while naming excluded dependency trees and generated caches and explaining why they are not independent call paths.

2.2 WHEN any code path can contact Firebase Auth, Firestore, FCM, Cloudflare, Google identity/key endpoints, or another server THEN the system SHALL trace the full call chain from trigger to terminal effect and record the endpoint or service, operation type, request count, response or payload bytes where material, listener duration, retry and replay rules, timeout cancellation semantics, deduplication key, cleanup path, and affected quota meter.

2.3 WHEN a user signs up, signs in, restores an existing session, launches the app, or receives an FCM token rotation THEN the system SHALL enumerate every token lookup and registration trigger, identify overlapping or sequential invocations, prove whether in-flight and persisted deduplication prevent network calls or only prevent array growth, quantify Firestore writes and FCM-token accumulation, and classify stale-token and account-switch behavior with evidence.

2.4 WHEN the app authenticates, joins a circle, remains open, changes tabs, opens the archive, selects a snap, changes the selected snap, signs out, reconnects, remounts during development, or unmounts THEN the system SHALL provide a listener-state table showing the exact concurrently active listeners, their query bounds, initial and update read behavior, security-rule dependent reads, reconnect behavior, teardown evidence, environment-specific development duplication, and any confirmed leak or safe cleanup.

2.5 WHEN mount, snap delivery, reaction delivery, document visibility changes, and window focus occur close together THEN the system SHALL trace every foreground widget-sync invocation through JavaScript and native cache layers, test or otherwise prove concurrent coalescing and idempotence boundaries, count bridge and disk work even when server usage is zero, and classify the path as confirmed amplification, local-only overhead, or safe behavior.

2.6 WHEN one snap is published THEN the system SHALL quantify a minimum, expected, and worst-case publish budget covering both Firestore image writes, document and base64 sizes, pruning query and delete work, relay request, Worker subrequests, recipient-user reads, per-token FCM sends, security-rule accesses, rollback, and any asynchronous work that continues after the UI reports completion.

2.7 WHEN a Firestore operation reaches its client timeout, connectivity is lost, the user retries, a publish is replayed, or two publishes occur rapidly THEN the system SHALL trace queued operations after timeout, derive concrete duplicate and orphan counterexamples or prove they cannot occur, calculate amplification for N retries or concurrent publishes, and distinguish UI timeout from backend cancellation or committed failure.

2.8 WHEN the notification relay receives the same authorized snap request repeatedly, or both notification fan-out implementations could process the same publish THEN the system SHALL verify replay and deployment behavior using evidence, quantify R repeated requests across Worker, Firestore, Google OAuth or key lookup, FCM, and cleanup meters, identify any missing per-snap idempotency or rate boundary as a confirmed loophole when demonstrated, and state which fan-out implementation is actually active.

2.9 WHEN the Cloudflare relay processes one request THEN the system SHALL calculate warm-cache and cold-isolate request graphs, include JWK and access-token cache lifetimes, count snap, circle, recipient, FCM, and cleanup calls as functions of distinct tokens and failures, and compare normal, maximum-token, and replayed usage with the Cloudflare Worker Free and Firebase free-tier limits.

2.10 WHEN the archive is opened, its realtime data changes, a detail view is opened repeatedly, several tiles are tapped quickly, a full-image read fails, or the same image is reopened THEN the system SHALL quantify initial and incremental document reads, security-rule accesses, thumbnail and full-image bytes, fallback reads, abandoned-but-uncancelled requests, listener overlap, and M repeated opens or rapid selections, and SHALL identify where caching, query limits, or request guards already bound the behavior.

2.11 WHEN an FCM snap payload reaches Android and the snap is not already persisted THEN the system SHALL document the exact zero-, one-, and three-attempt branches, timeout and backoff behavior, credential-expiry short circuit, repeated-delivery behavior after success and after failure, notification behavior independent of image fetch, and the maximum Firestore REST reads and image bytes per logical snap.

2.12 WHEN retention pruning, manual deletion, reaction clearing, stale-token cleanup, publish rollback, or partial failure occurs THEN the system SHALL inventory every read, count, write, and delete; quantify normal, excess, and fallback paths; identify concurrent or repeated work; prove which orphan classes self-heal and on what trigger; and flag artifacts with no bounded cleanup path as confirmed storage or quota risks.

2.13 WHEN Firestore security rules evaluate membership or sender restrictions for reads, queries, writes, deletes, reactions, and native thumbnail fetches THEN the system SHALL include documented rule-dependent accesses, caching behavior within an evaluation, denied-operation cost, and collection-specific differences in every relevant read/write amplification total, using measured or authoritative evidence rather than assumptions.

2.14 WHEN the repository contains more than one implementation of notification fan-out or a generated bundle embeds a production endpoint THEN the system SHALL record a deployment matrix for Firebase Spark, Cloudflare Worker Free, the APK/web bundle, local emulators, and any dormant function, and SHALL distinguish code presence from deployed activity before assigning quota impact.

2.15 WHEN images remain encoded as base64 in Firestore and realtime or archive queries return image-bearing documents THEN the system SHALL measure or defensibly estimate decoded bytes, base64 string expansion, document overhead, retained storage, listener and archive transfer, on-demand full-image transfer, and cleanup leakage, and SHALL project daily and monthly storage and transfer under stated two-person usage scenarios.

2.16 WHEN a suspected issue or optimization is reported THEN the system SHALL classify it as `confirmed issue`, `potential issue requiring measurement`, `safe/intentional behavior`, or `deferred work`; attach source and runtime evidence; identify the exact quota and amplification formula; state confidence and assumptions; provide a concrete reproduction or proof; avoid double-counting one downstream call in multiple findings; and rank confirmed issues by free-tier risk and remediation urgency without implementing them.

2.17 WHEN worst-case usage is estimated THEN the system SHALL define reusable variables and provide reproducible formulas plus concrete low, expected, and stress scenarios for two users, including launches, reconnects, listeners, snaps, archive/detail views, retained documents, device tokens, retries, replays, cleanup failures, and billing-period length, with headroom or exhaustion thresholds for each applicable free-tier allowance.

2.18 WHEN the prior optimization design's R2 proposal is compared with the current base64-in-Firestore implementation THEN the system SHALL record Cloudflare R2 migration as explicitly deferred future work, state that no R2 bucket currently exists, describe which present storage risks motivate later migration, preserve a clear follow-up boundary, and SHALL NOT provision a bucket, add R2 credentials, alter storage code, or otherwise implement the migration in this bugfix.

### Unchanged Behavior (Regression Prevention)

The audit must preserve working behavior and recognize existing safeguards. It must not recommend removing a necessary operation merely because that operation consumes a quota unit.

3.1 WHEN the audit is performed THEN the system SHALL CONTINUE TO operate under the Firebase Spark plan and Cloudflare Worker Free plan, without enabling a paid Firebase plan, deploying a paid service, or changing production infrastructure.

3.2 WHEN Cloudflare R2 migration is discussed THEN the system SHALL CONTINUE TO treat it as deferred future work, with no bucket creation, no client or Worker R2 path, no credential changes, and no replacement of current Firestore image storage in this phase.

3.3 WHEN current snap publishing and viewing behavior is assessed THEN the system SHALL CONTINUE TO preserve the two-person private circle, base64 thumbnail and full-image storage, recipient-visible delivery, archive access, on-demand full-image viewing, recipient-only reactions, and native widget behavior; this phase produces requirements and audit evidence rather than code changes.

3.4 WHEN normal realtime operation uses one bounded latest-snap listener, one circle-membership listener, or an archive listener that is cleaned up with its view THEN the system SHALL CONTINUE TO recognize the required listener as valid behavior and SHALL not classify it as a leak without evidence of duplicate attachment, missing teardown, unbounded results, or avoidable redelivery.

3.5 WHEN the archive needs reactions for many visible snaps THEN the system SHALL CONTINUE TO use and recognize one circle-scoped reaction query instead of one listener per tile, while separately accounting for its bounded result set and retained empty reaction documents.

3.6 WHEN the WorkManager job is enqueued on app launch THEN the system SHALL CONTINUE TO use unique periodic work with a minimum 15-minute interval and `KEEP` behavior, and SHALL recognize that the job repaints from local cache without server or image-download traffic unless evidence shows otherwise.

3.7 WHEN the native widget receives or foreground-syncs a snap already persisted THEN the system SHALL CONTINUE TO preserve snap-id and reaction-aware cache idempotence, atomic file-and-metadata commits, and local-only repaint behavior, while still measuring duplicate bridge work that occurs before the idempotence boundary.

3.8 WHEN an FCM payload is missing a valid credential, carries the already-persisted snap, or encounters a permanent authorization failure THEN the system SHALL CONTINUE TO preserve the existing early-exit and non-retryable behavior and SHALL classify the avoided retries as a safeguard rather than a defect.

3.9 WHEN the Cloudflare relay authenticates a request and fans out notifications THEN the system SHALL CONTINUE TO verify the Firebase token, require the caller to be the snap sender and circle member, deduplicate recipient ids and tokens, cache Google signing and access credentials within their valid lifetimes, and remove only tokens proven permanently dead.

3.10 WHEN retention remains enabled THEN the system SHALL CONTINUE TO retain at most the configured recent-snap quota during successful cleanup, delete associated image and reaction documents, prefer a count query before loading large snap documents, and preserve the current best-effort publish semantics; the audit may identify risks but SHALL not change retention behavior.

3.11 WHEN a full image is requested THEN the system SHALL CONTINUE TO load it on demand rather than in every realtime history query, use the thumbnail as a missing-image fallback, and preserve request ordering guards that prevent a stale result from replacing the currently selected snap.

3.12 WHEN FCM tokens are recorded or notifications are sent THEN the system SHALL CONTINUE TO preserve token-array idempotence, per-send token deduplication, dead-token cleanup, data-only FCM payloads without image bytes, and one fixed Android notification identity, while separately auditing repeated update attempts and replay before those safeguards.

3.13 WHEN the audit identifies a safe, bounded, local-only, emulator-only, development-only, or dormant path THEN the system SHALL CONTINUE TO document it explicitly as safe or inactive and SHALL not include it in production free-tier totals except in a clearly labeled alternate scenario.

3.14 WHEN this requirements phase completes THEN the system SHALL CONTINUE TO leave all application source, tests, generated bundles, Firebase configuration, Cloudflare configuration, Android configuration, and deployed resources unchanged; only the required `free-tier-usage-audit` bugfix workflow artifacts may be created or updated.
