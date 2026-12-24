// Reads environments.json: the IMS orgs this app deploys to and each one's Stage and Production namespaces.
// Used by scripts/build-pages.js, the scripts, the tests and the admin app (bundled by Parcel), so org and host
// values live in one place. `primary` is the org the live pages and data use; switching it is the cutover.
const CONFIG = require('./environments.json')

const TARGETS = ['stage', 'production']
const TARGET_NAMES = { stage: 'Stage', production: 'Production' }
const hostOf = (namespace) => `https://${namespace}.adobeio-static.net`

function check (config) {
  if (!config.orgs || !config.orgs[config.primary]) throw new Error(`environments.json: primary "${config.primary}" is not one of its orgs`)
  if (!TARGETS.includes(config.apiHostOutsideAppBuilder)) throw new Error(`environments.json: apiHostOutsideAppBuilder must be one of ${TARGETS.join(', ')}`)
  for (const [key, o] of Object.entries(config.orgs)) {
    const f = o.features
    if (f !== undefined && (!Array.isArray(f) || !f.every((x) => typeof x === 'string' && x))) throw new Error(`environments.json: features of org "${key}" must be a list of names`)
    const m = o.mcpAccess
    if (m !== undefined && (!Array.isArray(m) || !m.every((x) => typeof x === 'string' && x.includes('@')))) throw new Error(`environments.json: mcpAccess of org "${key}" must be a list of email addresses`)
  }
  return config
}

// org keys, the primary org first
const orgKeys = (config = CONFIG) => [config.primary, ...Object.keys(check(config).orgs).filter((k) => k !== config.primary)]

// every deployed environment, the primary org's first: Stage, Production, then e.g. Marketing Stage, Marketing Production
function environments (config = CONFIG) {
  return orgKeys(config).flatMap((org) => {
    const o = config.orgs[org]
    const primary = org === config.primary
    return TARGETS.map((target) => ({
      org,
      primary,
      target,
      name: primary ? TARGET_NAMES[target] : `${o.name} ${TARGET_NAMES[target]}`,
      namespace: o.targets[target],
      host: hostOf(o.targets[target]),
      shellOrg: o.shellOrg,
      imsOrg: o.imsOrg
    }))
  })
}

// the environment served from this hostname (<namespace>.adobeio-static.net), or undefined
const environmentForHost = (hostname, config = CONFIG) => environments(config).find((e) => `${e.namespace}.adobeio-static.net` === hostname)

// the environment an action runs in, by its namespace, or undefined
const environmentOf = (namespace, config = CONFIG) => environments(config).find((e) => e.namespace === namespace)

// the Stage of the same org, for its Production only; null anywhere else
function stageFor (namespace, config = CONFIG) {
  const here = environmentOf(namespace, config)
  return here && here.target === 'production' ? environments(config).find((e) => e.org === here.org && e.target === 'stage') : null
}

// the Experience Cloud Shell org of the environment serving the admin app; the primary org anywhere else
const shellOrgFor = (hostname, config = CONFIG) => (environmentForHost(hostname, config) || environments(config)[0]).shellOrg

// the host pages use when hosted outside App Builder (e.g. landing.adobe.com): the primary org's, or the given org's
const apiHostOutsideAppBuilder = (config = CONFIG, org = config.primary) => hostOf(check(config).orgs[org].targets[config.apiHostOutsideAppBuilder])

// Features are switched on per org with an optional "features" list, e.g. "features": ["facilitator-attendees"].
// An org without the list has none of them.
const hasFeature = (org, name, config = CONFIG) => {
  const o = check(config).orgs[org]
  return Boolean(o && Array.isArray(o.features) && o.features.includes(name))
}

// the orgs with a feature, the primary org first
const featureOrgs = (name, config = CONFIG) => orgKeys(config).filter((org) => hasFeature(org, name, config))

// the org key a runtime namespace (Stage or Production) belongs to, or undefined
const orgForNamespace = (namespace, config = CONFIG) => {
  const e = environments(config).find((x) => x.namespace === namespace)
  return e ? e.org : undefined
}

// whether a feature is on for the org of this namespace (false for unknown namespaces)
const featureEnabledForNamespace = (namespace, name, config = CONFIG) => {
  const org = orgForNamespace(namespace, config)
  return Boolean(org) && hasFeature(org, name, config)
}

// the emails that may manage content through the MCP server until a list is saved in the namespace's database
// (actions/lib/access.js); an org without "mcpAccess" starts with nobody
const initialMcpAccess = (namespace, config = CONFIG) => {
  const org = orgForNamespace(namespace, config)
  return (org && config.orgs[org].mcpAccess) || []
}

module.exports = {
  CONFIG,
  TARGETS,
  TARGET_NAMES,
  hostOf,
  orgKeys,
  environments,
  environmentForHost,
  environmentOf,
  stageFor,
  shellOrgFor,
  apiHostOutsideAppBuilder,
  hasFeature,
  featureOrgs,
  orgForNamespace,
  featureEnabledForNamespace,
  initialMcpAccess
}
