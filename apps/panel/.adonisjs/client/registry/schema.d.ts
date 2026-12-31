/* eslint-disable prettier/prettier */
/// <reference path="../manifest.d.ts" />

import type { ExtractBody, ExtractErrorResponse, ExtractQuery, ExtractQueryForGet, ExtractRawResponse, ExtractResponse, Method, PathWithRegistry, PatternsByMethod, RouteWithRegistry } from '@tuyau/core/types'
import type { InferInput, SimpleError } from '@vinejs/vine/types'
import type { routes } from './index.ts'

export type ParamValue = string | number | bigint | boolean

export interface Registry {
  'brand.logo': {
    methods: ["GET","HEAD"]
    pattern: '/brand/logo'
    types: {
      body: {}
      paramsTuple: []
      params: {}
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/brand_controller').default['panelLogo']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/brand_controller').default['panelLogo']>>>
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/brand_controller').default['panelLogo']>>>
    }
  }
  'brand.reseller_logo': {
    methods: ["GET","HEAD"]
    pattern: '/brand/logo/:id'
    types: {
      body: {}
      paramsTuple: [ParamValue]
      params: { id: ParamValue }
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/brand_controller').default['resellerLogo']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/brand_controller').default['resellerLogo']>>>
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/brand_controller').default['resellerLogo']>>>
    }
  }
  'session.create': {
    methods: ["GET","HEAD"]
    pattern: '/login'
    types: {
      body: {}
      paramsTuple: []
      params: {}
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/session_controller').default['create']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/session_controller').default['create']>>>
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/session_controller').default['create']>>>
    }
  }
  'session.store': {
    methods: ["POST"]
    pattern: '/login'
    types: {
      body: ExtractBody<InferInput<(typeof import('#validators/user').loginValidator)>>
      paramsTuple: []
      params: {}
      query: ExtractQuery<InferInput<(typeof import('#validators/user').loginValidator)>>
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/session_controller').default['store']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/session_controller').default['store']>>> | { status: 422; response: { errors: SimpleError[] } }
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/session_controller').default['store']>>> | { status: 422; response: { errors: SimpleError[] } }
    }
  }
  'sso.start': {
    methods: ["GET","HEAD"]
    pattern: '/login/sso'
    types: {
      body: {}
      paramsTuple: []
      params: {}
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/sso_controller').default['start']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/sso_controller').default['start']>>>
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/sso_controller').default['start']>>>
    }
  }
  'sso.callback': {
    methods: ["GET","HEAD"]
    pattern: '/login/sso/callback'
    types: {
      body: {}
      paramsTuple: []
      params: {}
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/sso_controller').default['callback']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/sso_controller').default['callback']>>>
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/sso_controller').default['callback']>>>
    }
  }
  'mfa.challenge': {
    methods: ["GET","HEAD"]
    pattern: '/login/verify'
    types: {
      body: {}
      paramsTuple: []
      params: {}
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/session_controller').default['challenge']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/session_controller').default['challenge']>>>
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/session_controller').default['challenge']>>>
    }
  }
  'mfa.verify': {
    methods: ["POST"]
    pattern: '/login/verify'
    types: {
      body: ExtractBody<InferInput<(typeof import('#validators/user').mfaCodeValidator)>>
      paramsTuple: []
      params: {}
      query: ExtractQuery<InferInput<(typeof import('#validators/user').mfaCodeValidator)>>
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/session_controller').default['verify']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/session_controller').default['verify']>>> | { status: 422; response: { errors: SimpleError[] } }
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/session_controller').default['verify']>>> | { status: 422; response: { errors: SimpleError[] } }
    }
  }
  'setup.create': {
    methods: ["GET","HEAD"]
    pattern: '/setup'
    types: {
      body: {}
      paramsTuple: []
      params: {}
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/setup_controller').default['create']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/setup_controller').default['create']>>>
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/setup_controller').default['create']>>>
    }
  }
  'setup.store': {
    methods: ["POST"]
    pattern: '/setup'
    types: {
      body: ExtractBody<InferInput<(typeof import('#validators/user').setupValidator)>>
      paramsTuple: []
      params: {}
      query: ExtractQuery<InferInput<(typeof import('#validators/user').setupValidator)>>
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/setup_controller').default['store']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/setup_controller').default['store']>>> | { status: 422; response: { errors: SimpleError[] } }
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/setup_controller').default['store']>>> | { status: 422; response: { errors: SimpleError[] } }
    }
  }
  'invite.show': {
    methods: ["GET","HEAD"]
    pattern: '/invite/:token'
    types: {
      body: {}
      paramsTuple: [ParamValue]
      params: { token: ParamValue }
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/invites_controller').default['show']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/invites_controller').default['show']>>>
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/invites_controller').default['show']>>>
    }
  }
  'invite.accept': {
    methods: ["POST"]
    pattern: '/invite/:token'
    types: {
      body: ExtractBody<InferInput<(typeof import('#validators/user').acceptInviteValidator)>>
      paramsTuple: [ParamValue]
      params: { token: ParamValue }
      query: ExtractQuery<InferInput<(typeof import('#validators/user').acceptInviteValidator)>>
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/invites_controller').default['accept']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/invites_controller').default['accept']>>> | { status: 422; response: { errors: SimpleError[] } }
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/invites_controller').default['accept']>>> | { status: 422; response: { errors: SimpleError[] } }
    }
  }
  'login_link.show': {
    methods: ["GET","HEAD"]
    pattern: '/login/link/:token'
    types: {
      body: {}
      paramsTuple: [ParamValue]
      params: { token: ParamValue }
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/login_links_controller').default['show']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/login_links_controller').default['show']>>>
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/login_links_controller').default['show']>>>
    }
  }
  'login_link.store': {
    methods: ["POST"]
    pattern: '/login/link/:token'
    types: {
      body: {}
      paramsTuple: [ParamValue]
      params: { token: ParamValue }
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/login_links_controller').default['store']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/login_links_controller').default['store']>>>
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/login_links_controller').default['store']>>>
    }
  }
  'overview': {
    methods: ["GET","HEAD"]
    pattern: '/overview'
    types: {
      body: {}
      paramsTuple: []
      params: {}
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/overview_controller').default['index']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/overview_controller').default['index']>>>
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/overview_controller').default['index']>>>
    }
  }
  'operations.index': {
    methods: ["GET","HEAD"]
    pattern: '/operations'
    types: {
      body: {}
      paramsTuple: []
      params: {}
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/operations_controller').default['index']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/operations_controller').default['index']>>>
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/operations_controller').default['index']>>>
    }
  }
  'operations.store': {
    methods: ["POST"]
    pattern: '/operations'
    types: {
      body: ExtractBody<InferInput<(typeof import('#validators/operation').operationRequestValidator)>>
      paramsTuple: []
      params: {}
      query: ExtractQuery<InferInput<(typeof import('#validators/operation').operationRequestValidator)>>
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/operations_controller').default['store']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/operations_controller').default['store']>>> | { status: 422; response: { errors: SimpleError[] } }
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/operations_controller').default['store']>>> | { status: 422; response: { errors: SimpleError[] } }
    }
  }
  'operations.show': {
    methods: ["GET","HEAD"]
    pattern: '/operations/:id'
    types: {
      body: {}
      paramsTuple: [ParamValue]
      params: { id: ParamValue }
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/operations_controller').default['show']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/operations_controller').default['show']>>>
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/operations_controller').default['show']>>>
    }
  }
  'operations.cancel': {
    methods: ["POST"]
    pattern: '/operations/:id/cancel'
    types: {
      body: {}
      paramsTuple: [ParamValue]
      params: { id: ParamValue }
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/operations_controller').default['cancel']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/operations_controller').default['cancel']>>>
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/operations_controller').default['cancel']>>>
    }
  }
  'operations.approve': {
    methods: ["POST"]
    pattern: '/operations/:id/approve'
    types: {
      body: ExtractBody<InferInput<(typeof import('#validators/operation').decisionValidator)>>
      paramsTuple: [ParamValue]
      params: { id: ParamValue }
      query: ExtractQuery<InferInput<(typeof import('#validators/operation').decisionValidator)>>
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/operations_controller').default['approve']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/operations_controller').default['approve']>>> | { status: 422; response: { errors: SimpleError[] } }
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/operations_controller').default['approve']>>> | { status: 422; response: { errors: SimpleError[] } }
    }
  }
  'operations.reject': {
    methods: ["POST"]
    pattern: '/operations/:id/reject'
    types: {
      body: ExtractBody<InferInput<(typeof import('#validators/operation').decisionValidator)>>
      paramsTuple: [ParamValue]
      params: { id: ParamValue }
      query: ExtractQuery<InferInput<(typeof import('#validators/operation').decisionValidator)>>
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/operations_controller').default['reject']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/operations_controller').default['reject']>>> | { status: 422; response: { errors: SimpleError[] } }
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/operations_controller').default['reject']>>> | { status: 422; response: { errors: SimpleError[] } }
    }
  }
  'servers.index': {
    methods: ["GET","HEAD"]
    pattern: '/servers'
    types: {
      body: {}
      paramsTuple: []
      params: {}
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/servers_controller').default['index']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/servers_controller').default['index']>>>
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/servers_controller').default['index']>>>
    }
  }
  'servers.show': {
    methods: ["GET","HEAD"]
    pattern: '/servers/:id'
    types: {
      body: {}
      paramsTuple: [ParamValue]
      params: { id: ParamValue }
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/servers_controller').default['show']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/servers_controller').default['show']>>>
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/servers_controller').default['show']>>>
    }
  }
  'domains.index': {
    methods: ["GET","HEAD"]
    pattern: '/domains'
    types: {
      body: {}
      paramsTuple: []
      params: {}
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/domains_controller').default['index']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/domains_controller').default['index']>>>
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/domains_controller').default['index']>>>
    }
  }
  'databases.index': {
    methods: ["GET","HEAD"]
    pattern: '/databases'
    types: {
      body: {}
      paramsTuple: []
      params: {}
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/addons_controller').default['index']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/addons_controller').default['index']>>>
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/addons_controller').default['index']>>>
    }
  }
  'backups.index': {
    methods: ["GET","HEAD"]
    pattern: '/backups'
    types: {
      body: {}
      paramsTuple: []
      params: {}
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/backups_controller').default['index']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/backups_controller').default['index']>>>
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/backups_controller').default['index']>>>
    }
  }
  'secrets.index': {
    methods: ["GET","HEAD"]
    pattern: '/secrets'
    types: {
      body: {}
      paramsTuple: []
      params: {}
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/secrets_controller').default['index']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/secrets_controller').default['index']>>>
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/secrets_controller').default['index']>>>
    }
  }
  'security.build': {
    methods: ["GET","HEAD"]
    pattern: '/security/builds/:id'
    types: {
      body: {}
      paramsTuple: [ParamValue]
      params: { id: ParamValue }
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/security_controller').default['build']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/security_controller').default['build']>>>
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/security_controller').default['build']>>>
    }
  }
  'databases.show': {
    methods: ["GET","HEAD"]
    pattern: '/databases/:id'
    types: {
      body: {}
      paramsTuple: [ParamValue]
      params: { id: ParamValue }
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/addons_controller').default['show']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/addons_controller').default['show']>>>
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/addons_controller').default['show']>>>
    }
  }
  'monitoring.index': {
    methods: ["GET","HEAD"]
    pattern: '/monitoring'
    types: {
      body: {}
      paramsTuple: []
      params: {}
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/monitoring_controller').default['index']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/monitoring_controller').default['index']>>>
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/monitoring_controller').default['index']>>>
    }
  }
  'logs.show': {
    methods: ["GET","HEAD"]
    pattern: '/logs/:kind/:id'
    types: {
      body: {}
      paramsTuple: [ParamValue, ParamValue]
      params: { kind: ParamValue; id: ParamValue }
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/monitoring_controller').default['logs']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/monitoring_controller').default['logs']>>>
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/monitoring_controller').default['logs']>>>
    }
  }
  'projects.index': {
    methods: ["GET","HEAD"]
    pattern: '/projects'
    types: {
      body: {}
      paramsTuple: []
      params: {}
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/projects_controller').default['index']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/projects_controller').default['index']>>>
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/projects_controller').default['index']>>>
    }
  }
  'catalogue.index': {
    methods: ["GET","HEAD"]
    pattern: '/catalogue'
    types: {
      body: {}
      paramsTuple: []
      params: {}
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/catalogue_controller').default['index']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/catalogue_controller').default['index']>>>
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/catalogue_controller').default['index']>>>
    }
  }
  'imports.index': {
    methods: ["GET","HEAD"]
    pattern: '/imports'
    types: {
      body: {}
      paramsTuple: []
      params: {}
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/imports_controller').default['index']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/imports_controller').default['index']>>>
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/imports_controller').default['index']>>>
    }
  }
  'imports.preview': {
    methods: ["POST"]
    pattern: '/imports/preview'
    types: {
      body: {}
      paramsTuple: []
      params: {}
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/imports_controller').default['preview']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/imports_controller').default['preview']>>>
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/imports_controller').default['preview']>>>
    }
  }
  'imports.cpanel': {
    methods: ["POST"]
    pattern: '/imports/cpanel'
    types: {
      body: {}
      paramsTuple: []
      params: {}
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/imports_controller').default['cpanelUpload']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/imports_controller').default['cpanelUpload']>>>
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/imports_controller').default['cpanelUpload']>>>
    }
  }
  'imports.cpanel.fetch': {
    methods: ["POST"]
    pattern: '/imports/cpanel/fetch'
    types: {
      body: {}
      paramsTuple: []
      params: {}
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/imports_controller').default['cpanelFetch']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/imports_controller').default['cpanelFetch']>>>
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/imports_controller').default['cpanelFetch']>>>
    }
  }
  'imports.cpanel.url': {
    methods: ["POST"]
    pattern: '/imports/cpanel/url'
    types: {
      body: {}
      paramsTuple: []
      params: {}
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/imports_controller').default['cpanelUrl']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/imports_controller').default['cpanelUrl']>>>
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/imports_controller').default['cpanelUrl']>>>
    }
  }
  'imports.cpanel.fetch.status': {
    methods: ["GET","HEAD"]
    pattern: '/imports/cpanel/fetch/:id'
    types: {
      body: {}
      paramsTuple: [ParamValue]
      params: { id: ParamValue }
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/imports_controller').default['cpanelFetchStatus']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/imports_controller').default['cpanelFetchStatus']>>>
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/imports_controller').default['cpanelFetchStatus']>>>
    }
  }
  'deployments.index': {
    methods: ["GET","HEAD"]
    pattern: '/deployments'
    types: {
      body: {}
      paramsTuple: []
      params: {}
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/projects_controller').default['deployments']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/projects_controller').default['deployments']>>>
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/projects_controller').default['deployments']>>>
    }
  }
  'projects.show': {
    methods: ["GET","HEAD"]
    pattern: '/projects/:id'
    types: {
      body: {}
      paramsTuple: [ParamValue]
      params: { id: ParamValue }
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/projects_controller').default['show']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/projects_controller').default['show']>>>
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/projects_controller').default['show']>>>
    }
  }
  'projects.traffic': {
    methods: ["GET","HEAD"]
    pattern: '/projects/:id/traffic'
    types: {
      body: {}
      paramsTuple: [ParamValue]
      params: { id: ParamValue }
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/projects_controller').default['traffic']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/projects_controller').default['traffic']>>>
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/projects_controller').default['traffic']>>>
    }
  }
  'builds.show': {
    methods: ["GET","HEAD"]
    pattern: '/builds/:id'
    types: {
      body: {}
      paramsTuple: [ParamValue]
      params: { id: ParamValue }
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/projects_controller').default['build']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/projects_controller').default['build']>>>
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/projects_controller').default['build']>>>
    }
  }
  'builds.log': {
    methods: ["GET","HEAD"]
    pattern: '/builds/:id/log'
    types: {
      body: {}
      paramsTuple: [ParamValue]
      params: { id: ParamValue }
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/projects_controller').default['buildLog']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/projects_controller').default['buildLog']>>>
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/projects_controller').default['buildLog']>>>
    }
  }
  'settings.profile': {
    methods: ["GET","HEAD"]
    pattern: '/settings'
    types: {
      body: {}
      paramsTuple: []
      params: {}
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/settings/profile_controller').default['show']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/settings/profile_controller').default['show']>>>
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/settings/profile_controller').default['show']>>>
    }
  }
  'settings.profile.update': {
    methods: ["PUT"]
    pattern: '/settings/profile'
    types: {
      body: ExtractBody<InferInput<(typeof import('#validators/user').profileValidator)>>
      paramsTuple: []
      params: {}
      query: ExtractQuery<InferInput<(typeof import('#validators/user').profileValidator)>>
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/settings/profile_controller').default['update']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/settings/profile_controller').default['update']>>> | { status: 422; response: { errors: SimpleError[] } }
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/settings/profile_controller').default['update']>>> | { status: 422; response: { errors: SimpleError[] } }
    }
  }
  'settings.password': {
    methods: ["PUT"]
    pattern: '/settings/password'
    types: {
      body: ExtractBody<InferInput<(typeof import('#validators/user').passwordChangeValidator)>>
      paramsTuple: []
      params: {}
      query: ExtractQuery<InferInput<(typeof import('#validators/user').passwordChangeValidator)>>
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/settings/profile_controller').default['password']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/settings/profile_controller').default['password']>>> | { status: 422; response: { errors: SimpleError[] } }
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/settings/profile_controller').default['password']>>> | { status: 422; response: { errors: SimpleError[] } }
    }
  }
  'settings.security': {
    methods: ["GET","HEAD"]
    pattern: '/settings/security'
    types: {
      body: {}
      paramsTuple: []
      params: {}
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/settings/security_controller').default['show']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/settings/security_controller').default['show']>>>
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/settings/security_controller').default['show']>>>
    }
  }
  'settings.mfa.start': {
    methods: ["POST"]
    pattern: '/settings/security/mfa'
    types: {
      body: {}
      paramsTuple: []
      params: {}
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/settings/security_controller').default['start']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/settings/security_controller').default['start']>>>
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/settings/security_controller').default['start']>>>
    }
  }
  'settings.mfa.confirm': {
    methods: ["POST"]
    pattern: '/settings/security/mfa/confirm'
    types: {
      body: ExtractBody<InferInput<(typeof import('#validators/user').mfaCodeValidator)>>
      paramsTuple: []
      params: {}
      query: ExtractQuery<InferInput<(typeof import('#validators/user').mfaCodeValidator)>>
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/settings/security_controller').default['confirm']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/settings/security_controller').default['confirm']>>> | { status: 422; response: { errors: SimpleError[] } }
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/settings/security_controller').default['confirm']>>> | { status: 422; response: { errors: SimpleError[] } }
    }
  }
  'settings.mfa.recovery': {
    methods: ["POST"]
    pattern: '/settings/security/mfa/recovery'
    types: {
      body: ExtractBody<InferInput<(typeof import('#validators/user').mfaCodeValidator)>>
      paramsTuple: []
      params: {}
      query: ExtractQuery<InferInput<(typeof import('#validators/user').mfaCodeValidator)>>
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/settings/security_controller').default['regenerate']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/settings/security_controller').default['regenerate']>>> | { status: 422; response: { errors: SimpleError[] } }
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/settings/security_controller').default['regenerate']>>> | { status: 422; response: { errors: SimpleError[] } }
    }
  }
  'settings.mfa.disable': {
    methods: ["DELETE"]
    pattern: '/settings/security/mfa'
    types: {
      body: {}
      paramsTuple: []
      params: {}
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/settings/security_controller').default['disable']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/settings/security_controller').default['disable']>>>
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/settings/security_controller').default['disable']>>>
    }
  }
  'settings.tokens': {
    methods: ["GET","HEAD"]
    pattern: '/settings/tokens'
    types: {
      body: {}
      paramsTuple: []
      params: {}
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/settings/tokens_controller').default['index']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/settings/tokens_controller').default['index']>>>
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/settings/tokens_controller').default['index']>>>
    }
  }
  'settings.tokens.store': {
    methods: ["POST"]
    pattern: '/settings/tokens'
    types: {
      body: ExtractBody<InferInput<(typeof import('#validators/user').tokenValidator)>>
      paramsTuple: []
      params: {}
      query: ExtractQuery<InferInput<(typeof import('#validators/user').tokenValidator)>>
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/settings/tokens_controller').default['store']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/settings/tokens_controller').default['store']>>> | { status: 422; response: { errors: SimpleError[] } }
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/settings/tokens_controller').default['store']>>> | { status: 422; response: { errors: SimpleError[] } }
    }
  }
  'settings.tokens.destroy': {
    methods: ["DELETE"]
    pattern: '/settings/tokens/:id'
    types: {
      body: {}
      paramsTuple: [ParamValue]
      params: { id: ParamValue }
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/settings/tokens_controller').default['destroy']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/settings/tokens_controller').default['destroy']>>>
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/settings/tokens_controller').default['destroy']>>>
    }
  }
  'settings.connections': {
    methods: ["GET","HEAD"]
    pattern: '/settings/connections'
    types: {
      body: {}
      paramsTuple: []
      params: {}
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/settings/connections_controller').default['index']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/settings/connections_controller').default['index']>>>
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/settings/connections_controller').default['index']>>>
    }
  }
  'settings.connections.destroy': {
    methods: ["DELETE"]
    pattern: '/settings/connections/:id'
    types: {
      body: {}
      paramsTuple: [ParamValue]
      params: { id: ParamValue }
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/settings/connections_controller').default['destroy']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/settings/connections_controller').default['destroy']>>>
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/settings/connections_controller').default['destroy']>>>
    }
  }
  'oauth.consent': {
    methods: ["GET","HEAD"]
    pattern: '/oauth/consent'
    types: {
      body: {}
      paramsTuple: []
      params: {}
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/oauth_controller').default['show']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/oauth_controller').default['show']>>>
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/oauth_controller').default['show']>>>
    }
  }
  'oauth.decide': {
    methods: ["POST"]
    pattern: '/oauth/consent'
    types: {
      body: ExtractBody<InferInput<(typeof import('#validators/oauth').oauthDecisionValidator)>>
      paramsTuple: []
      params: {}
      query: ExtractQuery<InferInput<(typeof import('#validators/oauth').oauthDecisionValidator)>>
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/oauth_controller').default['decide']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/oauth_controller').default['decide']>>> | { status: 422; response: { errors: SimpleError[] } }
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/oauth_controller').default['decide']>>> | { status: 422; response: { errors: SimpleError[] } }
    }
  }
  'copilot.state': {
    methods: ["GET","HEAD"]
    pattern: '/copilot/state'
    types: {
      body: {}
      paramsTuple: []
      params: {}
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/copilot_controller').default['state']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/copilot_controller').default['state']>>>
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/copilot_controller').default['state']>>>
    }
  }
  'copilot.show': {
    methods: ["GET","HEAD"]
    pattern: '/copilot/conversations/:id'
    types: {
      body: {}
      paramsTuple: [ParamValue]
      params: { id: ParamValue }
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/copilot_controller').default['show']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/copilot_controller').default['show']>>>
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/copilot_controller').default['show']>>>
    }
  }
  'copilot.destroy': {
    methods: ["DELETE"]
    pattern: '/copilot/conversations/:id'
    types: {
      body: {}
      paramsTuple: [ParamValue]
      params: { id: ParamValue }
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/copilot_controller').default['destroy']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/copilot_controller').default['destroy']>>>
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/copilot_controller').default['destroy']>>>
    }
  }
  'copilot.chat': {
    methods: ["POST"]
    pattern: '/copilot/chat'
    types: {
      body: {}
      paramsTuple: []
      params: {}
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/copilot_controller').default['chat']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/copilot_controller').default['chat']>>>
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/copilot_controller').default['chat']>>>
    }
  }
  'copilot.approve': {
    methods: ["POST"]
    pattern: '/copilot/plans/:id/approve'
    types: {
      body: {}
      paramsTuple: [ParamValue]
      params: { id: ParamValue }
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/copilot_controller').default['approve']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/copilot_controller').default['approve']>>>
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/copilot_controller').default['approve']>>>
    }
  }
  'copilot.reject': {
    methods: ["POST"]
    pattern: '/copilot/plans/:id/reject'
    types: {
      body: {}
      paramsTuple: [ParamValue]
      params: { id: ParamValue }
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/copilot_controller').default['reject']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/copilot_controller').default['reject']>>>
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/copilot_controller').default['reject']>>>
    }
  }
  'settings.team': {
    methods: ["GET","HEAD"]
    pattern: '/settings/team'
    types: {
      body: {}
      paramsTuple: []
      params: {}
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/settings/team_controller').default['index']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/settings/team_controller').default['index']>>>
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/settings/team_controller').default['index']>>>
    }
  }
  'settings.team.invite': {
    methods: ["POST"]
    pattern: '/settings/team/invites'
    types: {
      body: ExtractBody<InferInput<(typeof import('#validators/user').inviteValidator)>>
      paramsTuple: []
      params: {}
      query: ExtractQuery<InferInput<(typeof import('#validators/user').inviteValidator)>>
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/settings/team_controller').default['invite']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/settings/team_controller').default['invite']>>> | { status: 422; response: { errors: SimpleError[] } }
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/settings/team_controller').default['invite']>>> | { status: 422; response: { errors: SimpleError[] } }
    }
  }
  'settings.team.invite.revoke': {
    methods: ["DELETE"]
    pattern: '/settings/team/invites/:id'
    types: {
      body: {}
      paramsTuple: [ParamValue]
      params: { id: ParamValue }
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/settings/team_controller').default['revokeInvite']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/settings/team_controller').default['revokeInvite']>>>
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/settings/team_controller').default['revokeInvite']>>>
    }
  }
  'settings.team.role': {
    methods: ["PUT"]
    pattern: '/settings/team/:id/role'
    types: {
      body: ExtractBody<InferInput<(typeof import('#validators/user').roleChangeValidator)>>
      paramsTuple: [ParamValue]
      params: { id: ParamValue }
      query: ExtractQuery<InferInput<(typeof import('#validators/user').roleChangeValidator)>>
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/settings/team_controller').default['updateRole']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/settings/team_controller').default['updateRole']>>> | { status: 422; response: { errors: SimpleError[] } }
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/settings/team_controller').default['updateRole']>>> | { status: 422; response: { errors: SimpleError[] } }
    }
  }
  'settings.team.toggle': {
    methods: ["POST"]
    pattern: '/settings/team/:id/toggle'
    types: {
      body: {}
      paramsTuple: [ParamValue]
      params: { id: ParamValue }
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/settings/team_controller').default['toggleDisabled']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/settings/team_controller').default['toggleDisabled']>>>
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/settings/team_controller').default['toggleDisabled']>>>
    }
  }
  'servers.store': {
    methods: ["POST"]
    pattern: '/servers'
    types: {
      body: ExtractBody<InferInput<(typeof import('#validators/server').serverValidator)>>
      paramsTuple: []
      params: {}
      query: ExtractQuery<InferInput<(typeof import('#validators/server').serverValidator)>>
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/servers_controller').default['store']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/servers_controller').default['store']>>> | { status: 422; response: { errors: SimpleError[] } }
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/servers_controller').default['store']>>> | { status: 422; response: { errors: SimpleError[] } }
    }
  }
  'servers.reenroll': {
    methods: ["POST"]
    pattern: '/servers/:id/reenroll'
    types: {
      body: {}
      paramsTuple: [ParamValue]
      params: { id: ParamValue }
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/servers_controller').default['reenroll']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/servers_controller').default['reenroll']>>>
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/servers_controller').default['reenroll']>>>
    }
  }
  'servers.disable': {
    methods: ["POST"]
    pattern: '/servers/:id/disable'
    types: {
      body: {}
      paramsTuple: [ParamValue]
      params: { id: ParamValue }
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/servers_controller').default['disable']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/servers_controller').default['disable']>>>
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/servers_controller').default['disable']>>>
    }
  }
  'servers.destroy': {
    methods: ["DELETE"]
    pattern: '/servers/:id'
    types: {
      body: {}
      paramsTuple: [ParamValue]
      params: { id: ParamValue }
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/servers_controller').default['destroy']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/servers_controller').default['destroy']>>>
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/servers_controller').default['destroy']>>>
    }
  }
  'databases.reveal': {
    methods: ["POST"]
    pattern: '/databases/:id/reveal'
    types: {
      body: {}
      paramsTuple: [ParamValue]
      params: { id: ParamValue }
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/addons_controller').default['reveal']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/addons_controller').default['reveal']>>>
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/addons_controller').default['reveal']>>>
    }
  }
  'backups.key': {
    methods: ["POST"]
    pattern: '/backups/targets/:id/key'
    types: {
      body: {}
      paramsTuple: [ParamValue]
      params: { id: ParamValue }
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/backups_controller').default['revealKey']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/backups_controller').default['revealKey']>>>
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/backups_controller').default['revealKey']>>>
    }
  }
  'settings.ai': {
    methods: ["GET","HEAD"]
    pattern: '/settings/ai'
    types: {
      body: {}
      paramsTuple: []
      params: {}
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/copilot_controller').default['settings']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/copilot_controller').default['settings']>>>
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/copilot_controller').default['settings']>>>
    }
  }
  'settings.updates': {
    methods: ["GET","HEAD"]
    pattern: '/settings/updates'
    types: {
      body: {}
      paramsTuple: []
      params: {}
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/settings/updates_controller').default['show']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/settings/updates_controller').default['show']>>>
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/settings/updates_controller').default['show']>>>
    }
  }
  'settings.updates.store': {
    methods: ["POST"]
    pattern: '/settings/updates'
    types: {
      body: {}
      paramsTuple: []
      params: {}
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/settings/updates_controller').default['store']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/settings/updates_controller').default['store']>>>
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/settings/updates_controller').default['store']>>>
    }
  }
  'settings.updates.status': {
    methods: ["GET","HEAD"]
    pattern: '/settings/updates/status'
    types: {
      body: {}
      paramsTuple: []
      params: {}
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/settings/updates_controller').default['status']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/settings/updates_controller').default['status']>>>
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/settings/updates_controller').default['status']>>>
    }
  }
  'settings.sso': {
    methods: ["GET","HEAD"]
    pattern: '/settings/sso'
    types: {
      body: {}
      paramsTuple: []
      params: {}
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/settings/sso_controller').default['show']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/settings/sso_controller').default['show']>>>
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/settings/sso_controller').default['show']>>>
    }
  }
  'audit.index': {
    methods: ["GET","HEAD"]
    pattern: '/audit'
    types: {
      body: {}
      paramsTuple: []
      params: {}
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/audit_controller').default['index']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/audit_controller').default['index']>>>
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/audit_controller').default['index']>>>
    }
  }
  'audit.verify': {
    methods: ["POST"]
    pattern: '/audit/verify'
    types: {
      body: {}
      paramsTuple: []
      params: {}
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/audit_controller').default['verify']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/audit_controller').default['verify']>>>
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/audit_controller').default['verify']>>>
    }
  }
  'agents.index': {
    methods: ["GET","HEAD"]
    pattern: '/agents'
    types: {
      body: {}
      paramsTuple: []
      params: {}
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/agents_controller').default['index']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/agents_controller').default['index']>>>
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/agents_controller').default['index']>>>
    }
  }
  'agents.show': {
    methods: ["GET","HEAD"]
    pattern: '/agents/:id'
    types: {
      body: {}
      paramsTuple: [ParamValue]
      params: { id: ParamValue }
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/agents_controller').default['show']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/agents_controller').default['show']>>>
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/agents_controller').default['show']>>>
    }
  }
  'approvals.index': {
    methods: ["GET","HEAD"]
    pattern: '/approvals'
    types: {
      body: {}
      paramsTuple: []
      params: {}
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/approvals_controller').default['index']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/approvals_controller').default['index']>>>
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/approvals_controller').default['index']>>>
    }
  }
  'runbooks.index': {
    methods: ["GET","HEAD"]
    pattern: '/runbooks'
    types: {
      body: {}
      paramsTuple: []
      params: {}
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/runbooks_controller').default['index']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/runbooks_controller').default['index']>>>
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/runbooks_controller').default['index']>>>
    }
  }
  'mcp_servers.index': {
    methods: ["GET","HEAD"]
    pattern: '/mcp-tools'
    types: {
      body: {}
      paramsTuple: []
      params: {}
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/mcp_servers_controller').default['index']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/mcp_servers_controller').default['index']>>>
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/mcp_servers_controller').default['index']>>>
    }
  }
  'plugins.index': {
    methods: ["GET","HEAD"]
    pattern: '/plugins'
    types: {
      body: {}
      paramsTuple: []
      params: {}
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/plugins_controller').default['index']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/plugins_controller').default['index']>>>
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/plugins_controller').default['index']>>>
    }
  }
  'security.index': {
    methods: ["GET","HEAD"]
    pattern: '/security'
    types: {
      body: {}
      paramsTuple: []
      params: {}
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/security_controller').default['index']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/security_controller').default['index']>>>
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/security_controller').default['index']>>>
    }
  }
  'customers.index': {
    methods: ["GET","HEAD"]
    pattern: '/customers'
    types: {
      body: {}
      paramsTuple: []
      params: {}
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/customers_controller').default['index']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/customers_controller').default['index']>>>
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/customers_controller').default['index']>>>
    }
  }
  'customers.show': {
    methods: ["GET","HEAD"]
    pattern: '/customers/:id'
    types: {
      body: {}
      paramsTuple: [ParamValue]
      params: { id: ParamValue }
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/customers_controller').default['show']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/customers_controller').default['show']>>>
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/customers_controller').default['show']>>>
    }
  }
  'customers.invite': {
    methods: ["POST"]
    pattern: '/customers/:id/invites'
    types: {
      body: {}
      paramsTuple: [ParamValue]
      params: { id: ParamValue }
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/customers_controller').default['invite']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/customers_controller').default['invite']>>>
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/customers_controller').default['invite']>>>
    }
  }
  'resellers.index': {
    methods: ["GET","HEAD"]
    pattern: '/resellers'
    types: {
      body: {}
      paramsTuple: []
      params: {}
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/resellers_controller').default['index']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/resellers_controller').default['index']>>>
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/resellers_controller').default['index']>>>
    }
  }
  'resellers.show': {
    methods: ["GET","HEAD"]
    pattern: '/resellers/:id'
    types: {
      body: {}
      paramsTuple: [ParamValue]
      params: { id: ParamValue }
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/resellers_controller').default['show']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/resellers_controller').default['show']>>>
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/resellers_controller').default['show']>>>
    }
  }
  'resellers.invite': {
    methods: ["POST"]
    pattern: '/resellers/:id/invites'
    types: {
      body: {}
      paramsTuple: [ParamValue]
      params: { id: ParamValue }
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/resellers_controller').default['invite']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/resellers_controller').default['invite']>>>
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/resellers_controller').default['invite']>>>
    }
  }
  'settings.branding': {
    methods: ["GET","HEAD"]
    pattern: '/settings/branding'
    types: {
      body: {}
      paramsTuple: []
      params: {}
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/brand_controller').default['settings']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/brand_controller').default['settings']>>>
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/brand_controller').default['settings']>>>
    }
  }
  'agents.store': {
    methods: ["POST"]
    pattern: '/agents'
    types: {
      body: ExtractBody<InferInput<(typeof import('#validators/user').agentValidator)>>
      paramsTuple: []
      params: {}
      query: ExtractQuery<InferInput<(typeof import('#validators/user').agentValidator)>>
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/agents_controller').default['store']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/agents_controller').default['store']>>> | { status: 422; response: { errors: SimpleError[] } }
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/agents_controller').default['store']>>> | { status: 422; response: { errors: SimpleError[] } }
    }
  }
  'agents.tokens.store': {
    methods: ["POST"]
    pattern: '/agents/:id/tokens'
    types: {
      body: ExtractBody<InferInput<(typeof import('#validators/user').tokenValidator)>>
      paramsTuple: [ParamValue]
      params: { id: ParamValue }
      query: ExtractQuery<InferInput<(typeof import('#validators/user').tokenValidator)>>
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/agents_controller').default['issueToken']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/agents_controller').default['issueToken']>>> | { status: 422; response: { errors: SimpleError[] } }
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/agents_controller').default['issueToken']>>> | { status: 422; response: { errors: SimpleError[] } }
    }
  }
  'agents.tokens.destroy': {
    methods: ["DELETE"]
    pattern: '/agents/:id/tokens/:tokenId'
    types: {
      body: {}
      paramsTuple: [ParamValue, ParamValue]
      params: { id: ParamValue; tokenId: ParamValue }
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/agents_controller').default['revokeToken']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/agents_controller').default['revokeToken']>>>
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/agents_controller').default['revokeToken']>>>
    }
  }
  'agents.toggle': {
    methods: ["POST"]
    pattern: '/agents/:id/toggle'
    types: {
      body: {}
      paramsTuple: [ParamValue]
      params: { id: ParamValue }
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/agents_controller').default['toggleDisabled']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/agents_controller').default['toggleDisabled']>>>
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/agents_controller').default['toggleDisabled']>>>
    }
  }
  'portal.index': {
    methods: ["GET","HEAD"]
    pattern: '/portal'
    types: {
      body: {}
      paramsTuple: []
      params: {}
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/portal_controller').default['index']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/portal_controller').default['index']>>>
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/portal_controller').default['index']>>>
    }
  }
  'portal.projects.show': {
    methods: ["GET","HEAD"]
    pattern: '/portal/projects/:id'
    types: {
      body: {}
      paramsTuple: [ParamValue]
      params: { id: ParamValue }
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/portal_controller').default['project']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/portal_controller').default['project']>>>
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/portal_controller').default['project']>>>
    }
  }
  'portal.builds.log': {
    methods: ["GET","HEAD"]
    pattern: '/portal/builds/:id/log'
    types: {
      body: {}
      paramsTuple: [ParamValue]
      params: { id: ParamValue }
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/portal_controller').default['buildLog']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/portal_controller').default['buildLog']>>>
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/portal_controller').default['buildLog']>>>
    }
  }
  'portal.logs': {
    methods: ["GET","HEAD"]
    pattern: '/portal/deployments/:id/logs'
    types: {
      body: {}
      paramsTuple: [ParamValue]
      params: { id: ParamValue }
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/portal_controller').default['logs']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/portal_controller').default['logs']>>>
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/portal_controller').default['logs']>>>
    }
  }
  'portal.operations.show': {
    methods: ["GET","HEAD"]
    pattern: '/portal/operations/:id'
    types: {
      body: {}
      paramsTuple: [ParamValue]
      params: { id: ParamValue }
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/portal_controller').default['operation']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/portal_controller').default['operation']>>>
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/portal_controller').default['operation']>>>
    }
  }
  'reseller.index': {
    methods: ["GET","HEAD"]
    pattern: '/reseller'
    types: {
      body: {}
      paramsTuple: []
      params: {}
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/reseller_area_controller').default['index']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/reseller_area_controller').default['index']>>>
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/reseller_area_controller').default['index']>>>
    }
  }
  'reseller.customers.show': {
    methods: ["GET","HEAD"]
    pattern: '/reseller/customers/:id'
    types: {
      body: {}
      paramsTuple: [ParamValue]
      params: { id: ParamValue }
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/reseller_area_controller').default['customer']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/reseller_area_controller').default['customer']>>>
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/reseller_area_controller').default['customer']>>>
    }
  }
  'reseller.customers.invite': {
    methods: ["POST"]
    pattern: '/reseller/customers/:id/invites'
    types: {
      body: {}
      paramsTuple: [ParamValue]
      params: { id: ParamValue }
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/reseller_area_controller').default['inviteCustomer']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/reseller_area_controller').default['inviteCustomer']>>>
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/reseller_area_controller').default['inviteCustomer']>>>
    }
  }
  'reseller.projects.show': {
    methods: ["GET","HEAD"]
    pattern: '/reseller/projects/:id'
    types: {
      body: {}
      paramsTuple: [ParamValue]
      params: { id: ParamValue }
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/portal_controller').default['project']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/portal_controller').default['project']>>>
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/portal_controller').default['project']>>>
    }
  }
  'reseller.builds.log': {
    methods: ["GET","HEAD"]
    pattern: '/reseller/builds/:id/log'
    types: {
      body: {}
      paramsTuple: [ParamValue]
      params: { id: ParamValue }
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/portal_controller').default['buildLog']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/portal_controller').default['buildLog']>>>
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/portal_controller').default['buildLog']>>>
    }
  }
  'reseller.logs': {
    methods: ["GET","HEAD"]
    pattern: '/reseller/deployments/:id/logs'
    types: {
      body: {}
      paramsTuple: [ParamValue]
      params: { id: ParamValue }
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/portal_controller').default['logs']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/portal_controller').default['logs']>>>
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/portal_controller').default['logs']>>>
    }
  }
  'reseller.account': {
    methods: ["GET","HEAD"]
    pattern: '/reseller/account'
    types: {
      body: {}
      paramsTuple: []
      params: {}
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/reseller_area_controller').default['account']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/reseller_area_controller').default['account']>>>
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/reseller_area_controller').default['account']>>>
    }
  }
  'reseller.invite': {
    methods: ["POST"]
    pattern: '/reseller/invites'
    types: {
      body: {}
      paramsTuple: []
      params: {}
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/reseller_area_controller').default['invite']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/reseller_area_controller').default['invite']>>>
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/reseller_area_controller').default['invite']>>>
    }
  }
  'reseller.people.toggle': {
    methods: ["POST"]
    pattern: '/reseller/people/:id/toggle'
    types: {
      body: {}
      paramsTuple: [ParamValue]
      params: { id: ParamValue }
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/reseller_area_controller').default['togglePerson']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/reseller_area_controller').default['togglePerson']>>>
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/reseller_area_controller').default['togglePerson']>>>
    }
  }
  'reseller.operations.show': {
    methods: ["GET","HEAD"]
    pattern: '/reseller/operations/:id'
    types: {
      body: {}
      paramsTuple: [ParamValue]
      params: { id: ParamValue }
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/reseller_area_controller').default['operation']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/reseller_area_controller').default['operation']>>>
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/reseller_area_controller').default['operation']>>>
    }
  }
  'session.destroy': {
    methods: ["POST"]
    pattern: '/logout'
    types: {
      body: {}
      paramsTuple: []
      params: {}
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/session_controller').default['destroy']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/session_controller').default['destroy']>>>
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/session_controller').default['destroy']>>>
    }
  }
  'api.me': {
    methods: ["GET","HEAD"]
    pattern: '/api/v1/me'
    types: {
      body: {}
      paramsTuple: []
      params: {}
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/api/me_controller').default['show']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/api/me_controller').default['show']>>>
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/api/me_controller').default['show']>>>
    }
  }
  'api.operations.catalog': {
    methods: ["GET","HEAD"]
    pattern: '/api/v1/operations/catalog'
    types: {
      body: {}
      paramsTuple: []
      params: {}
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/api/operations_controller').default['catalog']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/api/operations_controller').default['catalog']>>>
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/api/operations_controller').default['catalog']>>>
    }
  }
  'api.operations.index': {
    methods: ["GET","HEAD"]
    pattern: '/api/v1/operations'
    types: {
      body: {}
      paramsTuple: []
      params: {}
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/api/operations_controller').default['index']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/api/operations_controller').default['index']>>>
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/api/operations_controller').default['index']>>>
    }
  }
  'api.operations.store': {
    methods: ["POST"]
    pattern: '/api/v1/operations'
    types: {
      body: ExtractBody<InferInput<(typeof import('#validators/operation').operationRequestValidator)>>
      paramsTuple: []
      params: {}
      query: ExtractQuery<InferInput<(typeof import('#validators/operation').operationRequestValidator)>>
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/api/operations_controller').default['store']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/api/operations_controller').default['store']>>> | { status: 422; response: { errors: SimpleError[] } }
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/api/operations_controller').default['store']>>> | { status: 422; response: { errors: SimpleError[] } }
    }
  }
  'api.servers.index': {
    methods: ["GET","HEAD"]
    pattern: '/api/v1/servers'
    types: {
      body: {}
      paramsTuple: []
      params: {}
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/api/servers_controller').default['index']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/api/servers_controller').default['index']>>>
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/api/servers_controller').default['index']>>>
    }
  }
  'api.servers.show': {
    methods: ["GET","HEAD"]
    pattern: '/api/v1/servers/:id'
    types: {
      body: {}
      paramsTuple: [ParamValue]
      params: { id: ParamValue }
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/api/servers_controller').default['show']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/api/servers_controller').default['show']>>>
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/api/servers_controller').default['show']>>>
    }
  }
  'api.projects.index': {
    methods: ["GET","HEAD"]
    pattern: '/api/v1/projects'
    types: {
      body: {}
      paramsTuple: []
      params: {}
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/api/resources_controller').default['projects']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/api/resources_controller').default['projects']>>>
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/api/resources_controller').default['projects']>>>
    }
  }
  'api.projects.show': {
    methods: ["GET","HEAD"]
    pattern: '/api/v1/projects/:id'
    types: {
      body: {}
      paramsTuple: [ParamValue]
      params: { id: ParamValue }
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/api/resources_controller').default['project']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/api/resources_controller').default['project']>>>
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/api/resources_controller').default['project']>>>
    }
  }
  'api.addons.index': {
    methods: ["GET","HEAD"]
    pattern: '/api/v1/addons'
    types: {
      body: {}
      paramsTuple: []
      params: {}
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/api/resources_controller').default['addons']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/api/resources_controller').default['addons']>>>
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/api/resources_controller').default['addons']>>>
    }
  }
  'api.addons.show': {
    methods: ["GET","HEAD"]
    pattern: '/api/v1/addons/:id'
    types: {
      body: {}
      paramsTuple: [ParamValue]
      params: { id: ParamValue }
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/api/resources_controller').default['addon']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/api/resources_controller').default['addon']>>>
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/api/resources_controller').default['addon']>>>
    }
  }
  'api.domains.show': {
    methods: ["GET","HEAD"]
    pattern: '/api/v1/domains/:hostname'
    types: {
      body: {}
      paramsTuple: [ParamValue]
      params: { hostname: ParamValue }
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/api/resources_controller').default['domain']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/api/resources_controller').default['domain']>>>
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/api/resources_controller').default['domain']>>>
    }
  }
  'api.operations.show': {
    methods: ["GET","HEAD"]
    pattern: '/api/v1/operations/:id'
    types: {
      body: {}
      paramsTuple: [ParamValue]
      params: { id: ParamValue }
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/api/operations_controller').default['show']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/api/operations_controller').default['show']>>>
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/api/operations_controller').default['show']>>>
    }
  }
  'api.operations.cancel': {
    methods: ["POST"]
    pattern: '/api/v1/operations/:id/cancel'
    types: {
      body: {}
      paramsTuple: [ParamValue]
      params: { id: ParamValue }
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/api/operations_controller').default['cancel']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/api/operations_controller').default['cancel']>>>
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/api/operations_controller').default['cancel']>>>
    }
  }
  'api.billing.login_links': {
    methods: ["POST"]
    pattern: '/api/v1/billing/login-links'
    types: {
      body: {}
      paramsTuple: []
      params: {}
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/api/billing_controller').default['loginLink']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/api/billing_controller').default['loginLink']>>>
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/api/billing_controller').default['loginLink']>>>
    }
  }
  'agent.enroll': {
    methods: ["POST"]
    pattern: '/agent/v1/enroll'
    types: {
      body: ExtractBody<InferInput<(typeof import('#validators/agent').enrollValidator)>>
      paramsTuple: []
      params: {}
      query: ExtractQuery<InferInput<(typeof import('#validators/agent').enrollValidator)>>
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/agent_controller').default['enroll']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/agent_controller').default['enroll']>>> | { status: 422; response: { errors: SimpleError[] } }
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/agent_controller').default['enroll']>>> | { status: 422; response: { errors: SimpleError[] } }
    }
  }
  'agent.heartbeat': {
    methods: ["POST"]
    pattern: '/agent/v1/heartbeat'
    types: {
      body: ExtractBody<InferInput<(typeof import('#validators/agent').heartbeatValidator)>>
      paramsTuple: []
      params: {}
      query: ExtractQuery<InferInput<(typeof import('#validators/agent').heartbeatValidator)>>
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/agent_controller').default['heartbeat']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/agent_controller').default['heartbeat']>>> | { status: 422; response: { errors: SimpleError[] } }
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/agent_controller').default['heartbeat']>>> | { status: 422; response: { errors: SimpleError[] } }
    }
  }
  'agent.mtls': {
    methods: ["POST"]
    pattern: '/agent/v1/mtls'
    types: {
      body: ExtractBody<InferInput<(typeof import('#validators/agent').mtlsValidator)>>
      paramsTuple: []
      params: {}
      query: ExtractQuery<InferInput<(typeof import('#validators/agent').mtlsValidator)>>
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/agent_controller').default['mtls']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/agent_controller').default['mtls']>>> | { status: 422; response: { errors: SimpleError[] } }
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/agent_controller').default['mtls']>>> | { status: 422; response: { errors: SimpleError[] } }
    }
  }
  'agent.jobs': {
    methods: ["GET","HEAD"]
    pattern: '/agent/v1/jobs'
    types: {
      body: {}
      paramsTuple: []
      params: {}
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/agent_controller').default['jobs']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/agent_controller').default['jobs']>>>
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/agent_controller').default['jobs']>>>
    }
  }
  'agent.traffic': {
    methods: ["POST"]
    pattern: '/agent/v1/traffic'
    types: {
      body: ExtractBody<InferInput<(typeof import('#validators/agent').trafficValidator)>>
      paramsTuple: []
      params: {}
      query: ExtractQuery<InferInput<(typeof import('#validators/agent').trafficValidator)>>
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/agent_controller').default['traffic']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/agent_controller').default['traffic']>>> | { status: 422; response: { errors: SimpleError[] } }
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/agent_controller').default['traffic']>>> | { status: 422; response: { errors: SimpleError[] } }
    }
  }
  'agent.wake': {
    methods: ["POST"]
    pattern: '/agent/v1/wake'
    types: {
      body: ExtractBody<InferInput<(typeof import('#validators/agent').wakeValidator)>>
      paramsTuple: []
      params: {}
      query: ExtractQuery<InferInput<(typeof import('#validators/agent').wakeValidator)>>
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/agent_controller').default['wake']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/agent_controller').default['wake']>>> | { status: 422; response: { errors: SimpleError[] } }
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/agent_controller').default['wake']>>> | { status: 422; response: { errors: SimpleError[] } }
    }
  }
  'agent.imports.archive': {
    methods: ["GET","HEAD"]
    pattern: '/agent/v1/imports/:id/archive'
    types: {
      body: {}
      paramsTuple: [ParamValue]
      params: { id: ParamValue }
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/imports_controller').default['archive']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/imports_controller').default['archive']>>>
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/imports_controller').default['archive']>>>
    }
  }
  'agent.jobs.result': {
    methods: ["POST"]
    pattern: '/agent/v1/jobs/:id'
    types: {
      body: ExtractBody<InferInput<(typeof import('#validators/agent').jobResultValidator)>>
      paramsTuple: [ParamValue]
      params: { id: ParamValue }
      query: ExtractQuery<InferInput<(typeof import('#validators/agent').jobResultValidator)>>
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/agent_controller').default['result']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/agent_controller').default['result']>>> | { status: 422; response: { errors: SimpleError[] } }
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/agent_controller').default['result']>>> | { status: 422; response: { errors: SimpleError[] } }
    }
  }
  'agent.jobs.log': {
    methods: ["POST"]
    pattern: '/agent/v1/jobs/:id/log'
    types: {
      body: {}
      paramsTuple: [ParamValue]
      params: { id: ParamValue }
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/agent_controller').default['log']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/agent_controller').default['log']>>>
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/agent_controller').default['log']>>>
    }
  }
  'hooks.git': {
    methods: ["POST"]
    pattern: '/hooks/git/:id'
    types: {
      body: {}
      paramsTuple: [ParamValue]
      params: { id: ParamValue }
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/git_hooks_controller').default['push']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/git_hooks_controller').default['push']>>>
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/git_hooks_controller').default['push']>>>
    }
  }
  'oauth.resource': {
    methods: ["GET","HEAD"]
    pattern: '/.well-known/oauth-protected-resource'
    types: {
      body: {}
      paramsTuple: []
      params: {}
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/oauth_controller').default['resourceMetadata']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/oauth_controller').default['resourceMetadata']>>>
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/oauth_controller').default['resourceMetadata']>>>
    }
  }
  'oauth.resource.mcp': {
    methods: ["GET","HEAD"]
    pattern: '/.well-known/oauth-protected-resource/mcp'
    types: {
      body: {}
      paramsTuple: []
      params: {}
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/oauth_controller').default['resourceMetadata']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/oauth_controller').default['resourceMetadata']>>>
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/oauth_controller').default['resourceMetadata']>>>
    }
  }
  'oauth.server': {
    methods: ["GET","HEAD"]
    pattern: '/.well-known/oauth-authorization-server'
    types: {
      body: {}
      paramsTuple: []
      params: {}
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/oauth_controller').default['serverMetadata']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/oauth_controller').default['serverMetadata']>>>
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/oauth_controller').default['serverMetadata']>>>
    }
  }
  'oauth.token': {
    methods: ["POST"]
    pattern: '/oauth/token'
    types: {
      body: {}
      paramsTuple: []
      params: {}
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/oauth_controller').default['token']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/oauth_controller').default['token']>>>
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/oauth_controller').default['token']>>>
    }
  }
  'mcp': {
    methods: ["POST"]
    pattern: '/mcp'
    types: {
      body: {}
      paramsTuple: []
      params: {}
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/mcp_controller').default['handle']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/mcp_controller').default['handle']>>>
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/mcp_controller').default['handle']>>>
    }
  }
  'mcp.get': {
    methods: ["GET","HEAD"]
    pattern: '/mcp'
    types: {
      body: {}
      paramsTuple: []
      params: {}
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/mcp_controller').default['notAllowed']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/mcp_controller').default['notAllowed']>>>
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/mcp_controller').default['notAllowed']>>>
    }
  }
  'mcp.delete': {
    methods: ["DELETE"]
    pattern: '/mcp'
    types: {
      body: {}
      paramsTuple: []
      params: {}
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/mcp_controller').default['notAllowed']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/mcp_controller').default['notAllowed']>>>
      rawResponse: ExtractRawResponse<Awaited<ReturnType<import('#controllers/mcp_controller').default['notAllowed']>>>
    }
  }
}

export namespace Route {
  export type Request<Name extends keyof typeof routes> = RouteWithRegistry.Request<typeof routes, Name>
  export type Response<Name extends keyof typeof routes> = RouteWithRegistry.Response<typeof routes, Name>
  export type Params<Name extends keyof typeof routes> = RouteWithRegistry.Params<typeof routes, Name>
  export type Body<Name extends keyof typeof routes> = RouteWithRegistry.Body<typeof routes, Name>
  export type Query<Name extends keyof typeof routes> = RouteWithRegistry.Query<typeof routes, Name>
  export type Error<Name extends keyof typeof routes> = RouteWithRegistry.Error<typeof routes, Name>
}

export namespace Path {
  export type Request<M extends Method, P extends PatternsByMethod<typeof routes, M>> =
    PathWithRegistry.Request<typeof routes, M, P>
  export type Response<M extends Method, P extends PatternsByMethod<typeof routes, M>> =
    PathWithRegistry.Response<typeof routes, M, P>
  export type Params<M extends Method, P extends PatternsByMethod<typeof routes, M>> =
    PathWithRegistry.Params<typeof routes, M, P>
  export type Body<M extends Method, P extends PatternsByMethod<typeof routes, M>> =
    PathWithRegistry.Body<typeof routes, M, P>
  export type Query<M extends Method, P extends PatternsByMethod<typeof routes, M>> =
    PathWithRegistry.Query<typeof routes, M, P>
  export type Error<M extends Method, P extends PatternsByMethod<typeof routes, M>> =
    PathWithRegistry.Error<typeof routes, M, P>
}
