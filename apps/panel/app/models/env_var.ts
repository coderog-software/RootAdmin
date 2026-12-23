import encryption from '@adonisjs/core/services/encryption'
import { EnvVarSchema } from '#database/schema'

export default class EnvVar extends EnvVarSchema {
  static table = 'env_vars'

  setValue(value: string) {
    this.value = encryption.encrypt(value)
  }

  revealValue(): string {
    return encryption.decrypt<string>(this.value) ?? ''
  }
}
