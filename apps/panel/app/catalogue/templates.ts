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
  category: 'Starters' | 'Frameworks' | 'Apps'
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
  /**
   * Set for a ready-made app (M18 part 2): the agent runs its allow-listed
   * image (agent/internal/container/apps.go) instead of building code, and
   * keeps volumePath in a named volume. Keep both lists in step.
   */
  app?: { id: string; image: string; containerPort: number; volumePath: string }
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
  {
    id: 'wordpress',
    name: 'WordPress',
    description:
      'The official WordPress image with a MariaDB add-on. Uploads, themes and plugins are kept in a volume.',
    category: 'Apps',
    mark: 'WP',
    repoUrl: null,
    branch: null,
    rootDir: '',
    addons: [{ kind: 'mariadb' }],
    env: [
      { key: 'WORDPRESS_DB_HOST', value: '${link:DATABASE_URL:hostport}' },
      { key: 'WORDPRESS_DB_USER', value: '${link:DATABASE_URL:user}' },
      { key: 'WORDPRESS_DB_PASSWORD', value: '${link:DATABASE_URL:password}' },
      { key: 'WORDPRESS_DB_NAME', value: '${link:DATABASE_URL:database}' },
    ],
    docsUrl: 'https://wordpress.org/documentation/',
    app: {
      id: 'wordpress',
      image: 'docker.io/library/wordpress:6-php8.4-apache',
      containerPort: 80,
      volumePath: '/var/www/html',
    },
  },
  {
    id: 'ghost',
    name: 'Ghost',
    description:
      'The Ghost publishing platform with a MySQL add-on. Images and themes are kept in a volume.',
    category: 'Apps',
    mark: 'GH',
    repoUrl: null,
    branch: null,
    rootDir: '',
    addons: [{ kind: 'mysql' }],
    env: [
      { key: 'url', value: '${project:url}' },
      { key: 'server__host', value: '0.0.0.0' },
      { key: 'database__client', value: 'mysql' },
      { key: 'database__connection__host', value: '${link:DATABASE_URL:host}' },
      { key: 'database__connection__port', value: '${link:DATABASE_URL:port}' },
      { key: 'database__connection__user', value: '${link:DATABASE_URL:user}' },
      { key: 'database__connection__password', value: '${link:DATABASE_URL:password}' },
      { key: 'database__connection__database', value: '${link:DATABASE_URL:database}' },
    ],
    docsUrl: 'https://ghost.org/docs/',
    app: {
      id: 'ghost',
      image: 'docker.io/library/ghost:6-alpine',
      containerPort: 2368,
      volumePath: '/var/lib/ghost/content',
    },
  },
  {
    id: 'n8n',
    name: 'n8n',
    description:
      'Workflow automation with a PostgreSQL add-on. Telemetry is off; the encryption key is generated per project.',
    category: 'Apps',
    mark: 'N8',
    repoUrl: null,
    branch: null,
    rootDir: '',
    healthPath: '/healthz',
    addons: [{ kind: 'postgres' }],
    env: [
      { key: 'DB_TYPE', value: 'postgresdb' },
      { key: 'DB_POSTGRESDB_HOST', value: '${link:DATABASE_URL:host}' },
      { key: 'DB_POSTGRESDB_PORT', value: '${link:DATABASE_URL:port}' },
      { key: 'DB_POSTGRESDB_USER', value: '${link:DATABASE_URL:user}' },
      { key: 'DB_POSTGRESDB_PASSWORD', value: '${link:DATABASE_URL:password}' },
      { key: 'DB_POSTGRESDB_DATABASE', value: '${link:DATABASE_URL:database}' },
      { key: 'N8N_ENCRYPTION_KEY', generate: 'hex32' },
      { key: 'WEBHOOK_URL', value: '${project:url}/' },
      { key: 'N8N_PROXY_HOPS', value: '1' },
      // n8n listens on :: by default, which fails on hosts without IPv6.
      { key: 'N8N_LISTEN_ADDRESS', value: '0.0.0.0' },
      { key: 'N8N_DIAGNOSTICS_ENABLED', value: 'false' },
      { key: 'N8N_VERSION_NOTIFICATIONS_ENABLED', value: 'false' },
    ],
    docsUrl: 'https://docs.n8n.io/hosting/',
    app: {
      id: 'n8n',
      image: 'docker.io/n8nio/n8n:2',
      containerPort: 5678,
      volumePath: '/home/node/.n8n',
    },
  },
  {
    id: 'uptime-kuma',
    name: 'Uptime Kuma',
    description: 'A self-hosted status and uptime monitor. Its SQLite data is kept in a volume.',
    category: 'Apps',
    mark: 'UK',
    repoUrl: null,
    branch: null,
    rootDir: '',
    addons: [],
    // SQLite in the volume, so setup skips the database question.
    env: [{ key: 'UPTIME_KUMA_DB_TYPE', value: 'sqlite' }],
    docsUrl: 'https://github.com/louislam/uptime-kuma/wiki',
    app: {
      id: 'uptime-kuma',
      image: 'docker.io/louislam/uptime-kuma:2',
      containerPort: 3001,
      volumePath: '/app/data',
    },
  },
  {
    id: 'gitea',
    name: 'Gitea',
    description:
      'Self-hosted Git with a PostgreSQL add-on. Repositories are kept in a volume; Git over HTTPS only.',
    category: 'Apps',
    mark: 'GT',
    repoUrl: null,
    branch: null,
    rootDir: '',
    healthPath: '/api/healthz',
    addons: [{ kind: 'postgres' }],
    env: [
      { key: 'GITEA__database__DB_TYPE', value: 'postgres' },
      { key: 'GITEA__database__HOST', value: '${link:DATABASE_URL:hostport}' },
      { key: 'GITEA__database__NAME', value: '${link:DATABASE_URL:database}' },
      { key: 'GITEA__database__USER', value: '${link:DATABASE_URL:user}' },
      { key: 'GITEA__database__PASSWD', value: '${link:DATABASE_URL:password}' },
      { key: 'GITEA__database__SSL_MODE', value: 'disable' },
      { key: 'GITEA__server__ROOT_URL', value: '${project:url}/' },
      { key: 'GITEA__server__DISABLE_SSH', value: 'true' },
      { key: 'GITEA__security__SECRET_KEY', generate: 'hex32' },
    ],
    docsUrl: 'https://docs.gitea.com/',
    app: {
      id: 'gitea',
      image: 'docker.io/gitea/gitea:1',
      containerPort: 3000,
      volumePath: '/data',
    },
  },
]

/**
 * Runtimes the agent's allow-list also knows but the catalogue does not
 * offer by themselves: php-apache runs sites imported from cPanel (M18).
 */
export const RUNTIME_APPS: Record<
  string,
  { id: string; image: string; containerPort: number; volumePath: string }
> = {
  'php-apache': {
    id: 'php-apache',
    image: 'rootadmin/php-apache:8.4',
    containerPort: 80,
    volumePath: '/var/www/html',
  },
}

/** A catalogue app's or a runtime's spec, by the id stored on a project. */
export function appSpecOf(id: string) {
  return TEMPLATES.find((t) => t.app?.id === id)?.app ?? RUNTIME_APPS[id] ?? null
}

export function findTemplate(id: string) {
  return TEMPLATES.find((t) => t.id === id) ?? null
}

/** Where a template's code comes from. Apps have no code: they run an image. */
export function sourceOf(t: Template) {
  if (t.app) return { repoUrl: null, branch: null, rootDir: '' }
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
    app: t.app ? { image: t.app.image, volumePath: t.app.volumePath } : null,
  }
}
