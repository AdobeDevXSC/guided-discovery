// The code that lets Production read what is published on Stage for a short time. Stage's server makes it for a signed-in
// person on its access list (tools/prepare-stage-copy.js), the assistant passes it to Production's server, and Production sends
// it back to Stage's export (export.js). So no Adobe sign-in is ever sent from Production to Stage: anyone who can push a
// branch can change what runs on Stage.
//
//   stagecopy.<owner>.<expires>.<signature>
//   owner      who made it, as a hash of their Adobe user id
//   expires    Unix time in seconds, LIFETIME_S after it was made
//   signature  HMAC-SHA256 of the namespace, owner and expiry. As for the signed links, its key is derived from the action's
//              own client secret, for this use only: a link's signature is no good here, or this one there.
const crypto = require('crypto')
const { ownerOf } = require('../import/store')

const LIFETIME_S = 15 * 60
const CODE_RE = /(?<![\w-])stagecopy\.([\w-]{43})\.(\d{1,12})\.([\w-]{43})(?![\w-])/

function signatureOf (params, namespace, owner, expires) {
  if (!params.clientSecret || !namespace) throw new Error('no secret to sign Stage copy codes with')
  const key = Buffer.from(crypto.hkdfSync('sha256', params.clientSecret, namespace, 'guided-discovery mcp stage copy codes v1', 32))
  return crypto.createHmac('sha256', key).update(`${namespace}\n${owner}\n${expires}`).digest('base64url')
}

/** On Stage: a new code for this person. */
function newCode (params, user, namespace = process.env.__OW_NAMESPACE) {
  const owner = ownerOf(user)
  const expires = Math.floor(Date.now() / 1000) + LIFETIME_S
  return `stagecopy.${owner}.${expires}.${signatureOf(params, namespace, owner, expires)}`
}

/** On Stage: whose code this is, as { owner }, or { error } when it isn't one of ours or no longer works. */
function checkCode (params, code, namespace) {
  const [found, owner, expires, signature] = (typeof code === 'string' && CODE_RE.exec(code)) || []
  if (!found || found !== code) return { error: 'invalid_code' }
  if (!crypto.timingSafeEqual(Buffer.from(signature), Buffer.from(signatureOf(params, namespace, owner, expires)))) return { error: 'invalid_code' }
  return Date.now() / 1000 >= Number(expires) ? { error: 'expired_code' } : { owner }
}

/** On Production: the code in what was pasted, as { code, owner }, or null. Whatever is around it, such as an address, is left out. */
function findCode (text) {
  const [code, owner] = CODE_RE.exec(String(text)) || []
  return code ? { code, owner } : null
}

module.exports = { LIFETIME_S, newCode, checkCode, findCode }
