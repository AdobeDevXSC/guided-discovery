const ai = require('./ai')
const settings = require('./settings')
const template = require('./template')
const { findOneOrNull } = require('./db')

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

/** An assessment's skill or template document: its own first, then (CJA assessments only) the shared one. */
async function findSetting (store, base, assessment) {
  for (const key of settings.settingKeys(base, assessment)) {
    const doc = await findOneOrNull(store, { key })
    if (doc && doc.text) return doc
  }
  return null
}

/** The skill, prompt and template a wrap-up of this assessment uses. */
async function loadConfiguration (client, assessment) {
  const store = client.collection(settings.SETTINGS_COLLECTION)
  const prompts = await client.collection(settings.PROMPTS_COLLECTION).find({}).limit(500).toArray()
  return {
    skill: await findSetting(store, settings.SKILL_KEY, assessment),
    prompt: sharedPrompt(prompts),
    template: await findSetting(store, settings.TEMPLATE_KEY, assessment)
  }
}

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
    promptText: prompt && prompt.text ? prompt.text : ai.WRAPUP_PROMPT,
    skillName: skill.name || '',
    systemText: settings.skillSystemText(skill) +
      (templateText ? template.outputInstructions(templateText) : ''),
    input,
    ...(templateText
      ? {
          templateText,
          computed: ai.computedFacts({ assessment, response, profile })
        }
      : {})
  }
}

module.exports = { comparePrompts, sharedPrompt, findSetting, loadConfiguration, prepare }
