import React, { useCallback, useEffect, useState } from 'react';
import {
  fetchContentDraft, fetchContentHistory, fetchContentVersion, publishDraft, discardDraft, restoreVersion,
} from './api';
import { fmt } from './Detail';
import { ASSESSMENTS } from './datasets';

// The history of one content item (an assessment's questions, a wrap-up skill or template, or the shared prompt):
// its draft, if there is one, and every version, with what changed and a way back. Only where the server keeps a
// history; elsewhere it answers 404 and nothing is shown.

const PAGE = 10;
const denied = (e) => e.status === 401 || e.status === 403;
const errorText = (e, what) => (denied(e) ? `Your Adobe account is not authorized to ${what}.` : e.message);
const plural = (n, one) => `${n} ${one}${n === 1 ? '' : 's'}`;
const quoted = (v) => (v === null || v === undefined || v === '' ? 'nothing' : `“${v}”`);
const list = (items) => items.map((o) => `“${o.label}”`).join(', ');

const FIELD_NAMES = {
  title: 'Question', help: 'Help text', display: 'Answer layout',
};
const STATUS = {
  publishing: { text: 'Being published', className: 'pill ai-running' },
  failed: { text: 'Failed', className: 'pill ai-failed' },
  discarded: { text: 'Discarded', className: 'pill' },
};

// An added assessment goes live as a whole, through Copilot. Until then nothing in its history is or was live.
const isUnpublished = (assessment) => {
  const { added } = ASSESSMENTS[assessment] || {};
  return Boolean(added && !added.published);
};

/** One changed field of a question, as sentences. */
function fieldText(f) {
  if (f.field === 'options' || f.field === 'choices') {
    const what = f.field === 'options' ? 'Options' : 'Choices';
    return [
      f.added.length > 0 && `${what} added: ${list(f.added)}`,
      f.removed.length > 0 && `${what} removed: ${list(f.removed)}`,
      ...f.relabelled.map((o) => `${what.slice(0, -1)} “${o.before}” is now “${o.after}”`),
      f.reordered && `${what} in a different order`,
      f.settingsChanged.length > 0 && `${what} with changed settings: ${f.settingsChanged.join(', ')}`,
    ].filter(Boolean);
  }
  if (f.field === 'required') return [f.after ? 'Now required' : 'No longer required'];
  if (FIELD_NAMES[f.field]) return [`${FIELD_NAMES[f.field]}: ${quoted(f.before)} is now ${quoted(f.after)}`];
  return [`Other setting changed: ${f.field}`];
}

function QuestionChanges({ diff }) {
  const groups = [
    ['Added', diff.added], ['Removed', diff.removed], ['Retired', diff.retired], ['No longer retired', diff.unretired],
  ].filter(([, items]) => items.length);
  const s = diff.sections;
  const sections = [
    ...s.added.map((x) => `Section added: “${x.title}”`),
    ...s.renamed.map((x) => `Section “${x.before}” is now “${x.after}”`),
    ...(s.moved.length ? ['Sections in a different order'] : []),
  ];
  return (
    <>
      {groups.map(([label, items]) => (
        <div key={label}>
          <strong>{label}</strong>
          <ul>{items.map((q) => <li key={q.question}>{q.title || q.question} <code>{q.question}</code></li>)}</ul>
        </div>
      ))}
      {diff.changed.length > 0 && (
        <div>
          <strong>Changed</strong>
          <ul>
            {diff.changed.map((q) => (
              <li key={q.question}>
                {q.title || q.question} <code>{q.question}</code>
                {/* texts cut short can be the same */}
                {/* eslint-disable-next-line react/no-array-index-key */}
                <ul>{q.fields.flatMap(fieldText).map((t, i) => <li key={i}>{t}</li>)}</ul>
              </li>
            ))}
          </ul>
        </div>
      )}
      {diff.moved.length > 0 && (
        <div>
          <strong>Moved</strong>
          <ul>{diff.moved.map((q) => <li key={q.question}>{q.title || q.question}: from position {q.from} to {q.to}</li>)}</ul>
        </div>
      )}
      {sections.length > 0 && <ul>{sections.map((t) => <li key={t}>{t}</li>)}</ul>}
    </>
  );
}

function TextChanges({ label, text }) {
  if (!text || text.same) return null;
  const sign = { added: '+', removed: '-', same: ' ' };
  return (
    <div>
      <strong>{label}</strong>
      <span className="muted small"> {plural(text.added, 'line')} added, {plural(text.removed, 'line')} removed</span>
      {text.lines.length > 0 && (
        <pre className="diff-lines">
          {/* eslint-disable-next-line react/no-array-index-key */}
          {text.lines.map((l, i) => <span key={i} className={`diff-${l.op}`}>{`${sign[l.op]} ${l.text}\n`}</span>)}
        </pre>
      )}
      {text.truncated && <p className="muted small">This change is long, so only part of it is shown.</p>}
    </div>
  );
}

function Changes({ diff }) {
  if (diff.same) return <p className="muted small">No differences.</p>;
  if (diff.deleted) return <p>The saved content is removed.</p>;
  const { files } = diff;
  return (
    <div className="changes">
      {diff.kind === 'questions' ? <QuestionChanges diff={diff} /> : (
        <>
          {diff.name && <p>Name: {quoted(diff.name.before)} is now {quoted(diff.name.after)}</p>}
          <TextChanges label={diff.kind === 'skill' ? 'Instructions' : 'Text'} text={diff.text} />
          {files && files.added.length > 0 && <p>Files added: {files.added.join(', ')}</p>}
          {files && files.removed.length > 0 && <p>Files removed: {files.removed.join(', ')}</p>}
          {files && files.changed.map((f) => <TextChanges key={f.path} label={f.path} text={f.text} />)}
          {files && files.reordered && <p>Files in a different order</p>}
        </>
      )}
      {diff.truncated && <p className="muted small">This change is long, so only part of it is shown.{diff.summary ? ` In total: ${diff.summary}.` : ''}</p>}
    </div>
  );
}

const Warnings = ({ items }) => (items && items.length > 0
  // eslint-disable-next-line react/no-array-index-key
  ? <ul className="notice small">{items.map((w, i) => <li key={i}>{w.message}</li>)}</ul> : null);

function Draft({
  state, label, busy, run, target,
}) {
  const { draft } = state;
  const [asking, setAsking] = useState(null); // 'publish' | 'discard'
  const [newer, setNewer] = useState(null); // live changes the server reported when publishing was refused
  const conflict = Boolean(newer) || state.conflict;
  // made from the shared skill or template, which is still used here and has changed since
  const outdated = !conflict && Boolean(draft.sharedChanged);
  const mustConfirm = conflict || outdated;
  const live = newer
    ? { version: newer.liveVersion, hash: newer.liveHash, editor: newer.liveEditor, updatedAt: newer.liveUpdatedAt }
    : state.live;
  const liveChanges = newer ? newer.diff : state.liveChanges;
  const seen = { versionId: draft.versionId, revision: draft.revision };

  // After a 'shared_changed' refusal everything is loaded again, so the warning and the changes are the newest ones.
  const publish = () => run(
    () => publishDraft({
      ...target,
      ...seen,
      ...(conflict ? { overwrite: { version: live.version, hash: live.hash } } : {}),
      ...(draft.baseSharedHash ? { seenShared: state.sharedHash || draft.baseSharedHash } : {}),
    }),
    (res) => `The draft is live as version ${res.version.version}.`,
    'publish',
    (e) => {
      setAsking(null);
      if (!e.details || e.details.reason !== 'live_changed') return false;
      setNewer(e.details);
      return true;
    },
  );
  const discard = () => run(() => discardDraft({ ...target, ...seen }), () => 'The draft was discarded.', 'discard drafts');

  return (
    <div className="draft">
      <p>
        <span className="pill ai-running">Draft</span>{' '}
        Not live yet. Last changed {fmt(draft.updatedAt)}{draft.editor ? ` by ${draft.editor}` : ''}.
        {draft.note ? ` Note: ${draft.note}` : ''}
      </p>
      {conflict && (
        <div className="error" role="alert">
          The live {label} changed after this draft was started
          {live.editor ? `, last by ${live.editor}` : ''}{live.updatedAt ? ` on ${fmt(live.updatedAt)}` : ''}.
          Publishing the draft replaces those changes where they differ.
        </div>
      )}
      {conflict && liveChanges && (
        <details open>
          <summary>What changed live since the draft was started</summary>
          <Changes diff={liveChanges} />
        </details>
      )}
      {outdated && (
        <div className="error" role="alert">
          The shared {target.kind} changed after this draft was made from it, and the draft may not have the newer text.
          If you publish it, this assessment gets its own {target.kind} and no longer follows the shared one.
          Below, shared text that the draft doesn’t have is shown as removed.
        </div>
      )}
      <details open={!conflict}>
        <summary>{outdated && `How the draft differs from the shared ${target.kind} as it is now`}{!outdated && (state.comparedWith && state.comparedWith !== 'live' ? 'What the draft changes, compared with the content used now' : 'What the draft changes')}</summary>
        {state.diff && <Changes diff={state.diff} />}
      </details>
      <Warnings items={state.warnings} />
      {asking ? (
        <div className="editor-actions">
          <span role="alert">
            {asking === 'discard' && 'Discard this draft? A copy stays in the history, but it can’t be restored here.'}
            {asking === 'publish' && conflict && 'You have seen what changed live. Publish the draft over it?'}
            {asking === 'publish' && outdated && `You have seen how the draft differs from the shared ${target.kind} now. Publish it as it is?`}
            {asking === 'publish' && !mustConfirm && `Make this draft the live ${label}?`}
          </span>
          <button type="button" className={asking === 'publish' && !mustConfirm ? 'primary' : 'danger solid'} onClick={asking === 'publish' ? publish : discard} disabled={busy}>
            {busy ? 'Working…' : (asking === 'discard' && 'Yes, discard') || (mustConfirm ? 'Yes, publish anyway' : 'Yes, publish')}
          </button>
          <button type="button" className="ghost" onClick={() => setAsking(null)} disabled={busy}>Cancel</button>
        </div>
      ) : (
        <div className="editor-actions">
          {!isUnpublished(target.assessment) && <button type="button" className="primary" onClick={() => setAsking('publish')} disabled={busy}>{mustConfirm ? 'Publish anyway…' : 'Publish'}</button>}
          <button type="button" className="ghost danger-text" onClick={() => setAsking('discard')} disabled={busy}>Discard draft</button>
        </div>
      )}
    </div>
  );
}

function Version({
  item, busy, run, target,
}) {
  const [open, setOpen] = useState(false);
  const [found, setFound] = useState(null);
  const [error, setError] = useState(null);
  const [asking, setAsking] = useState(false);
  const status = STATUS[item.status];
  const name = item.version ? `Version ${item.version}` : 'Draft';

  const toggle = async () => {
    if (open) { setOpen(false); setAsking(false); return; }
    setOpen(true); setFound(null); setError(null);
    try {
      setFound(await fetchContentVersion({ ...target, version: item.versionId }));
    } catch (e) { setError(e); }
  };
  const restore = () => run(
    () => restoreVersion({ ...target, version: item.version, seen: found.live }),
    (res) => `Version ${item.version} is live again, as version ${res.version.version}.`,
    'restore versions',
  );
  const same = found && found.diff.same;
  const unpublished = isUnpublished(target.assessment);

  return (
    <li>
      <span className="person">
        <span><strong>{name}</strong>{status && <> <span className={status.className}>{status.text}</span></>}</span>
        <span className="muted small">
          {fmt(item.publishedAt || item.recordedAt)}{item.editor ? ` · ${item.editor}` : ''}
        </span>
        {item.note && <span className="small">{item.note}</span>}
        {item.summary && <span className="muted small">{item.summary}</span>}
      </span>
      <button type="button" className="ghost" aria-expanded={open} aria-label={`${open ? 'Hide' : 'Show changes'}: ${name}`} onClick={toggle}>{open ? 'Hide' : 'Show changes'}</button>
      {open && (
        <div className="version-detail">
          {!found && !error && <p className="muted">Loading…</p>}
          {error && <p className="error" role="alert">{errorText(error, 'see the history')}</p>}
          {found && (
            <>
              {item.error && <p className="small">{item.error}</p>}
              {found.changes ? <Changes diff={found.changes} /> : <p className="muted small">This is where the history starts, so there is nothing to compare it with.</p>}
              {item.status === 'published' && same && <p className="muted small">{unpublished ? 'This version is saved, but it isn’t live: nobody can see it until the whole assessment is published.' : 'The live content is the same as this version.'}</p>}
              {item.status === 'published' && !same && !asking && !unpublished && (
                <button type="button" className="ghost" onClick={() => setAsking(true)} disabled={busy}>Restore this version</button>
              )}
              {asking && (
                <div className="draft">
                  <strong>What restoring version {item.version} changes now</strong>
                  <Changes diff={found.diff} />
                  <Warnings items={found.warnings} />
                  <div className="editor-actions">
                    <span role="alert">Make version {item.version} live again? It is saved as a new version, so you can go back.</span>
                    <button type="button" className="danger solid" onClick={restore} disabled={busy}>{busy ? 'Restoring…' : 'Yes, restore'}</button>
                    <button type="button" className="ghost" onClick={() => setAsking(false)} disabled={busy}>Cancel</button>
                  </div>
                </div>
              )}
            </>
          )}
        </div>
      )}
    </li>
  );
}

/** `assessment` is '' for the shared skill and template and for the prompt; `refresh` changes when the content was saved. */
export default function ContentHistory({
  token, org, editor, assessment = '', kind, label, refresh, onChanged,
}) {
  const [draft, setDraft] = useState(null);
  const [items, setItems] = useState(null);
  const [nextOffset, setNextOffset] = useState(null);
  const [loads, setLoads] = useState(0);
  const [hidden, setHidden] = useState(false);
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState(null);

  const load = useCallback(async (isCurrent = () => true) => {
    const target = {
      token, org, assessment, kind,
    };
    try {
      const [state, page] = await Promise.all([fetchContentDraft(target), fetchContentHistory({ ...target, limit: PAGE })]);
      if (!isCurrent()) return;
      setDraft(state);
      setItems(page.items);
      setNextOffset(page.nextOffset);
      setLoads((n) => n + 1);
      setError(null);
      setHidden(false);
    } catch (e) {
      if (!isCurrent()) return;
      if (e.status === 404) setHidden(true);
      else setError(e);
    }
  }, [token, org, assessment, kind]);
  useEffect(() => {
    let current = true;
    load(() => current);
    return () => { current = false; };
  }, [load, refresh]);

  const target = {
    token, org, assessment, kind, editor,
  };
  // handled(e): true when the caller shows the refusal itself
  const run = async (action, done, what, handled = () => false) => {
    setBusy(true); setMessage(null);
    try {
      const res = await action();
      setMessage({ ok: true, text: [done(res), ...(res.warnings || []).map((w) => w.message)].join(' ') });
      await load();
      if (onChanged) onChanged();
    } catch (e) {
      setMessage({ ok: false, text: errorText(e, what) });
      if (!handled(e)) await load();
    }
    setBusy(false);
  };
  const more = async () => {
    setBusy(true);
    try {
      const page = await fetchContentHistory({ ...target, limit: PAGE, offset: nextOffset });
      setItems((all) => [...all, ...page.items.filter((x) => !all.some((y) => y.versionId === x.versionId))]);
      setNextOffset(page.nextOffset);
    } catch (e) { setMessage({ ok: false, text: errorText(e, 'see the history') }); }
    setBusy(false);
  };

  if (hidden || (!items && !error)) return null;
  return (
    <section className="settings-card history no-print" aria-label={`History of the ${label}`}>
      <h2>History of the {label}</h2>
      {error && <p className="error" role="alert">{denied(error) ? 'Your Adobe account is not authorized to see the history.' : `Could not load the history: ${error.message}`}</p>}
      {message && <p className={message.ok ? 'saved-note' : 'error'} role={message.ok ? 'status' : 'alert'}>{message.text}</p>}
      {draft && draft.publishing && <p className="notice small">A change is being published right now{draft.publishing.editor ? ` by ${draft.publishing.editor}` : ''}. If this stays, the next change finishes or undoes it.</p>}
      {draft && draft.draft && <Draft key={`${draft.draft.versionId}-${loads}`} state={draft} label={label} busy={busy} run={run} target={target} />}
      {items && !items.length && <p className="muted">No history yet. The next change is recorded here, together with the content before it.</p>}
      {items && items.length > 0 && (
        <ul className="access-list">
          {items.map((item) => <Version key={`${item.versionId}-${loads}`} item={item} busy={busy} run={run} target={target} />)}
        </ul>
      )}
      {nextOffset !== null && <button type="button" className="ghost" onClick={more} disabled={busy}>Show older versions</button>}
    </section>
  );
}
