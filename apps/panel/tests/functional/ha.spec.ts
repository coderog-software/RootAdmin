import { test } from '@japa/runner'
import { DateTime } from 'luxon'
import testUtils from '@adonisjs/core/services/test_utils'
import { holdLease, leaseHolder } from '#services/lease'
import { settings } from '#services/settings'

test.group('Several panels (M16)', (group) => {
  group.each.setup(() => testUtils.db().withGlobalTransaction())
  group.each.teardown(() => settings.clearCache())

  test('one panel at a time holds the scheduler lease; another takes it when it lapses', async ({
    assert,
  }) => {
    const t0 = DateTime.now()
    assert.isTrue(await holdLease('scheduler', 150, t0, 'panel-a'))
    assert.isFalse(await holdLease('scheduler', 150, t0.plus({ seconds: 60 }), 'panel-b'))
    assert.isTrue(await holdLease('scheduler', 150, t0.plus({ seconds: 60 }), 'panel-a'))
    assert.equal(await leaseHolder('scheduler', t0.plus({ seconds: 61 })), 'panel-a')
    // panel-a stops renewing: after the lease runs out, panel-b takes over.
    const later = t0.plus({ seconds: 60 + 151 })
    assert.isTrue(await holdLease('scheduler', 150, later, 'panel-b'))
    assert.isFalse(await holdLease('scheduler', 150, later.plus({ seconds: 1 }), 'panel-a'))
  })

  test('a value made once is the same for every panel that races to make it', async ({
    assert,
  }) => {
    const first = await settings.add('test.identity', { key: 'made-by-a' })
    const second = await settings.add('test.identity', { key: 'made-by-b' })
    assert.deepEqual(first, { key: 'made-by-a' })
    assert.deepEqual(second, { key: 'made-by-a' })
    assert.deepEqual(await settings.get('test.identity', null), { key: 'made-by-a' })
  })
})
