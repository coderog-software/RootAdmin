import { test } from '@japa/runner'
import { assignableRoles, grantableScopes, hasRole } from '#app/access'

test.group('Roles and scopes', () => {
  test('role ranking', ({ assert }) => {
    assert.isTrue(hasRole('owner', 'admin'))
    assert.isTrue(hasRole('admin', 'admin'))
    assert.isFalse(hasRole('member', 'admin'))
    assert.isFalse(hasRole('unknown', 'viewer'))
  })

  test('nobody can assign a role above their own', ({ assert }) => {
    assert.notInclude(assignableRoles('admin'), 'owner')
    assert.include(assignableRoles('owner'), 'owner')
    assert.isEmpty(assignableRoles('member'))
  })

  test('token scopes are capped by role', ({ assert }) => {
    assert.include(grantableScopes('admin'), 'team:admin')
    assert.notInclude(grantableScopes('member'), 'team:admin')
    assert.include(grantableScopes('admin'), 'customers:write')
    assert.notInclude(grantableScopes('member'), 'customers:read')
    assert.deepEqual(grantableScopes('viewer'), [
      'projects:read',
      'servers:read',
      'operations:read',
    ])
  })
})
