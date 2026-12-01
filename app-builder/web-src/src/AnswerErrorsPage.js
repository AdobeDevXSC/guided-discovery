import React, { useCallback, useEffect, useState } from 'react';
import { fetchAnswerErrors, deleteAnswerError } from './api';
import { fmt } from './Detail';
import { ASSESSMENTS } from './datasets';

// Errors: answers the public API rejected (400 from start, save or answer), newest first, e.g. a page
// offering an option the question bank doesn't list. Names people typed are masked by the server.

const denied = (e) => e && (e.status === 401 || e.status === 403);
const OP_LABELS = { start: 'Start', save: 'Save section', answer: 'Answer' };

function Row({
  r, onDelete, deleting,
}) {
  const [confirming, setConfirming] = useState(false);
  const errors = r.errors && r.errors.length ? r.errors : [{ field: '—', message: '—' }];
  return (
    <tr>
      <td>{fmt(r.createdAt)}</td>
      <td>{(ASSESSMENTS[r.assessment] && ASSESSMENTS[r.assessment].label) || r.assessment || '—'}{r.view ? ` · ${r.view}` : ''}</td>
      <td>{OP_LABELS[r.op] || r.op}</td>
      <td>
        {errors.map((e) => (
          <div key={e.field}><code>{e.field}</code>: {e.message}</div>
        ))}
      </td>
      <td>{r.responseId ? <code title={r.responseId}>{r.responseId.slice(0, 8)}</code> : '—'}</td>
      <td className="small" title={r.userAgent || ''}>{r.page || '—'}</td>
      <td>
        {!confirming ? (
          <button type="button" className="ghost" onClick={() => setConfirming(true)} disabled={deleting}>Delete</button>
        ) : (
          <>
            <button type="button" className="danger solid" onClick={() => onDelete(r.errorId)} disabled={deleting}>{deleting ? 'Deleting…' : 'Yes'}</button>
            <button type="button" className="ghost" onClick={() => setConfirming(false)} disabled={deleting}>No</button>
          </>
        )}
      </td>
    </tr>
  );
}

export default function AnswerErrorsPage({ token, org }) {
  const [state, setState] = useState({
    loading: true, error: null, items: [], total: 0,
  });
  const [filters, setFilters] = useState({ assessment: '', op: '' });
  const [deleting, setDeleting] = useState('');
  const [deleteError, setDeleteError] = useState('');

  const load = useCallback(async () => {
    setState((s) => ({ ...s, loading: true, error: null }));
    try {
      const res = await fetchAnswerErrors({ token, org, ...filters });
      setState({
        loading: false, error: null, items: res.items, total: res.total,
      });
    } catch (e) {
      setState((s) => ({ ...s, loading: false, error: e }));
    }
  }, [token, org, filters]);
  useEffect(() => { load(); }, [load]);

  const remove = async (errorId) => {
    setDeleting(errorId); setDeleteError('');
    try {
      await deleteAnswerError({ token, org, errorId });
      await load();
    } catch (err) {
      setDeleteError(denied(err) ? 'Your Adobe account is not authorized to delete errors.' : err.message);
    }
    setDeleting('');
  };

  const set = (k) => (e) => setFilters((f) => ({ ...f, [k]: e.target.value }));

  return (
    <>
      <header className="top no-print">
        <div>
          <h1>Errors</h1>
          <p className="muted">Answers the server rejected, newest first. The person saw an error and the answer was not saved.</p>
        </div>
        <div className="actions">
          <select value={filters.assessment} onChange={set('assessment')} aria-label="Assessment">
            <option value="">All assessments</option>
            {Object.entries(ASSESSMENTS).map(([k, a]) => <option key={k} value={k}>{a.label}</option>)}
          </select>
          <select value={filters.op} onChange={set('op')} aria-label="Request">
            <option value="">All requests</option>
            {Object.entries(OP_LABELS).map(([k, label]) => <option key={k} value={k}>{label}</option>)}
          </select>
          <button type="button" className="ghost" onClick={load} disabled={state.loading}>{state.loading ? 'Loading…' : 'Refresh'}</button>
        </div>
      </header>

      {state.error && (
        <p role="alert" className="error">
          {denied(state.error) ? 'Your Adobe account is not authorized to read errors.' : `Could not load errors: ${state.error.message}`}
        </p>
      )}
      {deleteError && <p role="alert" className="error">{deleteError}</p>}

      <div className="settings-main">
        {!state.loading && !state.error && !state.items.length && <p className="muted">No rejected answers.</p>}
        {state.items.length > 0 && (
          <table className="llm-table">
            <thead>
              <tr>
                <th>When</th><th>Assessment</th><th>Request</th><th>Problem</th><th>Response</th><th>Page</th><th aria-label="Delete" />
              </tr>
            </thead>
            <tbody>
              {state.items.map((r) => <Row key={r.errorId} r={r} onDelete={remove} deleting={deleting === r.errorId} />)}
            </tbody>
          </table>
        )}
        {state.total > state.items.length && <p className="muted small">Showing the latest {state.items.length} of {state.total}.</p>}
      </div>
    </>
  );
}
