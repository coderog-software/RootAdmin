/*
|--------------------------------------------------------------------------
| Environment variables service
|--------------------------------------------------------------------------
|
| The `Env.create` method creates an instance of the Env service. The
| service validates the environment variables and also cast values
| to JavaScript data types.
|
*/

import { Env } from '@adonisjs/core/env'

export default await Env.create(new URL('../', import.meta.url), {
  // Node
  NODE_ENV: Env.schema.enum(['development', 'production', 'test'] as const),
  PORT: Env.schema.number(),
  HOST: Env.schema.string({ format: 'host' }),
  LOG_LEVEL: Env.schema.string(),

  // App
  APP_KEY: Env.schema.secret(),
  // Public URL of this panel. Used for links (invites); never derived from the Host header.
  APP_URL: Env.schema.string({ format: 'url', tld: false }),

  // Session
  SESSION_DRIVER: Env.schema.enum(['cookie', 'memory', 'database'] as const),

  // Database: SQLite file (default), or Postgres for several panels (M16)
  DB_CONNECTION: Env.schema.enum.optional(['sqlite', 'pg'] as const),
  DB_DATABASE: Env.schema.string(),
  DATABASE_URL: Env.schema.string.optional(),
  DB_SSL: Env.schema.boolean.optional(),
  DB_POOL_MAX: Env.schema.number.optional(),

  // Monitoring (M11): let uptime checks and webhooks reach private and loopback
  // addresses. Off by default so they cannot be used to probe the internal network.
  MONITOR_ALLOW_PRIVATE: Env.schema.boolean.optional(),
  // First-run setup needs this token when set (the installer sets it).
  SETUP_TOKEN: Env.schema.string.optional(),

  // Email alerts (M11): any SMTP relay. TLS (465, or STARTTLS on 587/25) is
  // required unless SMTP_ALLOW_PLAIN is set, for a relay on the same host.
  SMTP_HOST: Env.schema.string.optional({ format: 'host' }),
  SMTP_PORT: Env.schema.number.optional(),
  SMTP_USER: Env.schema.string.optional(),
  SMTP_PASSWORD: Env.schema.string.optional(),
  SMTP_FROM: Env.schema.string.optional({ format: 'email' }),
  SMTP_ALLOW_PLAIN: Env.schema.boolean.optional(),

  // Secrets vault (M15): 32 random bytes, base64. Without it the vault key is
  // derived from APP_KEY. Set it to keep secrets apart from session cookies.
  VAULT_KEY: Env.schema.secret.optional(),

  // Vulnerability checks (M15): OSV API, or a mirror of it.
  OSV_API_URL: Env.schema.string.optional({ format: 'url', tld: false }),

  // Release checks: GitHub's releases API for RootAdmin, or a mirror of it.
  UPDATE_API_URL: Env.schema.string.optional({ format: 'url', tld: false }),

  // Template catalogue (M18): a fork or mirror of the RootAdmin repository, and its branch.
  CATALOGUE_REPO_URL: Env.schema.string.optional({ format: 'url', tld: false }),
  CATALOGUE_BRANCH: Env.schema.string.optional(),

  // Imports (M18): Vercel and Netlify API addresses, for a proxy or mirror.
  IMPORT_VERCEL_API_URL: Env.schema.string.optional({ format: 'url', tld: false }),
  IMPORT_NETLIFY_API_URL: Env.schema.string.optional({ format: 'url', tld: false }),
  // Largest cPanel backup accepted for upload, in MB (default 8192).
  CPANEL_IMPORT_MAX_MB: Env.schema.number.optional(),

  // Agent mutual TLS (M15): a second listener only for server agents. Off when unset.
  // AGENT_MTLS_URL is what agents dial (default: APP_URL's host on this port);
  // several https URLs, comma separated, when panels share one database (M16).
  AGENT_MTLS_PORT: Env.schema.number.optional(),
  AGENT_MTLS_HOST: Env.schema.string.optional({ format: 'host' }),
  AGENT_MTLS_URL: Env.schema.string.optional(),

  // Rate limiting (memory for a single node; database when running several)
  LIMITER_STORE: Env.schema.enum(['memory', 'database'] as const),
})
