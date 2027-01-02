import { LoginLinkSchema } from '#database/schema'

/** One-click sign-in from a billing system (M17 part 4). Only the token's hash is kept. */
export default class LoginLink extends LoginLinkSchema {
  static table = 'login_links'
}
