const { inline } = require('../text')

/** A file that can't be used at all. The message is for the person: what is wrong and what to do. */
class FileError extends Error {}

const TOO_BIG = 'This spreadsheet holds far more than a list of questions. Keep only the sheet with the questions, delete everything else in the file, and try again.'

/** Text from a file, short enough to quote in a message. */
function clip (text, max = 80) {
  const line = inline(text)
  return line.length > max ? `${line.slice(0, max).replace(/[\ud800-\udbff]$/, '')}...` : line
}

module.exports = { FileError, TOO_BIG, clip }
