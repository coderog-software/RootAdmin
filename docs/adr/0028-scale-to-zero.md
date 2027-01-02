# ADR 0028: Scale to zero (M16 part 3)

- Status: proposed (2026-12-13)

## Context
Small and preview projects sit idle most of the time but keep their containers running.
M16 asks for scale to zero: stop idle apps and start them on the next request.

## Decision
- **Per project, opt in.** `project.sleep.set` sets minutes without requests (5 minutes to
  7 days, or off). It applies to production and previews. Projects with workers cannot sleep.
- **Idle is measured from request counts** already sent by the agent (M11). A deployment is
  idle when its hostname had no request for that long, counted from its last request (plus
  two minutes for counts still on their way), its deploy, its last wake, or the moment sleep
  was turned on. The project's server must report `accessLog` and `wake` in its facts; if
  not, sleep cannot be turned on and nothing sleeps.
- **Sleeping keeps the deployment.** The scheduler requests `project.sleep` (an operation,
  so it is audited). The route moves first, to the agent's wake page, then every copy is
  removed, on every server. Ports, record and domain stay.
- **The wake page is the agent's**, on loopback (`edge.wake_addr`, default
  127.0.0.1:2022). Caddy sends sleeping hostnames there, after the domain's filters. It answers
  503 with `Retry-After: 3` and a small page that reloads itself, and it only answers for
  hostnames the last edge apply marked as sleeping. It asks the panel (`POST
  /agent/v1/wake`) at most every 15 seconds per hostname; the panel claims the wake with a
  conditional update so one wake runs however many requests arrive.
- **Waking** (`project.wake`) runs every copy again, each passing its health check, then
  moves the route back. In the end-to-end test a static site answered 200 about 2 seconds
  after the first request.
- No proxy that holds requests open, and no new dependency: the waiting visitor reloads.

## Consequences
- The first visitor after a sleep waits for the app to start. Apps that start slowly should
  not sleep, or should sleep after a longer time.
- A page that is not HTML (an API call) gets a 503 with `Retry-After`; clients must retry.
