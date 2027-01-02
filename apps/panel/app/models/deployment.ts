import { randomUUID } from 'node:crypto'
import { beforeCreate } from '@adonisjs/lucid/orm'
import { DeploymentSchema } from '#database/schema'

export default class Deployment extends DeploymentSchema {
  static table = 'deployments'
  static selfAssignPrimaryKey = true

  @beforeCreate()
  static assignId(deployment: Deployment) {
    deployment.id ??= randomUUID()
  }
}
