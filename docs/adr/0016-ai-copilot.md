# ADR 0016: An AI copilot that proposes and never acts

- Status: proposed (2026-12-12)

## Context
Module M13 adds an assistant to every page: it answers questions about servers, projects
and operations, explains failures from their logs, and helps make changes. A model that
can change infrastructure directly is a risk: it can be wrong, and text it reads (logs,
commit messages, error output) can try to steer it. Many teams also want to choose their
own model, including one that runs on their own hardware.

## Decision
- **Bring your own model.** Admins choose the provider in Settings › AI copilot (operation
  `copilot.settings.set`, audited): Anthropic (Claude, default `claude-opus-5-5`) through
  the official `@anthropic-ai/sdk`, or any OpenAI-compatible endpoint (OpenAI, OpenRouter,
  Ollama, vLLM) over plain `fetch`. The SDK is the only new dependency and lives only in the
  panel. The API key is encrypted with `APP_KEY` and never sent to the browser. A custom
  base URL must be HTTPS, or HTTP only to loopback or a private address, with no
  credentials, query or fragment; redirects are refused.
- **Read-only tools.** The model gets a small fixed set of tools: list and inspect servers,
  metrics, projects, databases, operations and alerts, and list or describe the actions
  the person may request. Tools never return secrets: no environment variable values,
  add-on credentials, tokens or sensitive operation input. Logs are optional (on by
  default) and pass through a redactor that masks keys, tokens, passwords and URL
  credentials. Tool output is capped at 40 KB.
- **Changes are plans.** The one tool that is not a lookup, `propose_change`, validates the
  input against the operation's own schema and records a plan (input encrypted). It runs
  nothing. The drawer shows the plan with its risk and a before → after table; it runs
  only when the person clicks Approve, through the normal operation engine, **as that
  person**, with their role and the usual approval rules. The model cannot propose
  secret values, `copilot.*` operations, or anything the person's role cannot request.
  Plans expire after 24 hours and are claimed atomically, so a double click cannot run
  one twice.
- **Prompt injection is contained, not ignored.** The system prompt tells the model that
  tool results are data, but the real guard is structural: whatever the model is talked
  into, it can only read what the person may read and suggest what the person may do,
  and a human approves every change.
- **History.** Conversations belong to one person. The provider's raw reply (including
  thinking blocks) is stored encrypted and replayed unchanged, so the history stays
  append-only. Each turn runs at most 10 tool rounds; a conversation holds at most 120
  messages; each person gets one turn at a time and 30 messages per 10 minutes.
- **Plain text only.** The drawer renders model output as text, never HTML.

## Consequences
- Data leaves the server: messages, the current page and what the tools return go to the
  chosen provider. The settings page says so; a local model keeps everything on-site.
- No streaming yet: a turn returns when the model finishes. Streaming and container
  runtime logs can come later without changing the safety model.
