import vine from '@vinejs/vine'
import User from '#models/user'
import { defineOperation } from '#app/operations/registry'
import {
  SSO_ROLES,
  type SsoRole,
  checkProviderUrl,
  discover,
  redirectUri,
  saveSsoConfig,
  sealSecret,
  ssoConfig,
} from '#services/oidc'

/** Security centre, part 5 (M15): single sign-on with OpenID Connect. */

const DOMAIN = /^(?=.{1,253}$)([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/

defineOperation({
  name: 'sso.oidc.set',
  version: 1,
  title: 'Configure single sign-on',
  description:
    'Lets people sign in with an OpenID Connect provider (Google, Microsoft Entra ID, Okta, Keycloak, Authentik and others). The provider is checked before saving. Enforcing it turns off password sign-in for everyone except owners.',
  scope: 'team:admin',
  minRole: 'admin',
  risk: 'high',
  input: vine.create({
    enabled: vine.boolean(),
    issuer: vine.string().trim().maxLength(300),
    clientId: vine.string().trim().minLength(1).maxLength(300),
    clientSecret: vine.string().trim().maxLength(1000).optional(),
    clearSecret: vine.boolean().optional(),
    label: vine.string().trim().minLength(1).maxLength(40).optional(),
    allowedDomains: vine
      .array(vine.string().trim().toLowerCase().regex(DOMAIN))
      .maxLength(50)
      .optional(),
    autoCreate: vine.boolean().optional(),
    defaultRole: vine.enum(SSO_ROLES).optional(),
    groupsClaim: vine
      .string()
      .trim()
      .regex(/^[A-Za-z0-9_:/.-]{0,100}$/)
      .optional(),
    roleMap: vine
      .array(
        vine.object({
          group: vine.string().trim().minLength(1).maxLength(200),
          role: vine.enum(SSO_ROLES),
        })
      )
      .maxLength(50)
      .optional(),
    trustEmail: vine.boolean().optional(),
    enforce: vine.boolean().optional(),
  }),
  fields: [
    { name: 'enabled', label: 'Single sign-on on', type: 'boolean' },
    { name: 'issuer', label: 'Issuer URL', type: 'text', help: 'e.g. https://accounts.google.com' },
    { name: 'clientId', label: 'Client id', type: 'text' },
    { name: 'clientSecret', label: 'Client secret', type: 'text', optional: true, sensitive: true },
    { name: 'label', label: 'Button label', type: 'text', optional: true },
    {
      name: 'autoCreate',
      label: 'Create accounts on first sign-in',
      type: 'boolean',
      optional: true,
    },
    { name: 'enforce', label: 'Require single sign-on', type: 'boolean', optional: true },
  ],
  idempotent: true,
  maxAttempts: 1,
  async run(
    input: {
      enabled: boolean
      issuer: string
      clientId: string
      clientSecret?: string
      clearSecret?: boolean
      label?: string
      allowedDomains?: string[]
      autoCreate?: boolean
      defaultRole?: SsoRole
      groupsClaim?: string
      roleMap?: { group: string; role: SsoRole }[]
      trustEmail?: boolean
      enforce?: boolean
    },
    ctx
  ) {
    const current = await ssoConfig()
    if (!checkProviderUrl(input.issuer)) throw new Error('The issuer must be an https URL')
    // Check the provider now, so a typo cannot lock people out later.
    const d = await discover(input.issuer, true)
    const enforce = input.enforce ?? current.enforce
    // Turning it on is an owner's call; admins may still edit the rest afterwards.
    const by = ctx.actor.id === null ? null : await User.find(ctx.actor.id)
    if (input.enabled && enforce && !(current.enabled && current.enforce) && by?.role !== 'owner') {
      throw new Error('Only an owner can require single sign-on (owners keep a password way in)')
    }
    const next = {
      enabled: input.enabled,
      issuer: d.issuer,
      clientId: input.clientId,
      clientSecret: input.clientSecret
        ? sealSecret(input.clientSecret)
        : input.clearSecret
          ? null
          : current.clientSecret,
      label: input.label ?? current.label,
      allowedDomains: [...new Set(input.allowedDomains ?? current.allowedDomains)],
      autoCreate: input.autoCreate ?? current.autoCreate,
      defaultRole: input.defaultRole ?? current.defaultRole,
      groupsClaim: input.groupsClaim ?? current.groupsClaim,
      roleMap: input.roleMap ?? current.roleMap,
      trustEmail: input.trustEmail ?? current.trustEmail,
      enforce,
    }
    await saveSsoConfig(next)
    return {
      enabled: next.enabled,
      issuer: next.issuer,
      redirectUri: redirectUri(),
      pkce: d.code_challenge_methods_supported?.includes('S256') ?? 'not advertised',
      enforce: next.enforce,
    }
  },
})
