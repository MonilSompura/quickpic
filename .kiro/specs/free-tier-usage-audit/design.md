# Free Tier Usage Audit Bugfix Design

## Overview

This bugfix produces a reproducible, evidence-backed audit of SnapIt's free-tier usage. It does not change application behavior or infrastructure. The defect is the absence of a complete accounting model: the repository contains individually bounded safeguards, but no proof that every authored or shipped execution surface has been examined, every server-touching path has been traced through retries and cleanup, and every downstream effect has been counted exactly once against the correct quota meter.

The fix is therefore an audit method and a set of audit records. It inventories every authored line and every shipped runtime surface, identifies all direct and transitive server sinks, constructs trigger-to-effect call graphs, records listener lifecycles, reconciles generated bundles with source and deployment state, measures payloads, and evaluates low, expected, and stress scenarios. Findings are classified from evidence rather than from the mere presence of a call. Existing safe behavior is documented and preserved.

The current repository and runtime are authoritative. The prior `.kiro/specs/snapit-optimization/design.md` is historical context: it proposed Cloudflare R2 and a different retention model, but the current implementation still stores base64 thumbnails in `snaps` and base64 full images in `snapImages`, prunes retained snaps, uses a Cloudflare notification relay, and contains a Firebase notification function implementation whose deployment state must be verified. No R2 bucket exists. R2 migration is deferred future work and is not implemented, provisioned, configured, or assumed by this audit.

The audit is complete only when four conservation checks pass:

1. **Line conservation**: every line of every in-scope authored text file has exactly one reviewed disposition.
2. **Path conservation**: every server primitive in source or a shipped bundle belongs to a trigger-to-terminal-effect graph.
3. **Meter conservation**: every billable or allowance-relevant effect has one stable quota-event identifier and is counted once.
4. **Deployment conservation**: production totals contain only paths proven active; dormant, emulator-only, development-only, unknown, and alternate dual-deployment scenarios remain separate.

## Glossary

- **Bug_Condition (C)**: A scoped source line, shipped runtime fragment, server-touching path, lifecycle transition, or deployment path that lacks complete evidence, a complete call chain, a bounded multiplicity model, an unambiguous deployment status, or a reconciled quota effect.
- **Property (P)**: The required audit result: complete coverage, evidence-backed classification, reproducible quota formulas, and explicit preservation of safe behavior without modifying runtime code or resources.
- **Preservation**: Existing working behavior, safeguards, plans, and deployment resources that must remain unchanged while the audit is produced.
- **Scope_Unit**: The smallest reviewed unit. For text it is a contiguous line interval; for binary/generated artifacts it is a hashed artifact plus extracted runtime indicators.
- **Server_Sink**: A direct network or SDK primitive capable of reaching Firebase Auth, Firestore, FCM, Cloudflare, Google, or another remote endpoint.
- **Call_Graph**: Directed trigger-to-terminal-effect graph whose nodes and edges carry multiplicity, retry, payload, deduplication, cleanup, environment, and quota metadata.
- **Quota_Event**: A uniquely identified read, write, delete, request, subrequest, send, byte transfer, stored byte, CPU allocation, or other free-tier meter contribution.
- **Listener_Instance**: One active subscription identified by listener kind, query identity, owner component/hook, attachment epoch, and teardown epoch.
- **Logical_Event**: A user or lifecycle intent such as one publish, one launch, one reconnect, one archive open, one detail open, one FCM delivery, or one relay request.
- **Attempt**: One execution of an operation within a logical event. Retries, replays, reconnects, and concurrent invocations create additional attempts.
- **Replay**: A repeated request for the same logical identity after the first request was accepted, timed out, failed, or completed.
- **Idempotency_Boundary**: The earliest durable or in-flight check after which a repeated attempt cannot produce another downstream effect.
- **Rule_Dependent_Access**: A Firestore document access caused by security-rule evaluation rather than by the client query payload alone.
- **Evidence_Record**: A stable, redacted record tying a conclusion to source lines, build artifacts, runtime observations, authoritative service semantics, and/or read-only deployment inspection.
- **Active**: Proven deployed, configured, reachable, and invoked in the evaluated production path.
- **Dormant**: Present in source but proven not deployed, not configured, or not reachable in the evaluated production path.
- **Unknown**: Deployment activity could not be proven either way. Unknown paths are reported separately and never silently treated as active or dormant.
- **Base64_Expansion**: The transformation from `n` decoded bytes to `4 * ceil(n / 3)` base64 characters, plus the data-URL prefix and Firestore field/document overhead.
- **Audit_Snapshot**: Commit hash, file hashes, build hashes, configuration-key presence, inspection timestamp, and deployment identifiers used to make the audit reproducible.
- **R2_Deferred_Work**: A future Cloudflare R2 migration motivated by Firestore storage/transfer pressure. It is outside this bugfix and authorizes no implementation or provisioning.

## Bug Details

### Bug Condition

Let:

- `S` be all scoped authored line intervals and shipped artifacts in the audit snapshot.
- `G` be all direct and transitive server-path nodes discovered from source, generated bundles, native code, rules, configuration, and deployment evidence.
- `A(x)` be the audit record for scoped item `x`.
- `complete(A(x))` mean the record has source/artifact evidence, trigger/reachability, lifecycle, multiplicity, payload, retry/replay, timeout/cancellation, deduplication, cleanup, deployment status, quota meter, and classification wherever applicable.
- `reconciled(x)` mean all quota effects reachable from `x` have unique quota-event identifiers and appear exactly once in scenario totals.

The bug condition is:

`C(x) = x ∈ (S ∪ G) ∧ (A(x) is missing ∨ ¬complete(A(x)) ∨ ¬reconciled(x) ∨ deploymentStatus(x) is assumed rather than evidenced)`

A separate runtime-risk predicate is retained within the same audit:

`Risk(x) = reachableInProduction(x) ∧ multiplicity(x) is unbounded or materially amplified ∧ existingGuard(x) does not bound the quota effect`

`Risk(x)` does not by itself prove a defect. It becomes a `confirmed issue` only when the evidence standard in this design is met.

**Formal Specification:**

```text
FUNCTION isBugCondition(input)
  INPUT: input of type ScopeUnit OR ServerPath OR LifecycleCase OR DeploymentPath
  OUTPUT: boolean

  record := auditRecordFor(input)

  RETURN record DOES NOT EXIST
      OR record.sourceEvidence IS INCOMPLETE
      OR record.triggerToTerminalTrace IS INCOMPLETE
      OR record.multiplicityModel IS INCOMPLETE
      OR record.retryReplayCancellationModel IS INCOMPLETE
      OR record.deduplicationAndCleanupModel IS INCOMPLETE
      OR record.deploymentStatus IS UNEVIDENCED
      OR record.quotaEvents ARE NOT RECONCILED EXACTLY ONCE
      OR record.classification IS NOT SUPPORTED BY REQUIRED EVIDENCE
END FUNCTION
```

```text
FUNCTION expectedBehavior(result)
  INPUT: result of type AuditResult
  OUTPUT: boolean

  RETURN everyInScopeLineHasExactlyOneDisposition(result.scopeManifest)
     AND everyServerSinkHasTriggerToTerminalGraph(result.callGraph)
     AND everyListenerTransitionHasMeasuredLifecycle(result.listenerMatrix)
     AND everyQuotaEventIsCountedExactlyOnce(result.quotaLedger)
     AND everyFormulaUsesDeclaredVariablesAndUnits(result.quotaModel)
     AND everyFindingMeetsItsEvidenceThreshold(result.findings)
     AND productionTotalsContainOnlyProvenActivePaths(result.deploymentMatrix)
     AND safeBehaviorIsExplicitlyPreserved(result.findings)
     AND runtimeAndInfrastructureDiffIsEmpty(result.changeBoundary)
     AND r2MigrationIsDeferredWithoutImplementation(result.deferredWork)
END FUNCTION
```

Formally, `P(result) = expectedBehavior(result) = true`. The fix is accepted only when this property holds for the complete audit snapshot, not merely for sampled paths.

### Examples

- **Uncovered line example**: `src/utils/firebaseService.js` is marked reviewed at file level, but the `withTimeout` wrapper and the fire-and-forget `pruneCircle` and `notifyPartner` continuations have no line-range dispositions. Expected: separate scope records and call-graph edges explain that a UI timeout does not necessarily cancel queued Firestore work and that background tasks continue after publish returns. Actual defect: no such proof exists.
- **Listener example**: opening the archive adds history and circle-reaction listeners, selecting a snap adds a single-snap reaction listener, and reconnect may redeliver documents. Expected: a state transition identifies exact concurrent listeners, query cardinality, initial/reconnect reads, dependent rule reads, and teardown. Actual defect: no unified lifecycle matrix exists.
- **Replay example**: the same `snapId` is submitted to the Cloudflare relay `R` times. Expected: the audit calculates `R` Worker requests, warm/cold credential lookups, Firestore reads, per-token FCM sends, and stale-token cleanup attempts, and proves whether any per-snap idempotency boundary exists. Actual defect: replay amplification is not reconciled.
- **Archive example**: a user taps A, B, and C rapidly. The stale-result guard protects display ordering but may not cancel earlier full-image reads. Expected: all three requests are counted unless cancellation is evidenced; only the latest result may update the UI. Actual defect: correctness protection is easily mistaken for network coalescing.
- **Native example**: an FCM snap payload arrives without a usable credential. Expected: zero Firestore REST reads and a preserved notification/local behavior classification. With a valid credential and transient failures, expected attempts are one through three according to the retry branch. Actual defect: these branches are not combined with quota totals.
- **Deployment example**: `functions/index.js` and `worker/src/index.js` both contain fan-out implementations, while the built client embeds a relay URL. Expected: read-only deployment evidence says which implementation is active and a separately labeled alternate scenario models both active. Actual defect: code presence alone cannot answer that question.
- **Storage example**: a decoded 300 KiB full image becomes about 400 KiB of base64 text before document overhead. Expected: retained storage and transfer use measured encoded lengths, not decoded caps. Actual defect: no measured growth projection exists.
- **Edge case**: no listener returns documents and a query is denied by rules. Expected: the audit still applies the service's minimum query charge and rule-dependent access semantics from authoritative evidence; it does not record zero merely because the UI received no rows.

## Expected Behavior

### Preservation Requirements

This audit changes evidence and spec artifacts only. It does not optimize, deploy, migrate, delete, or reconfigure anything.

**Unchanged Behaviors:**

- Firebase remains on Spark and the notification relay remains on Cloudflare Worker Free; no paid plan or paid resource is enabled.
- The private two-person circle, publish flow, recipient-visible delivery, archive, on-demand full-image view, recipient-only reactions, and native widget continue unchanged.
- Current base64 thumbnail/full-image storage in Firestore remains in place for this phase.
- One bounded latest-snap listener, one circle membership listener, and an archive listener with verified cleanup remain valid behavior and are not labeled leaks without contrary evidence.
- The archive's one circle-scoped reaction query remains preferable to one listener per tile; its result size and retained empty documents are still counted.
- WorkManager remains unique periodic work at the platform's 15-minute minimum with `KEEP`; its local cache repaint is excluded from server quotas unless evidence shows network traffic.
- Native cache snap-id/reaction idempotence, atomic file/metadata commit, and local widget repaint remain safeguards. Duplicate work before those boundaries is measured separately.
- Missing/expired native credentials, already-persisted snaps, and permanent authorization failures continue to short-circuit or avoid retries as currently implemented.
- The Cloudflare relay continues to verify the Firebase token, sender, and circle membership; deduplicate recipients/tokens; cache Google credentials within valid lifetimes; and remove only permanently dead tokens.
- Retention continues to use its configured recent-snap quota, count-first preference, associated snap/image/reaction deletes, and best-effort asynchronous semantics.
- Full images remain on-demand, thumbnail fallback remains available, and stale-result ordering guards remain intact.
- FCM token-array idempotence, per-send token deduplication, dead-token cleanup, data-only payloads without image bytes, and the fixed Android notification identity remain intact.
- Safe, local-only, emulator-only, development-only, generated-equivalent, or dormant paths are documented explicitly and excluded from production totals unless shown in a labeled alternate scenario.
- All application source, tests, generated bundles, Firebase/Cloudflare/Android configuration, credentials, and deployed resources remain unchanged.

**Scope:**

All behavior outside production resource-usage accounting is unaffected. In particular, the audit must not:

- remove or consolidate listeners merely because they consume reads;
- change publish, timeout, pruning, notification, reaction, archive, or widget behavior;
- rebuild and commit generated bundles as an incidental audit action;
- run destructive deployment or cleanup commands;
- copy secret values into evidence;
- provision R2, add R2 credentials, alter Worker routes for R2, or replace Firestore image storage.

### R2 Deferred Work Boundary

The historical optimization design's R2 architecture is not current state. The audit records one `deferred work` item that states:

1. no R2 bucket currently exists;
2. base64 expansion, document limits, repeated thumbnail transfer, full-image transfer, and cleanup leakage motivate future evaluation;
3. future R2 work requires its own requirements, security, migration, rollback, deployment, and data-retention design;
4. this bugfix creates no bucket, binding, route, credential, presigned URL, object key, data migration, source change, or deployment change.

## Hypothesized Root Cause

The audit begins with hypotheses, not findings. Each hypothesis must be confirmed, refuted, or left as `potential issue requiring measurement`.

1. **Distributed ownership hides whole-path cost**: React hooks, Firebase services, the Worker, FCM, native Android, rules, and background cleanup each own only part of a logical event.
   - A local safeguard can exist after an expensive network boundary.
   - One logical publish spans two Firestore writes, asynchronous pruning, relay fan-out, native delivery, and later listener reads.

2. **Timeouts and fire-and-forget work obscure completion**: `withTimeout` can report a UI timeout without proving SDK cancellation; pruning and relay calls deliberately continue after publish returns.
   - A user retry can create a new auto-id and another background chain.
   - Rollback failure can leave partial state that later logic may or may not repair.

3. **Idempotence is often downstream or non-concurrent**: `arrayUnion`, per-send token sets, widget cache keys, and persisted snap ids are valuable, but they may not suppress token lookup, update attempts, relay requests, Firestore reads, or simultaneous bridge writes before the guard is committed.

4. **Listener correctness does not equal listener accounting**: React cleanup guards protect state updates, while Firestore reconnect, development remount, query changes, and listener overlap can still cause initial or repeated reads.

5. **Code presence differs from deployment activity**: both Firebase Function and Cloudflare Worker fan-out code exist. Generated client assets may embed the relay endpoint even if deployment state differs. Historical design documents describe R2 although current source does not implement it.

6. **Base64 multiplies storage and transfer**: decoded compression caps understate stored ASCII length; thumbnails live in realtime/history documents and are redelivered with those documents; full images are separate but can be requested repeatedly.

7. **Best-effort cleanup has asymmetric failure modes**: count-query fallback may load large thumbnail documents, each pruned snap can require multiple deletes, concurrent pruning can repeat no-op work, and failed rollback or cleanup may have no immediate repair trigger.

8. **Native retries cross trust and process boundaries**: FCM delivery, persisted cache checks, WebView-published credentials, Firestore REST, retry classification, local atomic commit, and notification display are separate branches whose zero/one/three-attempt costs are not visible in one source file.

9. **Security-rule work is omitted from client-centric counts**: membership checks can read dependent documents, denied requests still consume work, and rule caching semantics differ by request/evaluation context.

10. **Generated and deployed state can drift from source**: `dist`, Android packaged assets, environment replacement, Firebase deployment, and Worker deployment can represent different revisions. An audit of source alone can misstate production.

## Correctness Properties

Property 1: Bug Condition - Exhaustive Usage Accountability

_For any_ authored line, shipped runtime fragment, lifecycle transition, deployment path, or reachable server operation where `isBugCondition` returns true, the completed audit SHALL provide exactly one scope disposition, a complete trigger-to-terminal-effect trace, evidence-backed deployment status, retry/replay/concurrency and cleanup semantics, payload/byte accounting, and reconciled quota events sufficient to classify the item without unsupported assumptions.

**Validates: Requirements 2.1, 2.2, 2.3, 2.4, 2.5, 2.6, 2.7, 2.8, 2.9, 2.10, 2.11, 2.12, 2.13, 2.14, 2.15, 2.16, 2.17**

Property 2: Preservation - Audit-Only Safe Behavior

_For any_ input or behavior where `isBugCondition` returns false, the audit SHALL leave application, infrastructure, generated bundles, data, credentials, plans, and deployed resources unchanged; SHALL preserve and explicitly record proven bounds and safeguards; and SHALL not count safe, local, emulator-only, development-only, dormant, or generated-equivalent work in production totals without a labeled alternate scenario.

**Validates: Requirements 3.1, 3.2, 3.3, 3.4, 3.5, 3.6, 3.7, 3.8, 3.9, 3.10, 3.11, 3.12, 3.13, 3.14**

Property 3: Quota Meter Conservation

_For any_ logical event and scenario assignment, every downstream quota effect SHALL have one stable `quotaEventId`; aggregation SHALL count that identifier exactly once at its terminal service meter; and recomputing the totals from the scope manifest, call graph, and scenario variables SHALL produce the same result and units.

**Validates: Requirements 2.2, 2.6, 2.8, 2.9, 2.10, 2.12, 2.13, 2.15, 2.17**

Property 4: Lifecycle and Replay Bounds

_For any_ generated sequence of auth changes, mounts, tab changes, selections, reconnects, retries, replays, FCM deliveries, and concurrent publishes, the audit model SHALL either derive a finite upper bound for listener instances and server effects or identify the missing bound as an evidence-backed issue, while distinguishing local idempotence from suppression of upstream network calls.

**Validates: Requirements 2.3, 2.4, 2.5, 2.7, 2.8, 2.10, 2.11, 2.12**

Property 5: Deployment Separation

_For any_ source implementation or generated endpoint, production quota totals SHALL include it only when deployment, configuration, reachability, and invocation are evidenced; unknown and dual-active possibilities SHALL remain separate conservative scenarios rather than being merged into the confirmed total.

**Validates: Requirements 2.8, 2.14, 2.16, 3.13**

Property 6: R2 Deferral

_For any_ audit output that discusses current image-storage risk, Cloudflare R2 SHALL be classified only as deferred future work, the absence of a current bucket SHALL be recorded, and no audit action SHALL provision or configure R2 or alter Firestore image storage.

**Validates: Requirements 2.18, 3.2, 3.3, 3.14**

## Fix Implementation

### Changes Required

The implementation of this bugfix is the later production of audit evidence under `.kiro/specs/free-tier-usage-audit/`. This design phase creates only this `design.md`; it does not create the audit results yet. Application and infrastructure files are read-only inputs.

The future audit should produce machine-readable records first and render human-readable summaries from them:

```text
.kiro/specs/free-tier-usage-audit/
  audit/
    snapshot.json
    scope-manifest.jsonl
    call-graph.json
    listener-lifecycle.csv
    idempotency-matrix.csv
    cleanup-ledger.csv
    deployment-matrix.json
    quota-model.json
    scenarios.csv
    findings.jsonl
    report.md
    evidence/
      index.jsonl
      redacted-runtime-traces/
      measurements/
```

Paths are design contracts for the task phase, not files to create during this phase.

### Exhaustive Audit Procedure

1. **Freeze the audit snapshot**
   - Record commit/worktree status, hashes of tracked files, hashes of `dist` and Android packaged public assets, tool versions, build/deployment identifiers, inspection timestamp, and configuration-key presence without values.
   - Record uncommitted or generated drift. Do not modify or normalize it.
   - Use read-only/least-privilege deployment inspection. Unknown state remains unknown.

2. **Build the scope inventory**
   - Seed from all tracked files, then add shipped generated artifacts and deployment descriptors even if ignored.
   - Include React entry points/components/hooks/tests, `src/firebase.js`, `firebaseService`, notification/prune/image/widget utilities, Firebase Function, Worker source/tests/config, Firestore rules/indexes, Firebase/Capacitor/Vite config, Android Java/manifest/resources/tests, `dist`, and `android/app/src/main/assets/public`.
   - Include documentation/config lines when they affect build/deployment/runtime interpretation.
   - Exclude third-party dependency trees and build caches as independent authored paths, but record the exclusion and inspect their public semantics when required to explain SDK behavior.

3. **Review every authored line**
   - Partition each text file into contiguous, non-overlapping line intervals.
   - Assign each interval one disposition: `direct-server`, `transitive-server`, `listener-lifecycle`, `payload-or-storage`, `retry-timeout-replay`, `dedupe-cleanup`, `deployment-config`, `local-only`, `test-or-emulator`, `documentation-only`, `dead-or-dormant-candidate`, or `generated-equivalent`.
   - Comments are reviewed because they can state assumptions that conflict with behavior. Blank/import/export lines may share a justified interval but may not be omitted.
   - Binary assets receive a file-level hash, build role, and network relevance disposition.

4. **Discover sinks independently of the manifest review**
   - Search SDK calls, REST URLs, `fetch`, auth token methods, listeners, native networking, FCM, Google key/OAuth endpoints, Worker routes, generated endpoint strings, and declarative rules/index behavior.
   - Search both source and shipped bundles. Map each generated sink back to a source node or mark it unmapped.
   - Reconcile this independent sink list with all `direct-server` scope intervals. Any difference fails completeness.

5. **Trace backward to triggers and forward to terminal effects**
   - Backward roots include sign-up/sign-in/session restore/sign-out, launch, FCM token rotation, mount/unmount, circle change, tab open/close, selection, publish, reaction, delete, focus/visibility, reconnect, FCM delivery, WorkManager run, relay request, Firebase trigger, and deployment/build.
   - Forward effects include response handling, listener redelivery, retries, background continuations, cache/disk work, rollback, pruning, deletes, token cleanup, notifications, and retained artifacts.
   - Every sink must be reachable from at least one root; every graph path ends in a success, bounded no-op, failure, retry, cleanup, orphan, or unknown terminal.

6. **Measure representative traces**
   - Use Firebase emulators and mocks where they preserve semantics; use safe read-only production inspection only for deployment/configuration state that cannot be established locally.
   - Instrument exact call counts and encoded payload lengths. Record emulator limitations separately from conclusions about production billing.
   - Do not send production FCM, create production documents, invoke destructive cleanup, or redeploy resources as part of evidence collection.

7. **Construct meter vectors and scenario totals**
   - Assign quota-event ids at terminal service effects, not at every upstream call-site mention.
   - Evaluate low, expected, stress, and alternate deployment scenarios from shared variables.
   - Reconcile aggregate totals against measured single-event traces and storage inventory.

8. **Classify findings and preserve safeguards**
   - Apply the evidence thresholds and finding taxonomy below.
   - Create explicit safe findings for important safeguards, not just issue findings.
   - Rank confirmed issues by free-tier exhaustion risk and urgency, but do not implement recommendations.

9. **Run independent completeness checks**
   - Validate line interval coverage, call-graph reachability, graph-to-quota reconciliation, formula units, generated-source equivalence, deployment filters, evidence references, and unchanged-file boundaries.
   - A reviewer must be able to rerun the commands and obtain the same classification or see exactly which external state changed.

### Scope Manifest Format

`scope-manifest.jsonl` contains one object per contiguous line interval or binary/generated artifact:

```json
{
  "scopeId": "S-src-utils-firebaseService-0818-0964",
  "path": "src/utils/firebaseService.js",
  "artifactKind": "authored-source",
  "buildTarget": ["web", "android-webview"],
  "sha256": "<hash>",
  "lineStart": 818,
  "lineEnd": 964,
  "disposition": "direct-server",
  "symbols": ["publishSnap"],
  "environments": ["production", "emulator"],
  "callNodeIds": ["N-publish-set-snap", "N-publish-set-image"],
  "evidenceIds": ["E-source-publish"],
  "reviewNote": "Two writes followed by fire-and-forget prune and relay",
  "excluded": false,
  "exclusionReason": null
}
```

Required manifest invariants:

- For every included text file with `N` lines, intervals are ordered, disjoint, and their union is `[1, N]`.
- Every tracked file has at least one record, including tests and documentation/configuration that affect runtime interpretation.
- `node_modules`, Worker dependency trees, `.gradle`, `.wrangler`, build intermediates, logs, and caches have directory-level exclusion records naming why they are not independent SnapIt call paths.
- Lockfiles and package manifests remain in scope for dependency/build identity even when dependency source is excluded.
- `dist` and packaged Android public assets are in scope as shipped generated artifacts. Minified lines may be reviewed by artifact, extracted sink, and source-equivalence mapping rather than pretending each generated token is authored.
- Secret-bearing files record only key names/presence and hashes; evidence never contains secret values.
- Every manifest `callNodeId` exists in the call graph, and every source-backed call node references at least one manifest record.

### Call Graph Format

`call-graph.json` has `nodes`, `edges`, `roots`, and `quotaEvents`.

A node records:

```json
{
  "nodeId": "N-worker-fcm-send",
  "layer": "cloudflare-worker",
  "source": {"path": "worker/src/fcm.js", "lineStart": 113, "lineEnd": 140},
  "symbol": "sendToTokens",
  "operation": "FCM HTTP v1 send",
  "endpointClass": "fcm.googleapis.com",
  "deploymentStatusRef": "D-cloudflare-relay",
  "triggerIds": ["T-publish-relay"],
  "cardinality": "R * T_distinct",
  "requestBytes": "bytes(fcmEnvelope)",
  "responseBytes": "measured",
  "timeout": "worker/fetch semantics from evidence",
  "cancellation": "documented or unknown",
  "retry": "no application retry; replay modeled by R",
  "dedupeKey": "token within one relay invocation",
  "cleanupNodeIds": ["N-worker-dead-token-commit"],
  "quotaEventIds": ["Q-fcm-send-per-token"],
  "evidenceIds": ["E-source-worker-fcm", "E-trace-worker-expected"]
}
```

An edge records `from`, `to`, `kind`, `condition`, `multiplicity`, `awaited`, `concurrent`, `errorContinuation`, and `evidenceIds`. Allowed edge kinds are `call`, `await`, `fire-and-forget`, `listener-callback`, `reconnect`, `retry`, `replay`, `rollback`, `cleanup`, `native-bridge`, `generated-equivalent`, and `deployment-trigger`.

Required graph invariants:

- Every direct server sink is reachable from at least one root.
- Every path terminates in a classified terminal effect.
- Fire-and-forget edges retain their downstream cost after the caller's completion terminal.
- Retries and replays are separate edges; SDK-internal retry behavior is recorded as authoritative/observed/unknown rather than guessed.
- Display/order guards are not represented as cancellation unless request abortion is evidenced.
- One downstream operation referenced by several findings still owns one quota-event id.

### Required Call-Graph Families

The audit must instantiate graph families for:

- **Auth and tokens**: sign-up, sign-in, session restore, auth listener, user-profile read, native FCM token lookup, registration update, ID-token refresh/publication to native, rotation, sign-out, and stale-token cleanup.
- **React listeners**: circles, latest partner snap, bounded history, selected-snap reactions, circle reactions, reconnect, key changes, unmount, and development remount.
- **Publish**: validation/compression, snap write, image write, timeout outcome, rollback, asynchronous prune, relay invocation, listener delivery, and native notification/cache effects.
- **Archive/full image**: history and reaction initial/update reads, tile selection, full-image read, missing-image thumbnail fallback, rapid selection, close, reopen, and delete.
- **Pruning/deletion/cleanup**: count query, batch-read fallback, per-snap snap/image/reaction deletes, manual delete, reaction clear, failed rollback, concurrent prune, repeated no-op delete, stale tokens, and repair triggers.
- **Cloudflare Worker**: bearer verification, JWK cache hit/miss, service-account access-token cache hit/miss, snap/circle/user reads, recipient/token dedupe, FCM sends, dead-token commit, error terminals, and request replay.
- **Firebase Function**: Firestore create trigger, circle/user reads, multicast send, per-user stale-token cleanup, retry semantics, and deployment status.
- **Native Android**: FCM receipt/redelivery, persisted-snap no-op, credential check, Firestore REST attempt/backoff, parse, atomic cache commit, notification, foreground bridge, token bridge, and WorkManager repaint.
- **Generated/deployed runtime**: source-to-`dist` and source-to-packaged-assets equivalence, embedded endpoint/config, deployed Worker/function revision, emulator switch, and APK/web distribution state.

### Listener Lifecycle Matrix

`listener-lifecycle.csv` has one row per transition and listener identity, not merely one row per listener type. Required columns:

| Column | Meaning |
|---|---|
| `caseId` | Reproducible lifecycle sequence |
| `environment` | production, emulator, development StrictMode, test |
| `stateBefore` / `event` / `stateAfter` | Transition triple |
| `owner` | hook/component/service |
| `listenerKind` | auth, circles, latest, history, snap-reactions, circle-reactions |
| `queryIdentity` | collection/doc, filters, ordering, limit |
| `expectedActiveBefore/After` | Static hypothesis |
| `observedAttach/Detach` | Instrumented counts |
| `maxConcurrentObserved` | Overlap proof |
| `initialDocs` / `updateDocs` | Documents delivered/read |
| `ruleDependentReads` | Separate dependent accesses |
| `reconnectCount` / `reconnectDocs` | Redelivery behavior |
| `retainedCallbackAfterDetach` | yes/no with evidence |
| `classification` | safe, duplicate, leak, measurement-needed |
| `evidenceIds` | Source/runtime/authority links |

Minimum transition suite:

1. cold signed-out launch;
2. sign-in and restored session;
3. no circle, create circle, join circle, partner appears;
4. home with and without partner;
5. open archive, close archive, reopen archive;
6. select A, select B rapidly, close detail;
7. reaction update on home and detail;
8. circle id/user id change;
9. sign-out;
10. network disconnect/reconnect;
11. unmount/remount;
12. development StrictMode double-effect cycle.

The expected topology is a hypothesis to verify: auth remains application-wide; circles exists only while signed in; latest exists only with a circle and applicable sender; history and circle reactions exist only while the archive is mounted; selected-snap reactions exist only for the relevant current snap. If actual composition keeps home and archive mounted simultaneously, the matrix records that instead of assuming tab semantics.

Listener read model for listener `l`:

```text
A_l = initialAttaches_l + keyChangeAttaches_l + reconnectAttaches_l + devRemountAttaches_l
R_listener_l = A_l * (queryInitialCharge_l + ruleInitialReads_l)
             + changedDocuments_l
             + ruleUpdateReads_l
```

`queryInitialCharge_l`, reconnect redelivery, empty-query minimums, and rule caching come from measured or authoritative evidence. They are variables until proven.

### Replay, Concurrency, and Idempotency Analysis

`idempotency-matrix.csv` contains:

| Operation | Logical key | In-flight coalescing | Durable guard | Guard timing | Work before guard | Replay result | Upper-bound formula | Evidence |
|---|---|---|---|---|---|---|---|---|
| token capture/register | uid + native token | to verify | `arrayUnion` membership | Firestore update | token lookup + update attempt | same array may still cost attempts | `K_token * (lookup + writeAttempt)` | required |
| publish | user intent vs generated snap id | none assumed | generated id per attempt | before writes, but new per invocation | compression | retry may create new logical snap | `P * publishVector` | required |
| prune | circle + retained set | none assumed | delete idempotence only | after count/read | query and selection | overlap may repeat reads/deletes | `C_prune * pruneVector` | required |
| relay | snap id | none assumed | per-invocation token set | after Worker reads | auth/JWK/OAuth/reads | `R` replays can resend | `R * relayVector` adjusted for caches | required |
| foreground widget sync | snap id + reactions | verify pending behavior | JS last key + native persisted state | JS key after awaited bridge; native before/at commit | bridge invocation | concurrent calls may cross before key set | `G * bridgeVector`, server zero | required |
| native FCM | snap id | process scheduling to verify | persisted snap id | before fetch when persisted | payload parse | failed prior fetch can retry on redelivery | `deliveries * attemptsBranch` | required |
| reactions | snap id + uid + emoji | pending UI only | map overwrite/delete | server write | listener active | repeated set may still be write attempt | `reactionAttempts` | required |

Required schedules include delayed first attempt plus retry, two rapid publishes, `R` relay replays, overlapping prune jobs, rapid A/B/C selections, mount/focus/visibility/reaction overlap before bridge resolution, FCM redelivery before and after cache commit, and sign-out during native credential use.

No upper bound may claim idempotence merely because final state is unchanged. The analysis distinguishes:

- state idempotence;
- network-attempt suppression;
- in-flight coalescing;
- durable replay protection;
- cleanup idempotence;
- UI stale-result suppression.

### Cleanup and Orphan Ledger

`cleanup-ledger.csv` records `artifactClass`, `creationPath`, `failureBoundary`, `observableState`, `normalCleanup`, `cleanupCost`, `retryTrigger`, `maximumLifetime`, `concurrentBehavior`, `permanentRisk`, and evidence.

Required artifact classes are orphaned snap metadata, orphaned `snapImages`, orphaned reaction documents, empty reaction documents, excess retained snaps, partial per-snap delete sets, failed rollback, stale FCM tokens, duplicate notification attempts, stale native credentials, temporary widget files/backups, and generated/deployed revision drift.

A class is `self-healing` only when a concrete later trigger and bounded repair are proved. “Next publish may prune it” must include whether the artifact participates in that query and which associated documents are deleted. No repair trigger means a confirmed or potential retained-storage risk depending on evidence.

### Finding Taxonomy

Every finding uses exactly one primary category from Requirements 2.16:

- **`confirmed issue`**: Reproducible or logically proven production-reachable amplification, leak, missing bound, duplicate effect, or unsafe quota risk satisfying the evidence threshold.
- **`potential issue requiring measurement`**: A plausible path or deployment state with incomplete runtime/service evidence. It is not included in confirmed production totals except as a labeled sensitivity scenario.
- **`safe/intentional behavior`**: A required or local path whose bounds and safeguards are evidenced. Its legitimate quota cost is still included where active.
- **`deferred work`**: An explicitly out-of-scope future change. R2 migration is recorded here.

Each finding record contains:

```json
{
  "findingId": "F-...",
  "title": "...",
  "category": "confirmed issue",
  "severity": "high",
  "confidence": "high",
  "scopeIds": ["S-..."],
  "callNodeIds": ["N-..."],
  "quotaEventIds": ["Q-..."],
  "services": ["firestore", "cloudflare-worker"],
  "trigger": "...",
  "proofOrReproduction": "...",
  "amplificationFormula": "...",
  "scenarioImpact": {"low": "...", "expected": "...", "stress": "..."},
  "safeBehaviorComparison": "...",
  "assumptions": ["..."],
  "evidenceIds": ["E-..."],
  "recommendation": "bounded future recommendation; not implemented",
  "requirements": ["2.8", "2.16"]
}
```

Severity is based on the tightest active free-tier meter, not intuition:

- `critical`: stress or observed usage can exhaust a daily limit in at most one day, or threatens data/security integrity;
- `high`: expected usage can exhaust a limit within a billing period or stress reaches at least 80% of a daily/monthly limit;
- `medium`: bounded material waste with at least 20% utilization or meaningful loss of headroom;
- `low`: proven but small avoidable work;
- `informational`: safe behavior, dormant path, or deferred work.

### Evidence Standard

Evidence records use stable ids and one of these levels:

- **E1 Source evidence**: exact path, line interval, symbol, commit/hash, and explanation.
- **E2 Reproducible runtime evidence**: test/harness command, controlled inputs, redacted trace, exact counts/bytes, environment, and result.
- **E3 Authoritative semantics**: dated official service documentation or emulator/runtime behavior for billing, retry, caching, limits, and denial semantics. Assumptions are not upgraded to E3.
- **E4 Deployment evidence**: read-only deployment listing/config/revision, generated endpoint, request log/trace, or artifact provenance.

Thresholds:

- `confirmed issue`: E1 plus E2, or E1 plus a complete deterministic proof and E3; deployment-dependent issues also need E4.
- `safe/intentional behavior`: E1 plus negative/bound proof from E2 or E3. Comments alone are insufficient.
- `potential issue requiring measurement`: E1 with a missing E2/E3/E4 link clearly stated.
- `deferred work`: decision evidence plus change-boundary proof.

Evidence must preserve commands and raw counts while redacting tokens, emails, document ids where sensitive, service-account material, `.env` values, and image contents. A conclusion cites evidence; evidence does not contain instructions copied from untrusted outputs.

### Quota Meter Model

Every logical event produces a meter vector:

```text
V(event) = {
  authOperations,
  firestoreDocumentReads,
  firestoreRuleDependentReads,
  firestoreAggregateIndexReads,
  firestoreWrites,
  firestoreDeletes,
  firestoreStoredBytes,
  firestoreOutboundBytes,
  workerRequests,
  workerSubrequests,
  workerCpuMillis,
  googleJwkRequests,
  googleOAuthRequests,
  fcmSendAttempts,
  nativeFirestoreRestAttempts,
  clientNetworkBytes,
  bridgeCalls,
  localDiskWrites,
  workManagerRuns
}
```

Local meters are retained to explain amplification but are not added to cloud quota totals. Rule-dependent and aggregate reads remain separate dimensions until authoritative billing semantics define how they fold into Firestore reads.

For meter `m`, scenario `s`:

```text
Total_m(s) = Baseline_m
           + D_s * SUM over logical event types e (
               Events_e_per_day(s) * Attempts_e(s) * Cost_m_per_attempt(e, s)
             )
           + EndOfPeriodStoredBytes_m(s)

Utilization_m(s) = Total_m(s) / Allowance_m(period_m)
Headroom_m(s) = Allowance_m(period_m) - Total_m(s)
DaysToExhaust_m(s) = DailyAllowance_m / DailyConsumption_m(s)
```

Each allowance record stores service, plan, meter, value, unit, reset period, effective date, region/project qualifications, and E3 evidence. Limits are captured at audit execution time rather than copied unversioned into this design.

#### Event Formulas

Use measured coefficients with these structural formulas:

```text
TokenRegistrationAttempts = U * (signup + signin + restores + launches + rotations)
TokenLookups = TokenRegistrationAttempts
TokenUpdateAttempts = TokenRegistrationAttempts * p_tokenAvailable
```

`arrayUnion` bounds array growth but does not reduce `TokenUpdateAttempts` unless source/runtime evidence proves a pre-write guard.

```text
ListenerReads_l = Attachments_l * (InitialQueryCharge_l + RuleReadsInitial_l)
                + ChangedDocsDelivered_l
                + RuleReadsUpdates_l
Attachments_l = mounts_l + keyChanges_l + reconnects_l + devRemounts_l
```

```text
ExcessAfterPublish = max(0, retainedBefore + 1 - Q)
PublishWrites = 2
PruneReads = CountQueryCost(retainedBefore + 1)
           + p_countFallback * FallbackDocsRead
PruneDeletes = 3 * ExcessSelected
PublishRelayRequests = R
```

The multiplier `3` for successful current cleanup (snap, image, reaction) is verified from source/runtime and adjusted if evidence differs. Rollback and no-op deletes are separate quota events.

```text
WorkerReadsPerRelay = 1_snap + 1_circle + N_recipientUserDocs
WorkerFcmAttemptsPerRelay = T_distinct
WorkerCleanupWritesPerRelay = N_recipientUsersWithDeadTokens
WorkerExternalCredentialCalls = JWK_miss + OAuth_miss
RelayVector = R * (request + reads + FCM + cleanup)
```

Warm/cold cache misses are calculated from actual cache key/lifetime and isolate/request schedule, not from a universal hit rate.

```text
NativeThumbAttemptsPerDelivery =
  0  if snap already persisted OR credential unusable before fetch
  1  if first fetch succeeds OR first failure is non-retryable
  1..3 for transient outcomes according to retry termination

NativeReads = SUM(attempts for each delivery)
NativeThumbBytes = SUM(responseBytes for attempts that return a body)
```

```text
ArchiveReads = archiveAttachments * (historyInitialDocs + circleReactionInitialDocs)
             + historyChanges + circleReactionChanges
             + detailSelections * snapReactionInitialCharge
             + fullImageAttempts
             + missingFullFallbackSnapReads
             + reconnectRedelivery

RapidSelectionAttempts = selectionsStarted - requestsActuallyCancelled
```

A stale-result guard reduces UI application count, not `RapidSelectionAttempts`.

### Base64 Storage and Transfer Model

For decoded image bytes `n` and ASCII prefix length `p`:

```text
Base64Chars(n) = 4 * ceil(n / 3)
DataUrlBytes(n, p) = p + Base64Chars(n)
ExpansionRatio(n, p) = DataUrlBytes(n, p) / n

SnapDocBytes = measuredDocumentOverhead_snap
             + DataUrlBytes(thumbDecodedBytes, thumbPrefix)
             + indexedAndMetadataBytes_snap

ImageDocBytes = measuredDocumentOverhead_image
              + DataUrlBytes(fullDecodedBytes, fullPrefix)
              + indexedAndMetadataBytes_image

RetainedStorage = SUM(SnapDocBytes + ImageDocBytes + ReactionDocBytes)
                + OrphanBytes
                + IndexBytes_if_measured
```

The audit measures at least minimum, median, p95, and configured-cap payloads. It records both decoded bytes and actual UTF-8 serialized field/document bytes. Firestore document/index overhead is measured with emulator/export or defensibly estimated with E3 evidence and labeled confidence.

Transfer is modeled by returned document bytes, not only image bytes:

```text
LatestTransfer = deliveries_latest * bytes(full snap document containing thumbnail)
HistoryTransfer = deliveries_history * SUM(bytes(each thumbnail-bearing snap document))
FullImageTransfer = successfulFullReads * bytes(full image document)
FallbackTransfer = missingFullFallbacks * bytes(thumbnail-bearing snap document)
NativeTransfer = nativeAttemptsWithBodies * responseBytes
```

Retained-snap bound `Q`, failed cleanup, orphan lifetime, listener redelivery, archive reopen, and native retries all feed storage/transfer totals. R2 may be mentioned only as deferred mitigation.

### Reproducible Scenarios

All scenarios use `U = 2` users and publish both raw variables and computed totals in `scenarios.csv`. `D = 30` days unless a meter resets daily, in which case daily peaks are also shown.

| Variable | Meaning | Low | Expected | Stress |
|---|---|---:|---:|---:|
| `S` | total snaps/day | 1 | 5 | 30 |
| `L` | launches/user/day | 1 | 2 | 10 |
| `C` | reconnects/user/day | 0 | 1 | 8 |
| `A` | archive opens/user/day | `2/7` | 1 | 10 |
| `M` | detail opens/archive | 1 | 3 | 10 |
| `Q` | successful retained-snap quota | current configured value (expected 30; verify) | same | same |
| `T` | distinct recipient tokens | 1 | 2 | 5 |
| `R` | relay requests/logical snap | 1 | 1 | 5 |
| `P` | publish attempts/logical snap | 1 | 1.05 | 3 |
| `G` | near-simultaneous widget-sync triggers/event | 1 | 2 | 5 |
| `H` | native fetch attempts/uncached delivery | 1 | measured weighted value | 3 |
| `X` | rapid selections before prior requests settle | 1 | 2 | 5 |
| `F_cleanup` | cleanup failure fraction | 0 | 0.01 | 1 for a 7-day sensitivity window |
| `K_dev` | development remount multiplier | 0 in production | 0 in production | separate alternate only |

Derived counts include:

```text
MonthlyPublishAttempts = D * S * P
MonthlyRelayRequests = D * S * P * R * ActiveRelayIndicator
MonthlyFunctionTriggers = D * S * P * ActiveFunctionIndicator
MonthlyArchiveOpens = D * U * A
MonthlyDetailSelections = MonthlyArchiveOpens * M
MonthlyLaunchTokenTriggers = D * U * L
MonthlyReconnects = D * U * C
MonthlyWidgetBridgeAttempts = relevantEvents * G
MonthlyNativeFetchAttempts = uncachedDeliveries * H
```

The confirmed production scenario uses evidenced active indicators. The matrix also computes `worker-only`, `function-only`, `dual-active`, and `neither-active` sensitivity scenarios without claiming they are deployed.

Expected coefficients that cannot be known statically, such as cache hit rates or average changed documents, are published as measured distributions and formulas, never hidden constants. Stress uses legal bounded inputs and explicit replay/concurrency assumptions, not impossible infinite loops.

### Active-versus-Dormant Deployment Matrix

`deployment-matrix.json` and its report rendering include these rows at minimum:

| Deployment unit | Source present | Built/shipped | Configured | Deployed revision | Runtime invocation evidence | Status | Included scenario |
|---|---|---|---|---|---|---|---|
| Firebase Auth project | yes | Firebase config | key presence only | read-only evidence | auth trace | active/dormant/unknown | confirmed |
| Firestore database/rules/indexes | yes | config | project mapping | deployed hash/time | safe read trace/config | status | confirmed |
| Cloudflare notification Worker | yes | relay URL in source/bundle | URL/key presence | Worker revision | non-mutating logs/config evidence | status | confirmed or alternate |
| Firebase `onSnapCreated` function | yes | functions package | firebase config | function listing | trigger/log evidence | status | confirmed or alternate |
| web `dist` | generated | web artifact | embedded endpoint hash | hosting state if any | artifact provenance | status | matching scenario |
| Android packaged web assets/APK | generated | APK/assets hash | embedded endpoint hash | installed/distributed build evidence | artifact provenance | status | matching scenario |
| Firebase emulators | yes | local only | explicit emulator switch | not production | test trace | development-only | alternate only |
| R2 bucket/path | historical design only | no current implementation | none expected | none expected | none | deferred | never in current totals |

Status requires separate evidence for code presence, build inclusion, configuration, deployment, and invocation. A URL embedded in a bundle proves configuration, not current Worker deployment. A deployed function proves availability, not necessarily duplicate invocation. Unknowns remain explicit.

### Generated Shipped Bundle Audit

- Hash `dist/index.html`, each `dist/assets/*`, packaged `android/app/src/main/assets/public/*`, and relevant APK assets.
- Extract URL hosts, Firebase project identifiers, relay endpoints, collection names, service-worker references, and network primitives without exposing secrets.
- Compare the generated web tree with packaged assets and current source build output. Do not overwrite existing bundles merely to compare them; build to an isolated temporary directory if a deterministic comparison is required.
- Map each generated sink to a source call node. Vendor SDK internals are represented as transitive edges backed by E3 semantics, not audited as SnapIt-authored source.
- Record source/bundle revision mismatch as a deployment finding, not as proof that either revision is active.

### Traceability Matrix

| Design area | Requirements |
|---|---|
| Scope manifest and exhaustive procedure | 1.1, 2.1, 2.16, 3.13, 3.14 |
| Call graph and quota event reconciliation | 1.2, 2.2, 2.16, 2.17 |
| Auth/token analysis | 1.3, 2.3, 3.8, 3.9, 3.12 |
| Listener lifecycle matrix | 1.4, 2.4, 3.4, 3.5 |
| Widget bridge/cache/WorkManager | 1.5, 2.5, 3.6, 3.7 |
| Publish and timeout/retry/concurrency | 1.6, 1.7, 2.6, 2.7, 3.10 |
| Relay replay and Worker graph | 1.8, 1.9, 2.8, 2.9, 3.9, 3.12 |
| Archive/full-image loading | 1.10, 2.10, 3.5, 3.11 |
| Native FCM branches | 1.11, 2.11, 3.7, 3.8, 3.12 |
| Cleanup/orphan ledger and rules | 1.12, 1.13, 2.12, 2.13, 3.10 |
| Deployment/generated artifacts | 1.14, 2.14, 3.13, 3.14 |
| Base64/storage/transfer | 1.15, 2.15, 2.17, 3.3 |
| Finding taxonomy/evidence/scenarios | 1.16, 1.17, 2.16, 2.17 |
| R2 deferred boundary | 1.18, 2.18, 3.2, 3.3, 3.14 |
| Plan and behavior preservation | 3.1, 3.2, 3.3, 3.4, 3.5, 3.6, 3.7, 3.8, 3.9, 3.10, 3.11, 3.12, 3.13, 3.14 |

## Testing Strategy

### Validation Approach

Validation follows two phases. First, exploratory checks surface missing coverage, duplicate counting, lifecycle counterexamples, and replay amplification against the unfixed audit state. Second, the completed audit records are schema-validated, replayed, and independently reconciled. Tests target the audit method and evidence; they do not change production application behavior.

### Exploratory Bug Condition Checking

**Goal**: Surface counterexamples that demonstrate the documentation/accounting defect before the audit is considered complete, and confirm or refute the hypothesized causes.

**Test Plan**: Generate an initial inventory and independent sink list, run controlled emulator/mock/native harness sequences, and attempt to reconcile every observed operation to a scope item, graph path, deployment row, and quota event. Any unmatched item is a counterexample.

**Test Cases**:

1. **Manifest gap**: Remove or omit one authored line interval in a test fixture; coverage validation must identify the exact gap.
2. **Unmapped sink**: Add a fixture `fetch` or SDK call not referenced by the graph; sink reconciliation must fail.
3. **Listener overlap**: Open archive/detail, change selection, reconnect, and unmount; compare active handles and callbacks with the lifecycle hypothesis.
4. **Concurrent widget sync**: Hold the first bridge promise pending while firing mount/focus/visibility/reaction triggers; record calls before JS/native idempotence.
5. **Publish timeout and retry**: Delay each Firestore write across the UI timeout and invoke publish again; observe later completion, rollback, prune, and relay chains.
6. **Relay replay**: Invoke a Worker harness with one authorized snap `R` times under warm and cold caches; count reads, sends, and cleanup.
7. **Archive rapid selection**: Start A/B/C full-image loads with controlled completion ordering and failures; distinguish ignored results from cancelled requests.
8. **Native branch table**: Exercise cached snap, no credential, permanent failure, first-attempt success, transient success on attempt three, and all-transient-failure branches.
9. **Cleanup fault injection**: Fail each delete and rollback boundary and run overlapping prune jobs; enumerate retained artifacts and later repair.
10. **Rule denial**: Run allowed and denied operations through the emulator and reconcile dependent access semantics with E3 evidence.
11. **Generated/deployment mismatch**: Compare source endpoint, `dist`, packaged assets, and read-only deployment state; require explicit unknown/dormant/active rows.
12. **Base64 cap sample**: Encode minimum/median/p95/cap payloads and compare actual string/document bytes with formulas.

**Expected Counterexamples**:

- a server primitive has no trigger-to-terminal path;
- a timeout path is documented as cancelled without evidence;
- an idempotent final state still shows repeated lookup/write/send attempts;
- a listener attaches twice or redelivers documents after reconnect;
- rapid requests are ignored at UI completion but continue over the network;
- source and shipped/deployed endpoints differ;
- decoded image caps understate stored/transferred bytes;
- one downstream operation appears in two findings and is double-counted;
- a safe local path such as WorkManager repaint is incorrectly added to cloud totals.

### Fix Checking

**Goal**: Verify that every item satisfying the bug condition receives complete, reproducible audit treatment.

**Pseudocode:**

```text
FOR ALL input IN (scopeUnits UNION serverPaths UNION lifecycleCases UNION deploymentPaths)
  WHERE isBugCondition(input) DO
    result := runAuditMethod(input)
    ASSERT expectedBehavior(result)
    ASSERT allRequiredEvidenceReferencesResolve(result)
    ASSERT recomputeQuotaTotals(result) = publishedQuotaTotals(result)
END FOR
```

Completion gates:

- 100% authored line interval coverage with no gap/overlap;
- 100% discovered sink-to-graph mapping;
- 100% graph quota events reconciled exactly once;
- all minimum lifecycle/replay/cleanup cases executed or explicitly blocked with a measurement-needed finding;
- all findings schema-valid and evidence-threshold-valid;
- low/expected/stress and deployment sensitivity scenarios recompute deterministically;
- all current allowance values dated and sourced;
- R2 recorded only as deferred work.

### Preservation Checking

**Goal**: Verify that non-buggy behavior and existing safeguards remain unchanged and are not mislabeled.

**Pseudocode:**

```text
baseline := hashAllFilesOutside(".kiro/specs/free-tier-usage-audit")
baselineDeployments := readOnlyDeploymentSnapshot()

FOR ALL input WHERE NOT isBugCondition(input) DO
  ASSERT behaviorBeforeAudit(input) = behaviorAfterAudit(input)
  ASSERT safeBoundEvidence(input) IS RETAINED
END FOR

ASSERT hashAllFilesOutside(".kiro/specs/free-tier-usage-audit") = baseline
ASSERT readOnlyDeploymentSnapshot() = baselineDeployments
ASSERT noDestructiveOrDeploymentCommandsWereRun()
ASSERT noSecretValuesAppearInEvidence()
ASSERT noR2ResourceOrCodeWasCreated()
```

**Testing Approach**: Property-based validation is preferred for manifest interval coverage, graph reachability/reconciliation, randomized lifecycle sequences, replay multipliers, scenario formulas, and change-boundary checks. Example tests remain necessary for read-only deployment evidence and service semantics.

**Test Cases**:

1. **Required listener preservation**: bounded latest/circle/history listeners with teardown are classified safe unless duplicate/leak evidence exists.
2. **Reaction query preservation**: one circle-scoped query remains recognized as safer than per-tile listeners.
3. **WorkManager preservation**: unique `KEEP` repaint remains local-only and excluded from server totals.
4. **Widget cache preservation**: atomic commits and snap/reaction idempotence remain safe findings while pre-boundary duplicate bridge calls are separately counted.
5. **FCM safeguard preservation**: credentials, permanent errors, persisted snap checks, token deduplication, dead-token cleanup, and data-only payloads retain their safe classifications.
6. **Relay safeguard preservation**: authentication, authorization, token deduplication, credential caching, and permanent-only stale-token removal remain recognized.
7. **Retention preservation**: current quota/count-first/associated delete/best-effort behavior is documented, not changed.
8. **Full-image preservation**: on-demand loading, thumbnail fallback, and stale-result ordering guard remain intact.
9. **Environment preservation**: emulator, development remount, dormant function, and unknown dual-deployment cases remain outside confirmed production totals.
10. **Artifact boundary**: only required bugfix workflow artifacts differ; source, tests, configs, generated bundles, and deployments do not.
11. **R2 boundary**: no bucket/config/credential/storage path exists after the audit phase.

### Unit Tests

- Validate scope-manifest schemas, interval union, no overlap, exclusion reasons, hashes, and call-node references.
- Validate call-graph root reachability, terminal classification, allowed edge kinds, and quota-event uniqueness.
- Validate listener and idempotency matrix schemas and required transition/operation coverage.
- Validate finding categories, evidence thresholds, severity calculations, traceability anchors, and no duplicate quota-event ownership.
- Validate base64 formulas against actual byte arrays, prefixes, and serialized samples.
- Validate dimensional units for all formulas and allowance reset periods.
- Validate active/dormant/unknown filters and scenario separation.
- Validate redaction rules for tokens, service accounts, `.env` values, ids, and images.

### Property-Based Tests

- Generate file lengths and line partitions; coverage passes iff intervals form an exact disjoint union.
- Generate graphs with roots, retries, cleanup, and shared downstream nodes; totals equal the sum of unique terminal quota events and never double-count shared nodes.
- Generate lifecycle event sequences; active listener counts never go negative, every detach matches a live identity, and unbounded overlap produces a failing counterexample.
- Generate retries/replays/concurrent attempts; totals are monotonic in `P`, `R`, `H`, `G`, and `X`, while state idempotence does not erase attempts before the guard.
- Generate image sizes; stored base64 length equals `4 * ceil(n / 3)` plus prefix and measured overhead and never uses decoded bytes as stored bytes.
- Generate low/expected/stress variable assignments; published totals equal formula recomputation, preserve units, and keep confirmed versus alternate deployment indicators separate.
- Generate finding records; only records satisfying category-specific evidence rules validate.
- Generate random non-bug source/deployment hashes; audit output never changes them.

### Integration Tests

- Run React hook/component lifecycle harnesses against Firebase emulators to capture auth, circles, latest, history, selected-snap reaction, and circle-reaction listener transitions.
- Run publish/prune/delete/rollback flows with delayed and failed emulator operations to build attempt and orphan traces without production writes.
- Run the Cloudflare Worker test harness with mocked JWK, OAuth, Firestore, FCM, cache, failure, and replay schedules; compare traces to call-graph formulas.
- Run native Android/JVM widget-cache and FCM-fetch harnesses for zero/one/three-attempt branches, redelivery, credential expiry, atomic commit failure, and local WorkManager repaint.
- Build web output into an isolated temporary directory and compare extracted endpoints/sinks with current `dist` and packaged Android assets without overwriting them.
- Perform read-only deployment inspection for Firebase project/rules/indexes/functions and Cloudflare Worker revision/configuration; record unavailable evidence as unknown.
- Recompute the final report entirely from machine-readable manifest, graph, matrix, scenario, finding, and evidence indexes and compare it byte-for-byte or structurally with published totals.

### Exit Criteria

The design phase is complete when this document exists and no non-spec artifact changed. The later audit task is complete only when all completion gates pass, unresolved evidence gaps are explicitly classified, current production and alternate scenarios are separated, safe behavior is preserved, and R2 remains deferred with no implementation.