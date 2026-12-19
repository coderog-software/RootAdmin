// @ts-check
import { chmod, mkdir, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'

/** ~/.config/rootadmin/config.json, or $XDG_CONFIG_HOME/rootadmin/config.json. */
export function configPath(env = process.env) {
  const base = env.XDG_CONFIG_HOME || join(homedir(), '.config')
  return join(base, 'rootadmin', 'config.json')
}

/**
 * Where to connect. Environment variables win over the saved file, so CI
 * can use ROOTADMIN_URL and ROOTADMIN_TOKEN without touching disk.
 * @returns {Promise<{ url: string, token: string } | null>}
 */
export async function loadConfig(env = process.env) {
  if (env.ROOTADMIN_URL && env.ROOTADMIN_TOKEN) {
    return { url: env.ROOTADMIN_URL, token: env.ROOTADMIN_TOKEN }
  }
  const path = configPath(env)
  let info
  try {
    info = await stat(path)
  } catch {
    return null
  }
  if (process.platform !== 'win32' && (info.mode & 0o077) !== 0) {
    throw new Error(`${path} is readable by other users; run: chmod 600 ${path}`)
  }
  const saved = JSON.parse(await readFile(path, 'utf8'))
  if (typeof saved.url !== 'string' || typeof saved.token !== 'string') {
    throw new Error(`${path} is incomplete; run rootadmin login again`)
  }
  return { url: saved.url, token: saved.token }
}

/** Save with mode 0600 in a 0700 directory. */
export async function saveConfig(/** @type {{url: string, token: string}} */ cfg, env = process.env) {
  const path = configPath(env)
  await mkdir(dirname(path), { recursive: true, mode: 0o700 })
  await writeFile(path, JSON.stringify(cfg, null, 2) + '\n', { mode: 0o600 })
  await chmod(path, 0o600)
  return path
}

export async function clearConfig(env = process.env) {
  await rm(configPath(env), { force: true })
}

/** HTTPS only, except for localhost while developing. */
export function checkUrl(/** @type {string} */ raw) {
  let u
  try {
    u = new URL(raw)
  } catch {
    throw new Error(`"${raw}" is not a valid URL`)
  }
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(u.hostname)
  if (u.protocol !== 'https:' && !(u.protocol === 'http:' && local)) {
    throw new Error('The panel URL must use https://')
  }
  if (u.username || u.password) throw new Error('The URL must not contain credentials')
  return u.origin
}
