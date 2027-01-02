import { BaseSchema } from '@adonisjs/lucid/schema'

/** M15 part 5: a person's identity at the single sign-on provider ("issuer|subject"). */
export default class extends BaseSchema {
  async up() {
    this.schema.alterTable('users', (table) => {
      table.string('sso_subject', 400).nullable().unique()
    })
  }

  async down() {
    this.schema.alterTable('users', (table) => {
      table.dropUnique(['sso_subject'])
      table.dropColumn('sso_subject')
    })
  }
}
