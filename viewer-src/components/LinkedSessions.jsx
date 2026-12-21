import { Copy, Terminal } from 'lucide-preact';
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

export function LinkedSessions({ task, copy, canResume, busy, onAction }) {
  const activity = <McpActivity activity={task.mcpActivity} copy={copy} />;
  if (!task.sessions?.length || !onAction) return activity;
  return (
    <section class="doc-section linked-sessions">
      {activity}
      <div class="doc-section-title">{copy.linkedSessions} ({task.sessions.length})</div>
      {task.sessions.map(session => (
        <div class="linked-session" key={session.agent + ':' + session.sessionId}>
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
            {!session.available && <span>{session.command ? copy.sessionUnavailable : copy.sessionUnsupported}</span>}
            {session.missingDirectory && <span>{copy.sessionMissingDirectory}</span>}
            {session.missingTranscript && <span>{copy.sessionMissingTranscript}</span>}
          </div>
          <div class="linked-session-actions">
            {canResume && (
              <button type="button" class="btn btn-sm" disabled={busy || !session.available}
                onClick={() => onAction(task, session, true)}>
                <Terminal size={13} /> {copy.sessionResume}
              </button>
            )}
            <button type="button" class="btn btn-sm" disabled={busy || !session.command}
              title={session.command || copy.sessionUnsupported} onClick={() => onAction(task, session, false)}>
              <Copy size={13} /> {copy.sessionCopy}
            </button>
          </div>
        </div>
      ))}
    </section>
  );
}
