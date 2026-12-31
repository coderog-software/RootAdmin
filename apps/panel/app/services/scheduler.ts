import { DateTime } from 'luxon'
import db from '@adonisjs/lucid/services/db'
import logger from '@adonisjs/core/services/logger'
import CronJob from '#models/cron_job'
import BackupSchedule from '#models/backup_schedule'
import engine from '#services/operation_engine'
import { systemActor } from '#services/actor'
import Domain from '#models/domain'
import MailDomain from '#models/mail_domain'
import { timeToLook } from '#services/dns'
import { checkDns } from '#services/edge'
import { expiredMailboxes, lookAgain } from '#services/mail'
import { cronMatches, parseCron } from '#services/cron'
import { checkOffline, prune } from '#services/metrics'
import { runDue } from '#services/uptime'
import { runScheduled, sweep } from '#services/runbooks'
import { rescanLive } from '#services/vuln_scan'
import { sleepIdle } from '#services/sleep'
import { checkWhenDue, updateAgents } from '#services/updates'
import { holdLease } from '#services/lease'
import { suspendedProjects } from '#services/customer_limits'

/**
 * Runs cron jobs (M9). Once a minute it finds the jobs due now and requests a
 * project.cron.run operation for each, so every run is in Operations and the
 * audit trail. Claiming a minute is a conditional UPDATE, so a job never
 * runs twice for the same minute, even with more than one panel process.
 */
class Scheduler {
  #timer: NodeJS.Timeout | null = null

  start() {
    if (this.#timer) return
    const wait = 60_000 - (Date.now() % 60_000) + 500
    this.#timer = setTimeout(() => {
      void this.tick()
      this.#timer = setInterval(() => void this.tick(), 60_000)
    }, wait)
  }

  stop() {
    if (this.#timer) clearTimeout(this.#timer)
    this.#timer = null
  }

  /** Request every job due at `now`. Returns how many were started. */
  async tick(now = new Date()) {
    // With several panels (M16), only the lease holder runs the schedule.
    try {
      if (!(await holdLease('scheduler', 150))) return 0
    } catch (error) {
      logger.error({ err: error }, 'scheduler lease check failed')
      return 0
    }
    const minute = new Date(now)
    minute.setUTCSeconds(0, 0)
    const since = DateTime.fromJSDate(minute).toUTC().toSQL({ includeOffset: false })!
    let started = 0
    try {
      const jobs = await CronJob.query().where('enabled', true)
      // A suspended customer's cron jobs wait until it is unsuspended (M17).
      const paused = await suspendedProjects([...new Set(jobs.map((j) => j.projectId))])
      for (const job of jobs) {
        if (paused.has(job.projectId)) continue
        let due = false
        try {
          due = cronMatches(parseCron(job.schedule), minute)
        } catch {
          continue
        }
        if (!due) continue
        const claimed = await db
          .from('cron_jobs')
          .where('id', job.id)
          .where((q) => q.whereNull('last_run_at').orWhere('last_run_at', '<', since))
          .update({ last_run_at: since, last_status: 'running' })
        if (!(Number(Array.isArray(claimed) ? claimed[0] : claimed) > 0)) continue
        try {
          const { operation } = await engine.request(
            'project.cron.run',
            { cronJobId: job.id },
            { ...systemActor, name: 'Scheduler' }
          )
          await db.from('cron_jobs').where('id', job.id).update({ last_operation_id: operation.id })
          started++
        } catch (error) {
          logger.error({ err: error, cron: job.id }, 'could not start cron job')
          await db.from('cron_jobs').where('id', job.id).update({ last_status: 'failed' })
        }
      }
    } catch (error) {
      logger.error({ err: error }, 'scheduler tick failed')
    }
    started += await this.backups(minute, since)
    started += await this.runbooks(minute)
    started += await this.mail(minute)
    started += await this.dns(now)
    await this.monitor(now)
    return started
  }

  /** Runbooks (M14): start the ones due now, and catch up on runs in progress. */
  async runbooks(minute: Date) {
    try {
      const started = await runScheduled(minute)
      await sweep()
      return started
    } catch (error) {
      logger.error({ err: error }, 'runbook scheduling failed')
      return 0
    }
  }

  /** Records the panel added at a DNS provider: look until they are seen. */
  async dns(now: Date) {
    const at = DateTime.fromJSDate(now)
    const since = at.minus({ hours: 25 })
    let started = 0
    try {
      const mail = await MailDomain.query().whereNotNull('dns_added_at')
      for (const d of mail) {
        if (d.dnsAddedAt! < since || !timeToLook(d.dnsAddedAt!, at)) continue
        if (!(await lookAgain(d))) continue
        await engine.request(
          'mail.domain.check',
          { domain: d.name },
          { ...systemActor, name: 'Automatic DNS' }
        )
        started++
      }
      for (const d of await Domain.query().where('dns', 'like', '%"addedAt"%')) {
        const seen = JSON.parse(d.dns!) as { addedAt: string; pointsToServer?: boolean | null }
        if (seen.pointsToServer || !timeToLook(DateTime.fromISO(seen.addedAt), at)) continue
        await checkDns(d)
      }
    } catch (error) {
      logger.error({ err: error }, 'could not look for new DNS records')
    }
    return started
  }

  /** Once a day: deleted mailboxes whose time is up go for good (M21). */
  async mail(minute: Date) {
    if (minute.getUTCHours() !== 3 || minute.getUTCMinutes() !== 41) return 0
    let started = 0
    try {
      for (const box of await expiredMailboxes()) {
        await engine.request(
          'mail.mailbox.purge',
          { mailboxId: box.id },
          { ...systemActor, name: 'Scheduler' }
        )
        started++
      }
    } catch (error) {
      logger.error({ err: error }, 'could not clean up deleted mailboxes')
    }
    return started
  }

  /** Scheduled backups (M12): one backup.run operation per due schedule. */
  async backups(minute: Date, since: string) {
    let started = 0
    try {
      for (const s of await BackupSchedule.query().where('enabled', true)) {
        try {
          if (!cronMatches(parseCron(s.schedule), minute)) continue
        } catch {
          continue
        }
        const claimed = await db
          .from('backup_schedules')
          .where('id', s.id)
          .where((q) => q.whereNull('last_run_at').orWhere('last_run_at', '<', since))
          .update({ last_run_at: since })
        if (!(Number(Array.isArray(claimed) ? claimed[0] : claimed) > 0)) continue
        try {
          const { operation } = await engine.request(
            s.addonId ? 'backup.run' : 'backup.panel.run',
            s.addonId
              ? { addonId: s.addonId, targetId: s.targetId, scheduleId: s.id }
              : { targetId: s.targetId, scheduleId: s.id },
            { ...systemActor, name: 'Scheduler' }
          )
          await db
            .from('backup_schedules')
            .where('id', s.id)
            .update({ last_operation_id: operation.id })
          started++
        } catch (error) {
          logger.error({ err: error, schedule: s.id }, 'could not start scheduled backup')
        }
      }
    } catch (error) {
      logger.error({ err: error }, 'scheduler: backups failed')
    }
    return started
  }

  /** Uptime checks, offline servers and history clean-up (M11). */
  async monitor(now: Date) {
    const at = DateTime.fromJSDate(now) as DateTime<true>
    const steps: [string, () => Promise<unknown>][] = [
      ['uptime checks', () => runDue(at)],
      ['offline check', () => checkOffline(at)],
      ['scale to zero', () => sleepIdle(at)],
      ['release check', () => checkWhenDue(at)],
      ['agent updates', () => updateAgents(at)],
    ]
    if (now.getUTCMinutes() === 7) steps.push(['prune', () => prune(at)])
    if (now.getUTCHours() === 3 && now.getUTCMinutes() === 17) {
      steps.push(['vulnerability rescan', () => rescanLive()])
    }
    for (const [name, step] of steps) {
      try {
        await step()
      } catch (error) {
        logger.error({ err: error }, `scheduler: ${name} failed`)
      }
    }
  }
}

export default new Scheduler()
