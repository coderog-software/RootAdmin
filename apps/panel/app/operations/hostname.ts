import vine from '@vinejs/vine'
import { HOSTNAME } from '#services/edge'

/** A DNS hostname rule shared by domain and project operations. */
export default function vineHostname() {
  return vine.string().trim().toLowerCase().maxLength(253).regex(HOSTNAME)
}
