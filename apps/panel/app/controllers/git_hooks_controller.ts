import type { HttpContext } from '@adonisjs/core/http'
import Deployment from '#models/deployment'
import Project from '#models/project'
import engine from '#services/operation_engine'
import { AuditLog } from '#services/audit_log'
import { systemActor, type Actor } from '#services/actor'
import { verifyPush } from '#services/builds'

const MAX_BODY = 1024 * 1024

/**
 * POST /hooks/git/:id: push webhooks from GitHub, GitLab and Gitea/Forgejo.
 * A verified push to the project's branch requests a project.build
 * operation, so it shows up in Operations and the audit trail like any other.
 */
export default class GitHooksController {
  async push({ params, request, response }: HttpContext) {
    const project = await Project.find(params.id)
    // Same answer for "no such project" and "bad signature".
    const unauthorized = () => response.unauthorized({ error: 'Invalid webhook signature' })
    if (!project) return unauthorized()

    const raw = request.raw() ?? ''
    if (raw.length > MAX_BODY) return response.status(413).send({ error: 'Payload too large' })
    const secret = project.revealWebhookSecret()
    const headers = request.headers() as Record<string, string | undefined>
    const push = secret ? verifyPush(headers, raw, secret) : null
    const actor: Actor = { ...systemActor, name: 'Git webhook', ip: request.ip() }
    if (!push) {
      await AuditLog.record({
        actor,
        action: 'hooks.git',
        outcome: 'denied',
        target: `project:${project.id}`,
        meta: { reason: 'bad signature' },
      })
      return unauthorized()
    }
    if ('ping' in push) return { ok: true, provider: push.provider, action: 'ignored' }
    const by = { ...actor, name: `${push.provider} push` }
    const production = push.branch === project.branch
    const previews = !!project.previewDomain && project.autoDeploy

    if (push.deleted) {
      // A deleted branch takes its preview down.
      const live = await Deployment.query()
        .where('project_id', project.id)
        .where('environment', 'preview')
        .where('branch', push.branch)
        .where('status', 'active')
        .first()
      if (production || !live) {
        return response.accepted({ ok: true, action: 'ignored', reason: 'nothing to remove' })
      }
      const { operation } = await engine.request(
        'project.undeploy',
        { projectId: project.id, environment: 'preview', branch: push.branch },
        by
      )
      return response.accepted({ ok: true, action: 'undeploy', operationId: operation.id })
    }
    if (!production && !previews) {
      return response.accepted({ ok: true, action: 'ignored', reason: 'not the project branch' })
    }
    const { operation } = await engine.request(
      'project.build',
      {
        projectId: project.id,
        ...(production ? {} : { branch: push.branch }),
        ...(push.commit ? { commit: push.commit } : {}),
      },
      by
    )
    return response.accepted({ ok: true, action: 'build', operationId: operation.id })
  }
}
