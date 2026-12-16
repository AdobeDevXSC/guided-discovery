// Shared by copy-settings.js and copy-data.js: opens a workspace's App Builder database with its OAuth
// Server-to-Server credential, from a workspace file downloaded from Developer Console (or, for the workspace
// in use, from .env), and reads whole collections in pages.
const fs = require('fs')
const path = require('path')
const { generateAccessToken } = require('@adobe/aio-sdk').Core.AuthClient
const libDb = require('@adobe/aio-lib-db')

// a workspace file -> its label, runtime namespace and database credentials
function fromWorkspaceFile (file) {
  const p = JSON.parse(fs.readFileSync(path.resolve(file), 'utf8')).project
  const d = p.workspace.details
  const s2s = (d.credentials.find((c) => c.oauth_server_to_server) || {}).oauth_server_to_server
  if (!s2s) throw new Error(`${file} has no OAuth Server-to-Server credential`)
  return {
    label: `${p.org.name} ${p.workspace.name}`,
    namespace: d.runtime.namespaces[0].name,
    creds: { clientId: s2s.client_id, clientSecret: s2s.client_secrets[0], orgId: p.org.ims_org_id, scopes: s2s.scopes }
  }
}

// the workspace in .env (the ADMIN_IMS_* values the actions use)
function fromEnvFile (file) {
  const env = {}
  fs.readFileSync(path.resolve(file), 'utf8').split('\n').forEach((l) => { const m = l.match(/^([^#=\s]+)=(.*)$/); if (m) env[m[1]] = m[2].replace(/^["']|["']$/g, '') })
  return {
    label: env.AIO_runtime_namespace,
    namespace: env.AIO_runtime_namespace,
    creds: { clientId: env.ADMIN_IMS_CLIENT_ID, clientSecret: env.ADMIN_IMS_CLIENT_SECRET, orgId: env.ADMIN_IMS_ORG_ID, scopes: String(env.ADMIN_IMS_SCOPES || '').split(',') }
  }
}

async function dbOf (workspace) {
  const token = await generateAccessToken({ ...workspace.creds, scopes: workspace.creds.scopes })
  return libDb.init({ token: token.access_token, ow: { namespace: workspace.namespace }, region: 'amer' })
}

// every document of a collection ([] when it does not exist yet), read in pages
async function all (col, pageSize = 1000) {
  const docs = []
  try {
    for (;;) {
      const page = await col.find({}).sort({ _id: 1 }).skip(docs.length).limit(pageSize).toArray()
      docs.push(...page)
      if (page.length < pageSize) return docs
    }
  } catch (e) {
    if (/not found|does not exist/i.test(e.message)) return []
    throw e
  }
}

module.exports = { fromWorkspaceFile, fromEnvFile, dbOf, all }
