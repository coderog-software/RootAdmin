import { UserSchema } from '#database/schema'
import hash from '@adonisjs/core/services/hash'
import { compose } from '@adonisjs/core/helpers'
import { withAuthFinder } from '@adonisjs/auth/mixins/lucid'
import { DbAccessTokensProvider } from '@adonisjs/auth/access_tokens'
import { hasRole, type Role } from '#app/access'

export default class User extends compose(UserSchema, withAuthFinder(hash)) {
  /** API tokens (people) and agent credentials. Stored hashed; shown once. */
  static accessTokens = DbAccessTokensProvider.forModel(User, {
    prefix: 'ra_',
    table: 'auth_access_tokens',
    type: 'api_token',
    tokenSecretLength: 40,
  })

  get initials() {
    const [first, last] = this.fullName ? this.fullName.split(' ') : this.email.split('@')
    if (first && last) {
      return `${first.charAt(0)}${last.charAt(0)}`.toUpperCase()
    }

    return `${first.slice(0, 2)}`.toUpperCase()
  }

  get isAgent() {
    return this.kind === 'agent'
  }

  get mfaEnabled() {
    return Boolean(this.mfaEnabledAt)
  }

  /** A hosting customer's person (M17): the portal only, their customer's projects only. */
  get isCustomer() {
    return Boolean(this.customerId)
  }

  /** A reseller's person (M17): their reseller's customers, packages and brand only. */
  get isReseller() {
    return Boolean(this.resellerId)
  }

  /** Customer or reseller people: outside the provider's staff, default deny. */
  get isTenant() {
    return this.isCustomer || this.isReseller
  }

  /** Where this person lands after signing in. */
  get homeRoute() {
    if (this.isCustomer) return 'portal.index'
    if (this.isReseller) return 'reseller.index'
    return 'overview'
  }

  /** People who may sign in to the web UI. */
  get canSignIn() {
    return this.kind === 'human' && !this.disabledAt
  }

  can(min: Role) {
    return !this.disabledAt && hasRole(this.role, min)
  }
}
