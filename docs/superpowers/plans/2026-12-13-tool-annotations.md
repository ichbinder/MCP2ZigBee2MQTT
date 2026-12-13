# Tool Annotations Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Every tool declares MCP tool annotations so clients can tell read-only tools from `send_command` (issue #26).

**Architecture:** Add an `annotations` object to each entry in `getTools()` in `src/mcp-server.ts`. Two shared constants cover the cases: all database reads share one set, `send_command` gets its own.

**Tech Stack:** TypeScript, `@modelcontextprotocol/sdk` (`Tool.annotations`), vitest.

**Spec:** `docs/superpowers/specs/2026-12-13-roadmap-2x-design.md`, section "Tool annotations"

## Global Constraints

- Tool names, arguments and output of the eleven current tools stay unchanged (anti-goal: existing users notice nothing).
- `openWorldHint: true` for tools that reach the live network, `false` for pure database reads.
- Every user-facing change goes under `## [Unreleased]` in `CHANGELOG.md`; README.md and README.de.md stay in sync.
- No Claude/AI attribution in commits or PR.

## Review Focus

1. A tool added later without annotations: the test must fail for any listed tool lacking all four hints, not only for the eleven known names.
2. `send_command` with `TOGGLE` or `brightness_step` is not idempotent: `idempotentHint` must be `false` for it.
3. `send_command` must not be marked destructive: clients would then prompt for every light switch, while the change is reversible (`destructiveHint: false`).
4. Clients on older SDK versions ignore unknown fields; the existing e2e `listTools` tests must keep passing unchanged.

---

### Task 1: Annotate all tools

**Files:**
- Modify: `src/mcp-server.ts` (`getTools()`, ~lines 98–240)
- Test: `test/mcp-server.test.ts`
- Modify: `README.md`, `README.de.md` (Tools section), `CHANGELOG.md`

**Interfaces:**
- Produces: module-level constants in `src/mcp-server.ts`, reused by later issues (#30 write mode, management tools):
  - `READ_ONLY_DB: ToolAnnotations = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false }`
  - `CONTROL_DEVICE: ToolAnnotations = { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true }`
  - `ToolAnnotations` is imported from `@modelcontextprotocol/sdk/types.js`.
- Each tool additionally gets `annotations.title` (short human-readable name, e.g. "List devices", "Send command").

- [ ] **Step 1: Write the failing tests** in `test/mcp-server.test.ts`, inside `describe('ZigbeeMcpServer tools')`:

```ts
it('declares all four annotation hints on every tool', async () => {
  const { tools } = await client.listTools();
  for (const tool of tools) {
    expect(tool.annotations, tool.name).toMatchObject({
      readOnlyHint: expect.any(Boolean),
      destructiveHint: expect.any(Boolean),
      idempotentHint: expect.any(Boolean),
      openWorldHint: expect.any(Boolean),
      title: expect.any(String),
    });
  }
});

it('marks only send_command as changing state and reaching the network', async () => {
  const { tools } = await client.listTools();
  for (const tool of tools) {
    const { title, ...hints } = tool.annotations!;
    expect(hints, tool.name).toEqual(
      tool.name === 'send_command'
        ? { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true }
        : { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    );
  }
});
```

- [ ] **Step 2: Run to verify they fail**

Run: `npx vitest run test/mcp-server.test.ts`
Expected: the two new tests FAIL (`annotations` is undefined); all others pass.

- [ ] **Step 3: Implement** the two constants and add `annotations: { title: '…', ...READ_ONLY_DB }` to the ten read tools and `{ title: 'Send command', ...CONTROL_DEVICE }` to `send_command`.

- [ ] **Step 4: Run the full suite**

Run: `npm test`
Expected: all tests PASS, including the e2e `listTools` tests.

- [ ] **Step 5: Docs.** Under the Tools table in README.md add one sentence: every tool declares MCP tool annotations; all tools except `send_command` are read-only, so clients can run them without asking. Same sentence in German in README.de.md. In `CHANGELOG.md` under `## [Unreleased]` add `### Added` with: "Every tool declares MCP tool annotations (`readOnlyHint`, `destructiveHint`, `idempotentHint`, `openWorldHint`), so clients can run the read-only tools without asking (#26)."

- [ ] **Step 6: Run `npm test` again** (the changelog test checks the format). Expected: PASS.

- [ ] **Step 7: Commit**

```bash
git add src/mcp-server.ts test/mcp-server.test.ts README.md README.de.md CHANGELOG.md docs/superpowers/plans/2026-12-13-tool-annotations.md
git commit -m "Declare MCP tool annotations on every tool"
```
