# Roadmap 2.x: safety, health report, network management

> Status: design, awaiting approval · 2026-12-13

## Intent

Since this server was published (October 2025), at least four related projects appeared: [alexpfau/zigbee2mqtt-mcp](https://github.com/alexpfau/zigbee2mqtt-mcp) (administration via the MQTT bridge API), the [`mcp-server` user extension](https://github.com/Koenkk/zigbee2mqtt-user-extensions/tree/main/unstable/mcp-server) (runs inside Zigbee2MQTT), [loryanstrant/Zigbee2MQTT-MCP](https://github.com/loryanstrant/Zigbee2MQTT-MCP) (frontend WebSocket API) and [cgfm/Zigbee2MQTT-MCP](https://github.com/cgfm/Zigbee2MQTT-MCP) (a fork of this repo). The goal is to adopt their good ideas while keeping this project's identity: **find and control devices, with memory** (the SQLite database keeps state, `last_seen` and history of new devices across restarts, which the others cannot).

## Goals

1. Clients can tell read-only from state-changing tools (MCP tool annotations).
2. `send_command` never reports success for a command that cannot work: Zigbee2MQTT offline, unknown field, read-only field, value out of range or not in the enum.
3. A three-level write mode restricts what a model can reach.
4. One tool answers "is my Zigbee network healthy?" from data the server already stores.
5. Opt-in management of the network through Zigbee2MQTT's bridge API: pairing, rename, device options, groups, bindings, firmware update check, network map.
6. Device data is also available as MCP resources.
7. HTTP mode is hardened against DNS rebinding, and credentials never leak into logs or tool output.

## Non-goals

- **Irreversible operations**: removing devices, flashing firmware (OTA update), Touchlink, restarting the bridge, changing bridge options. Decided against: high risk, and alexpfau already covers it.
- **Home Assistant add-on / app.** Decided against for now.
- Becoming a full administration tool; this stays a discovery-and-control server with optional management.

## Anti-goals (failure even if it technically works)

- Existing users notice a change without opting in: tool names, arguments and default behavior of the eleven current tools stay compatible. Every release is a 2.x minor/patch.
- A model can reach management tools without the operator explicitly enabling them.
- Validation rejects commands Zigbee2MQTT would accept (false negatives are worse than the current no-validation state).

## Constraints

- Low-level `Server` from `@modelcontextprotocol/sdk` with `ListTools`/`CallTool` handlers and a `switch` in `src/mcp-server.ts`; keep that style.
- Transports: stdio, Streamable HTTP (`/mcp`, session-based with idle timeout and max sessions already in place), legacy SSE.
- Database stores metadata and latest state only, no history (README promise, ~1–2 MB per 100 devices).
- Zigbee2MQTT 1.x and 2.x share the bridge request API; features that only exist in 2.x must degrade with a clear message.
- Tests: vitest, an in-process `aedes` broker for MQTT tests, existing e2e tests for stdio and HTTP.
- Configuration via environment variables only, documented in README, README.de and `.env.example`.

## Approaches considered

How to organise the work:

- **A: one issue/PR per area (5).** Clear, but the bridge-API area would be one very large PR.
- **B: milestone with fine-grained issues (chosen).** Small reviewable PRs, visible progress, the slow network-map work cannot block the rest.
- **C: one branch, one big release.** Least overhead, but unreviewable and all-or-nothing.

Write-mode shape:

- **alexpfau style `off`/`safe`/`full`**: `safe` would put pairing and bindings on by default, changing behavior for existing users.
- **Three levels `off`/`control`/`manage` with `control` as default (chosen).** `control` equals today's behavior; management is opt-in. No `full` level because irreversible tools are out of scope.

## Design

### Write mode (`WRITE_MODE`)

| Level | Exposes |
|---|---|
| `off` | Tools that only read the database (all current tools except `send_command`, plus `get_health_report`) and resources |
| `control` (default) | Plus `send_command` (today's set) |
| `manage` | Plus all management tools below, including those that only read the network (`check_firmware_update`, `get_network_map`), because they send requests into the mesh |

The level is about what a tool *sends*, not its annotation: `readOnlyHint` describes effect, the level describes reach. A test asserts the level assignment of every tool.

Tools above the active level are **not listed** in `ListTools` and are rejected in `CallTool` with an error naming the required level. Invalid values make the server refuse to start. Reducing actions inside `manage` tools (remove a group, remove a group member, unbind) additionally require `confirm: true`.

### Tool annotations

Every tool declares `readOnlyHint`, `destructiveHint`, `idempotentHint`, `openWorldHint` (`openWorldHint: true` for tools that reach the live network, `false` for pure database reads). A test asserts every listed tool has annotations.

### Bridge online check

Store the retained `<base>/bridge/state` (`online`/`offline`; Zigbee2MQTT 1.x may send a plain string, 2.x JSON `{"state":"online"}`). Before publishing, `send_command` and all bridge requests return an error if the broker is disconnected or the bridge state is `offline`. Unknown state (never received) does not block, but the result says the state is unknown. `get_stats` reports the bridge state.

### Command validation

`send_command` checks each top-level key of the payload against the device's stored fields/capabilities:

- unknown field → error listing settable fields
- field without write access → error
- numeric value outside `value_min`/`value_max`, enum value not in `enum_values`, wrong primitive type → error with the allowed range/values

Validation is skipped (command passes through) when the device has no stored exposes, for groups, and for keys Zigbee2MQTT accepts without exposing them (at least `transition`, `brightness_step`, `brightness_move`, `color_temperature_step`, `color_temperature_move`, `hue_step`/`saturation_step`, `effect`, nested `color` objects, and anything not resolvable). Exact passthrough list is the builder's call, guided by the anti-goal "no false negatives".

### Health report (`get_health_report`)

Read-only, from the database. Flags per device: unavailable/offline, link quality below threshold, battery below threshold, silent longer than threshold (`last_seen`), firmware update available (state field `update.state === "available"`), disabled. Returns totals plus a list of affected devices with their issues; optional filter by issue type. Thresholds via env: `HEALTH_LINKQUALITY_THRESHOLD` (30), `HEALTH_BATTERY_THRESHOLD` (20), `HEALTH_STALE_HOURS` (24). Hints when data is missing (e.g. no `last_seen` because Zigbee2MQTT's `advanced.last_seen` is disabled, or the server was not running long enough).

### Bridge request client

A component in the MQTT layer that publishes to `<base>/bridge/request/<path>` with a `transaction` id (random per-process prefix + counter) and resolves on the matching `<base>/bridge/response/<path>`; `status: "error"` becomes a tool error with Zigbee2MQTT's message. Per-call timeout (`BRIDGE_REQUEST_TIMEOUT_MS`, default 15000). Subscribes to `<base>/bridge/response/#`. No bridge request is sent without the online check.

### Management tools (level `manage`)

| Tool | Bridge request(s) |
|---|---|
| `permit_join` | `permit_join` (`time` 0–254, optional `device`) |
| `rename_device` | `device/rename` (optional `homeassistant_rename`) |
| `set_device_options` | `device/options` |
| `manage_group` | `group/add`, `group/remove`*, `group/rename`, `group/members/add`, `group/members/remove`* |
| `manage_binding` | `device/bind`, `device/unbind`* (optional clusters) |
| `check_firmware_update` | `device/ota_update/check` |
| `get_network_map` | `networkmap` (see below) |

\* requires `confirm: true`. Exact tool split (one `manage_group` with an action vs. several tools) is the builder's call; keep the count small.

### Network map

Scanning takes seconds to minutes. `get_network_map` starts a scan in the background (one at a time), waits up to `wait_seconds` (default 20), then returns the newest finished map with its age, or "still scanning, ask again in N seconds". The map is kept in memory for an hour (`refresh: true` forces a new scan). Output is a summary (per device: parent, link quality, depth; orphans; weak links), not the raw map, to stay within model context. It is read-only on the network but slows it, so it belongs to `manage`.

### MCP resources

`resources` capability with `z2m://devices`, `z2m://devices/{name}` (template), `z2m://groups`, `z2m://bridge` (bridge state, stats). Read from the database, same JSON shape as the corresponding tools. Available at every write level.

### HTTP hardening and redaction

- `ALLOWED_HOSTS` (comma-separated): requests whose `Host` header is not listed get 403. Default: allow all (keeps existing LAN deployments working), with a startup warning in HTTP mode recommending it.
- Redact `user:pass@` from the broker URL in every log line and tool output (`src/index.ts` currently logs `config.brokerUrl` at debug level), and in MQTT error messages.

## Decisions from the design review

These settle questions a builder raised; marked as the author's calls.

1. **Access per field (issue 4).** Add an `access` column to `device_fields` (idempotent `ALTER TABLE` migration) and store each expose property's access bitmask in `processExpose`. `bridge/devices` is retained, so the data is refilled on every connect; no manual re-ingest needed. Fields with unknown access (e.g. learned only from state messages, `access IS NULL`) pass through unvalidated.
2. **Nested and composite exposes.** Validate only top-level payload keys that match a stored top-level writable property. Composite keys whose stored representation is flattened (`color` → `x`/`y`, `hue`/`saturation`) pass through as a whole; leaf values are not range-checked. A top-level key that only exists as a flattened leaf (e.g. `x`) is not rejected either (passthrough). Binary/enum `state` accepts the stored values plus `TOGGLE`. No new JSON column for the full exposes tree.
3. **Confirm.** `confirm` is an optional schema property; the handler requires it for the reducing actions and otherwise returns a normal tool error (`isError`) that tells the model to repeat the call with `confirm: true` after asking the user. `permit_join` needs no confirm (`time` is capped at 254 by Zigbee2MQTT; `time: 0` closes the network).
4. **Bridge state.** Replace the `logger.debug` stub with storing the parsed state in memory (not in SQLite). "Broker disconnected" uses the MQTT client's connected flag (`isConnected()`). On every (re)connect the stored bridge state resets to unknown until the retained message arrives again.
5. **Silent devices.** The health report uses Zigbee2MQTT's own `last_seen` from the device state when present, and falls back to the database `last_seen`, with a hint that the fallback also counts availability messages. Existing `last_seen` handling is not changed.
6. **Missing link quality or battery** counts as "no issue" for that check, never as a problem. Devices without a battery value are skipped in the battery check; the report says how many devices had no data for each check.
7. **Bridge responses.** Responses are matched only by `transaction`; responses without a matching id, or arriving after the timeout, are ignored (logged at debug). No topic-only fallback. Zigbee2MQTT 1.x and 2.x both echo `transaction`.
8. **`rename_device`** returns after Zigbee2MQTT's `ok` response and also updates the device's `friendly_name` in the database immediately, so a follow-up call with the new name works before the retained `bridge/devices` arrives.
9. **Result shape.** `send_command`'s output stays the same when the bridge state is known. When it is unknown, one extra sentence is appended to the text result.
10. **Groups.** The online check and write mode apply to `send_command` for groups as well; only validation is skipped.
11. **`ALLOWED_HOSTS`** entries are host names or IP literals (IPv6 in brackets), compared case-insensitively against the `Host` header with the port stripped; no wildcards. Applies to `/mcp`, `/sse` and `/messages`; `/health` stays open.
12. **Resources** declare `resources: {}` only, without `subscribe` or `listChanged`.

## Milestone and issue breakdown

Milestone **"Roadmap 2.x"**. Each issue is one PR with tests, README/README.de/CHANGELOG updates.

1. Tool annotations
2. Redact broker credentials in logs and output
3. Store bridge state; refuse commands when Zigbee2MQTT is offline
4. Validate `send_command` payloads against device exposes
5. `WRITE_MODE` with `off`/`control`/`manage`
6. Health report tool
7. Bridge request client with transaction ids (infrastructure, no new tools; depends on 3)
8. `permit_join`, `rename_device`, `set_device_options` (depends on 5, 7)
9. Group management (depends on 5, 7)
10. Bindings (depends on 5, 7)
11. Firmware update check (depends on 5, 7)
12. Network map with background scan (depends on 5, 7)
13. MCP resources
14. `ALLOWED_HOSTS` for HTTP mode

Suggested order: 1, 2, 3, 4, 5, 6, 14, 13, 7, then 8–12. Releases are cut whenever a useful batch is merged.

## Left to the builder

- Exact tool names and argument schemas, whether group/binding actions are one tool or several.
- Exact passthrough list for validation.
- Network map summary format and scan time estimate.
- Whether the bridge request client lives in `mqtt-listener.ts` or a new module.
