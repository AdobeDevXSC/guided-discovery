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

// the Experience Cloud Shell org of the environment serving the admin app; the primary org anywhere else
const shellOrgFor = (hostname, config = CONFIG) => (environmentForHost(hostname, config) || environments(config)[0]).shellOrg

// the host pages use when hosted outside App Builder (e.g. landing.adobe.com)
const apiHostOutsideAppBuilder = (config = CONFIG) => hostOf(check(config).orgs[config.primary].targets[config.apiHostOutsideAppBuilder])

module.exports = { CONFIG, TARGETS, TARGET_NAMES, hostOf, orgKeys, environments, environmentForHost, shellOrgFor, apiHostOutsideAppBuilder }
