import { once } from 'node:events'
import { createServer, type IncomingMessage, type Server as HttpServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { test } from '@japa/runner'
import testUtils from '@adonisjs/core/services/test_utils'
import { DateTime } from 'luxon'
import env from '#start/env'
import User from '#models/user'
import Server from '#models/server'
import Project from '#models/project'
import EnvVar from '#models/env_var'
import CopilotMessage from '#models/copilot_message'
import CopilotPlan from '#models/copilot_plan'
import Operation from '#models/operation'
import engine from '#services/operation_engine'
import { settings } from '#services/settings'
import { actorFromUser } from '#services/actor'
import { chat } from '#services/copilot/agent'
import { copilotConfig, publicConfig } from '#services/copilot/config'
import { redact, runTool } from '#services/copilot/tools'
import { OpenAIProvider } from '#services/copilot/openai'
import { AnthropicProvider } from '#services/copilot/anthropic'
import type { ChatProvider, Completion } from '#services/copilot/types'
import '#app/operations/index'

const base = () => `http://${env.get('HOST')}:${env.get('PORT')}`
const PASSWORD = 'a-long-passphrase-for-tests'

let n = 0
async function person(role = 'member') {
  return User.create({
    email: `cp${++n}@example.com`,
    password: PASSWORD,
    role,
    kind: 'human',
    fullName: `Person ${n}`,
  })
}

async function run(name: string, input: Record<string, unknown>, user: User) {
  const { operation } = await engine.request(name, input, actorFromUser(user, 'ui'))
  await engine.drain()
  await operation.refresh()
  return operation
}

async function enable(extra: Record<string, unknown> = {}) {
  const owner = await person('owner')
  const op = await run(
    'copilot.settings.set',
    { enabled: true, provider: 'anthropic', apiKey: 'sk-ant-test-key-123456', ...extra },
    owner
  )
  if (op.status !== 'succeeded') throw new Error(op.error ?? op.status)
  settings.clearCache()
}

async function project(owner: User) {
  const server = new Server()
  server.merge({ name: 'web-1', enrolledAt: DateTime.now(), lastSeenAt: DateTime.now() })
  await server.save()
  const op = await run(
    'project.create',
    {
      name: 'Api',
      repoUrl: 'https://github.com/acme/api.git',
      branch: 'main',
      serverId: server.id,
    },
    owner
  )
  if (op.status !== 'succeeded') throw new Error(op.error ?? op.status)
  const { projectId } = JSON.parse(op.result!) as { projectId: string }
  return Project.findOrFail(projectId)
}

/** A scripted model: returns the given completions in order, and records what it saw. */
function scripted(steps: Completion[]) {
  const seen: Parameters<ChatProvider['complete']>[0][] = []
  const provider: ChatProvider = {
    id: 'fake',
    async complete(req) {
      seen.push(structuredClone(req))
      const next = steps.shift()
      if (!next) throw new Error('no more steps')
      return next
    },
  }
  return { provider, seen }
}

const done = (text: string): Completion => ({
  content: [{ type: 'text', text }],
  stop: 'end',
  raw: [{ type: 'text', text }],
  inputTokens: 10,
  outputTokens: 5,
})
const toolCall = (name: string, input: Record<string, unknown>, id = 'call_1'): Completion => ({
  content: [{ type: 'tool_use', id, name, input }],
  stop: 'tool_use',
  raw: [{ type: 'tool_use', id, name, input }],
  inputTokens: 10,
  outputTokens: 5,
})

/** Signs in through the real login form and returns a small fetch wrapper. */
async function signIn(user: User) {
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
  return async (method: string, path: string, body?: unknown) => {
    const res = await fetch(`${base()}${path}`, {
      method,
      redirect: 'manual',
      headers: {
        'Accept': 'application/json',
        'Cookie': cookie(),
        'X-XSRF-TOKEN': xsrf(),
        ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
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

/** A local HTTP server that answers like a model provider. */
async function fakeProvider(answer: (path: string, body: any, req: IncomingMessage) => unknown) {
  const requests: { path: string; body: any; headers: IncomingMessage['headers'] }[] = []
  const srv: HttpServer = createServer(async (req, res) => {
    const chunks: Buffer[] = []
    for await (const c of req) chunks.push(c as Buffer)
    const body = JSON.parse(Buffer.concat(chunks).toString() || '{}')
    requests.push({ path: req.url ?? '', body, headers: req.headers })
    const out = answer(req.url ?? '', body, req) as { __status?: number }
    res.statusCode = out.__status ?? 200
    res.setHeader('content-type', 'application/json')
    res.end(JSON.stringify(out))
  })
  srv.listen(0, '127.0.0.1')
  await once(srv, 'listening')
  const url = `http://127.0.0.1:${(srv.address() as AddressInfo).port}`
  return { url, requests, close: () => srv.close() }
}

test.group('Copilot: tools and safety', (group) => {
  group.each.setup(() => {
    settings.clearCache()
    return testUtils.db().withGlobalTransaction()
  })

  test('redact masks credentials in log text', ({ assert }) => {
    const out = redact(
      [
        'DATABASE_PASSWORD=hunter2hunter2',
        'Authorization: Bearer abcdefghijklmnopqrstuvwxyz',
        'git clone https://bot:ghp_abcdefghijklmnopqrstuvwxyz0123@github.com/a/b',
        'key AKIAABCDEFGHIJKLMNOP and sk-abcdefghijklmnopqrstu',
        '-----BEGIN RSA PRIVATE KEY-----\nMIIE\n-----END RSA PRIVATE KEY-----',
        'token ras_abcdefghijklmnopqrstu',
      ].join('\n')
    )
    for (const secret of [
      'hunter2',
      'abcdefghijklmnopqrstuvwxyz',
      'ghp_',
      'AKIAABCDEFGHIJKLMNOP',
      'sk-abc',
      'MIIE',
      'ras_abc',
    ]) {
      assert.notInclude(out, secret)
    }
    assert.include(out, 'DATABASE_PASSWORD=[hidden]')
  })

  test('the model sees env var names but never their values', async ({ assert }) => {
    const owner = await person('owner')
    const p = await project(owner)
    await run(
      'project.env.set',
      {
        projectId: p.id,
        environment: 'production',
        key: 'STRIPE_SECRET',
        value: 'sk_live_supersecretvalue',
      },
      owner
    )
    assert.equal(
      await EnvVar.query()
        .where('project_id', p.id)
        .count('* as c')
        .first()
        .then((r) => Number(r?.$extras.c)),
      1
    )
    const ctx = {
      actor: actorFromUser(owner, 'ui'),
      conversationId: 'x',
      userId: owner.id,
      shareLogs: true,
    }
    const out = await runTool('get_project', { id: p.id }, ctx)
    assert.isFalse(out.isError)
    assert.include(out.content, 'STRIPE_SECRET')
    assert.notInclude(out.content, 'supersecretvalue')
    const bad = await runTool('get_project', { id: 'not-an-id' }, ctx)
    assert.isTrue(bad.isError)
  })

  test('a chat turn runs tools, then answers; tool output stays server-side', async ({
    assert,
  }) => {
    await enable()
    const user = await person('member')
    const { provider, seen } = scripted([
      toolCall('list_servers', {}),
      done('You have no servers yet.'),
    ])
    const r = await chat(
      user,
      null,
      'How are my servers?',
      { label: 'Servers', path: '/servers' },
      provider
    )
    assert.lengthOf(r.added, 4) // question, tool call, tool result, answer
    assert.equal(seen.length, 2)
    assert.include(JSON.stringify(seen[0].messages[0]), 'I\'m on the page \\"Servers\\" (/servers)')
    const last = seen[1].messages.at(-1)!
    assert.equal(last.role, 'user')
    assert.equal(last.content[0].type, 'tool_result')
    assert.equal(r.conversation.title, 'How are my servers?')
    // Raw provider content is stored encrypted.
    const stored = await CopilotMessage.query().where('role', 'assistant').firstOrFail()
    assert.notInclude(stored.raw ?? '', 'list_servers')
    assert.deepEqual(stored.revealRaw(), [
      { type: 'tool_use', id: 'call_1', name: 'list_servers', input: {} },
    ])
  })

  test('propose_change validates input, refuses secrets and only records a plan', async ({
    assert,
  }) => {
    await enable()
    const owner = await person('owner')
    const p = await project(owner)
    const before = await Operation.query().count('* as c').first()
    const { provider } = scripted([
      toolCall(
        'propose_change',
        {
          action: 'project.env.set',
          input: { projectId: p.id, environment: 'production', key: 'X', value: 'secret' },
          summary: 'x',
        },
        'a'
      ),
      toolCall(
        'propose_change',
        {
          action: 'project.configure',
          input: { projectId: p.id, memoryMb: 1 },
          summary: 'too small',
        },
        'b'
      ),
      toolCall(
        'propose_change',
        {
          action: 'project.configure',
          input: { projectId: p.id, memoryMb: 512 },
          summary: 'Give the API 512 MB of memory.',
        },
        'c'
      ),
      done('I proposed a memory limit of 512 MB.'),
    ])
    const r = await chat(owner, null, 'Limit memory to 512 MB', null, provider)
    const results = r.added
      .filter((m) => m.role === 'user')
      .flatMap((m) => m.blocks)
      .filter((b) => b.type === 'tool_result')
    assert.lengthOf(results, 3)
    assert.isTrue(results[0].type === 'tool_result' && results[0].isError)
    assert.include(JSON.stringify(results[0]), 'Do not propose secret values')
    assert.isTrue(results[1].type === 'tool_result' && results[1].isError)
    assert.include(JSON.stringify(results[1]), 'Invalid input')
    const plans = await CopilotPlan.all()
    assert.lengthOf(plans, 1)
    assert.equal(plans[0].status, 'pending')
    assert.deepEqual(plans[0].revealInput().memoryMb, 512)
    assert.notInclude(plans[0].input, '512') // stored encrypted
    const changes = JSON.parse(plans[0].changes!)
    assert.deepInclude(changes, { label: 'Memory limit (MB)', before: '(empty)', after: '512' })
    // Nothing ran.
    const after = await Operation.query().count('* as c').first()
    assert.equal(Number(after?.$extras.c), Number(before?.$extras.c))
  })

  test('viewers cannot be offered changes they may not make', async ({ assert }) => {
    const viewer = await person('viewer')
    const ctx = {
      actor: actorFromUser(viewer, 'ui'),
      conversationId: 'x',
      userId: viewer.id,
      shareLogs: true,
    }
    const listed = await runTool('list_actions', {}, ctx)
    const list = JSON.parse(listed.content) as { name: string }[]
    assert.notInclude(
      list.map((a) => a.name),
      'project.configure'
    )
    assert.notInclude(
      list.map((a) => a.name),
      'copilot.settings.set'
    )
    const out = await runTool(
      'propose_change',
      { action: 'project.configure', input: {}, summary: 'x' },
      ctx
    )
    assert.isTrue(out.isError)
  })
})

test.group('Copilot: settings', (group) => {
  group.each.setup(() => {
    settings.clearCache()
    return testUtils.db().withGlobalTransaction()
  })

  test('validates the provider and keeps the key encrypted and hidden', async ({ assert }) => {
    const owner = await person('owner')
    const member = await person('member')
    await assert.rejects(() =>
      engine.request(
        'copilot.settings.set',
        { enabled: true, provider: 'anthropic' },
        actorFromUser(member, 'ui')
      )
    )
    const noKey = await run('copilot.settings.set', { enabled: true, provider: 'anthropic' }, owner)
    assert.equal(noKey.status, 'failed')
    const noUrl = await run(
      'copilot.settings.set',
      { enabled: true, provider: 'openai', model: 'm' },
      owner
    )
    assert.equal(noUrl.status, 'failed')
    const publicHttp = await run(
      'copilot.settings.set',
      { enabled: true, provider: 'openai', model: 'm', baseUrl: 'http://example.com/v1' },
      owner
    )
    assert.equal(publicHttp.status, 'failed')
    const ok = await run(
      'copilot.settings.set',
      { enabled: true, provider: 'anthropic', apiKey: 'sk-ant-api-key-abcdef' },
      owner
    )
    assert.equal(ok.status, 'succeeded')
    assert.notInclude(ok.input ?? '', 'sk-ant-api-key-abcdef')
    settings.clearCache()
    const cfg = await copilotConfig()
    assert.notInclude(JSON.stringify(cfg), 'sk-ant-api-key-abcdef')
    const shown = publicConfig(cfg)
    assert.isTrue(shown.hasKey)
    assert.notProperty(shown, 'apiKey')
    assert.equal(cfg.model, 'claude-opus-5-5')
  })
})

test.group('Copilot: HTTP and approval', (group) => {
  group.each.setup(() => {
    settings.clearCache()
    return testUtils.db().truncate()
  })

  test('chat over HTTP with an OpenAI-compatible endpoint, then approve the plan', async ({
    assert,
  }) => {
    const owner = await person('owner')
    const p = await project(owner)
    let step = 0
    const fake = await fakeProvider((_path, body) => {
      step++
      if (step === 1) {
        return {
          choices: [
            {
              finish_reason: 'tool_calls',
              message: {
                role: 'assistant',
                content: null,
                tool_calls: [
                  {
                    id: 'call_9',
                    type: 'function',
                    function: {
                      name: 'propose_change',
                      arguments: JSON.stringify({
                        action: 'project.configure',
                        input: { projectId: p.id, memoryMb: 256 },
                        summary: 'Cap the API at 256 MB.',
                      }),
                    },
                  },
                ],
              },
            },
          ],
          usage: { prompt_tokens: 50, completion_tokens: 20 },
        }
      }
      // The tool result came back in OpenAI's shape.
      const lastMsg = body.messages.at(-1)
      return {
        choices: [
          {
            finish_reason: 'stop',
            message: {
              role: 'assistant',
              content: lastMsg.role === 'tool' ? 'Proposed. Approve it to apply.' : 'unexpected',
            },
          },
        ],
      }
    })
    try {
      const op = await run(
        'copilot.settings.set',
        { enabled: true, provider: 'openai', model: 'llama3', baseUrl: `${fake.url}/v1` },
        owner
      )
      assert.equal(op.status, 'succeeded', op.error ?? '')
      settings.clearCache()

      const api = await signIn(owner)
      const state = await api('GET', '/copilot/state')
      assert.equal(state.status, 200)
      assert.isTrue(state.body.enabled)

      const res = await api('POST', '/copilot/chat', {
        conversationId: null,
        text: 'Limit the API to 256 MB',
        page: { label: 'Api', path: `/projects/${p.id}` },
      })
      assert.equal(res.status, 200, JSON.stringify(res.body))
      assert.equal(fake.requests[0].path, '/v1/chat/completions')
      assert.equal(fake.requests[0].body.model, 'llama3')
      assert.equal(fake.requests[0].body.messages[0].role, 'system')
      assert.equal(res.body.messages.at(-1).text, 'Proposed. Approve it to apply.')
      // The browser never gets tool output.
      assert.notInclude(JSON.stringify(res.body), 'planId')
      assert.lengthOf(res.body.plans, 1)
      const plan = res.body.plans[0]
      assert.equal(plan.status, 'pending')
      assert.equal(plan.operation, 'project.configure')
      // The card is tied to the round that proposed it.
      const round = res.body.messages.find((m: { role: string }) => m.role === 'tools')
      assert.deepEqual(round.plans, [plan.id])

      // Someone else cannot see the conversation or approve the plan.
      const other = await person('owner')
      const otherApi = await signIn(other)
      const peek = await otherApi('GET', `/copilot/conversations/${res.body.conversationId}`)
      assert.equal(peek.status, 404)
      const steal = await otherApi('POST', `/copilot/plans/${plan.id}/approve`)
      assert.equal(steal.status, 404)

      const ok = await api('POST', `/copilot/plans/${plan.id}/approve`)
      assert.equal(ok.status, 200, JSON.stringify(ok.body))
      const again = await api('POST', `/copilot/plans/${plan.id}/approve`)
      assert.equal(again.status, 409)
      await engine.drain()
      const ran = await Operation.findOrFail(ok.body.operationId)
      assert.equal(ran.name, 'project.configure')
      assert.equal(ran.actorId, owner.id)
      await p.refresh()
      assert.equal(p.memoryMb, 256)

      const shown = await api('GET', `/copilot/conversations/${res.body.conversationId}`)
      assert.equal(shown.body.plans[0].status, 'approved')
      assert.include(shown.body.messages.at(-1).text, 'I approved')

      const gone = await api('DELETE', `/copilot/conversations/${res.body.conversationId}`)
      assert.equal(gone.status, 200)
      assert.lengthOf(await CopilotPlan.all(), 0)
    } finally {
      fake.close()
    }
  })

  test('reject, the off switch, and validation', async ({ assert }) => {
    const owner = await person('owner')
    const api = await signIn(owner)
    const off = await api('POST', '/copilot/chat', { text: 'hi' })
    assert.equal(off.status, 400)
    assert.include(off.body.error, 'turned off')
    const empty = await api('POST', '/copilot/chat', { text: '   ' })
    assert.equal(empty.status, 422)
    const badPage = await api('POST', '/copilot/chat', {
      text: 'hi',
      page: { label: 'x', path: 'javascript:alert(1)' },
    })
    assert.equal(badPage.status, 422)

    await enable()
    const p = await project(owner)
    const { provider } = scripted([
      toolCall('propose_change', {
        action: 'project.configure',
        input: { projectId: p.id, cpus: 1 },
        summary: 'One CPU.',
      }),
      done('Proposed.'),
    ])
    const r = await chat(owner, null, 'one cpu', null, provider)
    const plan = await CopilotPlan.query().where('conversation_id', r.conversation.id).firstOrFail()
    const rejected = await api('POST', `/copilot/plans/${plan.id}/reject`)
    assert.equal(rejected.status, 200)
    const late = await api('POST', `/copilot/plans/${plan.id}/approve`)
    assert.equal(late.status, 409)
    await p.refresh()
    assert.isNull(p.cpus)
  })

  test('members cannot open the AI settings page', async ({ assert }) => {
    const member = await person('member')
    const api = await signIn(member)
    const res = await api('GET', '/settings/ai')
    assert.notEqual(res.status, 200)
  })
})

test.group('Copilot: Anthropic adapter', () => {
  test('sends a Messages request and maps tool use back', async ({ assert }) => {
    const fake = await fakeProvider(() => ({
      id: 'msg_1',
      type: 'message',
      role: 'assistant',
      model: 'claude-opus-5-5',
      content: [
        { type: 'text', text: 'Checking.' },
        { type: 'tool_use', id: 'toolu_1', name: 'list_servers', input: {} },
      ],
      stop_reason: 'tool_use',
      stop_sequence: null,
      usage: { input_tokens: 12, output_tokens: 7 },
    }))
    try {
      const llm = new AnthropicProvider('claude-opus-5-5', 'sk-ant-test', fake.url)
      const out = await llm.complete({
        system: 'sys',
        messages: [{ role: 'user', content: [{ type: 'text', text: 'hi' }] }],
        tools: [
          {
            name: 'list_servers',
            description: 'd',
            inputSchema: { type: 'object', properties: {} },
          },
        ],
      })
      assert.equal(out.stop, 'tool_use')
      assert.deepEqual(out.content[1], {
        type: 'tool_use',
        id: 'toolu_1',
        name: 'list_servers',
        input: {},
      })
      const req = fake.requests[0]
      assert.equal(req.path, '/v1/messages')
      // The SDK sends the key as x-api-key or a bearer token, depending on version.
      assert.include(
        [req.headers['x-api-key'], req.headers.authorization],
        req.headers['x-api-key'] ? 'sk-ant-test' : 'Bearer sk-ant-test'
      )
      assert.equal(req.body.model, 'claude-opus-5-5')
      assert.equal(req.body.tools[0].input_schema.type, 'object')
      assert.notProperty(req.body, 'budget_tokens')
    } finally {
      fake.close()
    }
  })

  test('OpenAI adapter reports provider errors', async ({ assert }) => {
    const fake = await fakeProvider(() => ({ __status: 401, error: { message: 'bad key' } }))
    try {
      const llm = new OpenAIProvider(`${fake.url}/v1`, 'm', 'k')
      await assert.rejects(
        () =>
          llm.complete({
            system: 's',
            messages: [{ role: 'user', content: [{ type: 'text', text: 'hi' }] }],
            tools: [],
          }),
        /HTTP 401: bad key/
      )
      assert.equal(fake.requests[0].headers.authorization, 'Bearer k')
    } finally {
      fake.close()
    }
  })
})
