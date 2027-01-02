/**
 * Just enough X.509 to make a self-signed ECDSA P-256 certificate, so the
 * panel needs no openssl and no certificate library (M15 part 6, ADR 0025).
 * Peers pin each other's public key, so no chain or extensions are needed.
 */
import { type X509Certificate, createHash, randomBytes, sign, type KeyObject } from 'node:crypto'

const len = (n: number): Buffer => {
  if (n < 0x80) return Buffer.from([n])
  const bytes: number[] = []
  for (let v = n; v > 0; v >>= 8) bytes.unshift(v & 0xff)
  return Buffer.from([0x80 | bytes.length, ...bytes])
}
const tlv = (tag: number, ...parts: Buffer[]) => {
  const body = Buffer.concat(parts)
  return Buffer.concat([Buffer.from([tag]), len(body.length), body])
}
const seq = (...parts: Buffer[]) => tlv(0x30, ...parts)

function oid(dotted: string): Buffer {
  const arcs = dotted.split('.').map(Number)
  const out = [arcs[0] * 40 + arcs[1]]
  for (const arc of arcs.slice(2)) {
    const b = [arc & 0x7f]
    for (let v = arc >> 7; v > 0; v >>= 7) b.unshift((v & 0x7f) | 0x80)
    out.push(...b)
  }
  return tlv(0x06, Buffer.from(out))
}

function positiveInt(bytes: Buffer): Buffer {
  let b = bytes
  while (b.length > 1 && b[0] === 0 && b[1] < 0x80) b = b.subarray(1)
  return tlv(0x02, b[0] >= 0x80 ? Buffer.concat([Buffer.from([0]), b]) : b)
}

function time(d: Date): Buffer {
  const iso = d.toISOString().replace(/[-:T]/g, '').slice(0, 14) + 'Z' // YYYYMMDDHHMMSSZ
  // RFC 5280: UTCTime through 2049, GeneralizedTime after.
  return d.getUTCFullYear() < 2050
    ? tlv(0x17, Buffer.from(iso.slice(2)))
    : tlv(0x18, Buffer.from(iso))
}

const bool = (v: boolean) => tlv(0x01, Buffer.from([v ? 0xff : 0]))
const octets = (b: Buffer) => tlv(0x04, b)
const extension = (id: string, critical: boolean, value: Buffer) =>
  seq(oid(id), ...(critical ? [bool(true)] : []), octets(value))

const commonName = (cn: string) =>
  seq(tlv(0x31, seq(oid('2.5.4.3'), tlv(0x0c, Buffer.from(cn, 'utf8')))))

const ECDSA_SHA256 = seq(oid('1.2.840.10045.4.3.2'))

/** A self-signed certificate for an ECDSA P-256 key pair, as PEM. */
export function selfSignedCert(opts: {
  privateKey: KeyObject
  publicKey: KeyObject
  commonName: string
  days: number
  now?: Date
}): string {
  const now = opts.now ?? new Date()
  const from = new Date(now.getTime() - 5 * 60_000) // a little clock skew
  const to = new Date(now.getTime() + opts.days * 86_400_000)
  const serial = randomBytes(16)
  serial[0] &= 0x7f
  const name = commonName(opts.commonName)
  const tbs = seq(
    tlv(0xa0, positiveInt(Buffer.from([2]))), // v3
    positiveInt(serial),
    ECDSA_SHA256,
    name,
    seq(time(from), time(to)),
    name,
    opts.publicKey.export({ type: 'spki', format: 'der' })
  )
  const sig = sign('sha256', tbs, { key: opts.privateKey, dsaEncoding: 'der' })
  const der = seq(tbs, ECDSA_SHA256, tlv(0x03, Buffer.from([0]), sig))
  const b64 = der.toString('base64').replace(/(.{64})/g, '$1\n')
  return `-----BEGIN CERTIFICATE-----\n${b64}\n-----END CERTIFICATE-----\n`
}

export interface IssueOptions {
  /** The public key to certify, as SPKI DER. */
  publicKey: Buffer
  commonName: string
  days: number
  /** Signs the certificate. Without issuer, it is self-signed by signingKey. */
  signingKey: KeyObject
  issuer?: { commonName: string }
  ca?: boolean
  /** serverAuth, clientAuth, or neither. */
  usage?: 'server' | 'client'
  /** IPv4 addresses for subjectAltName (servers are reached by IP on the mesh). */
  ips?: string[]
  now?: Date
}

/**
 * A certificate with the X.509 v3 extensions Go's TLS needs to verify a chain:
 * basic constraints, key usage, extended key usage and IP subject names.
 * Used for the private registry's small CA (M16 part 2).
 */
export function issueCert(o: IssueOptions): string {
  const now = o.now ?? new Date()
  const from = new Date(now.getTime() - 5 * 60_000)
  const to = new Date(now.getTime() + o.days * 86_400_000)
  const serial = randomBytes(16)
  serial[0] &= 0x7f
  const exts: Buffer[] = [
    extension('2.5.29.19', true, o.ca ? seq(bool(true)) : seq()),
    // digitalSignature, plus keyCertSign and cRLSign for a CA
    extension(
      '2.5.29.15',
      true,
      o.ca ? tlv(0x03, Buffer.from([1, 0x86])) : tlv(0x03, Buffer.from([7, 0x80]))
    ),
  ]
  if (o.usage) {
    const id = o.usage === 'server' ? '1.3.6.1.5.5.7.3.1' : '1.3.6.1.5.5.7.3.2'
    exts.push(extension('2.5.29.37', false, seq(oid(id))))
  }
  if (o.ips?.length) {
    const names = o.ips.map((ip) => tlv(0x87, Buffer.from(ip.split('.').map(Number))))
    exts.push(extension('2.5.29.17', false, seq(...names)))
  }
  const tbs = seq(
    tlv(0xa0, positiveInt(Buffer.from([2]))),
    positiveInt(serial),
    ECDSA_SHA256,
    commonName(o.issuer?.commonName ?? o.commonName),
    seq(time(from), time(to)),
    commonName(o.commonName),
    o.publicKey,
    tlv(0xa3, seq(...exts))
  )
  const sig = sign('sha256', tbs, { key: o.signingKey, dsaEncoding: 'der' })
  const der = seq(tbs, ECDSA_SHA256, tlv(0x03, Buffer.from([0]), sig))
  const b64 = der.toString('base64').replace(/(.{64})/g, '$1\n')
  return `-----BEGIN CERTIFICATE-----\n${b64}\n-----END CERTIFICATE-----\n`
}

/** The pin peers compare: sha256 of the certificate's public key (SPKI), hex. */
export function spkiPin(cert: X509Certificate): string {
  return createHash('sha256')
    .update(cert.publicKey.export({ type: 'spki', format: 'der' }))
    .digest('hex')
}
