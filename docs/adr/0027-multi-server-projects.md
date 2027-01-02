# ADR 0027: Projects on several servers: WireGuard mesh and private registry (M16 part 2)

- Status: proposed (2026-12-13)

## Context
Part 1 ran several copies of a web container on one server. Running them on several servers
needs a way for images to reach other servers and a private path between servers. The owner
chose a private registry plus a WireGuard mesh run by the agents, over building on every
server or relying on an existing private network.

## Decision
- **Mesh.** `fleet.mesh.join` (admin, high risk) has the agent create WireGuard interface
  `ra-mesh` with an address from 10.88.0.1 to 10.88.0.250 (/16). The private key is made on
  the server (X25519, mode 0600) and never leaves it; the panel keeps only public keys and
  endpoints. After every join or leave the panel sends each mesh server its full peer list
  (`mesh.apply`), so peer lists are exact, not appended. Peers get `allowed-ips` of one /32
  each, so a server cannot claim another's address. The endpoint (public IPv4:UDP port)
  defaults to the address the agent connects from, port 51888.
- **Registry.** `fleet.registry.setup` (admin, high risk) runs `registry:3` on one mesh server,
  published only on its mesh address (port 5443), with TLS 1.3 and a client certificate
  required for every request. The panel keeps a small CA (P-256, key encrypted with APP_KEY in
  settings) and signs a server certificate for the registry's mesh IP and a client
  certificate for each mesh server. Agents generate those keys themselves and send only the
  public key; the panel signs it. Certificates are written to `/etc/docker/certs.d/<host>/`
  so Docker uses them for push and pull. Running setup again moves or renews it (825 days).
- **Placement.** `project.servers.set` (member) adds extra mesh servers to a project.
  Production copies go round-robin over the project's server and these; scaling up adds to
  the server with the fewest copies, scaling down removes from the one with the most; the
  first copy and all workers stay on the project's server, as does the edge.
  Before copies start elsewhere, the build is pushed from the building server and pulled on
  each target. Remote copies publish on the server's mesh address only (`bindIp`, which the
  agent checks against its own mesh address) and the edge dials `meshIP:port`.
- **Opt in on the server.** Fleet jobs need `"fleet": {"enabled": true}` in agent.json. A
  server with fleet but without builds may run only copies bound to its mesh address.
- **Limits.** Projects with linked add-ons stay on one server (add-ons are on a per-server
  Docker network). A server that runs the registry or a project's copies cannot leave the mesh.
  No new dependencies: certificates come from the panel's own DER writer (`services/x509.ts`),
  the agent uses the standard library plus the `ip`, `wg` and `docker` commands.

## Consequences
- A restart removes the WireGuard interface, and Docker does not retry containers whose
  address is missing at boot. The agent keeps its address, port and peers in its data folder,
  and at start makes the interface again and starts those containers (added 2027-01-01).
- Other servers run the project's image, so a project on several servers always builds with
  Docker, also where its server could build it natively (added 2027-01-01).
- `scripts/ci/mesh-check.sh` runs all of this on two servers for every release.
- Each server needs `wireguard-tools` and the WireGuard UDP port open between servers.
- Losing the registry server stops new deploys to other servers, not running copies.

## Next
Part 3: scale to zero, and a highly available control plane. Add-ons reachable across the
mesh, and registry garbage collection, are later work.
