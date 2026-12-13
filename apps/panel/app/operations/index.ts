/** Loads every built-in operation into the registry. */
import '#app/operations/system'
import '#app/operations/servers'
import '#app/operations/domains'
import '#app/operations/projects'
import '#app/operations/runtime'
import '#app/operations/addons'
import '#app/operations/monitoring'
import '#app/operations/backups'
import '#app/operations/copilot'
import '#app/operations/agents'
import '#app/operations/runbooks'

export { operations, describe } from '#app/operations/registry'
