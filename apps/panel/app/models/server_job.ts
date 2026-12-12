import { randomUUID } from 'node:crypto'
import { beforeCreate } from '@adonisjs/lucid/orm'
import { ServerJobSchema } from '#database/schema'

export default class ServerJob extends ServerJobSchema {
  static table = 'server_jobs'
  static selfAssignPrimaryKey = true

  @beforeCreate()
  static assignId(job: ServerJob) {
    job.id ??= randomUUID()
  }
}
