import vine from '@vinejs/vine'
import Build from '#models/build'
import Project from '#models/project'
import { defineOperation } from '#app/operations/registry'
import { settings } from '#services/settings'
import { SCAN_SETTING, buildToScan, scanBuild } from '#services/vuln_scan'

/** Security centre, part 4 (M15): dependency and image vulnerability checks. */

defineOperation({
  name: 'project.scan',
  version: 1,
  title: 'Check a build for known vulnerabilities',
  description:
    "Checks the app packages (from the repo's lockfiles) and OS packages (from the image) of a build against the OSV vulnerability database. Defaults to the build live in production. Sends only package names and versions to OSV.",
  scope: 'projects:read',
  minRole: 'member',
  risk: 'low',
  input: vine.create({
    projectId: vine.string().uuid(),
    buildId: vine.string().uuid().optional(),
  }),
  fields: [
    { name: 'projectId', label: 'Project id', type: 'text' },
    { name: 'buildId', label: 'Build id', type: 'text', optional: true },
  ],
  idempotent: true,
  maxAttempts: 1,
  timeoutMs: 180_000,
  async run(input: { projectId: string; buildId?: string }) {
    const project = await Project.find(input.projectId)
    if (!project) throw new Error('Project not found')
    const build = input.buildId
      ? await Build.query().where('id', input.buildId).where('project_id', project.id).first()
      : await buildToScan(project.id)
    if (!build) throw new Error('This project has no successful build to check yet')
    const result = await scanBuild(build)
    return {
      build: build.number,
      packages: result.packages,
      os: result.os || null,
      counts: result.counts,
      top: result.findings
        .slice(0, 10)
        .map(
          (f) =>
            `${f.severity} ${f.id} ${f.name} ${f.version}${f.fixed.length ? ` (fixed in ${f.fixed.join(', ')})` : ''}`
        ),
    }
  },
})

defineOperation({
  name: 'security.scanning.set',
  version: 1,
  title: 'Turn automatic vulnerability checks on or off',
  description:
    'When on, every new build is checked against OSV right after it is built, and builds live in production are checked again every day (new advisories appear all the time). Sends package names and versions to OSV.',
  scope: 'servers:write',
  minRole: 'admin',
  risk: 'medium',
  input: vine.create({ scanBuilds: vine.boolean() }),
  fields: [{ name: 'scanBuilds', label: 'Check builds automatically', type: 'boolean' }],
  idempotent: true,
  maxAttempts: 1,
  async run(input: { scanBuilds: boolean }) {
    await settings.set(SCAN_SETTING, input.scanBuilds)
    return { scanBuilds: input.scanBuilds }
  },
})
