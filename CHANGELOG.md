# Changelog

What people who run RootAdmin notice, newest first. A release takes the section named
after its version as its notes, and panels show them under **Settings, Updates**.

## Unreleased (1.1)

### New

- Email hosting (beta), off by default: turn it on for a server on the new Email page, then add domains, mailboxes and aliases. The page lists the DNS records to add and checks them, along with reverse DNS and whether the server can send. Mailboxes work in any mail app over IMAP, POP3 and SMTP. Mail is not in RootAdmin's backups yet.
- Connect your DNS provider (Cloudflare, Amazon Route 53, DigitalOcean, Hetzner or Porkbun) on the new Connections page, and RootAdmin adds the records that sites and email need. A record that exists is only changed when you ask for it.
- Webmail, off until you turn it on: a website on the mail server's name where people read mail, make rules and set an away message.
- A mailbox that suddenly sends a lot, or whose mail is refused a lot, is paused and signed out, because that is how a stolen password shows. Set the limits per mail server, and an alert for it under Monitoring.
- See outgoing mail that is waiting and why, try it again or delete it. Allow or block senders, forward mailboxes, and send through a service such as Amazon SES when your provider closes port 25.
- Give a project its own mailbox to send with: the login goes into its environment variables.

## Unreleased

### Security

- On every supported system, a native project can no longer listen on another project's port or the panel's. In 0.1.0-beta.6 this only worked on Debian 13 and Ubuntu 26.04. Deploy native projects once more to apply it.

### Fixed

- Single sign-on did not work in browsers: coming back from the provider, the panel said the sign-in link had expired. Nothing needs to change at your provider.
- After a restart of a server, its private network to the other servers, the image registry and the copies of projects on it did not come back. They now do, by themselves.
- A project on several servers could not be deployed when its server builds without Docker. Such a project now builds with Docker.

## 0.1.0-beta.6

### Security

- Important if you host projects of people you do not fully trust: update every server. Files a repository links to outside itself are no longer published, builds no longer write through such links, and apps can no longer reach the web server's admin interface or invent visits. The web server restarts once while its agent makes that change.
- On Debian 13 and Ubuntu 26.04, a native project can no longer listen on another project's port or the panel's. Deploy native projects once more to apply this. Debian 12 and Ubuntu 22.04 and 24.04 do not support the rule yet: there, a project could still take such a port while its owner restarts.
- Two-factor codes are limited to 10 tries per account in 15 minutes, from however many addresses they come.
- A damaged cPanel backup could freeze the panel. It is now refused.

### New

- Add a server with one command: the Servers page now shows a line that installs the agent, connects it and sets the server up to host sites. Add `--agent-only` to only watch a server.
- Releases are signed with a key that is kept outside GitHub. The installer, updates and agents refuse files without that signature.
- RootAdmin installs on Ubuntu 26.04.

### Fixed

- The install command in the README did not work, because it needs a stable release and there is none yet. The installer also says so now.

## 0.1.0-beta.3

### New

- The Overview page shows your real servers, projects, deployments and uptime, what needs attention, and the first steps on a new install.

### Fixed

- The installer reported success when another web server already used port 80 or 443. It now stops before changing anything and names the program, and it checks that the panel's web server really started.

## 0.1.0-beta.2

### New

- Update RootAdmin from the panel: a notice when a new version is out, its release notes, and one button under Settings, Updates. If the new version does not start, everything goes back by itself.
- Server agents move to the panel's version on their own, and return to the version they had if the new one cannot reach the panel.
- Choose the stable or beta channel in Settings, Updates, or with `rootadmin-update --set-channel`.
- An alert, "A new RootAdmin version is available", for your channels.

### Fixed

- An update whose database changes failed could leave the panel stopped. It now rolls back.
- A fix release for an older version is no longer offered as an update to a newer one.

### Before you update

- From 0.1.0-beta.1, run `sudo rootadmin-update` once on the panel's server. Later updates can start from the panel.
- Agents of 0.1.0-beta.1 on other servers have to be replaced by hand once: see "Updates" in the agent's README.
