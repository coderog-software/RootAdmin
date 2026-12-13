<script setup lang="ts">
import { reactive, ref } from 'vue'
import { Head, router } from '@inertiajs/vue3'
import { CrBadge, CrBanner, CrButton, CrCard } from '@rootadmin/ui'
import { urlFor } from '~/client'
import SettingsLayout from '~/layouts/settings_layout.vue'

type Role = 'viewer' | 'member' | 'admin'
const props = defineProps<{
  config: {
    enabled: boolean
    issuer: string
    clientId: string
    hasSecret: boolean
    label: string
    allowedDomains: string[]
    autoCreate: boolean
    defaultRole: Role
    groupsClaim: string
    roleMap: { group: string; role: Role }[]
    trustEmail: boolean
    enforce: boolean
  }
  redirectUri: string
  linkedUsers: number
  isOwner: boolean
}>()

const c = props.config
const form = reactive({
  enabled: c.enabled,
  issuer: c.issuer,
  clientId: c.clientId,
  clientSecret: '',
  clearSecret: false,
  label: c.label,
  domains: c.allowedDomains.join('\n'),
  autoCreate: c.autoCreate,
  defaultRole: c.defaultRole,
  groupsClaim: c.groupsClaim,
  roleMap: c.roleMap.map((m) => `${m.group} = ${m.role}`).join('\n'),
  trustEmail: c.trustEmail,
  enforce: c.enforce,
})
const mapError = ref('')

const ROLES = ['viewer', 'member', 'admin'] as const
const lines = (s: string) =>
  s
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean)

function save() {
  const roleMap: { group: string; role: Role }[] = []
  for (const line of lines(form.roleMap)) {
    const i = line.lastIndexOf('=')
    const group = line.slice(0, i).trim()
    const role = line.slice(i + 1).trim() as Role
    if (i < 1 || !group || !ROLES.includes(role)) {
      mapError.value = `"${line}" should look like: group-name = viewer, member or admin`
      return
    }
    roleMap.push({ group, role })
  }
  mapError.value = ''
  router.post(urlFor('operations.store'), {
    name: 'sso.oidc.set',
    input: {
      enabled: form.enabled,
      issuer: form.issuer.trim(),
      clientId: form.clientId.trim(),
      clientSecret: form.clientSecret.trim() || undefined,
      clearSecret: form.clearSecret || undefined,
      label: form.label.trim() || undefined,
      allowedDomains: lines(form.domains).map((d) => d.toLowerCase()),
      autoCreate: form.autoCreate,
      defaultRole: form.defaultRole,
      groupsClaim: form.groupsClaim.trim(),
      roleMap,
      trustEmail: form.trustEmail,
      enforce: form.enforce,
    },
  })
}

const copied = ref(false)
async function copy() {
  await navigator.clipboard.writeText(props.redirectUri)
  copied.value = true
  setTimeout(() => (copied.value = false), 1500)
}
</script>

<template>
  <Head title="Single sign-on" />
  <SettingsLayout title="Settings" description="Your account, security and access.">
    <CrCard title="Single sign-on">
      <template #actions>
        <CrBadge :tone="config.enabled ? 'success' : undefined">{{
          config.enabled ? (config.enforce ? 'On, required' : 'On') : 'Off'
        }}</CrBadge>
      </template>
      <div class="cr-stack">
        <p class="cr-text-secondary" style="margin: 0">
          Let your team sign in with the identity provider you already use, such as Google
          Workspace, Microsoft Entra ID, Okta, Keycloak or Authentik (any OpenID Connect provider).
          {{ linkedUsers }} {{ linkedUsers === 1 ? 'person has' : 'people have' }} signed in this
          way.
        </p>

        <div>
          <div class="cr-field__label">Redirect URI to register at the provider</div>
          <pre class="ra-secret">{{ redirectUri }}</pre>
          <CrButton size="sm" icon="copy" @click="copy">{{ copied ? 'Copied' : 'Copy' }}</CrButton>
        </div>

        <form class="cr-stack" @submit.prevent="save">
          <label class="cr-switch">
            <input v-model="form.enabled" type="checkbox" />
            <span
              >Show "Sign in with {{ form.label || 'single sign-on' }}" on the sign-in page</span
            >
          </label>

          <div class="ra-protect-grid">
            <div class="cr-field">
              <label class="cr-field__label" for="sso-issuer">Issuer URL</label>
              <input
                id="sso-issuer"
                v-model="form.issuer"
                class="cr-input"
                placeholder="https://accounts.google.com"
                autocomplete="off"
                required
              />
              <div class="cr-field__help">
                Checked against its discovery document when you save.
              </div>
            </div>
            <div class="cr-field">
              <label class="cr-field__label" for="sso-label">Button label</label>
              <input id="sso-label" v-model="form.label" class="cr-input" maxlength="40" />
            </div>
            <div class="cr-field">
              <label class="cr-field__label" for="sso-client">Client id</label>
              <input
                id="sso-client"
                v-model="form.clientId"
                class="cr-input"
                autocomplete="off"
                required
              />
            </div>
            <div class="cr-field">
              <label class="cr-field__label" for="sso-secret">Client secret</label>
              <input
                id="sso-secret"
                v-model="form.clientSecret"
                class="cr-input"
                type="password"
                autocomplete="new-password"
                :placeholder="
                  config.hasSecret ? 'Saved. Type to replace it' : 'Leave empty for a public client'
                "
              />
              <label v-if="config.hasSecret" class="cr-switch" style="margin-top: 6px">
                <input v-model="form.clearSecret" type="checkbox" />
                <span>Remove the saved secret</span>
              </label>
            </div>
          </div>

          <div class="cr-field">
            <label class="cr-field__label" for="sso-domains">Allowed email domains</label>
            <textarea
              id="sso-domains"
              v-model="form.domains"
              class="cr-input cr-mono"
              rows="2"
              placeholder="example.com"
            />
            <div class="cr-field__help">
              One per line. Empty allows any domain the provider signs in.
            </div>
          </div>

          <label class="cr-switch">
            <input v-model="form.autoCreate" type="checkbox" />
            <span>Create an account the first time someone signs in</span>
          </label>
          <div v-if="form.autoCreate" class="cr-field">
            <label class="cr-field__label" for="sso-role">Role for new accounts</label>
            <select id="sso-role" v-model="form.defaultRole" class="cr-select">
              <option v-for="r in ROLES" :key="r" :value="r">{{ r }}</option>
            </select>
          </div>
          <p v-if="!form.autoCreate" class="cr-text-secondary cr-text-sm" style="margin: 0">
            Without it, people need an invite first. Their account is linked when they sign in with
            a verified email that matches.
          </p>

          <details>
            <summary class="cr-text-sm">Roles from provider groups</summary>
            <div class="cr-stack" style="margin-top: 8px">
              <div class="cr-field">
                <label class="cr-field__label" for="sso-claim">Groups claim</label>
                <input id="sso-claim" v-model="form.groupsClaim" class="cr-input cr-mono" />
              </div>
              <div class="cr-field">
                <label class="cr-field__label" for="sso-map">Group to role</label>
                <textarea
                  id="sso-map"
                  v-model="form.roleMap"
                  class="cr-input cr-mono"
                  rows="3"
                  placeholder="platform-admins = admin&#10;developers = member"
                />
                <div class="cr-field__help">
                  First match wins, at every sign-in. Owners are never changed.
                </div>
                <p v-if="mapError" class="cr-field__error">{{ mapError }}</p>
              </div>
            </div>
          </details>

          <label class="cr-switch">
            <input v-model="form.trustEmail" type="checkbox" />
            <span>Trust emails the provider does not mark as verified (Microsoft Entra ID)</span>
          </label>

          <label class="cr-switch">
            <input v-model="form.enforce" type="checkbox" :disabled="!isOwner && !config.enforce" />
            <span>Require single sign-on (only owners can still use a password)</span>
          </label>
          <CrBanner v-if="form.enforce" tone="warning">
            Check that sign-in works first, in a private window, before requiring it. Owners keep
            their password as a way back in.
          </CrBanner>

          <div>
            <CrButton type="submit" variant="primary">Check provider and save</CrButton>
          </div>
        </form>
      </div>
    </CrCard>
  </SettingsLayout>
</template>
