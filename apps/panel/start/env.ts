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

  // Database
  DB_DATABASE: Env.schema.string(),

  // Monitoring (M11): let uptime checks and webhooks reach private and loopback
  // addresses. Off by default so they cannot be used to probe the internal network.
  MONITOR_ALLOW_PRIVATE: Env.schema.boolean.optional(),

  // Rate limiting (memory for a single node; database when running several)
  LIMITER_STORE: Env.schema.enum(['memory', 'database'] as const),
})
