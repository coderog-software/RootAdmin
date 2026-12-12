/* eslint-disable prettier/prettier */
import type { AdonisEndpoint } from '@tuyau/core/types'
import type { Registry } from './schema.d.ts'
import type { ApiDefinition } from './tree.d.ts'

export type { Route, Path } from './schema.d.ts'

const placeholder: any = {}

const routes = {
  'session.create': {
    methods: ["GET","HEAD"],
    pattern: '/login',
    tokens: [[0,"login"]],
    types: placeholder as Registry['session.create']['types'],
  },
  'session.store': {
    methods: ["POST"],
    pattern: '/login',
    tokens: [[0,"login"]],
    types: placeholder as Registry['session.store']['types'],
  },
  'setup.create': {
    methods: ["GET","HEAD"],
    pattern: '/setup',
    tokens: [[0,"setup"]],
    types: placeholder as Registry['setup.create']['types'],
  },
  'setup.store': {
    methods: ["POST"],
    pattern: '/setup',
    tokens: [[0,"setup"]],
    types: placeholder as Registry['setup.store']['types'],
  },
  'overview': {
    methods: ["GET","HEAD"],
    pattern: '/overview',
    tokens: [[0,"overview"]],
    types: placeholder as Registry['overview']['types'],
  },
  'section.projects': {
    methods: ["GET","HEAD"],
    pattern: '/projects',
    tokens: [[0,"projects"]],
    types: placeholder as Registry['section.projects']['types'],
  },
  'section.deployments': {
    methods: ["GET","HEAD"],
    pattern: '/deployments',
    tokens: [[0,"deployments"]],
    types: placeholder as Registry['section.deployments']['types'],
  },
  'section.servers': {
    methods: ["GET","HEAD"],
    pattern: '/servers',
    tokens: [[0,"servers"]],
    types: placeholder as Registry['section.servers']['types'],
  },
  'section.domains': {
    methods: ["GET","HEAD"],
    pattern: '/domains',
    tokens: [[0,"domains"]],
    types: placeholder as Registry['section.domains']['types'],
  },
  'section.databases': {
    methods: ["GET","HEAD"],
    pattern: '/databases',
    tokens: [[0,"databases"]],
    types: placeholder as Registry['section.databases']['types'],
  },
  'section.operations': {
    methods: ["GET","HEAD"],
    pattern: '/operations',
    tokens: [[0,"operations"]],
    types: placeholder as Registry['section.operations']['types'],
  },
  'section.agents': {
    methods: ["GET","HEAD"],
    pattern: '/agents',
    tokens: [[0,"agents"]],
    types: placeholder as Registry['section.agents']['types'],
  },
  'section.settings': {
    methods: ["GET","HEAD"],
    pattern: '/settings',
    tokens: [[0,"settings"]],
    types: placeholder as Registry['section.settings']['types'],
  },
  'session.destroy': {
    methods: ["POST"],
    pattern: '/logout',
    tokens: [[0,"logout"]],
    types: placeholder as Registry['session.destroy']['types'],
  },
} as const satisfies Record<string, AdonisEndpoint>

export { routes }

export const registry = {
  routes,
  $tree: {} as ApiDefinition,
}

declare module '@tuyau/core/types' {
  export interface UserRegistry {
    routes: typeof routes
    $tree: ApiDefinition
  }
}
