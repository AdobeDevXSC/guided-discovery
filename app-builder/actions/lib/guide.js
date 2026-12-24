const ai = require('./ai')
const settings = require('./settings')
const template = require('./template')
const catalog = require('./assessment-catalog')
const { findOneOrNull } = require('./db')
const { readOr, readOne } = require('./versions-util')

const MAX_PROMPTS = 500

function comparePrompts (a, b) {
  const leftName = String(a.name || '')
  const rightName = String(b.name || '')
  if (leftName !== rightName) return leftName < rightName ? -1 : 1
  const leftId = String(a.promptId || '')
  const rightId = String(b.promptId || '')
  return leftId === rightId ? 0 : (leftId < rightId ? -1 : 1)
}

function sharedPrompt (prompts) {
  return [...(prompts || [])].sort(comparePrompts)[0] || null
}

/**
 * The saved prompts as they are now. A list can be a moment old (see db.js), and one renamed or added prompt can change
 * which one is used, so each is read again by its id. There are only a few. `ids` are prompts to look for in any case.
 * With `lenient`, for making a guide or showing them, one that can't be read again stays as listed. A save must not.
 */
async function currentPrompts (client, ids = [], { lenient = false } = {}) {
  const col = client.collection(settings.PROMPTS_COLLECTION)
  const list = await readOr([], () => col.find({}).limit(MAX_PROMPTS).toArray())
  const keys = [...new Set([...list.map((p) => p.promptId), ...ids])].filter(Boolean)
  const prompts = list.filter((p) => !p.promptId)
  const read = async (promptId) => {
    try {
      return await readOne(col, { promptId })
    } catch (e) {
      if (!lenient) throw e
      console.error(`could not read prompt ${promptId} again, using it as listed:`, e.name, e.httpStatusCode, e.message)
      return list.find((p) => p.promptId === promptId)
    }
  }
  for (let i = 0; i < keys.length; i += 25) {
    prompts.push(...(await Promise.all(keys.slice(i, i + 25).map(read))).filter(Boolean))
  }
  // Those the list doesn't show yet. Without this read there is still a prompt to make a guide with.
  try {
    while (prompts.length < MAX_PROMPTS) {
      const more = await readOne(col, { promptId: { $nin: keys } })
      if (!more || !more.promptId || keys.includes(more.promptId)) break
      keys.push(more.promptId)
      prompts.push(more)
    }
  } catch (e) {
    console.error('could not look for prompts that were just added:', e.name, e.httpStatusCode, e.message)
  }
  return prompts
}

/** An assessment's skill or template document: its own first, then (CJA assessments only) the shared one. */
async function findSetting (store, base, assessment) {
  for (const key of settings.settingKeys(base, assessment)) {
    const doc = await findOneOrNull(store, { key })
    if (doc && doc.text) return doc
  }
  return null
}

/** The skill, prompt and template a wrap-up of this assessment uses. A saved template isn't used where the guide is plain. */
async function loadConfiguration (client, assessment) {
  const added = await catalog.ensure(client, assessment)
  const store = client.collection(settings.SETTINGS_COLLECTION)
  return {
    skill: await findSetting(store, settings.SKILL_KEY, assessment),
    prompt: sharedPrompt(await currentPrompts(client, [], { lenient: true })),
    template: added && added.guideOutput === 'plain' ? null : await findSetting(store, settings.TEMPLATE_KEY, assessment)
  }
}

const defaultPrompt = (assessment) => (catalog.partsOf(assessment) ? ai.WRAPUP_PROMPT.replace('Analytics Modernization Guide', 'guide') : ai.WRAPUP_PROMPT)

function prepare ({ assessment, response, profile, sections, skill, prompt, template: savedTemplate }) {
  const templateText = savedTemplate && savedTemplate.text ? savedTemplate.text : null
  const profileText = ai.profileLines(profile)
  const input = [
    ...(profileText.length ? ['## Profile', '', ...profileText, ''] : []),
    ai.buildInput({ assessment, response, sections })
  ].join('\n')

  return {
    ...(prompt && prompt.promptId ? { promptId: prompt.promptId } : {}),
    promptName: prompt && prompt.name ? prompt.name : 'Wrap-up guide',
    promptText: prompt && prompt.text ? prompt.text : defaultPrompt(assessment),
    skillName: skill.name || '',
    systemText: settings.skillSystemText(skill) +
      (templateText ? template.outputInstructions(templateText, { scored: !catalog.partsOf(assessment) }) : ''),
    input,
    ...(templateText
      ? {
          templateText,
          computed: ai.computedFacts({ assessment, response, profile })
        }
      : {})
  }
}

module.exports = { comparePrompts, sharedPrompt, currentPrompts, findSetting, loadConfiguration, defaultPrompt, prepare }
