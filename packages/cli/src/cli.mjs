// @ts-check
import { parseArgs } from 'node:util'
import { createInterface } from 'node:readline/promises'
import { Client, parseInput } from './client.mjs'
import { checkUrl, clearConfig, loadConfig, saveConfig } from './config.mjs'

const HELP = `rootadmin: command-line client for CodeROG RootAdmin

Usage:
  rootadmin login --url <panel-url>      Save the panel URL and an API token
  rootadmin logout                       Forget the saved token
  rootadmin whoami                       Show who the token belongs to
  rootadmin servers                      List servers
  rootadmin catalog                      List operations you may run
  rootadmin run <operation> [key=value]  Request an operation and wait for it
        [--no-wait] [--idempotency-key <key>]
  rootadmin ops [--status <status>]      List recent operations
  rootadmin op <id>                      Show one operation
  rootadmin cancel <id>                  Cancel a waiting operation

Options:
  --json        Print raw JSON
  -h, --help    Show this help

Environment: ROOTADMIN_URL and ROOTADMIN_TOKEN override the saved login.
Tokens are created in the panel under Settings > API tokens.`

/**
 * @param {string[]} argv
 * @param {{ out?: (s: string) => void, env?: NodeJS.ProcessEnv, fetch?: typeof fetch, readToken?: () => Promise<string> }} [io]
 * @returns {Promise<number>} exit code
 */
export async function main(argv, io = {}) {
  const out = io.out ?? ((s) => process.stdout.write(s + '\n'))
  const env = io.env ?? process.env
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      'url': { type: 'string' },
      'status': { type: 'string' },
      'json': { type: 'boolean', default: false },
      'no-wait': { type: 'boolean', default: false },
      'idempotency-key': { type: 'string' },
      'help': { type: 'boolean', short: 'h', default: false },
    },
  })
  const [cmd, ...rest] = positionals
  if (!cmd || values.help) {
    out(HELP)
    return cmd || values.help ? 0 : 1
  }
  const print = (/** @type {unknown} */ data, /** @type {() => string} */ human) =>
    out(values.json ? JSON.stringify(data, null, 2) : human())

  if (cmd === 'login') {
    if (!values.url) throw new Error('--url is required, e.g. rootadmin login --url https://panel.example.com')
    const url = checkUrl(values.url)
    const token = (env.ROOTADMIN_TOKEN || (await (io.readToken ?? readTokenFromTty)())).trim()
    if (!token.startsWith('ra_')) throw new Error('That does not look like a RootAdmin token (ra_...)')
    const me = await new Client({ url, token, fetch: io.fetch }).me()
    const path = await saveConfig({ url, token }, env)
    out(`Logged in to ${url} as ${me.name ?? me.id} (${me.kind}, ${me.role}). Saved to ${path}`)
    return 0
  }
  if (cmd === 'logout') {
    await clearConfig(env)
    out('Logged out. Revoke the token in the panel if it may have leaked.')
    return 0
  }

  const cfg = await loadConfig(env)
  if (!cfg) throw new Error('Not logged in. Run: rootadmin login --url <panel-url>')
  const api = new Client({ ...cfg, fetch: io.fetch })

  switch (cmd) {
    case 'whoami': {
      const me = await api.me()
      print(me, () => `${me.name ?? me.id} · ${me.kind} · ${me.role}\nScopes: ${me.scopes.join(', ')}`)
      return 0
    }
    case 'servers': {
      const list = await api.servers()
      print(list, () =>
        table(
          ['NAME', 'STATUS', 'HOST', 'OS', 'ID'],
          list.map((/** @type {any} */ s) => [s.name, s.status, s.hostname ?? '-', s.os ?? '-', s.id])
        )
      )
      return 0
    }
    case 'catalog': {
      const list = await api.catalog()
      print(list, () =>
        list
          .map((/** @type {any} */ d) => {
            const fields = d.fields
              .map((/** @type {any} */ f) => `${f.name}=<${f.type}>${f.optional ? '?' : ''}`)
              .join(' ')
            return `${d.name}  [${d.risk}]  ${d.title}${fields ? `\n    ${fields}` : ''}`
          })
          .join('\n')
      )
      return 0
    }
    case 'run': {
      const [name, ...pairs] = rest
      if (!name) throw new Error('Usage: rootadmin run <operation> [key=value ...]')
      let op = await api.run(name, parseInput(pairs), values['idempotency-key'])
      if (!values['no-wait'] && ['queued', 'running'].includes(op.status)) op = await api.wait(op.id)
      print(op, () => describeOp(op, cfg.url))
      return ['failed', 'rejected', 'cancelled', 'needs_recovery'].includes(op.status) ? 2 : 0
    }
    case 'ops': {
      const list = await api.operations(values.status ?? '')
      print(list, () =>
        table(
          ['ID', 'NAME', 'STATUS', 'BY', 'CREATED'],
          list.map((/** @type {any} */ o) => [o.id, o.name, o.status, o.actor.name ?? '-', o.createdAt])
        )
      )
      return 0
    }
    case 'op': {
      if (!rest[0]) throw new Error('Usage: rootadmin op <id>')
      const op = await api.operation(rest[0])
      print(op, () => describeOp(op, cfg.url))
      return 0
    }
    case 'cancel': {
      if (!rest[0]) throw new Error('Usage: rootadmin cancel <id>')
      const op = await api.cancel(rest[0])
      print(op, () => `Cancelled ${op.id}`)
      return 0
    }
  }
  throw new Error(`Unknown command "${cmd}". Run rootadmin --help`)
}

/** @param {any} op @param {string} url */
function describeOp(op, url) {
  const lines = [`${op.name}  ${op.status}  (${op.id})`]
  if (op.status === 'awaiting_approval') lines.push(`Waiting for an admin to approve: ${url}/operations/${op.id}`)
  if (op.error) lines.push(`Error: ${op.error}`)
  if (op.result !== null && op.result !== undefined) lines.push(JSON.stringify(op.result, null, 2))
  return lines.join('\n')
}

/** @param {string[]} head @param {string[][]} rows */
function table(head, rows) {
  if (!rows.length) return '(none)'
  const all = [head, ...rows].map((r) => r.map((c) => String(c)))
  const widths = head.map((_, i) => Math.max(...all.map((r) => r[i].length)))
  return all.map((r) => r.map((c, i) => c.padEnd(widths[i])).join('  ').trimEnd()).join('\n')
}

/** Read the token without echoing it (no shell history, no argv). */
async function readTokenFromTty() {
  if (!process.stdin.isTTY) {
    let data = ''
    for await (const chunk of process.stdin) data += chunk
    return data
  }
  const rl = createInterface({ input: process.stdin, output: process.stdout, terminal: true })
  // @ts-ignore: mute echo while typing the token
  rl._writeToOutput = (/** @type {string} */ s) => {
    if (s.includes('API token')) process.stdout.write(s)
  }
  const token = await rl.question('API token (input hidden): ')
  rl.close()
  process.stdout.write('\n')
  return token
}
