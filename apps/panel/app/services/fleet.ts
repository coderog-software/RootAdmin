import {
  createPublicKey,
  generateKeyPairSync,
  createPrivateKey,
  X509Certificate,
} from 'node:crypto'
import { isIPv4 } from 'node:net'
import { DateTime } from 'luxon'
import encryption from '@adonisjs/core/services/encryption'
import logger from '@adonisjs/core/services/logger'
import Server from '#models/server'
import Project from '#models/project'
import AddonLink from '#models/addon_link'
import type Build from '#models/build'
import { oneCopy, oneCopyKind } from '#services/builds'
import { settings } from '#services/settings'
import { runOnServer } from '#services/server_jobs'
import { issueCert } from '#services/x509'

/**
 * Fleet (M16 part 2). Servers join a WireGuard mesh that their agents run,
 * so they reach each other on private 10.88.0.x addresses. One server runs
 * a private image registry that listens only on the mesh and requires TLS
 * client certificates from a small CA the panel keeps. A project can then
 * run production copies on several servers: the build's image is pushed to
 * the registry and pulled where copies run, and the primary server's edge
 * balances over every copy across the mesh.
 */

export const MESH_PREFIX = '10.88.0.'
export const MESH_BITS = 16
export const MESH_PORT = 51888
export const REGISTRY_PORT = 5443
/** Agents accept up to 250 peers; addresses .1 to .250 keep under that. */
export const MAX_MESH = 250
const REGISTRY_KEY = 'fleet.registry'
const CA_DAYS = 3650
const LEAF_DAYS = 825

interface RegistryState {
  caCert: string
  /** The CA's private key, encrypted with APP_KEY. */
  caKey: string
  serverId: string | null
  host: string | null
  setUpAt: string | null
}

/** Servers in the mesh, by mesh address (a stable order: join times can tie). */
export async function meshServers() {
  const rows = await Server.query().whereNotNull('mesh_joined_at')
  const n = (s: Server) => Number(s.meshIp?.split('.').at(-1) ?? 0)
  return rows.sort((x, y) => n(x) - n(y))
}

/** Lowest free mesh address. */
async function nextMeshIp() {
  const rows = await Server.query().whereNotNull('mesh_ip')
  const used = new Set(rows.map((s) => s.meshIp as string))
  for (let n = 1; n <= MAX_MESH; n++) {
    const ip = `${MESH_PREFIX}${n}`
    if (!used.has(ip)) return ip
  }
  throw new Error(`The mesh is full (${MAX_MESH} servers)`)
}

/** Checks an endpoint is a public-facing IPv4 address and port. */
export function validEndpoint(s: string) {
  const m = /^(\d{1,3}(?:\.\d{1,3}){3}):(\d{1,5})$/.exec(s)
  if (!m || !isIPv4(m[1])) return false
  const port = Number(m[2])
  if (port < 1 || port > 65535) return false
  return m[1] !== '0.0.0.0' && !m[1].startsWith('127.') && !m[1].startsWith('224.')
}

/** The address peers reach a server's WireGuard on, unless one is given. */
function defaultEndpoint(server: Server, port: number) {
  const ip = server.remoteIp?.replace(/^::ffff:/, '') ?? ''
  // The panel's own server connects from 127.0.0.1.
  if (!isIPv4(ip) || ip.startsWith('127.')) return null
  return `${ip}:${port}`
}

/** Make every joined server's peer list exactly the other joined servers. */
export async function applyMesh(operationId: string) {
  const all = await meshServers()
  const failed: { server: string; error: string }[] = []
  for (const s of all) {
    const peers = all
      .filter((p) => p.id !== s.id)
      .map((p) => ({ publicKey: p.meshPublicKey, endpoint: p.meshEndpoint, address: p.meshIp }))
    try {
      await runOnServer(s.id, 'mesh.apply', { peers }, operationId, 60_000)
    } catch (error) {
      failed.push({ server: s.name, error: (error as Error).message })
    }
  }
  return { servers: all.length, failed }
}

/** Join a server to the mesh (again, if it already is: the key and address stay). */
export async function joinMesh(server: Server, endpoint: string | undefined, operationId: string) {
  const port = server.meshPort ?? MESH_PORT
  const ep = endpoint ?? server.meshEndpoint ?? defaultEndpoint(server, port)
  if (!ep) {
    throw new Error(
      'Give the endpoint (public IPv4:port) other servers reach this server on; the address its agent connects from is not one they can use'
    )
  }
  if (!validEndpoint(ep)) throw new Error(`Invalid endpoint "${ep}": use a public IPv4:port`)
  const address = server.meshIp ?? (await nextMeshIp())
  const result = (await runOnServer(
    server.id,
    'mesh.init',
    { address: `${address}/${MESH_BITS}`, listenPort: Number(ep.split(':')[1]) },
    operationId,
    60_000
  )) as { publicKey: string; address: string; listenPort: number }
  if (result?.address !== address || !/^[A-Za-z0-9+/]{43}=$/.test(result.publicKey ?? '')) {
    throw new Error('The agent returned an unexpected mesh answer')
  }
  server.merge({
    meshIp: address,
    meshPort: result.listenPort,
    meshPublicKey: result.publicKey,
    meshEndpoint: ep,
    meshJoinedAt: server.meshJoinedAt ?? DateTime.now(),
  })
  await server.save()
  const mesh = await applyMesh(operationId)
  const reg = await registryState()
  let trusted = false
  if (reg?.host) {
    await trustRegistry(server, operationId)
    trusted = true
  }
  return { server: server.name, address, endpoint: ep, ...mesh, registryTrusted: trusted }
}

/** Projects that place copies on a server, or use it as the primary for several servers. */
async function projectsOn(serverId: string) {
  const projects = await Project.query().whereNotNull('nodes')
  return projects.filter((p) => p.serverId === serverId || nodesOf(p).includes(serverId))
}

/** Take a server out of the mesh. */
export async function leaveMesh(server: Server, operationId: string) {
  if (!server.meshJoinedAt) throw new Error(`${server.name} is not in the mesh`)
  const reg = await registryState()
  if (reg?.serverId === server.id) {
    throw new Error('This server runs the registry; set the registry up on another server first')
  }
  const used = await projectsOn(server.id)
  if (used.length) {
    throw new Error(
      `Projects run on this server across the mesh: ${used.map((p) => p.name).join(', ')}`
    )
  }
  server.merge({ meshJoinedAt: null, meshEndpoint: null, meshPublicKey: null })
  await server.save()
  // Its interface stays with no peers; its address is kept for a later rejoin.
  try {
    await runOnServer(server.id, 'mesh.apply', { peers: [] }, operationId, 60_000)
  } catch (error) {
    logger.warn({ err: error }, 'could not clear peers on the leaving server')
  }
  return { server: server.name, ...(await applyMesh(operationId)) }
}

export async function meshStatus(operationId: string) {
  const out = []
  for (const s of await meshServers()) {
    try {
      out.push({ server: s.name, ...(await runOnServer(s.id, 'mesh.status', {}, operationId)) })
    } catch (error) {
      out.push({ server: s.name, error: (error as Error).message })
    }
  }
  const reg = await registryState()
  return { servers: out, registry: reg?.host ?? null }
}

// ---- Registry ----

export async function registryState() {
  return settings.get<RegistryState | null>(REGISTRY_KEY, null)
}

/** The registry's CA: made once, key encrypted with APP_KEY. */
async function registryCa() {
  let st = await registryState()
  if (!st) {
    const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' })
    const caCert = issueCert({
      publicKey: publicKey.export({ type: 'spki', format: 'der' }),
      commonName: 'RootAdmin registry CA',
      days: CA_DAYS,
      signingKey: privateKey,
      ca: true,
    })
    const pem = privateKey.export({ type: 'pkcs8', format: 'pem' }) as string
    st = await settings.add<RegistryState>(REGISTRY_KEY, {
      caCert,
      caKey: encryption.encrypt(pem),
      serverId: null,
      host: null,
      setUpAt: null,
    })
  }
  const pem = encryption.decrypt<string>(st.caKey)
  if (!pem) throw new Error('The registry CA key cannot be read with this APP_KEY')
  return { state: st, key: createPrivateKey(pem) }
}

/** Ask an agent for one of its fleet public keys (the private key never leaves it). */
async function agentKey(serverId: string, name: string, operationId: string) {
  const res = (await runOnServer(serverId, 'fleet.key', { name }, operationId)) as {
    publicKey?: string
  }
  if (!res?.publicKey) throw new Error('The agent did not return a public key')
  const key = createPublicKey(res.publicKey)
  if (key.asymmetricKeyType !== 'ec' || key.asymmetricKeyDetails?.namedCurve !== 'prime256v1') {
    throw new Error('The agent key must be ECDSA P-256')
  }
  return key.export({ type: 'spki', format: 'der' })
}

/** Give a server a client certificate for the registry and trust its CA. */
export async function trustRegistry(server: Server, operationId: string) {
  const { state, key } = await registryCa()
  if (!state.host) throw new Error('Set up the registry first')
  const clientCert = issueCert({
    publicKey: await agentKey(server.id, 'registry-client', operationId),
    commonName: `rootadmin-${server.id}`,
    days: LEAF_DAYS,
    signingKey: key,
    issuer: { commonName: 'RootAdmin registry CA' },
    usage: 'client',
  })
  await runOnServer(
    server.id,
    'registry.trust',
    { host: state.host, ca: state.caCert, clientCert },
    operationId
  )
}

/**
 * Run the registry on a mesh server, then let every mesh server use it.
 * Run again to move it or renew its certificates.
 */
export async function setupRegistry(server: Server, operationId: string) {
  if (!server.meshJoinedAt || !server.meshIp) {
    throw new Error(`${server.name} must join the mesh first: the registry listens only there`)
  }
  const { state, key } = await registryCa()
  const serverCert = issueCert({
    publicKey: await agentKey(server.id, 'registry-server', operationId),
    commonName: server.meshIp,
    days: LEAF_DAYS,
    signingKey: key,
    issuer: { commonName: 'RootAdmin registry CA' },
    usage: 'server',
    ips: [server.meshIp],
  })
  const res = (await runOnServer(
    server.id,
    'registry.run',
    { port: REGISTRY_PORT, ca: state.caCert, serverCert },
    operationId,
    5 * 60_000
  )) as { host?: string }
  const host = `${server.meshIp}:${REGISTRY_PORT}`
  if (res?.host !== host) throw new Error('The agent returned an unexpected registry address')
  await settings.set(REGISTRY_KEY, {
    ...state,
    serverId: server.id,
    host,
    setUpAt: new Date().toISOString(),
  })
  const failed: { server: string; error: string }[] = []
  for (const s of await meshServers()) {
    try {
      await trustRegistry(s, operationId)
    } catch (error) {
      failed.push({ server: s.name, error: (error as Error).message })
    }
  }
  const expires = new X509Certificate(serverCert).validTo
  return { host, server: server.name, certificateExpires: expires, failed }
}

// ---- Projects on several servers ----

/** Extra servers a project's production copies also run on. */
export function nodesOf(project: Project): string[] {
  return project.nodes ? (JSON.parse(project.nodes) as string[]) : []
}

/** Every server a project's production copies run on, the primary first. */
export const serversOf = (project: Project) => [project.serverId, ...nodesOf(project)]

/** Check and save the extra servers of a project. */
export async function setProjectServers(project: Project, serverIds: string[]) {
  const ids = [...new Set(serverIds)].filter((id) => id !== project.serverId)
  if (ids.length && oneCopy(project)) {
    throw new Error(
      `${project.name} runs ${oneCopyKind(project)}, which keeps its data on its own server`
    )
  }
  if (ids.length && project.runtime === 'native') {
    throw new Error(
      `${project.name} is set to run without Docker; set its runtime to auto or docker to run it on several servers`
    )
  }
  if (ids.length) {
    const links = await AddonLink.query().where('project_id', project.id).first()
    if (links) {
      throw new Error(
        'This project uses add-ons, which are reachable only on its own server; unlink them to run on several servers'
      )
    }
    const reg = await registryState()
    if (!reg?.host) throw new Error('Set up the registry first: other servers pull images from it')
    const primary = await Server.findOrFail(project.serverId)
    if (!primary.meshJoinedAt)
      throw new Error(`${primary.name} (the project's server) must join the mesh`)
    for (const id of ids) {
      const s = await Server.find(id)
      if (!s) throw new Error(`Server ${id} not found`)
      if (!s.meshJoinedAt) throw new Error(`${s.name} must join the mesh first`)
    }
  }
  const before = nodesOf(project)
  project.nodes = ids.length ? JSON.stringify(ids) : null
  await project.save()
  return { servers: serversOf(project), before }
}

/** The image name other servers pull a build from. */
export async function remoteImage(build: Build) {
  const reg = await registryState()
  if (!reg?.host) throw new Error('The registry is not set up')
  return `${reg.host}/${build.image}`
}

/** Push a build to the registry from the server it was built on, then pull it where needed. */
export async function shipImage(build: Build, from: string, to: string[], operationId: string) {
  const target = await remoteImage(build)
  if (!to.length) return target
  await runOnServer(from, 'image.push', { image: build.image, target }, operationId, 15 * 60_000)
  for (const id of new Set(to)) {
    await runOnServer(id, 'image.pull', { image: target }, operationId, 15 * 60_000)
  }
  return target
}

/** Mesh address of each server, for upstreams. */
export async function meshIps(ids: string[]) {
  if (!ids.length) return new Map<string, string>()
  const rows = await Server.query().whereIn('id', ids)
  return new Map(rows.filter((s) => s.meshIp).map((s) => [s.id, s.meshIp as string]))
}
