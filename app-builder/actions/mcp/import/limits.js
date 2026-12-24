// What an uploaded spreadsheet may hold. A bank has at most 1,000 questions, so these are far above any real file and
// far below what the action can handle.
module.exports = {
  // App Builder takes at most 1 MB per request, not configurable, and a binary body arrives as base64, a third longer:
  // https://developer.adobe.com/app-builder/docs/guides/runtime_guides/system-settings
  MAX_FILE_BYTES: 700000,
  MAX_TEXT_CHARS: 30000, // passed in a tool call instead of uploaded
  MAX_ROWS: 5000,
  MAX_CELLS: 60000,
  MAX_CHARS: 1500000,
  MAX_OPTIONS: 100, // of one question, as in tools/edit-questions.js; the longest list there is has 48
  MAX_PART_BYTES: 10 * 1024 * 1024, // one file inside an .xlsx, unpacked
  MAX_UNPACKED_BYTES: 20 * 1024 * 1024 // everything read from one .xlsx
}
