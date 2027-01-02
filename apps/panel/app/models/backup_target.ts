import { randomBytes, randomUUID } from 'node:crypto'
import encryption from '@adonisjs/core/services/encryption'
import { beforeCreate } from '@adonisjs/lucid/orm'
import { BackupTargetSchema } from '#database/schema'

export default class BackupTarget extends BackupTargetSchema {
  static table = 'backup_targets'
  static selfAssignPrimaryKey = true

  @beforeCreate()
  static assignId(row: BackupTarget) {
    row.id ??= randomUUID()
  }

  setSecret(secret: string | null) {
    this.secret = secret ? encryption.encrypt(secret) : null
  }

  revealSecret(): string | null {
    return this.secret ? encryption.decrypt<string>(this.secret) : null
  }

  /** A new random 32-byte key for this target's backups (base64). */
  newEncryptionKey() {
    this.encryptionKey = encryption.encrypt(randomBytes(32).toString('base64'))
  }

  revealEncryptionKey(): string {
    return encryption.decrypt<string>(this.encryptionKey) ?? ''
  }
}
