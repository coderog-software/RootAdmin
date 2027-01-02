import { DateTime } from 'luxon'
import Customer from '#models/customer'
import type Reseller from '#models/reseller'
import Deployment from '#models/deployment'
import Project from '#models/project'
import { applyEdge } from '#services/edge'
import { emit } from '#services/alerts'
import { sleepDeployment, wakeDeployment } from '#services/deploys'

/**
 * Suspend and unsuspend a hosting customer (M17). Suspending stops every
 * container of the customer's projects and shows visitors a "suspended"
 * page; records, data and add-ons stay. Unsuspending starts them again.
 */

async function liveDeployments(customer: Customer) {
  const projects = await Project.query().where('customer_id', customer.id)
  const ids = projects.map((p) => p.id)
  const deployments = ids.length
    ? await Deployment.query().whereIn('project_id', ids).where('status', 'active')
    : []
  return { projects, deployments }
}

export async function suspendCustomer(customer: Customer, reason: string, operationId: string) {
  customer.merge({ status: 'suspended', suspendedAt: DateTime.now(), suspendReason: reason })
  await customer.save()
  const { projects, deployments } = await liveDeployments(customer)
  const stopped: number[] = []
  const errors: string[] = []
  for (const d of deployments) {
    try {
      const out = await sleepDeployment(d, operationId)
      if (out.slept) stopped.push(d.number)
    } catch (error) {
      errors.push(`deployment ${d.number}: ${(error as Error).message}`)
    }
  }
  // Routes that were already asleep move from the wake page to the suspended page.
  for (const serverId of new Set(projects.map((p) => p.serverId))) {
    try {
      await applyEdge(serverId, operationId)
    } catch (error) {
      errors.push(`edge: ${(error as Error).message}`)
    }
  }
  await emit(
    'customer.suspended',
    `customer:${customer.id}`,
    null,
    `${customer.name} was suspended: ${reason}`
  )
  return { status: 'suspended', projects: projects.length, stopped: stopped.length, errors }
}

export async function unsuspendCustomer(customer: Customer, operationId: string) {
  customer.merge({ status: 'active', suspendedAt: null, suspendReason: null })
  await customer.save()
  const { projects, deployments } = await liveDeployments(customer)
  let started = 0
  const errors: string[] = []
  for (const d of deployments.filter((x) => x.sleepingAt)) {
    try {
      const out = await wakeDeployment(d, operationId)
      if (out.woken) started++
    } catch (error) {
      errors.push(`deployment ${d.number}: ${(error as Error).message}`)
    }
  }
  for (const serverId of new Set(projects.map((p) => p.serverId))) {
    try {
      await applyEdge(serverId, operationId)
    } catch (error) {
      errors.push(`edge: ${(error as Error).message}`)
    }
  }
  return { status: 'active', projects: projects.length, started, errors }
}

/**
 * Suspend a reseller (M17 part 3): every active customer of it is suspended
 * too, marked so that unsuspending the reseller brings back only those.
 */
export async function suspendReseller(reseller: Reseller, reason: string, operationId: string) {
  reseller.merge({ status: 'suspended', suspendedAt: DateTime.now(), suspendReason: reason })
  await reseller.save()
  const customers = await Customer.query()
    .where('reseller_id', reseller.id)
    .where('status', 'active')
  const errors: string[] = []
  for (const c of customers) {
    c.suspendedWithReseller = true
    const out = await suspendCustomer(c, `Reseller suspended: ${reason}`, operationId)
    errors.push(...out.errors.map((e) => `${c.name}: ${e}`))
  }
  await emit(
    'reseller.suspended',
    `reseller:${reseller.id}`,
    null,
    `${reseller.name} was suspended: ${reason}`
  )
  return { status: 'suspended', customers: customers.length, errors }
}

export async function unsuspendReseller(reseller: Reseller, operationId: string) {
  reseller.merge({ status: 'active', suspendedAt: null, suspendReason: null })
  await reseller.save()
  const customers = await Customer.query()
    .where('reseller_id', reseller.id)
    .where('suspended_with_reseller', true)
  const errors: string[] = []
  for (const c of customers) {
    c.suspendedWithReseller = false
    const out = await unsuspendCustomer(c, operationId)
    errors.push(...out.errors.map((e) => `${c.name}: ${e}`))
  }
  return { status: 'active', customers: customers.length, errors }
}
