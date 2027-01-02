<script setup lang="ts">
import { computed } from 'vue'
import { Head, usePage } from '@inertiajs/vue3'
import { Form, Link } from '@adonisjs/inertia/vue'
import { CrBadge, CrCard, CrEmptyState } from '@rootadmin/ui'
import AppLayout from '~/layouts/app_layout.vue'
import OneTimeSecret from '~/components/one_time_secret.vue'
import TokenForm from '~/components/token_form.vue'
import TokenTable from '~/components/token_table.vue'

const props = defineProps<{
  agents: {
    id: number
    name: string | null
    description: string | null
    role: string
    disabled: boolean
    createdAt: string
    tokens: {
      id: string
      name: string | null
      scopes: string[]
      lastUsedAt: string | null
      expiresAt: string | null
    }[]
    grantable: string[]
    policy: { operations: string[] | null; autoRunMaxRisk: string; dailyLimit: number | null }
  }[]
  scopes: Record<string, string>
  mcpUrl: string
}>()
const page = usePage()
const mcpJson = computed(() =>
  JSON.stringify(
    {
      mcpServers: {
        rootadmin: {
          type: 'http',
          url: props.mcpUrl,
          headers: { Authorization: 'Bearer <agent token>' },
        },
      },
    },
    null,
    2
  )
)
</script>

<template>
  <Head title="AI agents" />
  <AppLayout title="AI agents">
    <div class="cr-page-header">
      <div>
        <h1 class="cr-h1">AI agents</h1>
        <div class="cr-page-header__meta">
          Each agent has its own identity, role and scoped tokens. Agents never sign in to this UI.
        </div>
      </div>
    </div>

    <div class="cr-stack cr-stack--loose">
      <OneTimeSecret
        v-if="page.flash.newToken"
        title="Copy the agent token"
        note="Give it to the agent as Authorization: Bearer <token>. It will not be shown again."
        :value="page.flash.newToken"
      />
      <CrCard title="Connect an AI client over MCP">
        <div class="cr-card__section cr-stack">
          <p style="margin: 0">
            RootAdmin is an MCP server. Every operation the agent's role and token scopes allow
            becomes a tool, and high-risk tools wait for an admin's approval here.
          </p>
          <div class="cr-kv">
            <span class="cr-kv__key">Endpoint (Streamable HTTP)</span
            ><code class="cr-mono">{{ mcpUrl }}</code>
          </div>
          <div>
            <div class="cr-text-muted" style="margin-bottom: 6px">Claude Code</div>
            <pre class="ra-json">
claude mcp add --transport http rootadmin {{ mcpUrl }} \
  --header "Authorization: Bearer &lt;agent token&gt;"</pre>
          </div>
          <div>
            <div class="cr-text-muted" style="margin-bottom: 6px">
              Other MCP clients (JSON config)
            </div>
            <pre class="ra-json">{{ mcpJson }}</pre>
          </div>
        </div>
      </CrCard>

      <CrCard v-for="a in agents" :key="a.id" :title="a.name ?? 'Agent'">
        <template #actions>
          <CrBadge>{{ a.role }}</CrBadge>
          <CrBadge :tone="a.disabled ? 'critical' : 'success'">{{
            a.disabled ? 'Disabled' : 'Active'
          }}</CrBadge>
          <Link
            route="agents.toggle"
            :params="{ id: a.id }"
            method="post"
            as="button"
            class="cr-btn cr-btn--sm cr-btn--plain"
          >
            {{ a.disabled ? 'Enable' : 'Disable' }}
          </Link>
        </template>
        <div v-if="a.description" class="cr-card__section cr-text-secondary">
          {{ a.description }}
        </div>
        <div class="cr-card__section cr-inline ra-agent-policy">
          <span class="cr-text-secondary cr-text-sm">
            {{
              a.policy.operations
                ? `${a.policy.operations.length} allowed actions`
                : 'Any action its role and tokens allow'
            }}
            · runs without approval up to
            {{ a.policy.autoRunMaxRisk === 'none' ? 'nothing' : `${a.policy.autoRunMaxRisk} risk` }}
            ·
            {{ a.policy.dailyLimit === null ? 'no daily limit' : `${a.policy.dailyLimit} a day` }}
          </span>
          <Link route="agents.show" :params="{ id: a.id }">Policy and activity</Link>
        </div>
        <TokenTable
          v-if="a.tokens.length"
          :tokens="a.tokens"
          revoke-route="agents.tokens.destroy"
          :agent-id="a.id"
        />
        <details v-if="!a.disabled" class="cr-card__section">
          <summary class="cr-link">Create a token for this agent</summary>
          <div style="margin-top: 12px">
            <TokenForm
              route="agents.tokens.store"
              :params="{ id: a.id }"
              :grantable="a.grantable"
              :scopes="scopes"
              submit-label="Create agent token"
            />
          </div>
        </details>
      </CrCard>

      <CrCard v-if="!agents.length">
        <div class="cr-card__section">
          <CrEmptyState title="No AI agents yet" icon="bot"
            >Create an agent for each AI tool or automation, so its actions are audited under its
            own name.</CrEmptyState
          >
        </div>
      </CrCard>

      <CrCard title="New agent">
        <div class="cr-card__section">
          <Form
            v-slot="{ processing, errors }"
            route="agents.store"
            class="ra-form"
            reset-on-success
          >
            <div class="cr-field">
              <label class="cr-field__label" for="agent-name">Name</label>
              <input
                id="agent-name"
                name="name"
                class="cr-input"
                placeholder="e.g. Claude deploy helper"
                maxlength="60"
                required
              />
              <p v-if="errors.name" class="cr-field__error">{{ errors.name }}</p>
            </div>
            <div class="cr-field">
              <label class="cr-field__label" for="agent-desc">What it is for</label>
              <input id="agent-desc" name="description" class="cr-input" maxlength="280" />
            </div>
            <div class="cr-field">
              <label class="cr-field__label" for="agent-role">Role</label>
              <select id="agent-role" name="role" class="cr-select">
                <option value="viewer" selected>viewer: read-only</option>
                <option value="member">member: can deploy and operate</option>
              </select>
              <p class="cr-field__help">Agents cannot be admins or owners.</p>
            </div>
            <div>
              <button type="submit" class="cr-btn cr-btn--primary" :disabled="processing">
                Create agent
              </button>
            </div>
          </Form>
        </div>
      </CrCard>
    </div>
  </AppLayout>
</template>
