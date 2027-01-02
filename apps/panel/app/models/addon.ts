import { randomUUID } from 'node:crypto'
import encryption from '@adonisjs/core/services/encryption'
import { beforeCreate } from '@adonisjs/lucid/orm'
import { AddonSchema } from '#database/schema'

/** Credentials generated for an add-on. Which fields are set depends on the kind. */
export type AddonSecrets = {
  password?: string
  rootPassword?: string
  accessKey?: string
  secretKey?: string
  adminToken?: string
  rpcSecret?: string
}

export default class Addon extends AddonSchema {
  static table = 'addons'
  static selfAssignPrimaryKey = true

  @beforeCreate()
  static assignId(addon: Addon) {
    addon.id ??= randomUUID()
  }

  setSecrets(secrets: AddonSecrets) {
    this.secrets = encryption.encrypt(secrets)
  }

  revealSecrets(): AddonSecrets {
    return encryption.decrypt<AddonSecrets>(this.secrets) ?? {}
  }
}
