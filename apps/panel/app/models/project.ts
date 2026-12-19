import { randomBytes, randomUUID } from 'node:crypto'
import encryption from '@adonisjs/core/services/encryption'
import { beforeCreate } from '@adonisjs/lucid/orm'
import { ProjectSchema } from '#database/schema'

export default class Project extends ProjectSchema {
  static table = 'projects'
  static selfAssignPrimaryKey = true

  @beforeCreate()
  static assignId(project: Project) {
    project.id ??= randomUUID()
  }

  /** New random webhook secret, stored encrypted. Returns the plain value. */
  rotateWebhookSecret(): string {
    const secret = randomBytes(24).toString('base64url')
    this.webhookSecret = encryption.encrypt(secret)
    return secret
  }

  revealWebhookSecret(): string | null {
    return encryption.decrypt<string>(this.webhookSecret)
  }

  setGitToken(token: string | null) {
    this.gitToken = token ? encryption.encrypt(token) : null
  }

  revealGitToken(): string | null {
    return this.gitToken ? encryption.decrypt<string>(this.gitToken) : null
  }
}
