# Agent Relay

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
