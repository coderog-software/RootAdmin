import { OauthTokenSchema } from '#database/schema'

/** A code, access token or refresh token of a connection. Only its hash is kept. */
export default class OauthToken extends OauthTokenSchema {
  static table = 'oauth_tokens'
}
