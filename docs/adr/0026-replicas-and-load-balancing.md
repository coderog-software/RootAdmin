# ADR 0026: Copies of a web container, balanced by the edge (M16 part 1)

- Status: proposed (2026-12-13)

## Context
M16 asks for multiple nodes per project, load-balanced services, zero-downtime rollouts,
scale-to-zero and optionally a k3s or Swarm backend. Running across servers needs two things
RootAdmin does not have yet: a way to get an image to other servers (builds stay on the
server that built them; there is no registry) and a private network between servers. Both
are design choices of their own. Load balancing several copies on one server needs neither,
and the routing it adds is the same routing multi-server needs.

## Decision
- **Part 1 is copies on one server.** `projects.replicas` (1 to 10, default 1) is how many
  copies of the web container production runs. Previews run one. Workers stay one each.
- **The edge balances.** A domain's upstream can be a space-separated list. The agent turns
  it into one Caddy `reverse_proxy` with every copy, least-connections selection, two
  retries within 5 seconds on another copy, passive health (a failing copy is skipped for
  30 seconds) and, when the project has a health path, an active check every 10 seconds.
  The agent checks every address is loopback or private, as before, and at most 10.
- **Rollouts stay blue/green.** A deploy starts every copy, each passing its health check,
  before traffic moves. If one fails, the copies already started are removed and the live
  version keeps running.
- **Scaling without a deploy.** `project.scale` starts new copies of the live build (health
  checked first, then added to the route) or removes copies (route first, then containers).
- **No orchestrator.** Swarm or k3s would add a large dependency and a second source of truth
  for what runs where. They stay optional for later.

## Next
- Part 2: several servers per project. Open questions to decide with the owner: how images
  reach other servers (build on each server, or a private registry add-on) and how servers
  reach each other (an existing private network, or a WireGuard mesh run by the agent).
- Part 3: scale to zero and a highly available control plane.
