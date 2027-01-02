<script setup lang="ts">
import { computed, reactive, ref } from 'vue'
import { Head, router } from '@inertiajs/vue3'
import { Link } from '@adonisjs/inertia/vue'
import { CrBadge, CrBanner, CrButton, CrCard, CrEmptyState } from '@rootadmin/ui'
import AppLayout from '~/layouts/app_layout.vue'
import { urlFor } from '~/client'
import { type Json, when } from '~/operations'
import { type MailQueue, type MailSettings, explain, receiverState } from '~/email'

const props = defineProps<{
  mail: {
    serverId: string
    server: string
    hostname: string
    status: string
    settings: MailSettings
  }
  queue: MailQueue | null
}>()

const op = (name: string, input: Record<string, Json>) =>
  router.post(urlFor('operations.store'), {
    name,
    input: { serverId: props.mail.serverId, ...input },
  })
const off = computed(() => props.mail.status === 'off')
const s = props.mail.settings
const asked = ref('')
function twice(key: string, go: () => void) {
  if (asked.value === key) go()
  else asked.value = key
}

const limits = reactive({ mailboxHour: s.mailboxHour, domainHour: s.domainHour, pause: s.pause })
const senders = reactive({ allow: s.allow.join('\n'), block: s.block.join('\n') })
const relay = reactive({
  host: s.relay?.host ?? '',
  port: s.relay?.port ?? 587,
  username: s.relay?.username ?? '',
  password: '',
})
function saveRelay() {
  const input: Record<string, Json> = {
    host: relay.host.trim(),
    port: Number(relay.port),
    username: relay.username.trim() || null,
  }
  if (relay.password) input.password = relay.password
  op('mail.relay.set', input)
}
/** Senders with several waiting messages: one click clears them all. */
const many = computed(() => {
  const count = new Map<string, number>()
  for (const m of props.queue?.messages ?? []) {
    if (m.from) count.set(m.from, (count.get(m.from) ?? 0) + 1)
  }
  return [...count].filter(([, n]) => n > 2)
})
</script>

<template>
  <Head :title="mail.hostname" />
  <AppLayout :title="mail.hostname">
    <div class="cr-page-header">
      <div>
        <Link route="email.index" class="cr-text-muted cr-text-sm">← Email</Link>
        <h1 class="cr-h1">{{ mail.hostname }}</h1>
        <div class="cr-page-header__meta">Mail server on {{ mail.server }}</div>
      </div>
      <div v-if="!off" class="cr-page-header__actions">
        <CrButton variant="primary" @click="op('mail.queue', {})">Look at outgoing mail</CrButton>
      </div>
    </div>
    <CrBanner v-if="off" tone="warning" class="ra-gap">
      Email is turned off on this server. Turn it on again on the Email page.
    </CrBanner>

    <div class="ra-ops-grid">
      <div class="cr-stack cr-stack--loose">
        <CrCard title="Waiting to be delivered">
          <div v-if="many.length" class="cr-card__section cr-stack">
            <div v-for="[from, n] in many" :key="from" class="cr-inline">
              <span class="ra-wrap-line">{{ n }} messages from {{ from }}</span>
              <CrButton
                size="sm"
                @click="twice(from, () => op('mail.queue.set', { action: 'delete', sender: from }))"
                >{{
                  asked === from ? 'They are never delivered: click again' : 'Delete all of them'
                }}</CrButton
              >
            </div>
          </div>
          <div v-if="queue?.messages.length" class="cr-table-wrap">
            <table class="cr-table ra-mail-table">
              <tbody>
                <tr v-for="m in queue.messages" :key="m.id">
                  <td>
                    <span class="cr-text-strong">{{ m.from || 'A notice from this server' }}</span>
                    <div v-for="r in m.to" :key="r.address" class="cr-text-sm">
                      to {{ r.address }}
                      <CrBadge :tone="receiverState(r.status).tone">{{
                        receiverState(r.status).text
                      }}</CrBadge>
                      <template v-if="r.detail">
                        <div class="cr-text-secondary">{{ explain(r.detail) }}</div>
                        <div class="cr-text-muted cr-mono">{{ r.detail }}</div>
                      </template>
                    </div>
                    <div v-if="m.more" class="cr-text-muted cr-text-sm">
                      and {{ m.more }} more receivers
                    </div>
                    <div class="cr-text-muted cr-text-sm">
                      Sent {{ when(m.created) }}, next try {{ when(m.next) }}
                    </div>
                  </td>
                  <td class="is-num">
                    <CrButton
                      size="sm"
                      @click="op('mail.queue.set', { action: 'retry', message: m.id })"
                      >Try now</CrButton
                    >
                    <CrButton
                      size="sm"
                      variant="plain"
                      @click="
                        twice(m.id, () => op('mail.queue.set', { action: 'delete', message: m.id }))
                      "
                      >{{ asked === m.id ? 'Click again' : 'Delete' }}</CrButton
                    >
                  </td>
                </tr>
              </tbody>
            </table>
          </div>
          <div v-else class="cr-card__section">
            <CrEmptyState
              :title="queue ? 'Nothing is waiting' : 'Not looked at yet'"
              icon="mail"
              center
              >{{
                queue
                  ? 'All outgoing mail was delivered or refused.'
                  : 'Press "Look at outgoing mail" to see what waits and what was refused.'
              }}</CrEmptyState
            >
          </div>
          <div v-if="queue" class="cr-card__section cr-text-muted cr-text-sm">
            Looked at {{ when(queue.checkedAt)
            }}<template v-if="queue.total > queue.messages.length"
              >. {{ queue.total }} messages wait; the first {{ queue.messages.length }} are
              shown</template
            >.
          </div>
        </CrCard>

        <CrCard v-if="queue?.failures.length" title="Refused by the receiver">
          <div class="cr-table-wrap">
            <table class="cr-table ra-mail-table">
              <tbody>
                <tr v-for="(f, i) in queue.failures" :key="i">
                  <td>
                    <span class="cr-text-strong">{{ f.to }}</span>
                    <span class="cr-text-secondary"> from {{ f.from }}</span>
                    <div class="cr-text-sm cr-text-secondary">{{ explain(f.detail) }}</div>
                    <div class="cr-text-sm cr-text-muted cr-mono">{{ f.detail }}</div>
                  </td>
                  <td class="is-num cr-text-muted cr-text-sm">{{ when(f.at) }}</td>
                </tr>
              </tbody>
            </table>
          </div>
          <div class="cr-card__section cr-text-muted cr-text-sm">
            The sender got each of these back as a message.
          </div>
        </CrCard>
      </div>

      <div v-if="!off" class="cr-stack cr-stack--loose">
        <CrCard title="Webmail">
          <div class="cr-card__section cr-stack">
            <p class="cr-text-secondary" style="margin: 0">
              <template v-if="s.webmail">
                People read their mail at
                <a :href="`https://${mail.hostname}`" target="_blank" rel="noopener"
                  >https://{{ mail.hostname }}</a
                >
                with their address and password.
              </template>
              <template v-else>
                Mail, calendar and contacts in the browser, on
                <code class="cr-mono">https://{{ mail.hostname }}</code
                >. Takes about 210 MB of disk and no memory.
              </template>
            </p>
            <div>
              <CrButton
                :variant="s.webmail ? 'secondary' : 'primary'"
                @click="op('mail.server.set', { webmail: !s.webmail })"
                >{{ s.webmail ? 'Turn off webmail' : 'Turn on webmail' }}</CrButton
              >
            </div>
          </div>
        </CrCard>

        <CrCard title="Sending limits">
          <form
            class="cr-card__section cr-stack"
            @submit.prevent="
              op('mail.server.set', {
                mailboxHour: Number(limits.mailboxHour),
                domainHour: Number(limits.domainHour),
                pause: limits.pause,
              })
            "
          >
            <div class="cr-field">
              <label class="cr-field__label" for="limit-box">Receivers per hour, one mailbox</label>
              <input
                id="limit-box"
                v-model="limits.mailboxHour"
                class="cr-input"
                type="number"
                min="1"
                max="100000"
                required
              />
              <div class="cr-field__help">A message to 10 people counts as 10.</div>
            </div>
            <div class="cr-field">
              <label class="cr-field__label" for="limit-domain"
                >Messages per hour, one domain</label
              >
              <input
                id="limit-domain"
                v-model="limits.domainHour"
                class="cr-input"
                type="number"
                min="1"
                max="1000000"
                required
              />
            </div>
            <label class="cr-check">
              <input v-model="limits.pause" type="checkbox" /><span
                >Pause a mailbox that reaches its limit or gets many messages back</span
              ></label
            >
            <div class="cr-field__help">
              Sudden bulk mail is how a stolen password shows. Set up an alert for it under
              Monitoring.
            </div>
            <div><CrButton type="submit">Save</CrButton></div>
          </form>
        </CrCard>

        <CrCard title="Senders">
          <form
            class="cr-card__section cr-stack"
            @submit.prevent="
              op('mail.senders.set', { allow: senders.allow || null, block: senders.block || null })
            "
          >
            <div class="cr-field">
              <label class="cr-field__label" for="senders-block">Always refuse</label>
              <textarea
                id="senders-block"
                v-model="senders.block"
                class="cr-textarea"
                rows="3"
                placeholder="one@example.com or example.com"
              ></textarea>
            </div>
            <div class="cr-field">
              <label class="cr-field__label" for="senders-allow">Never spam</label>
              <textarea
                id="senders-allow"
                v-model="senders.allow"
                class="cr-textarea"
                rows="3"
              ></textarea>
              <div class="cr-field__help">
                Counts only when the sender's domain proves the mail is really from it (DMARC).
              </div>
            </div>
            <div><CrButton type="submit">Save</CrButton></div>
          </form>
        </CrCard>

        <CrCard title="Send through another service">
          <form class="cr-card__section cr-stack" @submit.prevent="saveRelay">
            <p class="cr-text-secondary" style="margin: 0">
              For when port 25 is closed or receivers distrust this address. That service then sees
              all outgoing mail.
            </p>
            <div class="cr-field">
              <label class="cr-field__label" for="relay-host">SMTP server</label>
              <input
                id="relay-host"
                v-model="relay.host"
                class="cr-input"
                placeholder="smtp.example.com"
                maxlength="253"
                autocomplete="off"
                required
              />
            </div>
            <div class="cr-field">
              <label class="cr-field__label" for="relay-port">Port</label>
              <input
                id="relay-port"
                v-model="relay.port"
                class="cr-input"
                type="number"
                min="1"
                max="65535"
                required
              />
            </div>
            <div class="cr-field">
              <label class="cr-field__label" for="relay-user">User name</label>
              <input
                id="relay-user"
                v-model="relay.username"
                class="cr-input"
                maxlength="254"
                autocomplete="off"
              />
            </div>
            <div class="cr-field">
              <label class="cr-field__label" for="relay-pass">Password</label>
              <input
                id="relay-pass"
                v-model="relay.password"
                class="cr-input"
                type="password"
                maxlength="1024"
                autocomplete="new-password"
                :placeholder="s.relay?.username ? 'Unchanged' : ''"
              />
              <div class="cr-field__help">
                Add what the service asks for to the SPF record of each mail domain.
              </div>
            </div>
            <div class="cr-inline">
              <CrButton type="submit">Save</CrButton>
              <CrButton v-if="s.relay" variant="plain" @click="op('mail.relay.set', { host: null })"
                >Deliver directly again</CrButton
              >
            </div>
          </form>
        </CrCard>
      </div>
    </div>
  </AppLayout>
</template>
