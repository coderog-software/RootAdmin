import db from '@adonisjs/lucid/services/db'
import { settings } from '#services/settings'

/**
 * White-label (M17 part 3). The provider names and colours the panel for
 * everyone; a reseller may brand it for its own people and its customers'
 * people. Logos are small raster images (PNG, JPEG or WebP, never SVG, which
 * can carry script), served from their own route with a fixed content type.
 */

export const LOGO_MAX_BYTES = 64 * 1024
const LOGO_TYPES = {
  'image/png': (b: Buffer) =>
    b.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])),
  'image/jpeg': (b: Buffer) => b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff,
  'image/webp': (b: Buffer) =>
    b.subarray(0, 4).toString('latin1') === 'RIFF' &&
    b.subarray(8, 12).toString('latin1') === 'WEBP',
} as const
export type LogoType = keyof typeof LOGO_TYPES

export const COLOR_PATTERN = /^#[0-9a-fA-F]{6}$/

/**
 * Read a logo sent as a data URL. Its bytes must match the type it claims,
 * so a file cannot pass as an image of another kind.
 */
export function parseLogo(dataUrl: string): { type: LogoType; base64: string } {
  const match = /^data:(image\/(?:png|jpeg|webp));base64,([A-Za-z0-9+/]+={0,2})$/.exec(dataUrl)
  if (!match) throw new Error('The logo must be a PNG, JPEG or WebP image')
  const type = match[1] as LogoType
  const bytes = Buffer.from(match[2], 'base64')
  if (bytes.length > LOGO_MAX_BYTES) throw new Error('The logo must be 64 KB or smaller')
  if (!LOGO_TYPES[type](bytes)) throw new Error('The logo file is not the image type it claims')
  return { type, base64: bytes.toString('base64') }
}

export interface PanelBrand {
  name: string
  color: string | null
  supportEmail: string | null
  supportUrl: string | null
  /** Changes with each new logo, so browsers fetch it again. */
  logoVersion: string | null
}

export const DEFAULT_BRAND: PanelBrand = {
  name: 'RootAdmin',
  color: null,
  supportEmail: null,
  supportUrl: null,
  logoVersion: null,
}

export const panelBrand = () => settings.get<PanelBrand>('brand', DEFAULT_BRAND)
export const panelLogo = () =>
  settings.get<{ type: LogoType; base64: string } | null>('brand.logo', null)

/** What the UI shows: a name, a two-letter mark, a colour, a logo URL and support contacts. */
export type Brand = {
  name: string
  mark: string
  color: string | null
  logoUrl: string | null
  supportEmail: string | null
  supportUrl: string | null
}

function mark(name: string) {
  if (name === DEFAULT_BRAND.name) return 'RA'
  const words = name.trim().split(/\s+/).filter(Boolean)
  const letters = words.length > 1 ? words[0][0] + words[1][0] : name.slice(0, 2)
  return letters.toUpperCase() || 'RA'
}

/**
 * The brand a person sees: their reseller's (directly, or through their
 * customer), with the provider's for anything the reseller left empty.
 */
export async function brandFor(owner: {
  customerId?: string | null
  resellerId?: string | null
}): Promise<Brand> {
  const base = await panelBrand()
  let resellerId = owner.resellerId ?? null
  if (!resellerId && owner.customerId) {
    const row = await db
      .from('customers')
      .where('id', owner.customerId)
      .select('reseller_id')
      .first()
    resellerId = row?.reseller_id ?? null
  }
  const brand: Brand = {
    name: base.name,
    mark: mark(base.name),
    color: base.color,
    logoUrl: base.logoVersion ? `/brand/logo?v=${base.logoVersion}` : null,
    supportEmail: base.supportEmail,
    supportUrl: base.supportUrl,
  }
  if (!resellerId) return brand
  const r = await db
    .from('resellers')
    .where('id', resellerId)
    .select(
      'brand_name',
      'brand_color',
      'brand_logo_type',
      'support_email',
      'support_url',
      'updated_at'
    )
    .first()
  if (!r) return brand
  if (r.brand_name) {
    brand.name = r.brand_name
    brand.mark = mark(r.brand_name)
    // A reseller that names itself does not show the provider's logo.
    brand.logoUrl = null
  }
  if (r.brand_color) brand.color = r.brand_color
  if (r.brand_logo_type) {
    const version = new Date(r.updated_at).getTime().toString(36)
    brand.logoUrl = `/brand/logo/${resellerId}?v=${version}`
  }
  if (r.support_email || r.support_url) {
    brand.supportEmail = r.support_email ?? null
    brand.supportUrl = r.support_url ?? null
  }
  return brand
}
