# ADR 0001: Control plane in TypeScript with AdonisJS

- Status: accepted (2026-12-12)

## Decision
The control plane is a TypeScript modular monolith on Node.js 24 using AdonisJS 7,
Inertia and Vue 3.

## Why
One language across UI, API, CLI and MCP server; the official TypeScript MCP SDK is the
most mature; AdonisJS ships auth, ORM, migrations, validation, sessions and security
middleware, which keeps third-party dependencies low. Laravel (PHP) was the earlier
choice and was replaced.
