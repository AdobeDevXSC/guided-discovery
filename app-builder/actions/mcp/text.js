// How the tools lay out stored content: long text in pages, and always inside markers, so that the assistant can tell
// what an editor wrote from what the server says.
const crypto = require('crypto')

// Actions can return at most 1 MB; this also keeps one reply comfortable for an assistant to read.
const PAGE_CHARS = 30000

/** Cuts text into pages that join up to exactly the same text: after a line break where there is one, never inside a character. */
function splitText (text, size = PAGE_CHARS) {
  const pages = []
  let start = 0
  while (text.length - start > size) {
    let end = text.lastIndexOf('\n', start + size - 1) + 1
    if (end <= start) {
      end = start + size
      if (/[\ud800-\udbff]/.test(text[end - 1]) && /[\udc00-\udfff]/.test(text[end])) end--
    }
    pages.push(text.slice(start, end))
    start = end
  }
  pages.push(text.slice(start))
  return pages
}

/** Stored text between markers. They carry a random code, so the text itself can't end the block early. */
function block (what, text) {
  const code = crypto.randomBytes(4).toString('hex')
  return `----- START OF ${what.toUpperCase()} ${code} -----\n${text}\n----- END OF ${what.toUpperCase()} ${code} -----`
}

/** One of `pages` as { text, label, more }, or { problem } for a page that doesn't exist. */
function pick (pages, page = 1) {
  const total = pages.length
  if (page > total) return { problem: total === 1 ? 'There is only 1 page.' : `There are only ${total} pages. Ask for a page from 1 to ${total}.` }
  return {
    text: pages[page - 1],
    label: total === 1 ? '' : `Page ${page} of ${total}.`,
    more: page < total ? `This was page ${page} of ${total}. Ask for page ${page + 1} to continue.` : ''
  }
}

/** The parts that aren't empty, with a blank line between them. */
const paragraphs = (...parts) => parts.filter(Boolean).join('\n\n')

/** A stored name shown inside a sentence: on one line. */
const inline = (value) => String(value || '').replace(/\s+/g, ' ').trim()

const plural = (n, one, many = `${one}s`) => `${n.toLocaleString('en-US')} ${n === 1 ? one : many}`

module.exports = { PAGE_CHARS, splitText, block, pick, paragraphs, inline, plural }
