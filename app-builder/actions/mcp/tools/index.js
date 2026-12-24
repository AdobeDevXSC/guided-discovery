// Every tool of the MCP server; see ../registry.js for what a tool is. Add one here, on its own or in a list with related ones, and list it below,
// and keep the instructions in ../index.js in step. A tool that takes an assessment and isn't about its questions also
// needs a line in ../audiences.js.
module.exports = [
  require('./who-am-i'),
  require('./list-assessments'),
  require('./show-questions'),
  require('./show-skill'),
  require('./show-prompt'),
  require('./show-template'),
  require('./explain-scoring'),
  require('./list-question-downloads'),
  ...require('./edit-questions'),
  ...require('./import-questions'),
  ...require('./edit-wrapup'),
  ...require('./drafts'),
  ...require('./history'),
  ...require('./previews')
]
