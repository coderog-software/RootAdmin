import env from '#start/env'
import { defineConfig, stores } from '@adonisjs/limiter'

const limiterConfig = defineConfig({
  default: env.get('LIMITER_STORE'),
  stores: {
    /**
     * Use the database store when running more than one control-plane
     * process, so limits are shared. Requires the rate_limits table.
     */
    database: stores.database({ tableName: 'rate_limits' }),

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
