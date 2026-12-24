// When the viewer asks again which assessments people added, and what it does with the answer. A newly published one shows up
// within a minute of moving around in the viewer or coming back to its window, without a request for every click.

export const FRESH_MS = 60 * 1000;

/**
 * `load({ org, … })` resolves to { assessments, unreadable }, or to null where the server can't have added assessments (it
 * isn't asked again for that org). The returned function resolves to the list to show, or undefined to leave the tabs as they are.
 */
export default function createCatalogReader(load, now = () => Date.now()) {
  const reads = new Map(); // by org: { at, never, pending }
  let shown;
  return async function read(args) {
    if (shown !== args.org) { // the tabs are of another org
      if (!(reads.get(args.org) || {}).never) reads.delete(args.org);
      const first = shown === undefined;
      shown = args.org;
      if (!first && reads.has(args.org)) return null;
    }
    const last = reads.get(args.org) || {};
    if (last.never || last.pending || (last.at !== undefined && now() - last.at < FRESH_MS)) return undefined;
    reads.set(args.org, { pending: true });
    let next = {}; // after a failure the next call asks again
    try {
      const answer = await load(args);
      if (!answer) {
        next = { never: true };
        return null;
      }
      if (answer.unreadable) return undefined; // the added ones are missing from this list, not gone
      next = { at: now() };
      return answer.assessments;
    } finally {
      reads.set(args.org, next);
    }
  };
}
