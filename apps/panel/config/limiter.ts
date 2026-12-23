import env from '#start/env'
import app from '@adonisjs/core/services/app'
import { defineConfig, stores } from '@adonisjs/limiter'

const limiterConfig = defineConfig({
  default: env.get('LIMITER_STORE'),
  stores: {
    /**
     * Use the database store when running more than one control-plane
     * process, so limits are shared. Requires the rate_limits table.
     *
     * The store keeps the connection it is created with. In tests that would
     * be the first test's transaction, whose connection the pool closes later,
     * so there it gets a connection that tests open no transactions on.
     */
    database: stores.database({
      tableName: 'rate_limits',
      connectionName: app.inTest && env.get('DB_CONNECTION') === 'pg' ? 'pg_limiter' : undefined,
    }),

    /**
     * In-memory store: zero dependencies, fine for a single node.
     */
    memory: stores.memory({}),
  },
})

export default limiterConfig

declare module '@adonisjs/limiter/types' {
  export interface LimitersList extends InferLimiters<typeof limiterConfig> {}
}
