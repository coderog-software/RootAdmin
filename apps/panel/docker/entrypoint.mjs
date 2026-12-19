// Panel container entrypoint (M19). The image has no shell, so this is Node.
//   (no arguments)   apply migrations, then start the server
//   ace <command>    run an ace command, e.g. "ace backup:decrypt ..."
import { spawnSync } from 'node:child_process'

const fail = (message) => {
  console.error(message)
  process.exit(64)
}
if (!process.env.APP_KEY) fail('APP_KEY is not set. Generate one with: openssl rand -base64 32')
if (!process.env.APP_URL) fail('APP_URL is not set, e.g. https://panel.example.com')

const args = process.argv.slice(2)
const ace = (rest) => spawnSync(process.execPath, ['ace', ...rest], { stdio: 'inherit' }).status ?? 1

if (args[0] === 'ace') process.exit(ace(args.slice(1)))
if (args.length && args[0] !== 'serve') fail(`Unknown command "${args[0]}". Use serve or ace.`)

const migrated = ace(['migration:run', '--force'])
if (migrated !== 0) process.exit(migrated)
await import(new URL('./bin/server.js', import.meta.url).href)
