import env from '#start/env'
import type User from '#models/user'

/** The password test users are created with, for signIn(). */
export const PASSWORD = 'a-long-passphrase-for-tests'

const base = () => `http://${env.get('HOST')}:${env.get('PORT')}`

/** Signs in through the real login form and returns a small fetch wrapper. */
export async function signIn(user: User) {
  const jar = new Map<string, string>()
  const keep = (res: Response) => {
    for (const c of res.headers.getSetCookie()) {
      const [pair] = c.split(';')
      const i = pair.indexOf('=')
      jar.set(pair.slice(0, i), pair.slice(i + 1))
    }
  }
  const cookie = () => [...jar].map(([k, v]) => `${k}=${v}`).join('; ')
  const xsrf = () => decodeURIComponent(jar.get('XSRF-TOKEN') ?? '')
  keep(await fetch(`${base()}/login`, { redirect: 'manual' }))
  const login = await fetch(`${base()}/login`, {
    method: 'POST',
    redirect: 'manual',
    headers: {
      'Content-Type': 'application/json',
      'Cookie': cookie(),
      'X-XSRF-TOKEN': xsrf(),
    },
    body: JSON.stringify({ email: user.email, password: PASSWORD }),
  })
  keep(login)
  if (login.status !== 302) throw new Error(`login ${login.status}`)
  return async (
    method: string,
    path: string,
    body?: unknown,
    extra: Record<string, string> = {}
  ) => {
    const res = await fetch(`${base()}${path}`, {
      method,
      redirect: 'manual',
      headers: {
        'Accept': 'application/json',
        'Cookie': cookie(),
        'X-XSRF-TOKEN': xsrf(),
        ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
        ...extra,
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    })
    keep(res)
    const text = await res.text()
    let json: any = null
    try {
      json = text ? JSON.parse(text) : null
    } catch {
      json = text
    }
    return { status: res.status, body: json }
  }
}

/** The Inertia page object (component and props) embedded in a full HTML response. */
export function pageFrom(html: string): { component: string; props: Record<string, any> } {
  const script = html.match(/<script[^>]*data-page[^>]*>([\s\S]*?)<\/script>/)
  if (script) return JSON.parse(script[1])
  const attr = html.match(/data-page="([^"]*)"/)
  if (!attr) throw new Error('No Inertia page in the response')
  const text = attr[1]
    .replaceAll('&quot;', '"')
    .replaceAll('&#39;', "'")
    .replaceAll('&lt;', '<')
    .replaceAll('&gt;', '>')
    .replaceAll('&amp;', '&')
  return JSON.parse(text)
}
