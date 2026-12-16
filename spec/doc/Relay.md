# Agent Relay

## DSH master computer-use delivery

The user-authorized Antigravity experiment adds `answerDelivery: 'computer-use'`
to the existing version-1 contract. DeepSeek native replies and Codex controller
delivery keep their separate meanings. General Antigravity answer support stays
unavailable until a delayed native-result proof passes; a local operator may arm
one specific recent test session before that gate.

Companion persists bounded `relay/master.json` jobs. Its packaged instruction
artifact directs a dedicated DSH **Agent Relay Master** session to verify the
exact Antigravity application/conversation/question, enter the submitted values,
and submit once using DSH's built-in Computer Use. Foreground operation is allowed
when background delivery is insufficient. No target prompts or MCP tools are
added. Native Antigravity hooks return immediately and preserve the original
`conversationId`, `stepIdx` and `toolCall.id`.

The existing DSH Host plugin starts an optional authenticated loopback endpoint
and publishes its ephemeral port and generation in `relay/master-endpoint.json`.
It uses public `sessionController.create`, `rename`, `resolveAgent` and `prompt`
services, not CLI queueing or private Desktop transport. `relay/master-host.json`
retains the dedicated session and admission identities. A configured model must
explicitly admit image input. The existing native question listener remains
active if optional master startup fails.

Local administration adds GET/POST `/api/v1/relay-admin/master` and POST
`/api/v1/relay-admin/master/verify`. Status probes the Host only on request.
Configuration takes `{ enabled, testSessionId? }`; verification takes `{ jobId }`.
The authenticated ingress `/ingress/master/:jobId/:action` supports `read`,
`claim`, `submitting`, `sent`, `blocked`, `uncertain`, and `finished` checkpoints.
The packaged helper reads the integration credential itself; it never prints it
or embeds it in a model prompt. The Host accepts only status, dispatch and cancel
operations for its own master session, with bearer and generation checks.

One desktop job runs at a time, with a three-minute deadline after answer
submission. There is no bridge timeout while waiting for the user. Before-input
readiness failures are retryable; ambiguous admission or submission remains
uncertain and is not automatically replayed. Native cancellation/answer events
fence later checkpoints when emitted. On Antigravity 2.41.1 the live native Stop
button emitted no cancellation hook, so Relay could retain a stale card. This
experimental path does not claim immediate cancellation visibility. A successful click or master callback alone cannot resolve a
receipt: the matching native PostToolUse must contain complete numbered answer
values. A completed native Stop is separate. The verification gate also requires
at least 310 seconds between question receipt and submission.

See the main repository's `demo/agent-notifier/master-harness.md` for setup,
acceptance boundaries, current results and evidence. Locked-desktop operation is
unsupported. No polling or automatic reconnect loop is added by this integration.

### Codex computer-use target

The same master can handle Codex's original visible question dialog. Its settings
and proof gate are independent: master status adds `targets.codex` and
`targets.antigravity`; configuration accepts optional `harness: 'codex'` and the
existing `enabled`/`testSessionId` fields. Legacy configuration still targets
Antigravity. Jobs retain `harness`, native `turnId` for Codex, and native call ID;
legacy jobs without a harness remain Antigravity jobs.

Codex claims additionally require `dialogVisible: true` and the exact turn ID.
The packaged instruction artifact forbids input unless the original matching
dialog is showing. A Codex preset radio selection may commit immediately, so
accepting a valid claim atomically arms `submitting` before any answer input;
its explicit `submitting` callback is idempotent. Antigravity retains its
existing separate final-submit checkpoint. UI submission is **Answer sent**. Codex has no installed
structured question-result hook: resolution requires the same session/turn's
genuine Stop and final response containing every submitted value. Missing
readback remains uncertain. This is computer-use delivery, separately labeled
from native results and the earlier Codex controller method. Computer delivery
is selected ahead of the controller only for independently armed/verified
questions with no admitted answer. A stopped target fences further input.

Companion's **Agents** page installs and manages local Codex, Claude Desktop Code, Antigravity and Qoder lifecycle hooks, plus
the DeepSeek Desktop Host plugin. Relay's web, iOS and Android UI connects to the
Mac's private Tailscale HTTPS endpoint and sends native question answers.

## Connection

Companion starts a loopback Relay listener on its main port plus one. Tailscale
Serve on HTTPS port 8443 proxies this listener. The listener requires Serve's
`Tailscale-User-Login` identity and permits only Relay API paths. Tailnet grants
control which signed-in users can reach it. Integration management and token
configuration remain on the local Companion API.

The QR contains version 1, the Companion UUID, display name, HTTPS address and
Tailscale IPv4 address. It contains no password or enrollment key. Relay signs
its embedded node in through Tailscale's interactive login. Connection addresses
are preferences. Node credentials remain in the private native SDK state.

The Mac needs the official Tailscale service running and signed in. macOS may
require the user to authorize the system extension. Companion preserves other
Serve configurations and refuses to replace another service on port 8443.

## Local administration

All routes are relative to `/api/v1/relay-admin` and restricted to the local Mac.

| Method | Path | Effect |
| --- | --- | --- |
| GET | `/status` | Integration capabilities, network state, and event history |
| POST | `/integrations/:harness/enable` | Install and enable `deepseek`, `codex`, `claude`, `antigravity`, or `qoder` |
| POST | `/integrations/:harness/disable` | Stop routing and release native questions |
| POST | `/integrations/:harness/uninstall` | Remove Companion's integration |
| POST | `/network/enable` | Configure the private Serve route |
| POST | `/network/disable` | Remove Companion's own Serve route |
| POST | `/clear` | Release questions and clear event history |

Ingress paths `/ingress/codex`, `/ingress/deepseek/events`,
`/ingress/deepseek/questions`, and `/ingress/deepseek/settlements` additionally
require the private integration bearer token. This token authenticates local
harness processes, independently of Tailscale's remote identity.

DeepSeek plugin operations use its official Desktop profile CLI. Desktop must be
closed for installation or removal. Companion asks the user to quit and reopen
it. The installer migrates the known earlier `@local/agent-notifier-deepseek`
linked demo plugin to `@agent-relay/deepseek` to avoid competing answerers.
Codex requires the user to review and trust the new hook command in its settings.

## Remote API

Paths are relative to `/api/v1/relay` and available only through Serve.

| Method | Path | Response |
| --- | --- | --- |
| GET | `/identity` or `/snapshot` | `{ version, companion, harnesses, history }` |
| GET | `/live` | WebSocket snapshots when events change |
| POST | `/requests/:id/answers` | `202` on first valid submission |

An answer body is `{ answers: { [questionId]: { selected: [optionIndex], custom? } } }`.
Every question needs an answer. Invalid, duplicate, or stale submissions receive
400 or 409. Question IDs and option labels are preserved in the native result.
The Host settlement distinguishes a submitted answer from the winning native
answer. The native form can win the race. Canceling the turn closes the remote
form. Disabling the bridge leaves the still-running native answerer available.

Events keep their complete native payload. History is bounded to 200 records and
12 MiB while retaining active cards. State is under Companion's data directory
in `relay/`. Historical events survive restarts. Pending requests require their
original Host connection and become closed when Companion restarts.

The Codex integration observes ordinary local sessions and preserves hook JSON,
including completion text when Codex supplies it. It does not claim native
question replies. DeepSeek forwards committed session events and its original
built-in question through the public Host API. It adds no model-facing content.

## Additional harnesses

Claude Desktop, Antigravity and Qoder currently fail native-answer acceptance.
Their activity hooks can be installed independently. The capability fields
`nativeAnswerStatus` and `nativeAnswerReason` distinguish verified, unverified,
and failed native support; `installation` contains detected macOS metadata and
`eventsObserved` reports whether retained activity exists. The remote UI renders
observed questions as informational. They cannot be submitted through the answer
endpoint. Each raw hook uses `/ingress/<harness>` with the local integration
bearer. It returns immediately and adds no model-facing content.

User-level hook files are `~/.claude/settings.json`,
`~/.gemini/config/hooks.json`, and `~/.qoder/settings.json`. The installer preserves
other configuration. Restart Qoder/Antigravity after changing their hook files
and start a new session. Claude's local Code surface must be accessible to the
account before live verification. See the root repository's
`demo/agent-notifier/additional-harness-results.md` for evidence and the specific
roadblocks.

## Pairing and the Agent Relay page

The local Agent Relay page shows integration connection controls, lifetime notification
counters and paired Relay devices. **Add device** enables the private Serve route
if necessary and displays the real version-1 connection QR. The QR is an address,
not an authorization secret. The existing tailnet identity and grants still govern
access. A previously enrolled mobile node connects automatically; first enrollment
uses Tailscale's interactive sign-in.

`POST /api/v1/relay/devices/register` accepts `{ id, name, platform }`, where `id`
is the Relay installation UUID and `platform` is `ios`, `android`, or `web`.
Registration binds that metadata to Serve's authenticated user identity. It does
not create another authentication layer. `/live?deviceId=<id>` requires a matching
registration and records presence for the lifetime of its sockets. Several sockets
may belong to one device. Offline registrations survive Companion restarts; online
state does not. Only the first live snapshot completes the Relay pairing flow.

Snapshots add `devices` and per-harness `messagesRelayed` and `answerDelivery`.
Questions and genuine completed turns carry `kind`; native turn identifiers and
completion text are retained on the card. DeepSeek text comes from the last
assistant message in the same turn and requires `turn/end` with a completed reason.
Raw lifecycle and tool events remain in history/details but are excluded from
Relay's main feed. Historical completion text absent from an old installation's
bounded history cannot be reconstructed.

Counters live in `relay/counters.json` independently of feed history. A persistent
identity ledger suppresses native question/turn replays, including after clear-feed
and restart. On first migration, retained notifications initialize the counters;
older pruned events are not guessed. Device metadata lives in `relay/devices.json`.
The local `GET /api/v1/relay-admin/live` SSE stream updates the Companion page
without polling or automatic retry; Refresh reopens it after a failure.

Relay keeps Companion addresses and its installation ID through the preference
service, and embedded node credentials remain private native state. Answer drafts
are memory-only. iOS supports camera scanning and QR-image import through system
Photos/Vision APIs behind `relayNetworkService`. Simulator testing uses an actual
Companion QR image; it does not claim camera or cellular coverage.


## Codex controller delivery

A user-approved **Agent Relay Controller** Desktop chat can receive jobs through
`codex queue --thread <id> --message <job> --resume`. Configure its persisted UUID
in Codex's integration disclosure or local `POST /controller` with `{ threadId }`.
The local `/controller` GET reports job outcomes. Configuration installs a packaged
`agent-relay-control` executable beside the existing hook executable; it reads the
private integration connection file without exposing its token in chat.

Only fresh `request_user_input_async` observations with native session, turn and
call IDs become answerable through this method. Synchronous blocking questions
remain informational until separately verified. Lifecycle hooks remain observers.
The controller receives no credentials and sends only the selected answer text
to the target through Desktop's first-party cross-session tool. It reads the
original turn before claiming a job, verifies its native question, and sends once.

Jobs are persisted before queueing in `relay/controller.json`. Queue acceptance
is **Waiting for controller**, a successful first-party send is **Answer sent**,
and original-turn readback plus its genuine Stop hook confirms completion.
A one-shot 90-second claim deadline makes an unclaimed job retryable; it never
requeues automatically. A stale queued job cannot be claimed. After a restart,
ambiguous jobs require inspection and are never replayed automatically. A claimed
job with uncertain send outcome is deliberately not retryable without inspection.
This is controller message delivery, not a structured native tool result, and
native question-card closure is not claimed.

The controller must run in the Desktop runtime to have its first-party
`codex_app` tools. `codex queue --resume` can instead resume an unloaded controller
in the separate CLI daemon, which does not inherit Desktop's tool bridge. A
successful queue exit is therefore not a readiness check. After restarting
Desktop, reopen/start the controller in Desktop before relying on delivery.
Automatic activation of an unloaded Desktop controller is not verified. The
integration does not copy Desktop's private IPC environment into the daemon.

A retained `SessionEnd` belongs to a previous process lifetime, not necessarily
the latest resumed turn. Claim validation ignores session-end observations older
than the current question while still rejecting a later session end or a Stop
matching the original turn. This preserves the stale-answer check across resumes.

Controller callbacks use bearer-authenticated local ingress
`/ingress/controller/:jobId/:action` (`read`, `claim`, `sent`, `complete`, `blocked`,
`stale`). Management and callbacks are never exposed through Serve. The completion
callback must match the original session and turn and contain the selected values;
it also requires a matching genuine Stop event retained by Companion.


The delayed Codex acceptance run kept the original asynchronous turn active with
its native sleep tool. Companion does not extend turns. An ordinary turn that has
already ended cannot be answered by this method and is rejected as stale. See
`demo/agent-notifier/relay-pairing-proof.md` in the parent repository for original
IDs, elapsed times, native readbacks, and the separate DeepSeek native-result proof.

## Verified question context

Version 1 questions may include optional `context`; older cards remain valid.
Context is evidence, not a generated summary. It contains a native session ID,
source (`codex.transcript` or `deepseek.session-events`), capture time, available
workspace/branch/native title, and at most four verbatim text excerpts of 2,000
characters. Each excerpt retains its native message ID (or explicit native event
sequence), verified source, speaker, available time/turn, and `truncated` flag.
`windowTruncated` and `messagesTruncated` distinguish a partial capture/window
from shortening an individual excerpt. Relay omits absent fields and labels
shortened excerpts. Recent-context and full-details disclosure state and answer
drafts are memory-only and keyed by Companion UUID plus event ID, so live snapshots and page
remounts do not reset them. Reload restores native pending forms from Companion;
it does not persist local answer drafts.

Codex's existing PreToolUse hook delivers its original payload first. Its helper
then reads only a 64 KiB header and 1 MiB tail of the supplied JSONL transcript,
sharing one 1.5-second deadline with both HTTP deliveries. The observed native
`session_meta` IDs must both match the hook session, and the original function
call must match its tool-use ID, tool name and metadata turn ID. No question
position means no context. Incomplete records are skipped. Human text requires
per-item `user.text` plus `provenance.type=user`; assistant output must be native
`response_item/message` output text. Reasoning, instructions, attachments, tool
results and unsupported formats are excluded. The helper does not watch, poll,
retry, call a controller for enrichment, or call a model.

Bearer-authenticated local `POST /api/v1/relay-admin/ingress/codex/context`
accepts the reduced context contract. It must match an existing Codex question's
session, turn and tool-use ID. First verified capture wins. Duplicate submissions
are accepted without replacing captured context; missing targets return 404 and
invalid context returns 400. This route cannot create cards, alter answer state,
or increment counters, and is not exposed through Tailscale Serve.

DeepSeek's Host listener synchronously records the latest committed event seq
before enqueueing HTTP forwarding, then adds `contextThroughSeq` to the native
question ingress. Companion reduces genuine `source.kind=user` user messages and
`source.kind=model` assistant text, plus native title/workspace events. A question
may arrive ahead of that queue: its context is provisional (`boundaryPending`)
until forwarding reaches the captured boundary. Excerpts and metadata only use
records at or below the boundary. The resulting context is frozen; subsequent
answers, replies and titles cannot replace it. Reasoning-only assistant messages
contribute no excerpt. Questions from older plugins with no boundary marker are
not reconstructed.

`relay/deepseek-context.json` is separate from raw history: at most 128 sessions,
128 reduced records per session, 4 MiB encoded total, with event-sequence replay
suppression. Source gaps and evicted context are marked as a partial window.
Question captures persist in history independently of this cache. Companion
restart retains those captures but closes disconnected forms; it never rebuilds
old context from a later cache. Re-enable the packaged DeepSeek integration via
its official plugin installer with Desktop closed to load an updated artifact.
Updating the Codex hook may require the human to approve it again in Settings.

## Conversation answer receipts

Version 1 question events may include `answerHistory`. Each receipt has a stable
`id`, `source` (`relay` or `native`), `createdAt`, validated native question IDs and
answer labels in `answers`, and a delivery `status`. States are `queued`,
`submitted`, `resolved`, `failed`, `superseded`, `closed` or `uncertain`. They do
not add relay-counter notifications. A duplicate answer submission cannot create
a second receipt. At most 32 receipts are retained per question within the
existing bounded persisted history; older events need not have receipts.

DeepSeek's `nativeQuestion` binds the existing request boundary to the original
`ask_user_question` call ID and turn. A matching native `tool/result` is parsed
only after its question IDs and option labels validate. Its reduced
`nativeAnswerResult` records actual values, not model-written summaries. Native
result and Host settlement can arrive in either order. When the native form wins,
the Relay attempt is marked superseded and one native receipt is recorded.
Cancellation closes the receipt. A submitted request restored after a restart is
uncertain rather than retrospectively marked successful.

The answer endpoint and native delivery contracts are unchanged. Controller
receipts follow the existing durable job transitions. A queued job is not proof
of delivery; `resolved` requires the original target turn's completion evidence.
Relay uses these receipts for chronological outgoing answer bubbles, separately
from question status and genuine completed-turn cards. Legacy history without
verified receipts is not reconstructed.

## Shared Companion connection protocol

Version 1 remote endpoints now also include `/api/v1/companion/identity`,
`/devices/register`, `/events` and `/connections/:id/ack`. They use the same
loopback listener, Tailscale Serve identity and tailnet authorization as Relay;
integration administration remains local. Legacy Relay HTTP/WSS endpoints remain
compatible. Existing device IDs are retained, with optional app-ID metadata.

Identity advertises feature IDs and allowed API prefixes. The Android client
verifies the Companion UUID before registering its installation and opening an
SSE subscription. Today's feature producer is `relay`; it sends the product
snapshot (questions/completed turns, roster and capabilities), excluding unrelated
raw tool chatter. Each retained card still includes its original detailed payload.

SSE frames contain `version`, `type`, `connectionId`, `cursor`, and `feature`.
Snapshot/event/reset frames additionally contain opaque feature `payload` and
generic notification intents. An intent has stable `key`, `action`
(`show`, `dismiss`, `baseline`), `feature`, `threadId`, optional `title`/`body`, and
an identifier-only `target`. The Relay producer maps native question/completion
records into these intents; the native plugin does not parse harness messages.

The initial snapshot uses silent baseline intents. `Last-Event-ID` or the cursor
query resumes from a retained journal position; replay merges each notification
key to its latest action and supplies the latest snapshot. Unavailable cursors
produce an explicit reset with silent baseline. Context/status enrichment cannot
re-notify the same question. The local journal is bounded to 128 frames and 4 MiB
(retaining the current snapshot), stored atomically in `connection-events.json`.

A heartbeat is sent every 30 seconds. The client acknowledges the connection ID
and cursor through the HTTPS ack route. Presence becomes online only after its
first valid ack, and a lease without an ack for 75 seconds is closed. Acks update
device last-seen without producing domain notifications. Stream cancellation,
server stop and stale-lease cleanup remove subscriptions and timers.

Android reception is owned by the optional shared Capacitor plugin's foreground
service, not Relay's WebView. Its 75-second read timeout detects a stalled stream;
recovery is capped at delays of 1, 2, 5, 10 and 30 seconds. Explicit disconnect
prevents retries. Network changes, app foreground or a user reconnect may begin a
new sequence. These transport timers were explicitly approved. This does not
claim force-stop/reboot recovery or guaranteed Android Doze delivery.

### Chat consumer and important-event retention

Chat uses the existing Relay feature/answer endpoints with independent enrollment
and local state. V1 snapshots optionally expose `activity`: question/completion
cards with answer receipts and captured context. Clients prefer it while retaining
`history` compatibility. Important cards have their own 200-event/4-MiB budget;
diagnostic traffic remains bounded at 200 events/12 MiB. Active requests stay
pinned. Both partitions persist atomically in the existing history file. Migration
uses only retained verified records. Status/context updates do not increment
counters. SSE carries important cards and native session IDs in notification
targets; unrelated raw traffic cannot evict a just-answered question.

Allowed browser origins include Chat's exact localhost port 5185 and
`https://chat.supermama.academy`. No wildcard origin or public exposure is added.
