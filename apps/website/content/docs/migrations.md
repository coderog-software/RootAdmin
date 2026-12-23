---
title: Migrations
description: Import projects from Vercel and Netlify, and sites with their databases from cPanel.
group: Guides
order: 70
---

Open **Import** in the panel.

## From Vercel or Netlify

1. Choose **Vercel** or **Netlify** and paste an access token (for Vercel, the team id too, if the projects belong to a team). Create a token scoped to the team that owns the projects. It is used for this import only and **stored nowhere**.
2. **Find projects**. RootAdmin lists each project with its repository, branch, root folder, framework, domains and variable names. Values the provider will not reveal are marked **set by hand**; add them later.
3. Choose the server, a Git token for private repositories, and a hosting customer if any.
4. **Import**. Each project is created with its variables, and its first build starts unless you untick **Build and deploy now**.
5. Tick **Attach their domains** only once their DNS points at your server; until then they keep serving from the old provider.

Serverless functions and edge middleware run inside your app server on RootAdmin, not as separate functions.

## From cPanel

Each site in a cPanel account becomes a PHP 8.4 project with its files, and each MySQL database becomes a MariaDB add-on with its dump loaded. There are three ways to bring the backup:

| Way | How |
| --- | --- |
| **Upload** | Upload a cPanel full backup (`.tar.gz`). The size cap is `CPANEL_IMPORT_MAX_MB` (8 GB by default). |
| **From a link** | Paste an https link to the backup. Public addresses only; at most three redirects, each checked again. |
| **From the account** | Give the cPanel host, user and an API token. RootAdmin asks cPanel for a full backup and downloads it over FTPS through a temporary FTP account that only sees that file, then removes the account and the backup. |

Then review the sites and databases found, choose a name and domain for each, and run the import. Uploaded archives expire after a day and are deleted when the import ends.

> cPanel imports need Docker on the target server (the PHP and MariaDB parts run in containers).

## After importing

- Check variables marked **set by hand** and add their values (or move them to the [secrets vault](/docs/environment-and-secrets/)).
- Move DNS, then attach domains.
- Set up [backups](/docs/backups/) for the new databases.
