# ADR 0007: MCP server written against the spec, without the SDK

- Status: proposed (2026-12-12)

## Context
The plan listed the TypeScript MCP SDK. Version 1.32 pulls in express, hono, zod, ajv,
jose, cors and more: over a dozen runtime dependencies for what RootAdmin needs, which is
a stateless tool server over Streamable HTTP. The 2026-07-28 revision made MCP stateless,
which makes a small implementation straightforward.

## Decision
- Implement `/mcp` directly in an AdonisJS controller: JSON-RPC over POST, JSON responses,
  no sessions, no SSE, `405` for GET and DELETE.
- Support 2026-07-28 (stateless: `server/discover`, `_meta` versioning, header checks,
  `resultType`, cacheable lists) and the initialize-based 2025-03-26 to 2025-11-25 revisions.
- Tools are generated from the operation registry and run through the operation engine.

## Consequences
- No new dependencies; about 300 lines we own and test (including against the official
  SDK client).
- We must follow spec changes ourselves. If we later need streaming progress, sampling or
  OAuth, revisit the SDK. (OAuth was added without it, see ADR 0052.)
