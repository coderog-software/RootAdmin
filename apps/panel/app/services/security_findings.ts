import net from 'node:net'

/**
 * Security findings (M15) from an agent's security.scan report. Pure, so the
 * rules are easy to test and to explain: each finding says what is wrong and
 * how to fix it.
 */

export interface SecurityReport {
  ssh: { error?: string; ports: number[]; settings: Record<string, string> }
  logins: {
    error?: string
    failed: number
    invalidUsers: number
    accepted: { time: string; user: string; from: string; method: string }[]
    topFailing: { ip: string; count: number }[]
  }
  updates: {
    error?: string
    pending: number
    security: number
    securityPackages: string[]
    rebootRequired: boolean
  }
  firewall: {
    error?: string
    available: boolean
    active: boolean
    defaultIncoming: string
    rules: string[]
  }
  scannedAt: string
}

export const SEVERITIES = ['critical', 'warning', 'info'] as const
export type Severity = (typeof SEVERITIES)[number]

export interface Finding {
  id: string
  severity: Severity
  title: string
  detail: string
  fix: string
}

export const FIREWALL_PROTOS = ['tcp', 'udp'] as const
export const FIREWALL_ACTIONS = ['allow', 'deny'] as const
export interface FirewallRule {
  port: number
  proto: (typeof FIREWALL_PROTOS)[number]
  from: string
  action: (typeof FIREWALL_ACTIONS)[number]
}

/** `any`, an IP address or a CIDR block. */
export function isSource(value: string) {
  if (value === 'any') return true
  const [ip, bits, ...rest] = value.split('/')
  if (rest.length) return false
  const family = net.isIP(ip)
  if (!family) return false
  if (bits === undefined) return true
  if (!/^\d{1,3}$/.test(bits)) return false
  return Number(bits) <= (family === 4 ? 32 : 128)
}

const FAILED_LOGINS_WARN = 100

export function findingsFor(r: SecurityReport): Finding[] {
  const out: Finding[] = []
  const add = (f: Finding) => out.push(f)
  const ssh = r.ssh.settings ?? {}

  if (r.ssh.error) {
    add({
      id: 'ssh.unreadable',
      severity: 'info',
      title: 'SSH settings could not be read',
      detail: r.ssh.error,
      fix: 'Check that OpenSSH server is installed and the agent runs as root.',
    })
  } else {
    if (ssh.permitrootlogin === 'yes') {
      add({
        id: 'ssh.root_login',
        severity: 'critical',
        title: 'Root can log in over SSH with a password',
        detail: 'PermitRootLogin is yes.',
        fix: 'Set "PermitRootLogin prohibit-password" (or no) in /etc/ssh/sshd_config and reload ssh.',
      })
    }
    if (ssh.permitemptypasswords === 'yes') {
      add({
        id: 'ssh.empty_passwords',
        severity: 'critical',
        title: 'SSH accepts empty passwords',
        detail: 'PermitEmptyPasswords is yes.',
        fix: 'Set "PermitEmptyPasswords no" in /etc/ssh/sshd_config and reload ssh.',
      })
    }
    if (ssh.passwordauthentication === 'yes' || ssh.kbdinteractiveauthentication === 'yes') {
      add({
        id: 'ssh.passwords',
        severity: 'warning',
        title: 'SSH accepts passwords',
        detail: 'Password logins can be guessed; keys cannot.',
        fix: 'Add your SSH key, then set "PasswordAuthentication no" and "KbdInteractiveAuthentication no" and reload ssh.',
      })
    }
  }

  if (!r.logins.error && r.logins.failed + r.logins.invalidUsers >= FAILED_LOGINS_WARN) {
    const top = r.logins.topFailing
      .slice(0, 3)
      .map((s) => `${s.ip} (${s.count})`)
      .join(', ')
    add({
      id: 'ssh.brute_force',
      severity: 'warning',
      title: 'Many failed SSH logins',
      detail: `${r.logins.failed + r.logins.invalidUsers} failed attempts in 24 hours. Most from ${top}.`,
      fix: 'Turn off password logins, and block the noisiest addresses with a firewall deny rule.',
    })
  }

  if (r.updates.error) {
    add({
      id: 'updates.unreadable',
      severity: 'info',
      title: 'Package updates could not be listed',
      detail: r.updates.error,
      fix: 'Package checks need apt (Ubuntu or Debian).',
    })
  } else if (r.updates.security > 0) {
    add({
      id: 'updates.security',
      severity: r.updates.security >= 10 ? 'critical' : 'warning',
      title: `${r.updates.security} security update${r.updates.security === 1 ? '' : 's'} waiting`,
      detail: r.updates.securityPackages.slice(0, 10).join(', '),
      fix: 'Run "sudo apt update && sudo apt upgrade", or turn on unattended-upgrades.',
    })
  }
  if (r.updates.rebootRequired) {
    add({
      id: 'updates.reboot',
      severity: 'info',
      title: 'A reboot is needed',
      detail: 'Updated packages, such as the kernel, only take effect after a reboot.',
      fix: 'Reboot the server at a quiet time.',
    })
  }

  if (!r.firewall.available) {
    add({
      id: 'firewall.missing',
      severity: 'warning',
      title: 'No firewall found',
      detail: r.firewall.error ?? 'ufw is not installed.',
      fix: 'Install ufw ("sudo apt install ufw"), then manage its rules here.',
    })
  } else if (!r.firewall.error && !r.firewall.active) {
    add({
      id: 'firewall.off',
      severity: 'critical',
      title: 'The firewall is off',
      detail: 'Every listening port is reachable from the internet.',
      fix: 'Apply firewall rules here. SSH always stays open.',
    })
  } else if (r.firewall.active && r.firewall.defaultIncoming === 'allow') {
    add({
      id: 'firewall.default_allow',
      severity: 'warning',
      title: 'The firewall allows incoming traffic by default',
      detail: 'Ports without a rule are open.',
      fix: 'Apply firewall rules here, which sets incoming traffic to deny by default.',
    })
  }

  const order = { critical: 0, warning: 1, info: 2 }
  return out.sort((a, b) => order[a.severity] - order[b.severity])
}

/** 100 minus 30 per critical and 10 per warning finding. */
export const scoreFor = (findings: Finding[]) =>
  Math.max(
    0,
    100 -
      findings.reduce(
        (n, f) => n + (f.severity === 'critical' ? 30 : f.severity === 'warning' ? 10 : 0),
        0
      )
  )
