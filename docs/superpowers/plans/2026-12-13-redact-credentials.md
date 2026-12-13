# Redact Credentials Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Broker credentials and other secrets never appear in log output (issue #27).

**Architecture:** A small pure module `src/redact.ts` does the text replacement. The logger runs every argument through it, so every existing and future log call is covered without touching call sites. `index.ts` registers the configured secrets (MQTT password, API key) with the logger at startup. No tool returns the broker URL today (checked: `src/mcp-server.ts`, `src/http-server.ts`), so tool output needs no change.

**Tech Stack:** TypeScript, vitest.

**Spec:** `docs/superpowers/specs/2026-12-13-roadmap-2x-design.md`, section "HTTP hardening and redaction"

## Global Constraints

- Redact `user:pass@` (and `user@`) userinfo from URLs in every log line; scrub MQTT client error messages.
- Log format otherwise unchanged (`[LEVEL]` prefix, stderr).
- Every user-facing change goes under `## [Unreleased]` in `CHANGELOG.md`.
- No Claude/AI attribution in commits or PR.

## Review Focus

1. A password containing `@` or `:` in the URL (`mqtt://user:p@ss@host`): the whole userinfo up to the last `@` before the host must go. (`/` must be percent-encoded in a URL's userinfo, so it ends the match.)
2. An `Error` passed to the logger whose message or stack contains the URL (mqtt.js connection errors): must be redacted, not printed raw by `console.error`.
3. A secret registered with the logger that is empty or very short (e.g. `MQTT_PASSWORD=""`): must not cause every empty string or single character to be replaced.
4. URLs without credentials (`mqtt://localhost:1883`, `https://www.zigbee2mqtt.io/...`) stay untouched.

---

### Task 1: Redaction helper and logger integration

**Files:**
- Create: `src/redact.ts`
- Modify: `src/logger.ts`, `src/index.ts` (register secrets after config is read)
- Test: `test/redact.test.ts`, `test/logger.test.ts`
- Modify: `CHANGELOG.md`

**Interfaces:**
- Produces in `src/redact.ts`:
  - `redactUrlCredentials(text: string): string` — replaces the userinfo of any `scheme://userinfo@` with `***`, e.g. `mqtt://***@host:1883`.
  - `redactSecrets(text: string, secrets: readonly string[]): string` — replaces each secret of length ≥ 4 with `***`, then applies `redactUrlCredentials`.
- Produces on `logger` (`src/logger.ts`): `addSecret(secret: string | undefined): void`. Ignores `undefined` and secrets shorter than 4 characters.
- Logger behavior: string arguments go through `redactSecrets`; an `Error` argument is printed as the redacted `stack` (fallback `message`); other values are printed unchanged.

- [ ] **Step 1: Write the failing tests** in `test/redact.test.ts`:

```ts
expect(redactUrlCredentials('mqtt://user:secret@broker:1883')).toBe('mqtt://***@broker:1883');
expect(redactUrlCredentials('wss://user:p@ss:w@broker/mqtt')).toBe('wss://***@broker/mqtt');
expect(redactUrlCredentials('mqtt://user@broker')).toBe('mqtt://***@broker');
expect(redactUrlCredentials('Connecting to mqtt://localhost:1883')).toBe('Connecting to mqtt://localhost:1883');
expect(redactUrlCredentials('https://www.zigbee2mqtt.io/devices/X.html')).toBe('https://www.zigbee2mqtt.io/devices/X.html');
expect(redactUrlCredentials('a mqtt://u:p@h1 and mqtts://v:q@h2')).toBe('a mqtt://***@h1 and mqtts://***@h2');
expect(redactSecrets('auth failed for hunter22', ['hunter22'])).toBe('auth failed for ***');
expect(redactSecrets('abc', ['', 'a'])).toBe('abc');
```

and in `test/logger.test.ts` (spy on `console.error`, logger at level `debug`):
- `logger.debug('MQTT Broker: mqtt://u:pw@h')` prints `'[DEBUG]', 'MQTT Broker: mqtt://***@h'`
- `logger.error('MQTT Error:', new Error('connect failed mqtt://u:pw@h'))` prints nothing containing `pw@`
- after `logger.addSecret('topsecret-key')`, `logger.info('key=topsecret-key')` prints `key=***`
- `logger.addSecret('')` then `logger.info('hello')` prints `hello`

Rename the test cases to the behaviors above.

- [ ] **Step 2: Run to verify they fail**

Run: `npx vitest run test/redact.test.ts test/logger.test.ts`
Expected: FAIL (module `../src/redact.js` not found / `addSecret` not a function).

- [ ] **Step 3: Implement** `src/redact.ts`, then the logger changes (all five output methods including `startup` share one private `format(args)`), then in `src/index.ts` call `logger.addSecret(config.password)` and `logger.addSecret(apiKey)` right after the config is built, before the first log line. URL regex: scheme `[a-z][a-z0-9+.-]*://`, then userinfo `[^\s/?#]*@` matched greedily up to the last `@` before the host part (so passwords containing `@` are fully covered).

- [ ] **Step 4: Run the full suite**

Run: `npm test`
Expected: all tests PASS.

- [ ] **Step 5: CHANGELOG** under `## [Unreleased]` add `### Security`: "Broker credentials, the MQTT password and the API key are redacted from all log output, including MQTT error messages (#27)."

- [ ] **Step 6: Run `npm test` again.** Expected: PASS.

- [ ] **Step 7: Commit**

```bash
git add src/redact.ts src/logger.ts src/index.ts test/redact.test.ts test/logger.test.ts CHANGELOG.md docs/superpowers/plans/2026-12-13-redact-credentials.md
git commit -m "Redact broker credentials and secrets in log output"
```
