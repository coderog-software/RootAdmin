import '@adonisjs/core/types/http'

type ParamValue = string | number | bigint | boolean

export type ScannedRoutes = {
  ALL: {
    'session.create': { paramsTuple?: []; params?: {} }
    'session.store': { paramsTuple?: []; params?: {} }
    'mfa.challenge': { paramsTuple?: []; params?: {} }
    'mfa.verify': { paramsTuple?: []; params?: {} }
    'setup.create': { paramsTuple?: []; params?: {} }
    'setup.store': { paramsTuple?: []; params?: {} }
    'invite.show': { paramsTuple: [ParamValue]; params: {'token': ParamValue} }
    'invite.accept': { paramsTuple: [ParamValue]; params: {'token': ParamValue} }
    'overview': { paramsTuple?: []; params?: {} }
    'section.projects': { paramsTuple?: []; params?: {} }
    'section.deployments': { paramsTuple?: []; params?: {} }
    'section.servers': { paramsTuple?: []; params?: {} }
    'section.domains': { paramsTuple?: []; params?: {} }
    'section.databases': { paramsTuple?: []; params?: {} }
    'section.operations': { paramsTuple?: []; params?: {} }
    'settings.profile': { paramsTuple?: []; params?: {} }
    'settings.profile.update': { paramsTuple?: []; params?: {} }
    'settings.password': { paramsTuple?: []; params?: {} }
    'settings.security': { paramsTuple?: []; params?: {} }
    'settings.mfa.start': { paramsTuple?: []; params?: {} }
    'settings.mfa.confirm': { paramsTuple?: []; params?: {} }
    'settings.mfa.recovery': { paramsTuple?: []; params?: {} }
    'settings.mfa.disable': { paramsTuple?: []; params?: {} }
    'settings.tokens': { paramsTuple?: []; params?: {} }
    'settings.tokens.store': { paramsTuple?: []; params?: {} }
    'settings.tokens.destroy': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'settings.team': { paramsTuple?: []; params?: {} }
    'settings.team.invite': { paramsTuple?: []; params?: {} }
    'settings.team.invite.revoke': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'settings.team.role': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'settings.team.toggle': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'agents.index': { paramsTuple?: []; params?: {} }
    'agents.store': { paramsTuple?: []; params?: {} }
    'agents.tokens.store': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'agents.tokens.destroy': { paramsTuple: [ParamValue,ParamValue]; params: {'id': ParamValue,'tokenId': ParamValue} }
    'agents.toggle': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'session.destroy': { paramsTuple?: []; params?: {} }
    'api.me': { paramsTuple?: []; params?: {} }
  }
  GET: {
    'session.create': { paramsTuple?: []; params?: {} }
    'mfa.challenge': { paramsTuple?: []; params?: {} }
    'setup.create': { paramsTuple?: []; params?: {} }
    'invite.show': { paramsTuple: [ParamValue]; params: {'token': ParamValue} }
    'overview': { paramsTuple?: []; params?: {} }
    'section.projects': { paramsTuple?: []; params?: {} }
    'section.deployments': { paramsTuple?: []; params?: {} }
    'section.servers': { paramsTuple?: []; params?: {} }
    'section.domains': { paramsTuple?: []; params?: {} }
    'section.databases': { paramsTuple?: []; params?: {} }
    'section.operations': { paramsTuple?: []; params?: {} }
    'settings.profile': { paramsTuple?: []; params?: {} }
    'settings.security': { paramsTuple?: []; params?: {} }
    'settings.tokens': { paramsTuple?: []; params?: {} }
    'settings.team': { paramsTuple?: []; params?: {} }
    'agents.index': { paramsTuple?: []; params?: {} }
    'api.me': { paramsTuple?: []; params?: {} }
  }
  HEAD: {
    'session.create': { paramsTuple?: []; params?: {} }
    'mfa.challenge': { paramsTuple?: []; params?: {} }
    'setup.create': { paramsTuple?: []; params?: {} }
    'invite.show': { paramsTuple: [ParamValue]; params: {'token': ParamValue} }
    'overview': { paramsTuple?: []; params?: {} }
    'section.projects': { paramsTuple?: []; params?: {} }
    'section.deployments': { paramsTuple?: []; params?: {} }
    'section.servers': { paramsTuple?: []; params?: {} }
    'section.domains': { paramsTuple?: []; params?: {} }
    'section.databases': { paramsTuple?: []; params?: {} }
    'section.operations': { paramsTuple?: []; params?: {} }
    'settings.profile': { paramsTuple?: []; params?: {} }
    'settings.security': { paramsTuple?: []; params?: {} }
    'settings.tokens': { paramsTuple?: []; params?: {} }
    'settings.team': { paramsTuple?: []; params?: {} }
    'agents.index': { paramsTuple?: []; params?: {} }
    'api.me': { paramsTuple?: []; params?: {} }
  }
  POST: {
    'session.store': { paramsTuple?: []; params?: {} }
    'mfa.verify': { paramsTuple?: []; params?: {} }
    'setup.store': { paramsTuple?: []; params?: {} }
    'invite.accept': { paramsTuple: [ParamValue]; params: {'token': ParamValue} }
    'settings.mfa.start': { paramsTuple?: []; params?: {} }
    'settings.mfa.confirm': { paramsTuple?: []; params?: {} }
    'settings.mfa.recovery': { paramsTuple?: []; params?: {} }
    'settings.tokens.store': { paramsTuple?: []; params?: {} }
    'settings.team.invite': { paramsTuple?: []; params?: {} }
    'settings.team.toggle': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'agents.store': { paramsTuple?: []; params?: {} }
    'agents.tokens.store': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'agents.toggle': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'session.destroy': { paramsTuple?: []; params?: {} }
  }
  PUT: {
    'settings.profile.update': { paramsTuple?: []; params?: {} }
    'settings.password': { paramsTuple?: []; params?: {} }
    'settings.team.role': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
  }
  DELETE: {
    'settings.mfa.disable': { paramsTuple?: []; params?: {} }
    'settings.tokens.destroy': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'settings.team.invite.revoke': { paramsTuple: [ParamValue]; params: {'id': ParamValue} }
    'agents.tokens.destroy': { paramsTuple: [ParamValue,ParamValue]; params: {'id': ParamValue,'tokenId': ParamValue} }
  }
}
declare module '@adonisjs/core/types/http' {
  export interface RoutesList extends ScannedRoutes {}
}