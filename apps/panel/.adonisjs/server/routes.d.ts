import '@adonisjs/core/types/http'

type ParamValue = string | number | bigint | boolean

export type ScannedRoutes = {
  ALL: {
    'session.create': { paramsTuple?: []; params?: {} }
    'session.store': { paramsTuple?: []; params?: {} }
    'setup.create': { paramsTuple?: []; params?: {} }
    'setup.store': { paramsTuple?: []; params?: {} }
    'overview': { paramsTuple?: []; params?: {} }
    'section.projects': { paramsTuple?: []; params?: {} }
    'section.deployments': { paramsTuple?: []; params?: {} }
    'section.servers': { paramsTuple?: []; params?: {} }
    'section.domains': { paramsTuple?: []; params?: {} }
    'section.databases': { paramsTuple?: []; params?: {} }
    'section.operations': { paramsTuple?: []; params?: {} }
    'section.agents': { paramsTuple?: []; params?: {} }
    'section.settings': { paramsTuple?: []; params?: {} }
    'session.destroy': { paramsTuple?: []; params?: {} }
  }
  GET: {
    'session.create': { paramsTuple?: []; params?: {} }
    'setup.create': { paramsTuple?: []; params?: {} }
    'overview': { paramsTuple?: []; params?: {} }
    'section.projects': { paramsTuple?: []; params?: {} }
    'section.deployments': { paramsTuple?: []; params?: {} }
    'section.servers': { paramsTuple?: []; params?: {} }
    'section.domains': { paramsTuple?: []; params?: {} }
    'section.databases': { paramsTuple?: []; params?: {} }
    'section.operations': { paramsTuple?: []; params?: {} }
    'section.agents': { paramsTuple?: []; params?: {} }
    'section.settings': { paramsTuple?: []; params?: {} }
  }
  HEAD: {
    'session.create': { paramsTuple?: []; params?: {} }
    'setup.create': { paramsTuple?: []; params?: {} }
    'overview': { paramsTuple?: []; params?: {} }
    'section.projects': { paramsTuple?: []; params?: {} }
    'section.deployments': { paramsTuple?: []; params?: {} }
    'section.servers': { paramsTuple?: []; params?: {} }
    'section.domains': { paramsTuple?: []; params?: {} }
    'section.databases': { paramsTuple?: []; params?: {} }
    'section.operations': { paramsTuple?: []; params?: {} }
    'section.agents': { paramsTuple?: []; params?: {} }
    'section.settings': { paramsTuple?: []; params?: {} }
  }
  POST: {
    'session.store': { paramsTuple?: []; params?: {} }
    'setup.store': { paramsTuple?: []; params?: {} }
    'session.destroy': { paramsTuple?: []; params?: {} }
  }
}
declare module '@adonisjs/core/types/http' {
  export interface RoutesList extends ScannedRoutes {}
}