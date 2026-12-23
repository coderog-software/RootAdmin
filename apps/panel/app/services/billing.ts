import { createHash, randomBytes } from 'node:crypto'
import { DateTime } from 'luxon'
import db from '@adonisjs/lucid/services/db'
import env from '#start/env'
import Customer from '#models/customer'
import Reseller from '#models/reseller'
import User from '#models/user'
import LoginLink from '#models/login_link'

/**
 * Billing system accounts (M17 part 4, WHMCS). A billing system names an
 * account by its own reference (e.g. "whmcs:42", the WHMCS service id): a
 * provider-owned customer, or a reseller. Each account has one person who
 * signs in, created with the account and named by its email.
 */

export type AccountKind = 'customer' | 'reseller'
export type Account =
  { kind: 'customer'; record: Customer } | { kind: 'reseller'; record: Reseller }

export const REF_PATTERN = /^[A-Za-z0-9._:-]+$/

export const LOGIN_LINK_TTL_SECONDS = 60

/** The account a billing reference names. Only the provider's own customers. */
export async function findAccount(ref: string): Promise<Account | null> {
  const customer = await Customer.query()
    .where('external_ref', ref)
    .whereNull('reseller_id')
    .first()
  if (customer) return { kind: 'customer', record: customer }
  const reseller = await Reseller.query().where('external_ref', ref).first()
  return reseller ? { kind: 'reseller', record: reseller } : null
}

export async function getAccount(ref: string) {
  const account = await findAccount(ref)
  if (!account) throw new Error(`No account has the billing reference ${ref}`)
  return account
}

/** People who sign in to the account, oldest first. */
export function peopleOf(account: Account) {
  return User.query()
    .where(account.kind === 'customer' ? 'customer_id' : 'reseller_id', account.record.id)
    .orderBy('id', 'asc')
}

/** The account's main person: the one with the account's email, else the oldest. */
export async function personOf(account: Account) {
  const people = await peopleOf(account)
  const email = account.record.email?.toLowerCase()
  return people.find((p) => p.email === email) ?? people[0] ?? null
}

/** A password nobody knows, for a person who signs in by link until they set one. */
export function unusablePassword() {
  return randomBytes(32).toString('base64url')
}

export const hashToken = (token: string) => createHash('sha256').update(token).digest('hex')

/** A sign-in link for the account's person: works once, for 60 seconds. */
export async function issueLoginLink(account: Account, createdById: number) {
  if (account.record.status === 'terminated') throw new Error('This account was terminated')
  const person = await personOf(account)
  if (!person || !person.canSignIn) throw new Error('This account has no person who can sign in')
  const token = randomBytes(32).toString('base64url')
  const expiresAt = DateTime.now().plus({ seconds: LOGIN_LINK_TTL_SECONDS })
  await LoginLink.create({
    userId: person.id,
    tokenHash: hashToken(token),
    createdById,
    expiresAt,
  })
  // Old links are useless after a minute; keep the table small.
  await LoginLink.query()
    .where('expires_at', '<', DateTime.now().minus({ days: 1 }).toSQL()!)
    .delete()
  const base = env.get('APP_URL').replace(/\/+$/, '')
  return { url: `${base}/login/link/${token}`, expiresAt: expiresAt.toISO()!, email: person.email }
}

/**
 * Uses a link up: marks it used in one conditional update, so two requests
 * racing with the same token cannot both sign in. Returns the person or null.
 */
export async function consumeLoginLink(token: string) {
  if (!/^[A-Za-z0-9_-]{20,100}$/.test(token)) return null
  const now = DateTime.now()
  const hash = hashToken(token)
  const updated = await db
    .from('login_links')
    .where('token_hash', hash)
    .whereNull('used_at')
    .where('expires_at', '>', now.toSQL()!)
    .update({ used_at: now.toSQL() })
  if (!Number(Array.isArray(updated) ? updated[0] : updated)) return null
  const link = await LoginLink.findBy('token_hash', hash)
  const user = link ? await User.find(link.userId) : null
  if (!user || !user.canSignIn || !user.isTenant) return null
  const record = user.customerId
    ? await Customer.find(user.customerId)
    : await Reseller.find(user.resellerId!)
  if (!record || record.status === 'terminated') return null
  return user
}
