// The full content of a draft or an older version, in pages.
const { questionPages } = require('./tools/show-questions')
const { Refusal } = require('./drafts')
const { block, inline, plural, splitText } = require('./text')

/** { label, about?, pages } of a kind's content, `about` with stored names between markers; `file` picks a resource file of a skill, `owner`: see ownerOf in content.js. */
function contentPages (kind, content, file, owner) {
  if (file !== undefined && kind !== 'skill') throw new Refusal('Only a skill has resource files.')
  if (!content && kind === 'prompt') return { label: 'There was no saved prompt: the built-in one was used.', pages: ['(no saved prompt)'] }
  if (!content && owner === 'fallback') return { label: `It had no ${kind} of its own then: it used the shared one. applies_to: shared shows that.`, pages: [`(the shared ${kind} was used)`] }
  if (!content) return { label: `It is empty: there was no ${kind} here.`, pages: [`(no ${kind})`] }
  if (kind === 'questions') return { label: `${plural(content.questions.length, 'question')}, retired ones included.`, pages: questionPages(content.questions) }
  if (kind === 'assessment') {
    const output = content.guideOutput === 'plain' ? 'plain: Claude lays out the guide itself, no template needed' : 'template: Claude\'s text is put into the template'
    return { label: '', pages: splitText(`Name: ${content.name}\nTitle on the page: ${content.title}\nGuide output: ${output}\nIntroduction on the start screen:\n${content.intro || '(none)'}`) }
  }
  const files = content.files || []
  const names = files.map((f) => `${f.path} (${plural(f.text.length, 'character')})`).join(', ')
  if (file !== undefined) {
    const found = files.find((f) => f.path === file)
    if (!found) throw new Refusal(`This skill has no file "${inline(file)}". ${files.length ? `Its files are:\n${block('files', names)}` : 'It has no resource files.'}`)
    return { label: 'A resource file of the skill.', about: block('file name', found.path), pages: splitText(found.text) }
  }
  return {
    label: kind !== 'skill' ? '' : files.length ? 'It has resource files, to show with `file`.' : 'It has no resource files.',
    about: kind === 'template' ? '' : block('names', [`Name: ${inline(content.name) || 'none'}`, files.length && `Resource files: ${names}`].filter(Boolean).join('\n')),
    pages: splitText(content.text)
  }
}

module.exports = { contentPages }
