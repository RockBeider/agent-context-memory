import { TranscriptPane } from './TranscriptPane.jsx';
import { Copy, MessageSquare, Terminal } from 'lucide-preact';
import { useEffect, useState } from 'preact/hooks';

export function McpActivity({ activity, copy }) {
  const [, refresh] = useState(0);
  const expiry = activity?.expiresAt;
  useEffect(() => {
    if (!expiry || expiry <= Date.now()) return;
    const timer = setTimeout(() => refresh(Date.now()), expiry - Date.now() + 1);
    return () => clearTimeout(timer);
  }, [expiry]);
  if (!expiry || expiry <= Date.now()) return null;
  return <div class="linked-session-badge"><strong>{activity.label}</strong> {copy.mcpActivity}</div>;
}

export function LinkedSessions({ loadTranscript, task, copy, canResume, openers = [], busy, onAction }) {
  const activity = <McpActivity activity={task.mcpActivity} copy={copy} />;
  if (!task.sessions?.length || !onAction) return activity;
  const files = task.fileHistory || [];
  const labels = copy.fileLabels;
  const candidates = [...new Set(files.filter(f => f.action !== 'reference' && f.confidence === 'confirmed' &&
    !files.some(other => other.path === f.path && other.confidence !== 'confirmed')).map(f => f.path))];
  return (
    <section class="doc-section linked-sessions">
      {activity}
      <div class="doc-section-title">{copy.linkedSessions} ({task.sessions.length})</div>
      {task.sessions.map(session => {
        const canOpen = canResume && Boolean(session.command) && openers.includes(session.agent);
        return <div class="linked-session" key={session.agent + ':' + session.sessionId}>
          <div class="linked-session-info">
            <strong>{session.label}</strong>
            <time dateTime={session.lastSeenAt} title={copy.sessionActivity}>
              {copy.sessionActivity} ·{' '}
              {new Date(session.lastSeenAt).toLocaleString([], { dateStyle: 'short', timeStyle: 'short' })}
            </time>
            <code title={session.sessionId}>{session.sessionId}</code>
            <details>
              <summary>{copy.sessionIntervals} ({session.intervals.length})</summary>
              {session.intervals.map(interval => (
                <div>
                  {new Date(interval.startedAt).toLocaleString()} –{' '}
                  {interval.endedAt ? new Date(interval.endedAt).toLocaleString() : copy.sessionNoEnd}
                </div>
              ))}
            </details>
            {!session.available && !canOpen && <span>{session.command ? copy.sessionUnavailable : copy.sessionUnsupported}</span>}
            {loadTranscript && <TranscriptPane task={task} session={session} load={loadTranscript} labels={copy.transcript} />}
            {session.missingDirectory && <span>{copy.sessionMissingDirectory}</span>}
            {session.missingTranscript && <span>{copy.sessionMissingTranscript}</span>}
          </div>
          <div class="linked-session-actions">
            {canOpen && (
              <button type="button" class="btn btn-sm btn-primary" disabled={busy}
                onClick={() => onAction(task, session, 'ide')}>
                <MessageSquare size={13} /> {copy.sessionOpen}
              </button>
            )}
            {canResume && (session.available || !canOpen) && (
              <button type="button" class="btn btn-sm" disabled={busy || !session.available}
                onClick={() => onAction(task, session, 'terminal')}>
                <Terminal size={13} /> {copy.sessionResume}
              </button>
            )}
            <button type="button" class="btn btn-sm" disabled={busy || !session.command}
              title={session.command || copy.sessionUnsupported} onClick={() => onAction(task, session, 'copy')}>
              <Copy size={13} /> {copy.sessionCopy}
            </button>
          </div>
        </div>;
      })}
      {files.length > 0 && <details>
        <summary>{copy.fileHistory} ({files.length})</summary>
        {candidates.length > 0 && <p><strong>{copy.targetCandidates}</strong> <code>{candidates.join(', ')}</code></p>}
        {files.map(f => <div class="linked-session" style={{overflowWrap: 'anywhere'}}>
          <div class="linked-session-info">
            <strong>{labels[f.action]} · {f.path}</strong>
            <span>{f.agent} · {f.sessionId} · {new Date(f.observed).toLocaleString()}</span>
            <span>{labels[f.confidence]} · {f.evidence}{f.overlap ? ' · ' + labels.overlap : ''}{f.artifact && ' · ' + labels.output}</span>
          </div>
        </div>)}
      </details>}
    </section>
  );
}
