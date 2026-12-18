import env from '#start/env'
import type { AddonKind } from '#services/addons'

/**
 * The template catalogue (M18). Built into the panel: nothing is fetched from
 * a remote index, so what can be deployed changes only with a RootAdmin
 * release. Starters live in this repository's templates/ folder (tested by
 * the agent's detection tests); a few point at a framework's own official
 * skeleton. Set CATALOGUE_REPO_URL to use a fork or a mirror of RootAdmin.
 */

export type TemplateEnv =
  | { key: string; value: string }
  /** 32 random bytes, hex: a fresh secret per deploy. */
  | { key: string; generate: 'hex32' }
  /** Laravel's APP_KEY format: base64: and 32 random bytes. */
  | { key: string; generate: 'laravel-key' }

export type Template = {
  id: string
  name: string
  description: string
  category: 'Starters' | 'Frameworks'
  /** Two letters shown on the tile; no remote logos. */
  mark: string
  /** null = this repository (templates/<id>). */
  repoUrl: string | null
  branch: string | null
  rootDir: string
  healthPath?: string
  addons: { kind: AddonKind; prefix?: string }[]
  env: TemplateEnv[]
  docsUrl: string
}

const DEFAULT_REPO = 'https://github.com/coderog-software/RootAdmin'

export const TEMPLATES: Template[] = [
  {
    id: 'static',
    name: 'Static site',
    description: 'Plain HTML and CSS served by Caddy. The smallest thing you can deploy.',
    category: 'Starters',
    mark: 'HT',
    repoUrl: null,
    branch: null,
    rootDir: 'templates/static',
    addons: [],
    env: [],
    docsUrl: 'https://developer.mozilla.org/docs/Learn/HTML',
  },
  {
    id: 'node',
    name: 'Node.js',
    description: 'A Node.js HTTP server with no dependencies and a health check.',
    category: 'Starters',
    mark: 'JS',
    repoUrl: null,
    branch: null,
    rootDir: 'templates/node',
    healthPath: '/health',
    addons: [],
    env: [],
    docsUrl: 'https://nodejs.org/docs/latest/api/http.html',
  },
  {
    id: 'node-postgres',
    name: 'Node.js and PostgreSQL',
    description: 'A Node.js server with a PostgreSQL add-on, connected through DATABASE_URL.',
    category: 'Starters',
    mark: 'PG',
    repoUrl: null,
    branch: null,
    rootDir: 'templates/node-postgres',
    healthPath: '/health',
    addons: [{ kind: 'postgres' }],
    env: [],
    docsUrl: 'https://github.com/porsager/postgres',
  },
  {
    id: 'nextjs',
    name: 'Next.js',
    description: 'A minimal Next.js app with the App Router.',
    category: 'Frameworks',
    mark: 'NX',
    repoUrl: null,
    branch: null,
    rootDir: 'templates/nextjs',
    addons: [],
    env: [{ key: 'NEXT_TELEMETRY_DISABLED', value: '1' }],
    docsUrl: 'https://nextjs.org/docs',
  },
  {
    id: 'vite-react',
    name: 'React (Vite)',
    description: 'A React app built with Vite and served as static files.',
    category: 'Frameworks',
    mark: 'RE',
    repoUrl: null,
    branch: null,
    rootDir: 'templates/vite-react',
    addons: [],
    env: [],
    docsUrl: 'https://vite.dev/guide/',
  },
  {
    id: 'php',
    name: 'PHP',
    description: 'A single PHP page served by FrankenPHP.',
    category: 'Starters',
    mark: 'PH',
    repoUrl: null,
    branch: null,
    rootDir: 'templates/php',
    addons: [],
    env: [],
    docsUrl: 'https://frankenphp.dev/docs/',
  },
  {
    id: 'laravel',
    name: 'Laravel',
    description:
      "Laravel's official skeleton with a PostgreSQL add-on. Sessions in cookies and cache in files, so the first page needs no migrations.",
    category: 'Frameworks',
    mark: 'LA',
    repoUrl: 'https://github.com/laravel/laravel',
    branch: '13.x',
    rootDir: '',
    healthPath: '/up',
    addons: [{ kind: 'postgres' }],
    env: [
      { key: 'APP_KEY', generate: 'laravel-key' },
      { key: 'APP_ENV', value: 'production' },
      { key: 'APP_DEBUG', value: 'false' },
      { key: 'LOG_CHANNEL', value: 'stderr' },
      { key: 'DB_CONNECTION', value: 'pgsql' },
      // Filled from the linked add-on at each deploy (see deploys.envFor).
      { key: 'DB_URL', value: '${link:DATABASE_URL}' },
      { key: 'SESSION_DRIVER', value: 'cookie' },
      { key: 'CACHE_STORE', value: 'file' },
      { key: 'QUEUE_CONNECTION', value: 'sync' },
    ],
    docsUrl: 'https://laravel.com/docs',
  },
]

export function findTemplate(id: string) {
  return TEMPLATES.find((t) => t.id === id) ?? null
}

/** Where a template's code comes from. */
export function sourceOf(t: Template) {
  return {
    repoUrl: t.repoUrl ?? env.get('CATALOGUE_REPO_URL') ?? DEFAULT_REPO,
    branch: t.branch ?? env.get('CATALOGUE_BRANCH') ?? 'main',
    rootDir: t.rootDir,
  }
}

/** What the catalogue page and API show. */
export function describeTemplate(t: Template) {
  return {
    id: t.id,
    name: t.name,
    description: t.description,
    category: t.category,
    mark: t.mark,
    ...sourceOf(t),
    healthPath: t.healthPath ?? null,
    addons: t.addons.map((a) => a.kind),
    variables: t.env.map((e) => e.key),
    docsUrl: t.docsUrl,
  }
}
