/**
 * viewer-src/components/DetailPane.jsx
 *
 * 문서형 상세 패널:
 * - Sticky 상단 바(모바일 뒤로가기, 코드+상태 배지, ID 복사, 편집, 거버넌스 준수 삭제)
 * - 문서 본문 우선 배치(Purpose/Results/Targets 또는 Pattern/ADR 본문)
 * - 원클릭 STATUS 4개 필(Todo/In Progress/Paused/Ready)
 * - IDE MCP App 실행 위임 2분할 버튼(todo/paused/in_progress) 및 Ready 커밋 안내
 */

import { useState } from 'preact/hooks';
import {
  ArrowLeft,
  Copy,
  Check,
  Pencil,
  ExternalLink,
  Trash2,
  AlertTriangle,
  Play,
  MessageSquarePlus,
} from 'lucide-preact';
import { copyToClipboard, getStatusTone } from '../utils.js';
import { renderSafeMarkdown, renderSafeInlineMarkdown } from '../markdown.js';

function MarkdownSection({ title, content }) {
  if (!content) return null;
  return (
    <section class="doc-section">
      <div class="doc-section-title">{title}</div>
      <div
        class="md-content"
        dangerouslySetInnerHTML={{ __html: renderSafeMarkdown(content) }}
      />
    </section>
  );
}

export function DetailPane({
  item,
  config,
  rootDir,
  copy,
  statusUpdating,
  canRunTask,
  canCopyRunPrompt = false,
  canOpenWorkspaceFile = true,
  dispatching,
  suggestion,
  onBack,
  onEditTask,
  onQuickStatusChange,
  onRunTask,
  onCopyRunPrompt,
  onRequestDelete,
  onOpenWorkspaceFile,
}) {
  const [copiedId, setCopiedId] = useState(false);
  const [copiedFile, setCopiedFile] = useState('');
  const [copiedPromptCode, setCopiedPromptCode] = useState('');

  if (!item) {
    return (
      <section class="detail-pane">
        <div class="detail-scroll">
          <div class="empty-state">{copy.selectHint}</div>
        </div>
      </section>
    );
  }

  const isExternalSource = item.source === 'global' || item.source === 'mirror';
  const canEdit =
    !config.readOnly &&
    !isExternalSource &&
    item.kind === 'task' &&
    item.status !== 'done' &&
    !item.archivedAt;
  const canDelete =
    !config.readOnly &&
    !isExternalSource &&
    item.kind === 'task' &&
    !['in_progress', 'ready'].includes(item.status);
  const tone = getStatusTone(item.status);
  const canOpenFile =
    config.mode === 'mcp-app' && Boolean(rootDir) && !isExternalSource && canOpenWorkspaceFile !== false;
  const isResumeState = item.status === 'paused' || item.status === 'in_progress';
  const showRunActions =
    Boolean(canRunTask) &&
    !isExternalSource &&
    item.kind === 'task' &&
    ['todo', 'paused', 'in_progress'].includes(item.status) &&
    !item.archivedAt;
  const showRunFallback =
    !showRunActions &&
    Boolean(canCopyRunPrompt) &&
    !isExternalSource &&
    item.kind === 'task' &&
    ['todo', 'paused', 'in_progress'].includes(item.status) &&
    !item.archivedAt;

  const statusOptions = [
    { id: 'todo', label: copy.groupTodo || copy.statusTodo || 'Todo' },
    { id: 'in_progress', label: copy.groupInProgress || copy.statusInProgress || 'In Progress' },
    { id: 'paused', label: copy.groupPaused || copy.statusPaused || 'Paused' },
    { id: 'ready', label: copy.filterReady || copy.statusReady || 'Ready' },
  ];

  async function handleCopyId() {
    const ok = await copyToClipboard(item.code);
    if (ok) {
      setCopiedId(true);
      setTimeout(() => setCopiedId(false), 1200);
    }
  }

  async function handleCopyPath(filePath) {
    const ok = await copyToClipboard(filePath);
    if (ok) {
      setCopiedFile(filePath);
      setTimeout(() => setCopiedFile((prev) => (prev === filePath ? '' : prev)), 1200);
    }
  }

  async function handleCopyPrompt() {
    if (!onCopyRunPrompt) return;
    const ok = await onCopyRunPrompt(item);
    if (ok) {
      const code = item.code;
      setCopiedPromptCode(code);
      setTimeout(() => setCopiedPromptCode((prev) => (prev === code ? '' : prev)), 1500);
    }
  }

  const props = [];
  if (isExternalSource) {
    const sourceVal =
      item.source === 'global'
        ? copy.sourceGlobalBadge || 'Global'
        : `${copy.sourceMirrorBadge || 'Mirror'}: ${item.projectName || item.projectId || ''}`;
    props.push({ k: copy.sourceLabel || 'Source', v: sourceVal });
  }
  if (item.commitSha) props.push({ k: copy.commitSha, v: item.commitSha.slice(0, 7) });
  if (item.owner) props.push({ k: copy.owner, v: item.owner });
  if (item.author) props.push({ k: copy.author, v: item.author });
  if (item.category) props.push({ k: copy.category || 'Category', v: item.category });
  if (item.kind === 'pattern') props.push({ k: copy.accessCount, v: String(item.accessCount || 0) });
  if (item.relatedTaskCode) props.push({ k: copy.relatedTask || 'Related Task', v: item.relatedTaskCode });
  if (item.branch) props.push({ k: copy.branch || 'Branch', v: item.branch });
  if (item.date) props.push({ k: copy.date || 'Date', v: item.date });
  if (item.archivedAt) props.push({ k: copy.archivedAt, v: String(item.archivedAt).slice(0, 10) });
  if (item.updatedAt) props.push({ k: copy.updatedAt, v: String(item.updatedAt).slice(0, 10) });

  const fileList = item.kind === 'task' ? item.targets : item.relatedFiles;
  const fileSectionTitle = item.kind === 'task' ? copy.targets : copy.relatedFiles;

  return (
    <section class="detail-pane" aria-label="Record Detail">
      <div class="detail-topbar">
        <div class="detail-topbar-left">
          <button type="button" class="btn btn-sm btn-ghost back-btn" onClick={onBack}>
            <ArrowLeft size={13} class="icon" />
            <span>{copy.backToList || 'Back'}</span>
          </button>
          <span class="code-chip">{item.code}</span>
          <span class={`status-pill tone-${tone}`}>
            <span class={`status-dot tone-${tone}`} />
            <span>{item.statusLabel || item.status}</span>
          </span>
          {item.source === 'global' && (
            <span class="source-pill source-global">{copy.sourceGlobalBadge || 'Global'}</span>
          )}
          {item.source === 'mirror' && (
            <span
              class="source-pill source-mirror"
              title={item.projectPath || item.projectId || ''}
            >
              {item.projectName || item.projectId || copy.sourceMirrorBadge || 'Mirror'}
            </span>
          )}
          <button type="button" class="btn btn-sm btn-ghost copy-id-btn" onClick={handleCopyId} title={copy.copyId}>
            {copiedId ? <Check size={12} class="icon" /> : <Copy size={12} class="icon" />}
            <span>{copiedId ? copy.copied : copy.copyId}</span>
          </button>
        </div>

        <div class="detail-topbar-right">
          {canEdit && (
            <button type="button" class="btn btn-sm" onClick={() => onEditTask(item)}>
              <Pencil size={12} class="icon" />
              <span>{copy.editTask}</span>
            </button>
          )}
          {canDelete && (
            <button
              type="button"
              class="btn btn-sm btn-danger-outline"
              onClick={() => onRequestDelete(item)}
            >
              <Trash2 size={12} class="icon" />
              <span>{copy.deleteTask}</span>
            </button>
          )}
        </div>
      </div>

      <div class="detail-scroll">
        <article class="detail-doc">
          <div class="doc-header">
            <h2 class="doc-title">{item.title}</h2>
          </div>

          {suggestion && !config.readOnly && (
            <div class="cleanup-suggestion-card" role="region" aria-label={copy.cleanupCardTitle}>
              <div class="cleanup-suggestion-head">
                <AlertTriangle size={14} class="icon" />
                <span>{copy.cleanupCardTitle}</span>
              </div>
              <p class="cleanup-suggestion-reason">{suggestion.reason}</p>
              <div class="cleanup-suggestion-actions">
                {suggestion.deletable ? (
                  <button
                    type="button"
                    class="btn btn-sm btn-danger-outline"
                    onClick={() => onRequestDelete(item)}
                  >
                    <Trash2 size={12} class="icon" />
                    <span>{copy.deleteTask}</span>
                  </button>
                ) : (
                  <button
                    type="button"
                    class="btn btn-sm btn-warn"
                    disabled={statusUpdating}
                    onClick={() => onQuickStatusChange(item, 'paused')}
                  >
                    <span>{copy.pauseFirstToDelete}</span>
                  </button>
                )}
              </div>
            </div>
          )}

          {item.kind === 'task' && (
            <>
              <MarkdownSection title={copy.purpose} content={item.purpose} />
              {item.results && item.results.length > 0 && (
                <section class="doc-section">
                  <div class="doc-section-title">{copy.results}</div>
                  <ul class="result-bullets">
                    {item.results.map((r, i) => (
                      <li
                        key={i}
                        class="md-content"
                        dangerouslySetInnerHTML={{ __html: renderSafeInlineMarkdown(r) }}
                      />
                    ))}
                  </ul>
                </section>
              )}
            </>
          )}

          {item.kind === 'pattern' && (
            <>
              <MarkdownSection title={copy.summary} content={item.summary} />
              <MarkdownSection title={copy.symptom} content={item.symptom} />
              <MarkdownSection title={copy.solution} content={item.solution} />
              {item.tags && item.tags.length > 0 && (
                <section class="doc-section">
                  <div class="doc-section-title">{copy.tags}</div>
                  <div class="tag-list">
                    {item.tags.map((tg, i) => (
                      <span class="tag-chip" key={i}>{tg}</span>
                    ))}
                  </div>
                </section>
              )}
            </>
          )}

          {item.kind === 'adr' && (
            <>
              <MarkdownSection title={copy.summary} content={item.summary} />
              <MarkdownSection title={copy.relatedArea} content={item.relatedArea} />
              <MarkdownSection title={copy.context} content={item.context} />
              <MarkdownSection title={copy.decision} content={item.decision} />
              <MarkdownSection title={copy.impact} content={item.impact} />
            </>
          )}

          {fileList && fileList.length > 0 && (
            <section class="doc-section">
              <div class="doc-section-title">{fileSectionTitle}</div>
              <div class="file-list">
                {fileList.map((filePath, i) => (
                  <div class="file-row" key={i}>
                    <span class="file-path" title={filePath}>{filePath}</span>
                    <div class="file-actions">
                      <button
                        type="button"
                        class="btn btn-sm btn-ghost"
                        onClick={() => handleCopyPath(filePath)}
                      >
                        {copiedFile === filePath ? (
                          <Check size={11} class="icon" />
                        ) : (
                          <Copy size={11} class="icon" />
                        )}
                        <span>{copiedFile === filePath ? copy.copied : copy.copyPath}</span>
                      </button>
                      {canOpenFile && (
                        <button
                          type="button"
                          class="btn btn-sm btn-ghost"
                          onClick={() => onOpenWorkspaceFile(filePath)}
                        >
                          <ExternalLink size={11} class="icon" />
                          <span>{copy.openFile}</span>
                        </button>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            </section>
          )}

          {canEdit && (
            <section class="doc-section status-section">
              <div class="doc-section-title">{copy.statusChange || 'Status'}</div>
              <div class="status-pills-row" role="group" aria-label={copy.fieldStatus}>
                {statusOptions.map((st) => (
                  <button
                    key={st.id}
                    type="button"
                    class={`status-pill-btn ${item.status === st.id ? 'active' : ''}`}
                    disabled={statusUpdating || item.status === st.id}
                    aria-pressed={item.status === st.id}
                    onClick={() => onQuickStatusChange(item, st.id)}
                  >
                    {st.label}
                  </button>
                ))}
              </div>
            </section>
          )}

          {showRunActions && (
            <div class="task-run-bar" role="group" aria-label={copy.runTask}>
              <button
                type="button"
                class="btn btn-primary task-run-btn"
                disabled={dispatching || statusUpdating}
                onClick={() => onRunTask(item, 'current')}
              >
                <Play size={13} class="icon" />
                <span>
                  {dispatching
                    ? copy.runningTask || 'Sending...'
                    : isResumeState
                      ? copy.resumeTask || 'Resume Task'
                      : copy.runTask || 'Run'}
                </span>
              </button>
              <button
                type="button"
                class="btn btn-primary-outline task-run-btn"
                disabled={dispatching || statusUpdating}
                onClick={() => onRunTask(item, 'new')}
              >
                <MessageSquarePlus size={13} class="icon" />
                <span>{copy.runTaskNewChat || 'Run in New Chat'}</span>
              </button>
            </div>
          )}

          {showRunFallback && (
            <section
              class="task-run-fallback"
              role="region"
              aria-label={copy.copyRunPrompt || 'Copy Run Prompt'}
            >
              <button
                type="button"
                class="btn btn-primary-outline task-run-copy-btn"
                disabled={statusUpdating}
                onClick={handleCopyPrompt}
              >
                {copiedPromptCode === item.code ? (
                  <Check size={13} class="icon" />
                ) : (
                  <Copy size={13} class="icon" />
                )}
                <span>
                  {copiedPromptCode === item.code
                    ? copy.copied || 'Copied'
                    : isResumeState
                      ? copy.copyResumePrompt || 'Copy Resume Prompt'
                      : copy.copyRunPrompt || 'Copy Run Prompt'}
                </span>
              </button>
              <p class="task-run-fallback-hint">
                {config.mode === 'mcp-app'
                  ? copy.globalViewRunHint ||
                    'Direct chat dispatch and file open are unavailable in the global sidebar view. Copy the prompt into a conversation, or open ACM Memory in a conversation Side Panel.'
                  : copy.localViewRunHint ||
                    'Copy this prompt and paste it into your AI agent conversation to run or resume the task.'}
              </p>
            </section>
          )}

          {isExternalSource && copy.sourceExternalReadOnlyHint && (
            <div class="detail-commit-hint">{copy.sourceExternalReadOnlyHint}</div>
          )}

          {item.kind === 'task' && item.status === 'ready' && (
            <div class="detail-commit-hint">{copy.commitRequiresHint}</div>
          )}

          {props.length > 0 && (
            <div class="prop-grid">
              {props.map((p, idx) => (
                <div class="prop-row" key={idx}>
                  <span class="prop-key">{p.k}</span>
                  <span class="prop-val">{p.v}</span>
                </div>
              ))}
            </div>
          )}
        </article>
      </div>
    </section>
  );
}
