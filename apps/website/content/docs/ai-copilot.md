---
title: AI copilot
description: An assistant on every page that explains, investigates and proposes changes for you to approve. Bring your own model.
group: Guides
order: 31
---

The copilot is a drawer on every page of the panel. Ask about the page you are on, a failed deploy, or a change you want to make. It looks things up with read-only tools and, when you ask for a change, it **proposes a plan** that you approve. It never acts on its own.

## Turn it on

An admin opens **Settings → AI copilot** and picks a provider:

- **Anthropic** (Claude). Paste an API key.
- **OpenAI-compatible**: OpenAI, OpenRouter, or a model you run yourself with Ollama or vLLM. Give the base URL, model and key.

The key is encrypted with `APP_KEY` and never sent to the browser. A custom base URL must be HTTPS, or HTTP only to loopback or a private address.

## What it can see

The copilot can list and inspect servers, metrics, projects, databases, operations and alerts, and the actions you may request. It **never** sees environment variable values, add-on credentials, tokens or secrets. Logs are optional (on by default) and pass through a redactor first.

Your messages, the current page and what its tools return are sent to the provider you chose. Choose a local model if that must not happen.

## Plans you approve

When you ask for a change, the copilot validates it against the operation's schema and shows a **plan**: the operation, its risk and a before-and-after table. Nothing runs until you click **Approve and run**. It then runs **as you**, with your role and the usual approval rules, and appears in Operations and the audit trail.

Plans expire after 24 hours and can only run once.

## Explain this

Pages with errors (a failed build, a failed operation) have an **Explain** action that sends the error and log to the copilot and asks what went wrong.
