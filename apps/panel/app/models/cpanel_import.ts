import { randomUUID } from 'node:crypto'
import { beforeCreate } from '@adonisjs/lucid/orm'
import app from '@adonisjs/core/services/app'
import { CpanelImportSchema } from '#database/schema'

/** An uploaded cPanel backup waiting to be imported (M18). */
export default class CpanelImport extends CpanelImportSchema {
  static table = 'cpanel_imports'
  static selfAssignPrimaryKey = true

  @beforeCreate()
  static assignId(row: CpanelImport) {
    row.id ??= randomUUID()
  }

  /** Where the archive is kept; tmp/imports, never inside public/. */
  static pathFor(id: string) {
    return app.makePath('tmp', 'imports', `${id}.tar.gz`)
  }

  get archivePath() {
    return CpanelImport.pathFor(this.id)
  }
}
