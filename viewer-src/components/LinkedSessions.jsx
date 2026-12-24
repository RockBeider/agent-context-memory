import { SessionActions } from './ArchivePane.jsx';
import { Copy, MessageSquare, Ellipsis } from 'lucide-preact';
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

export function LinkedSessions({ archive, archiveRevision, task, copy, canResume, openers = [], busy, onAction }) {
  const [expanded, setExpanded] = useState(false);
  const activity = <McpActivity activity={task.mcpActivity} copy={copy} />;
  const sessions = task.sessions || [];
  const canManage = archive && (sessions.length > 0 || task.hasCheckpoint);
  if (!sessions.length && !canManage) return activity;
  const files = task.fileHistory || [];
  const labels = copy.fileLabels;
  const candidates = [...new Set(files.filter(f => f.action !== 'reference' && f.confidence === 'confirmed' &&
    !files.some(other => other.path === f.path && other.confidence !== 'confirmed')).map(f => f.path))];
  return (
    <section class="doc-section linked-sessions">
      {activity}
      <div class="linked-session-heading">
        <div class="doc-section-title">{copy.linkedSessions} ({sessions.length})</div>
        {canManage && <button type="button" class="btn btn-sm btn-icon btn-ghost"
          aria-label={copy.archivePane.title} title={copy.archivePane.title}
          aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
          <Ellipsis size={16} />
        </button>}
      </div>
      {canManage && expanded && <SessionActions key={archiveRevision} task={task} labels={copy.archivePane} request={archive} />}
      {sessions.map(session => {
        const canOpen = canResume && Boolean(session.command) && openers.includes(session.agent);
        return <div class="linked-session" key={session.agent + ':' + session.sessionId}>
          <div class="linked-session-info">
            <strong>{session.label}</strong>
            <time dateTime={session.lastSeenAt} title={copy.sessionActivity}>
              {copy.sessionActivity} ·{' '}
              {new Date(session.lastSeenAt).toLocaleString([], { dateStyle: 'short', timeStyle: 'short' })}
            </time>
            <code title={session.sessionId}>{session.sessionId}</code>
            {!session.available && !canOpen && <span>{session.command ? copy.sessionUnavailable : copy.sessionUnsupported}</span>}
            {session.missingDirectory && <span>{copy.sessionMissingDirectory}</span>}
            {session.missingTranscript && <span>{copy.sessionMissingTranscript}</span>}
          </div>
          <div class="linked-session-actions">
            {canResume && (
              <button type="button" class="btn btn-sm btn-primary" disabled={busy || (!canOpen && !session.available)}
                title={canOpen ? copy.sessionOpen : copy.sessionResume}
                onClick={() => onAction(task, session, canOpen ? 'ide' : 'terminal')}>
                <MessageSquare size={13} /> {copy.sessionOpen}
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
