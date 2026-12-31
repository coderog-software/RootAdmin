import { test } from '@japa/runner'
import testUtils from '@adonisjs/core/services/test_utils'
import env from '#start/env'
import AlertChannel from '#models/alert_channel'
import AlertEvent from '#models/alert_event'
import AlertRule from '#models/alert_rule'
import Build from '#models/build'
import EnvVar from '#models/env_var'
import Mailbox from '#models/mailbox'
import OperationModel from '#models/operation'
import Project from '#models/project'
import { settle } from '#services/alerts'
import { answers, errorOf, last, page, ready, run } from '#tests/helpers/mail'
import '#app/operations/index'

const PAUSE = { reason: 'limit', sent: 210, failed: 0, at: '2026-12-31T05:00:00Z' }

async function box(domainId: string, name: string) {
  return Mailbox.create({
    mailDomainId: domainId,
    name,
    engineName: name,
    status: 'active',
    onServer: true,
  })
}

test.group('Email, daily use (M21)', (group) => {
  group.each.setup(() => testUtils.db().withGlobalTransaction())

  test('webmail and limits reach the server, and the route follows', async ({ assert }) => {
    const w = await ready()
    const set = await run(w, 'mail.server.set', {
      serverId: w.server.id,
      webmail: true,
      mailboxHour: 50,
    })
    assert.equal(set.result.webmail, 'https://mail.host.example')
    assert.deepEqual(last(set.jobs, 'mail.install'), {
      hostname: 'mail.host.example',
      webmail: true,
      mailbox_hour: 50,
      domain_hour: 2000,
      pause: true,
      allow: [],
      block: [],
    })
    assert.deepInclude(last(set.jobs, 'edge.apply').routes, {
      host: 'mail.host.example',
      mail: true,
      webmail: true,
    })
    // Another change keeps the first one and leaves the edge alone.
    const more = await run(w, 'mail.server.set', { serverId: w.server.id, pause: false })
    assert.include(last(more.jobs, 'mail.install'), { mailbox_hour: 50, webmail: true })
    assert.isUndefined(last(more.jobs, 'edge.apply'))
    // Setting up again (an update) keeps the settings too.
    const again = await run(w, 'mail.server.install', {
      serverId: w.server.id,
      hostname: 'mail.host.example',
    })
    assert.include(last(again.jobs, 'mail.install'), { mailbox_hour: 50, pause: false })
  })

  test('sender lists are cleaned and checked', async ({ assert }) => {
    const w = await ready()
    const at = (input: object) => run(w, 'mail.senders.set', { serverId: w.server.id, ...input })
    const { jobs } = await at({
      block: 'Evil.example, @bad.example\nann@some.example evil.example',
    })
    assert.deepEqual(last(jobs, 'mail.install').block, [
      'evil.example',
      'bad.example',
      'ann@some.example',
    ])
    assert.match(await errorOf(at({ allow: "it's" })), /not an address or a domain/)
    assert.match(await errorOf(at({ allow: 'a@b@c.example' })), /not an address or a domain/)
    const allowed = await at({ allow: 'ok.example' })
    assert.deepEqual(last(allowed.jobs, 'mail.install').allow, ['ok.example'])
  })

  test('a relay password is kept encrypted, and never goes to another service', async ({
    assert,
  }) => {
    const w = await ready()
    const at = (input: object) => run(w, 'mail.relay.set', { serverId: w.server.id, ...input })
    const { jobs, operation } = await at({
      host: 'smtp.relay.example',
      username: 'key',
      password: 'relay-pass-1',
    })
    assert.deepEqual(last(jobs, 'mail.install').relay, {
      host: 'smtp.relay.example',
      port: 587,
      username: 'key',
      password: 'relay-pass-1',
    })
    await w.mail.refresh()
    for (const text of [operation.input, operation.result, w.mail.settings, w.mail.relaySecret]) {
      assert.notInclude(text ?? '', 'relay-pass-1')
    }
    // The same service with another port keeps it; another service does not get it.
    const port = await at({ host: 'smtp.relay.example', username: 'key', port: 465 })
    assert.equal(last(port.jobs, 'mail.install').relay.password, 'relay-pass-1')
    assert.match(
      await errorOf(at({ host: 'smtp.other.example', username: 'key' })),
      /needs a user name and a password/
    )
    await at({ host: null })
    await w.mail.refresh()
    assert.isNull(w.mail.relaySecret)
    // Pages never carry it.
    await at({ host: 'smtp.relay.example', username: 'key', password: 'relay-pass-1' })
    assert.notInclude(JSON.stringify(await page(w, '/email')), 'relay-pass-1')
  })

  test('a mailbox the agent paused shows, alerts once, and works again after a yes', async ({
    assert,
  }) => {
    const w = await ready()
    const b = await box(w.domain.id, 'bert')
    const channel = new AlertChannel()
    channel.merge({ name: 'ops', kind: 'webhook', enabled: true })
    channel.setTarget('http://127.0.0.1:9/none')
    await channel.save()
    await AlertRule.create({
      name: 'mail',
      event: 'mail.paused',
      channelId: channel.id,
      enabled: true,
    })
    const other = await ready('mx.other.example', 'other.example')
    const mine = w.server.issueAgentToken()
    const theirs = other.server.issueAgentToken()
    await w.server.save()
    await other.server.save()
    const post = async (bearer: string, body: object) => {
      const res = await fetch(`http://${env.get('HOST')}:${env.get('PORT')}/agent/v1/mail`, {
        method: 'POST',
        headers: {
          'Accept': 'application/json',
          'Authorization': `Bearer ${bearer}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(body),
      })
      return res.status
    }
    // Another server cannot touch it.
    assert.equal(await post(theirs, { mailbox: b.id, ...PAUSE }), 200)
    await b.refresh()
    assert.equal(b.status, 'active')
    assert.equal(await post(mine, { mailbox: b.id, ...PAUSE, reason: 'x' }), 422)
    for (let i = 0; i < 2; i++) {
      assert.equal(await post(mine, { mailbox: b.id, ...PAUSE }), 200)
    }
    await settle()
    await b.refresh()
    assert.equal(b.status, 'paused')
    const events = await AlertEvent.query().where('event', 'mail.paused')
    assert.lengthOf(events, 1)
    assert.include(events[0].message, 'bert@acme.example is paused: it sent to 210 receivers')
    const show = await page(w, `/email/${w.domain.id}`)
    assert.deepEqual(show.props.domain.mailboxes[0].paused, PAUSE)

    // A new password alone does not start it again.
    const pass = await run(w, 'mail.mailbox.password', {
      address: 'bert@acme.example',
      password: 'second-password',
    })
    assert.isFalse(last(pass.jobs, 'mail.apply').mailboxes[0].enabled)
    const on = await run(w, 'mail.mailbox.set', { address: 'bert@acme.example', enabled: true })
    assert.deepEqual(last(on.jobs, 'mail.apply').resume, [b.id])
    assert.isTrue(last(on.jobs, 'mail.apply').mailboxes[0].enabled)
    await b.refresh()
    assert.include(b.$attributes, { status: 'active', paused: null })
  })

  test('a pause the panel missed shows after the next change', async ({ assert }) => {
    const w = await ready()
    const b = await box(w.domain.id, 'bert')
    const usual = answers['mail.apply']
    answers['mail.apply'] = (a) => ({ ...(usual(a) as object), paused: { [b.id]: PAUSE } })
    try {
      await run(w, 'mail.mailbox.set', { address: 'bert@acme.example', displayName: 'Bert' })
    } finally {
      answers['mail.apply'] = usual
    }
    await b.refresh()
    assert.equal(b.status, 'paused')
  })

  test('forwarding goes with the mailbox, and stops when it is deleted', async ({ assert }) => {
    const w = await ready()
    await box(w.domain.id, 'anna')
    const at = (input: object) =>
      run(w, 'mail.mailbox.forward', { address: 'anna@acme.example', ...input })
    const { jobs } = await at({ to: 'Anna@home.example, a2@home.example', keep: false })
    assert.deepEqual(last(jobs, 'mail.apply').mailboxes[0].forward, {
      to: ['anna@home.example', 'a2@home.example'],
      keep: false,
    })
    assert.match(await errorOf(at({ to: 'home.example' })), /is not an address/)
    assert.match(await errorOf(at({ to: 'anna@acme.example' })), /itself/)
    const gone = await run(w, 'mail.mailbox.delete', { address: 'anna@acme.example' })
    assert.notProperty(last(gone.jobs, 'mail.apply').mailboxes[0], 'forward')
  })

  test('the queue is read, changed and shown', async ({ assert }) => {
    const w = await ready()
    const queue = {
      total: 1,
      messages: [
        {
          id: 'q1',
          from: 'bert@acme.example',
          created: PAUSE.at,
          next: PAUSE.at,
          size: 900,
          to: [{ address: 'x@y.example', status: 'retrying', tries: 2, detail: '451 later' }],
          more: 0,
        },
      ],
      failures: [{ at: PAUSE.at, from: 'bert@acme.example', to: 'no@y.example', detail: '550' }],
    }
    answers['mail.queue'] = () => queue
    answers['mail.queue.set'] = () => ({ changed: 3 })
    const at = (input: object) =>
      run(w, 'mail.queue.set', { serverId: w.server.id, action: 'delete', ...input })
    const { jobs, result } = await at({ sender: 'bert@acme.example' })
    assert.deepEqual(last(jobs, 'mail.queue.set'), {
      action: 'delete',
      sender: 'bert@acme.example',
    })
    assert.deepEqual(result, { action: 'delete', changed: 3, waiting: 1 })
    assert.match(await errorOf(at({})), /Name a message or a sender/)
    const show = await page(w, `/email/server/${w.mail.id}`)
    assert.equal(show.component, 'email/server')
    assert.equal(show.props.queue.messages[0].id, 'q1')
  })

  test('a project gets a mailbox of its own and its login', async ({ assert }) => {
    const w = await ready()
    await box(w.domain.id, 'anna')
    const project = new Project()
    project.merge({
      serverId: w.server.id,
      name: 'Shop',
      slug: `shop-${w.server.id.slice(0, 8)}`,
      repoUrl: 'https://git.example.com/shop.git',
      branch: 'main',
      rootDir: '',
      webhookSecret: 'x',
    })
    await project.save()
    const vars = async () => {
      const all = await EnvVar.query().where('project_id', project.id)
      return Object.fromEntries(all.map((v) => [v.key, v.revealValue()]))
    }
    const at = (address: string) =>
      run(w, 'mail.project.connect', {
        projectId: project.id,
        environment: 'production',
        address,
      })
    assert.match(await errorOf(at('anna@acme.example')), /someone's mailbox/)
    const first = await at('shop@acme.example')
    const sent = last(first.jobs, 'mail.apply').mailboxes.find((b: any) => b.name === 'shop')
    assert.match(sent.password_hash, /^\$scrypt\$/)
    const one = await vars()
    assert.include(one, {
      SMTP_HOST: 'mail.host.example',
      SMTP_PORT: '465',
      SMTP_USERNAME: 'shop@acme.example',
    })
    assert.isAtLeast(one.SMTP_PASSWORD.length, 32)
    assert.notProperty(one, 'MAIL_HOST')
    for (const o of await OperationModel.all()) {
      assert.notInclude(`${o.input}${o.result}${o.error}`, one.SMTP_PASSWORD)
    }

    // Again: a new password. For Laravel also its own names.
    await Build.create({
      projectId: project.id,
      number: 1,
      branch: 'main',
      status: 'succeeded',
      trigger: 'manual',
      framework: 'laravel',
    } as any)
    await at('shop@acme.example')
    const two = await vars()
    assert.notEqual(two.SMTP_PASSWORD, one.SMTP_PASSWORD)
    assert.include(two, { MAIL_MAILER: 'smtp', MAIL_PASSWORD: two.SMTP_PASSWORD })

    const off = await run(w, 'mail.project.disconnect', { projectId: project.id })
    assert.deepEqual(await vars(), {})
    const shop = last(off.jobs, 'mail.apply').mailboxes.find((b: any) => b.name === 'shop')
    assert.isFalse(shop.enabled)

    // Variables someone else set are not replaced.
    const v = new EnvVar()
    v.merge({ projectId: project.id, environment: 'production', key: 'SMTP_HOST' })
    v.setValue('smtp.elsewhere.example')
    await v.save()
    assert.match(await errorOf(at('shop@acme.example')), /already has SMTP_HOST/)
  })
})
