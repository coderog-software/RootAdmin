<script setup lang="ts">
import { Head } from '@inertiajs/vue3'
import { Form, Link } from '@adonisjs/inertia/vue'
import { CrBadge, CrButton, CrCard, CrEmptyState } from '@rootadmin/ui'
import AppLayout from '~/layouts/app_layout.vue'
import { type ServerView, ago, statusTone, usage } from '~/servers'

defineProps<{ servers: ServerView[]; canManage: boolean }>()
const pct = (v: number | null) => (v === null ? '—' : `${v}%`)
</script>

<template>
  <Head title="Servers" />
  <AppLayout title="Servers">
    <div class="cr-page-header">
      <div>
        <h1 class="cr-h1">Servers</h1>
        <div class="cr-page-header__meta">
          Servers running the RootAdmin agent. Agents only dial out; no ports are opened.
        </div>
      </div>
    </div>

    <div class="cr-stack cr-stack--loose">
      <CrCard>
        <div v-if="servers.length" class="cr-table-wrap">
          <table class="cr-table">
            <thead>
              <tr>
                <th>Name</th>
                <th>Status</th>
                <th>System</th>
                <th class="is-num">Load</th>
                <th class="is-num">Memory</th>
                <th class="is-num">Disk</th>
                <th>Last seen</th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="s in servers" :key="s.id">
                <td>
                  <Link
                    route="servers.show"
                    :params="{ id: s.id }"
                    class="cr-link cr-text-strong"
                    >{{ s.name }}</Link
                  >
                  <div class="cr-text-muted">{{ s.hostname ?? 'Not enrolled yet' }}</div>
                </td>
                <td>
                  <CrBadge :tone="statusTone[s.status]" dot>{{ s.status }}</CrBadge>
                </td>
                <td class="cr-text-secondary">
                  {{ s.os ?? '—' }}<span v-if="s.arch"> · {{ s.arch }}</span>
                </td>
                <td class="is-num">{{ usage(s.metrics).load ?? '—' }}</td>
                <td class="is-num">{{ pct(usage(s.metrics).mem) }}</td>
                <td class="is-num">{{ pct(usage(s.metrics).disk) }}</td>
                <td class="cr-text-secondary">{{ ago(s.lastSeenAt) }}</td>
              </tr>
            </tbody>
          </table>
        </div>
        <div v-else class="cr-card__section">
          <CrEmptyState title="No servers yet" icon="server">
            Add a server, then run the one-line enroll command on it.
          </CrEmptyState>
        </div>
      </CrCard>

      <CrCard v-if="canManage" title="Add a server">
        <div class="cr-card__section">
          <Form v-slot="{ processing, errors }" route="servers.store" class="ra-form">
            <div class="cr-field">
              <label class="cr-field__label" for="server-name">Name</label>
              <input
                id="server-name"
                name="name"
                class="cr-input"
                placeholder="e.g. web-1"
                maxlength="80"
                required
              />
              <p v-if="errors.name" class="cr-field__error">{{ errors.name }}</p>
            </div>
            <div>
              <CrButton type="submit" variant="primary" :loading="processing"
                >Create and get enroll command</CrButton
              >
            </div>
          </Form>
        </div>
      </CrCard>
    </div>
  </AppLayout>
</template>
