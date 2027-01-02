import { createReadStream, createWriteStream } from 'node:fs'
import { access, readFile, rename, rm } from 'node:fs/promises'
import { pipeline } from 'node:stream/promises'
import { createGunzip } from 'node:zlib'
import { BaseCommand, flags } from '@adonisjs/core/ace'
import type { CommandOptions } from '@adonisjs/core/types/ace'
import { RabDecrypt } from '#services/rab'

/**
 * Decrypts a RootAdmin backup file (.rab) offline. For a panel backup the
 * result is the SQLite database: stop the panel, put it in place of
 * tmp/db.sqlite3 and start the panel with the same APP_KEY.
 */
export default class BackupDecrypt extends BaseCommand {
  static commandName = 'backup:decrypt'
  static description = 'Decrypt a RootAdmin backup file (.rab) with its target key'
  static options: CommandOptions = { startApp: false };

  @flags.string({ description: 'Encrypted backup file (.rab)', required: true })
  declare in: string

  @flags.string({
    description: 'Where to write the decrypted file (must not exist)',
    required: true,
  })
  declare out: string

  @flags.string({
    description: "File holding the target's key (Backups > Show key)",
    required: true,
  })
  declare keyFile: string

  @flags.boolean({ description: 'Keep it gzipped instead of unpacking it', default: false })
  declare keepGzip: boolean

  async run() {
    const text = await readFile(this.keyFile, 'utf8')
    const key = Buffer.from(text.trim(), 'base64')
    if (key.length !== 32) {
      this.logger.error('The key file must hold the 32-byte base64 key shown by "Show key"')
      this.exitCode = 1
      return
    }
    if (
      await access(this.out).then(
        () => true,
        () => false
      )
    ) {
      this.logger.error(`${this.out} already exists`)
      this.exitCode = 1
      return
    }
    const tmp = `${this.out}.part`
    try {
      const steps = [createReadStream(this.in), new RabDecrypt(key)] as NodeJS.ReadWriteStream[]
      if (!this.keepGzip) steps.push(createGunzip())
      await pipeline([...steps, createWriteStream(tmp, { flags: 'wx', mode: 0o600 })] as never)
      await rename(tmp, this.out)
      this.logger.success(`Decrypted to ${this.out}`)
    } catch (error) {
      await rm(tmp, { force: true })
      this.logger.error((error as Error).message)
      this.exitCode = 1
    }
  }
}
