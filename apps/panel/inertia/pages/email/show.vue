<script setup lang="ts">
import { computed, reactive, ref } from 'vue'
import { Head, router } from '@inertiajs/vue3'
import { Link } from '@adonisjs/inertia/vue'
import { CrBadge, CrBanner, CrButton, CrCard, CrEmptyState } from '@rootadmin/ui'
import AppLayout from '~/layouts/app_layout.vue'
import { urlFor } from '~/client'
import { type Json, when } from '~/operations'
import {
  type Pause,
  type RecordCheck,
  domainStatus,
  pauseReason,
  randomPassword,
  recordState,
} from '~/email'

type MailboxView = {
  id: string
  address: string
  displayName: string | null
  quotaMb: number | null
  status: string
  paused: Pause | null
  forwardTo: string[]
  forwardKeep: boolean
  projectId: string | null
  ready: boolean
  usedMb: number | null
  deletedAt: string | null
  goneAt: string | null
}
const props = defineProps<{
  domain: {
    id: string
    name: string
    serverId: string
    hostname: string
    webmail: boolean
    relay: string | null
    status: string
    lastError: string | null
    checkedAt: string | null
    dnsAddedAt: string | null
    catchAll: string | null
    records: {
      key: string
      type: string
      name: string
      value: string
      required: boolean
      why: string
      check: RecordCheck | null
    }[]
    mailboxes: MailboxView[]
    aliases: { address: string; mailbox: string }[]
  }
  serverOff: boolean
  /** The connected DNS provider that has this domain. */
  dns: { provider: string | null; connected: boolean }
  projects: { id: string; name: string }[]
}>()

const op = (name: string, input: Record<string, Json>) =>
  router.post(urlFor('operations.store'), { name, input })
const d = computed(() => props.domain)
const live = computed(() => d.value.mailboxes.filter((b) => b.status !== 'deleted'))
const deleted = computed(() => d.value.mailboxes.filter((b) => b.status === 'deleted'))
const aliasesOf = (address: string) => d.value.aliases.filter((a) => a.mailbox === address)

/** Steps that lose something ask for a second click. */
const asked = ref('')
function twice(key: string, go: () => void) {
  if (asked.value === key) go()
  else asked.value = key
}
const missing = computed(() => d.value.records.filter((r) => r.check?.state !== 'ok').length)
const copied = ref('')
async function copy(key: string, text: string) {
  await navigator.clipboard.writeText(text)
  copied.value = key
  setTimeout(() => (copied.value = ''), 1500)
}

const draft = reactive({ name: '', password: '', displayName: '', quotaMb: '' })
function create() {
  const input: Record<string, Json> = {
    address: `${draft.name.trim().toLowerCase()}@${d.value.name}`,
    password: draft.password,
  }
  if (draft.displayName.trim()) input.displayName = draft.displayName.trim()
  if (draft.quotaMb) input.quotaMb = Number(draft.quotaMb)
  op('mail.mailbox.create', input)
}

const editing = reactive({
  id: '',
  password: '',
  displayName: '',
  quotaMb: '',
  forward: '',
  keep: true,
})
function edit(b: MailboxView) {
  Object.assign(editing, {
    id: editing.id === b.id ? '' : b.id,
    password: '',
    displayName: b.displayName ?? '',
    quotaMb: b.quotaMb ? String(b.quotaMb) : '',
    forward: b.forwardTo.join(' '),
    keep: b.forwardTo.length ? b.forwardKeep : true,
  })
}
const projectName = (id: string | null) => props.projects.find((p) => p.id === id)?.name
const sender = reactive({
  projectId: props.projects[0]?.id ?? '',
  environment: 'production',
  name: '',
})
const saveBox = (b: MailboxView) =>
  op('mail.mailbox.set', {
    address: b.address,
    displayName: editing.displayName.trim() || null,
    quotaMb: editing.quotaMb ? Number(editing.quotaMb) : null,
  })

const alias = reactive({ name: '', mailbox: live.value[0]?.address ?? '' })
const catchAll = ref(d.value.catchAll ? `${d.value.catchAll}@${d.value.name}` : '')
const size = (b: MailboxView) =>
  b.usedMb === null ? '' : `${b.usedMb} MB${b.quotaMb ? ` of ${b.quotaMb} MB` : ''}`
</script>

<template>
  <Head :title="d.name" />
  <AppLayout :title="d.name">
    <div class="cr-page-header">
      <div>
        <Link route="email.index" class="cr-text-muted cr-text-sm">← Email</Link>
        <h1 class="cr-h1">
          {{ d.name }}
          <CrBadge :tone="domainStatus(d.status).tone">{{ domainStatus(d.status).text }}</CrBadge>
        </h1>
        <div class="cr-page-header__meta">Mail server {{ d.hostname }}</div>
      </div>
      <div v-if="!serverOff" class="cr-page-header__actions">
        <CrButton
          v-if="d.status === 'active'"
          @click="twice('off', () => op('mail.domain.set', { domain: d.name, active: false }))"
          >{{ asked === 'off' ? 'Stops its mail: click again' : 'Turn off' }}</CrButton
        >
        <CrButton
          v-else-if="d.status === 'disabled'"
          @click="op('mail.domain.set', { domain: d.name, active: true })"
          >Turn on</CrButton
        >
        <CrButton variant="primary" @click="op('mail.domain.check', { domain: d.name })"
          >Check DNS</CrButton
        >
      </div>
    </div>

    <CrBanner v-if="serverOff" tone="warning" class="ra-gap">
      Email is turned off on this server. Turn it on again on the Email page.
    </CrBanner>
    <CrBanner v-if="d.lastError" tone="critical" class="ra-gap">
      {{ d.lastError }}. Check DNS sends everything to the server again.
    </CrBanner>
    <CrBanner v-if="d.status === 'pending' && !serverOff" tone="info" class="ra-gap">
      <template v-if="dns.provider"
        >Let RootAdmin add the records below at {{ dns.provider }}.</template
      >
      <template v-else>Add the records below at your DNS provider, then press Check DNS.</template>
      The domain turns on once its MX record points at this server. You can create the mailboxes
      now.
      <CrButton
        size="sm"
        variant="plain"
        @click="twice('force', () => op('mail.domain.set', { domain: d.name, active: true }))"
        >{{
          asked === 'force'
            ? 'This server then keeps all mail its users send to this domain: click again'
            : 'Turn on without the check'
        }}</CrButton
      >
    </CrBanner>

    <div class="ra-ops-grid">
      <div class="cr-stack cr-stack--loose">
        <CrCard title="Mailboxes">
          <div v-if="live.length" class="cr-table-wrap">
            <table class="cr-table ra-mail-table">
              <tbody>
                <template v-for="b in live" :key="b.id">
                  <tr>
                    <td>
                      <span class="cr-text-strong">{{ b.address }}</span>{{ ' ' }}
                      <CrBadge v-if="!b.ready" tone="critical">Needs a password</CrBadge>
                      <CrBadge v-else-if="b.status === 'disabled'">Off</CrBadge>
                      <CrBadge v-else-if="b.status === 'paused'" tone="critical">Paused</CrBadge>
                      <CrBadge v-if="projectName(b.projectId)"
                        >Sends for {{ projectName(b.projectId) }}</CrBadge
                      >
                      <div v-if="b.paused" class="ra-text-critical cr-text-sm">
                        {{ pauseReason(b.paused) }} Someone may have its password. Set a new one,
                        then turn it on again.
                      </div>
                      <div class="cr-text-muted cr-text-sm">
                        {{ [b.displayName, size(b)].filter(Boolean).join(' · ') }}
                      </div>
                      <div v-if="b.forwardTo.length" class="cr-text-secondary cr-text-sm">
                        forwards to {{ b.forwardTo.join(', ')
                        }}{{ b.forwardKeep ? ', and keeps a copy' : '' }}
                      </div>
                      <div
                        v-for="a in aliasesOf(b.address)"
                        :key="a.address"
                        class="cr-text-secondary cr-text-sm"
                      >
                        also {{ a.address }}
                        <CrButton
                          size="sm"
                          variant="plain"
                          @click="op('mail.alias.remove', { alias: a.address })"
                          >Remove</CrButton
                        >
                      </div>
                    </td>
                    <td class="is-num">
                      <CrButton size="sm" @click="edit(b)">{{
                        editing.id === b.id ? 'Close' : 'Change'
                      }}</CrButton>
                    </td>
                  </tr>
                  <tr v-if="editing.id === b.id">
                    <td colspan="2">
                      <div class="cr-stack">
                        <form
                          class="cr-inline"
                          @submit.prevent="
                            op('mail.mailbox.password', {
                              address: b.address,
                              password: editing.password,
                            })
                          "
                        >
                          <input
                            v-model="editing.password"
                            class="cr-input"
                            :aria-label="`New password for ${b.address}`"
                            placeholder="New password"
                            minlength="10"
                            maxlength="128"
                            autocomplete="off"
                            required
                          />
                          <CrButton size="sm" @click="editing.password = randomPassword()"
                            >Generate</CrButton
                          >
                          <CrButton size="sm" type="submit" variant="primary"
                            >Set password</CrButton
                          >
                        </form>
                        <form class="cr-inline" @submit.prevent="saveBox(b)">
                          <label class="cr-field__label" :for="`name-${b.id}`">Name</label>
                          <input
                            :id="`name-${b.id}`"
                            v-model="editing.displayName"
                            class="cr-input"
                            maxlength="120"
                          />
                          <label class="cr-field__label" :for="`quota-${b.id}`">Space in MB</label>
                          <input
                            :id="`quota-${b.id}`"
                            v-model="editing.quotaMb"
                            class="cr-input"
                            type="number"
                            min="1"
                            max="1048576"
                            placeholder="No limit"
                          />
                          <CrButton size="sm" type="submit">Save</CrButton>
                        </form>
                        <form
                          class="cr-inline"
                          @submit.prevent="
                            op('mail.mailbox.forward', {
                              address: b.address,
                              to: editing.forward.trim() || null,
                              keep: editing.keep,
                            })
                          "
                        >
                          <label class="cr-field__label" :for="`forward-${b.id}`">Forward to</label>
                          <input
                            :id="`forward-${b.id}`"
                            v-model="editing.forward"
                            class="cr-input"
                            placeholder="Nobody"
                            maxlength="2600"
                            autocomplete="off"
                          />
                          <label class="cr-check">
                            <input v-model="editing.keep" type="checkbox" /><span
                              >Keep a copy</span
                            ></label
                          >
                          <CrButton size="sm" type="submit">Save</CrButton>
                          <p class="cr-text-secondary cr-text-sm">
                            Spam is not forwarded. While this is on, rules made in webmail do not
                            run. Away messages do.
                          </p>
                        </form>
                        <div class="cr-inline">
                          <CrButton
                            size="sm"
                            @click="
                              op('mail.mailbox.set', {
                                address: b.address,
                                enabled: b.status !== 'active',
                              })
                            "
                            >{{ b.status === 'active' ? 'Turn off sign-in' : 'Turn on' }}</CrButton
                          >
                          <CrButton
                            size="sm"
                            variant="critical"
                            @click="
                              twice(b.id, () => op('mail.mailbox.delete', { address: b.address }))
                            "
                            >{{
                              asked === b.id ? 'Kept for 14 days: click again' : 'Delete'
                            }}</CrButton
                          >
                        </div>
                      </div>
                    </td>
                  </tr>
                </template>
              </tbody>
            </table>
          </div>
          <div v-else class="cr-card__section">
            <CrEmptyState title="No mailboxes yet" icon="mail" center
              >Create the first one with the form.</CrEmptyState
            >
          </div>
        </CrCard>

        <CrCard title="DNS records">
          <template v-if="missing && dns.provider" #actions>
            <CrButton size="sm" @click="op('dns.records.add', { domain: d.name })"
              >Add what is missing at {{ dns.provider }}</CrButton
            >
          </template>
          <div class="cr-table-wrap">
            <table class="cr-table ra-mail-table">
              <tbody>
                <tr v-for="r in d.records" :key="r.key">
                  <td>
                    <div class="cr-inline">
                      <CrBadge>{{ r.type }}</CrBadge>
                      <span class="cr-mono ra-wrap-line">{{ r.name }}</span>
                      <CrBadge v-if="r.check" :tone="recordState(r.check).tone">{{
                        recordState(r.check).text
                      }}</CrBadge>
                      <span v-if="!r.required" class="cr-text-muted cr-text-sm">optional</span>
                    </div>
                    <code class="cr-mono cr-text-sm ra-dns-value">{{ r.value }}</code>
                    <div class="cr-text-secondary cr-text-sm">{{ r.check?.note ?? r.why }}</div>
                    <div
                      v-if="r.check?.state === 'wrong'"
                      class="cr-text-muted cr-text-sm ra-dns-value"
                    >
                      Now: {{ r.check.found.join(' | ') }}
                    </div>
                  </td>
                  <td class="is-num">
                    <CrButton
                      v-if="dns.provider && r.check?.state === 'wrong'"
                      size="sm"
                      @click="
                        twice(`dns-${r.key}`, () =>
                          op('dns.records.replace', { domain: d.name, record: r.key })
                        )
                      "
                      >{{
                        asked !== `dns-${r.key}`
                          ? `Change at ${dns.provider}`
                          : r.key === 'spf'
                            ? 'Adds this server, keeps the rest: click again'
                            : 'Replaces what is there now: click again'
                      }}</CrButton
                    >
                    <CrButton size="sm" variant="plain" icon="copy" @click="copy(r.key, r.value)">{{
                      copied === r.key ? 'Copied' : 'Copy'
                    }}</CrButton>
                  </td>
                </tr>
              </tbody>
            </table>
          </div>
          <div class="cr-card__section cr-text-muted cr-text-sm">
            {{ d.checkedAt ? `Checked ${when(d.checkedAt)}.` : 'Not checked yet.' }} New records can
            take a few hours to be seen everywhere.
            <template v-if="d.dnsAddedAt"
              >RootAdmin added records {{ when(d.dnsAddedAt) }} and keeps looking for a
              day.</template
            >
            <template v-if="missing && !dns.provider">
              <Link route="connections.index">Connect your DNS provider</Link>
              {{
                dns.connected
                  ? 'that has this domain, and RootAdmin adds them for you.'
                  : 'and RootAdmin adds them for you.'
              }}
            </template>
          </div>
        </CrCard>

        <CrCard v-if="deleted.length" title="Deleted mailboxes">
          <div class="cr-table-wrap">
            <table class="cr-table ra-mail-table">
              <tbody>
                <tr v-for="b in deleted" :key="b.id">
                  <td>
                    {{ b.address }}
                    <div class="cr-text-muted cr-text-sm">Gone for good {{ when(b.goneAt) }}</div>
                  </td>
                  <td class="is-num">
                    <CrButton size="sm" @click="op('mail.mailbox.restore', { mailboxId: b.id })"
                      >Restore</CrButton
                    >
                    <CrButton
                      size="sm"
                      variant="plain"
                      @click="twice(b.id, () => op('mail.mailbox.purge', { mailboxId: b.id }))"
                      >{{
                        asked === b.id ? 'Deletes its mail: click again' : 'Delete now'
                      }}</CrButton
                    >
                  </td>
                </tr>
              </tbody>
            </table>
          </div>
        </CrCard>
      </div>

      <div v-if="!serverOff" class="cr-stack cr-stack--loose">
        <CrCard title="New mailbox">
          <form class="cr-card__section cr-stack" @submit.prevent="create">
            <div class="cr-field">
              <label class="cr-field__label" for="box-name">Address</label>
              <div class="cr-inline">
                <input
                  id="box-name"
                  v-model="draft.name"
                  class="cr-input"
                  placeholder="anna"
                  maxlength="64"
                  autocomplete="off"
                  required
                />
                <span class="cr-text-secondary">@{{ d.name }}</span>
              </div>
            </div>
            <div class="cr-field">
              <label class="cr-field__label" for="box-password">Password</label>
              <input
                id="box-password"
                v-model="draft.password"
                class="cr-input"
                minlength="10"
                maxlength="128"
                autocomplete="off"
                required
              />
              <div class="cr-field__help">
                At least 10 characters. Copy it now: it cannot be shown again.
                <CrButton size="sm" variant="plain" @click="draft.password = randomPassword()"
                  >Generate one</CrButton
                >
              </div>
            </div>
            <div class="cr-field">
              <label class="cr-field__label" for="box-display">Name</label>
              <input
                id="box-display"
                v-model="draft.displayName"
                class="cr-input"
                maxlength="120"
                placeholder="Optional"
              />
            </div>
            <div class="cr-field">
              <label class="cr-field__label" for="box-quota">Space in MB</label>
              <input
                id="box-quota"
                v-model="draft.quotaMb"
                class="cr-input"
                type="number"
                min="1"
                max="1048576"
                placeholder="No limit"
              />
            </div>
            <div><CrButton type="submit" variant="primary">Create mailbox</CrButton></div>
          </form>
        </CrCard>

        <CrCard v-if="live.length" title="Aliases">
          <form
            class="cr-card__section cr-stack"
            @submit.prevent="
              op('mail.alias.set', {
                alias: `${alias.name.trim().toLowerCase()}@${d.name}`,
                mailbox: alias.mailbox,
              })
            "
          >
            <div class="cr-field">
              <label class="cr-field__label" for="alias-name">Mail for</label>
              <div class="cr-inline">
                <input
                  id="alias-name"
                  v-model="alias.name"
                  class="cr-input"
                  placeholder="sales"
                  maxlength="64"
                  autocomplete="off"
                  required
                />
                <span class="cr-text-secondary">@{{ d.name }}</span>
              </div>
            </div>
            <div class="cr-field">
              <label class="cr-field__label" for="alias-box">arrives in</label>
              <select id="alias-box" v-model="alias.mailbox" class="cr-select">
                <option v-for="b in live" :key="b.id" :value="b.address">{{ b.address }}</option>
              </select>
            </div>
            <div><CrButton type="submit">Add alias</CrButton></div>
          </form>
          <form
            class="cr-card__section cr-stack"
            @submit.prevent="op('mail.domain.set', { domain: d.name, catchAll: catchAll || null })"
          >
            <div class="cr-field">
              <label class="cr-field__label" for="catch-all">Mail for unknown addresses</label>
              <select id="catch-all" v-model="catchAll" class="cr-select">
                <option value="">Refuse it</option>
                <option v-for="b in live" :key="b.id" :value="b.address">
                  Goes to {{ b.address }}
                </option>
              </select>
            </div>
            <div><CrButton type="submit">Save</CrButton></div>
          </form>
        </CrCard>

        <CrCard v-if="projects.length" title="Let a project send mail">
          <form
            class="cr-card__section cr-stack"
            @submit.prevent="
              op('mail.project.connect', {
                projectId: sender.projectId,
                environment: sender.environment,
                address: `${sender.name.trim().toLowerCase()}@${d.name}`,
              })
            "
          >
            <div class="cr-field">
              <label class="cr-field__label" for="sender-project">Project</label>
              <select id="sender-project" v-model="sender.projectId" class="cr-select">
                <option v-for="p in projects" :key="p.id" :value="p.id">{{ p.name }}</option>
              </select>
            </div>
            <div class="cr-field">
              <label class="cr-field__label" for="sender-env">Environment</label>
              <select id="sender-env" v-model="sender.environment" class="cr-select">
                <option value="production">Production</option>
                <option value="preview">Previews</option>
              </select>
            </div>
            <div class="cr-field">
              <label class="cr-field__label" for="sender-name">Sends as</label>
              <div class="cr-inline">
                <input
                  id="sender-name"
                  v-model="sender.name"
                  class="cr-input"
                  placeholder="shop"
                  maxlength="64"
                  autocomplete="off"
                  required
                />
                <span class="cr-text-secondary">@{{ d.name }}</span>
              </div>
              <div class="cr-field__help">
                A new address. Its login goes into the project's variables as SMTP_HOST,
                SMTP_USERNAME and so on, for the next deploy.
              </div>
            </div>
            <div class="cr-inline">
              <CrButton type="submit">Connect</CrButton>
              <CrButton
                v-if="live.some((b) => b.projectId === sender.projectId)"
                variant="plain"
                @click="op('mail.project.disconnect', { projectId: sender.projectId })"
                >Disconnect</CrButton
              >
            </div>
          </form>
        </CrCard>

        <CrCard title="Settings for mail apps">
          <div class="cr-card__section cr-stack cr-text-sm">
            <div v-if="d.webmail">
              Webmail:
              <a :href="`https://${d.hostname}`" target="_blank" rel="noopener"
                >https://{{ d.hostname }}</a
              >
            </div>
            <div>User name: the full address</div>
            <div>
              Incoming (IMAP): <code class="cr-mono">{{ d.hostname }}</code>, port 993, SSL/TLS
            </div>
            <div>
              Incoming (POP3): <code class="cr-mono">{{ d.hostname }}</code>, port 995, SSL/TLS
            </div>
            <div>
              Outgoing (SMTP): <code class="cr-mono">{{ d.hostname }}</code>, port 465, SSL/TLS, or
              port 587, STARTTLS
            </div>
          </div>
        </CrCard>

        <CrCard v-if="!live.length" title="Remove this domain">
          <div class="cr-card__section cr-stack">
            <p class="cr-text-secondary" style="margin: 0">
              Takes the domain off the mail server.<template v-if="deleted.length">
                Its {{ deleted.length }} deleted mailboxes lose their mail now.</template
              >
            </p>
            <div>
              <CrButton
                variant="critical"
                @click="twice('remove', () => op('mail.domain.remove', { domain: d.name }))"
                >{{ asked === 'remove' ? 'Click again to remove' : 'Remove domain' }}</CrButton
              >
            </div>
          </div>
        </CrCard>
      </div>
    </div>
  </AppLayout>
</template>
