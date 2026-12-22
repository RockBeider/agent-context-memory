import { useState } from 'preact/hooks';

function highlight(text, { search, caseSensitive }) {
  if (!search) return text;
  const start = caseSensitive ? text.indexOf(search) : text.toLowerCase().indexOf(search.toLowerCase());
  return start < 0 ? text : <>{text.slice(0, start)}<mark>{text.slice(start, start + search.length)}</mark>{text.slice(start + search.length)}</>;
}

export function TranscriptPane({ task, session, load, labels }) {
  const [page, setPage] = useState(null);
  const [search, setSearch] = useState('');
  const [caseSensitive, setSensitive] = useState(false);
  const [busy, setBusy] = useState(false);
  async function read(older = false) {
    if (busy) return;
    const query = older ? page.query : { search, caseSensitive };
    setBusy(true);
    try {
      const data = await load(task, { agent: session.agent, sessionId: session.sessionId,
        ...query, cursor: older ? page.nextCursor : undefined });
      const messages = older && ['partial', 'available'].includes(data.status)
        ? [...page.messages, ...data.messages].slice(-300) : data.messages;
      setPage({ ...data, messages, query });
    } catch {
      setPage({ status: 'error', messages: [] });
    } finally { setBusy(false); }
  }
  if (!page) return <button type="button" class="btn btn-sm" disabled={busy} onClick={() => read()}>{labels.open}</button>;
  return <section class="transcript" aria-busy={busy}>
    <form onSubmit={event => { event.preventDefault(); read(); }}>
      <input type="search" value={search} placeholder={labels.search} aria-label={labels.search} maxLength={256}
        onInput={e => setSearch(e.currentTarget.value)} />
      <label><input type="checkbox" checked={caseSensitive} onChange={e => setSensitive(e.currentTarget.checked)} /> {labels.sensitive}</label>
      <button class="btn btn-sm" disabled={busy}>{labels.search}</button>
      <button type="button" class="btn btn-sm" disabled={busy} onClick={() => read()}>{labels.refresh}</button>
      <button type="button" class="btn btn-sm" disabled={busy} onClick={() => {
        setPage(null); setSearch(''); setSensitive(false);
      }}>{labels.close}</button>
    </form>
    <div role="status">
      {page.source === 'archive' && <strong>{labels.archive} </strong>}{labels[page.status]} {page.warnings?.map(w => labels[w]).join(' ')}
      {!page.messages.length && ['partial', 'available'].includes(page.status) && labels.empty}
    </div>
    {page.checkpoint && <details><summary>{labels.summary}</summary><pre>{JSON.stringify(page.checkpoint, null, 2)}</pre></details>}
    {page.messages.map(m => <article>
      <strong>{labels[m.role]}</strong> {m.timestamp && new Date(m.timestamp).toLocaleString()} {m.truncated && labels.truncated}
      <pre>{highlight(m.text, page.query)}</pre>
    </article>)}
    {page.hasMore && <button type="button" class="btn btn-sm" disabled={busy} onClick={() => read(true)}>{labels.more}</button>}
  </section>;
}
