/**
 * viewer-src/components/DetailPane.jsx
 *
 * 문서형 상세 패널:
 * - Sticky 상단 바(모바일 뒤로가기, 코드+상태 배지, ID 복사, 편집, 거버넌스 준수 삭제)
 * - 문서 본문 우선 배치(Purpose/Results/Targets 또는 Pattern/ADR 본문)
 * - 원클릭 STATUS 4개 필(Todo/In Progress/Paused/Ready)
 * - IDE MCP App 실행 위임 2분할 버튼(todo/paused/in_progress) 및 Ready 커밋 안내
 * - VS Code 웹뷰: IDE 에이전트(Claude Code / VS Code 기본 채팅) 새 세션 버튼 + 프롬프트 복사 폴백
 */

import { RelatedRecords } from './RelatedRecords.jsx';
import { ArchivePane } from './ArchivePane.jsx';
import { LinkedSessions } from './LinkedSessions.jsx';
import { DetailHeader } from './DetailHeader.jsx';
import { useState } from 'preact/hooks';
import {
  ArrowUpRight,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Copy,
  ExternalLink,
  FolderTree,
  GitCommitHorizontal,
  GripVertical,
  Play,
  Plus,
  RotateCcw,
  MessageSquarePlus,
  Trash2,
  AlertTriangle,
} from 'lucide-preact';
import { buildCommitUrl, copyToClipboard, fmt, getStatusTone, getTaskViewStatus, taskRelations } from '../utils.js';
import { linkTaskCodes, escapeHtml, renderSafeMarkdown, renderSafeInlineMarkdown } from '../markdown.js';

/**
 * ISO 타임스탬프를 로컬 시간 기준 'YYYY-MM-DD HH:mm' 문자열로 포맷한다. 파싱 불가 시 빈 문자열.
 */
function formatDateTime(value) {
  if (!value) return '';
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return '';
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function MarkdownSection({ title, content, references }) {
  if (!content) return null;
  return (
    <section class="doc-section">
      <div class="doc-section-title">{title}</div>
      <div
        class="md-content"
        dangerouslySetInnerHTML={{ __html: linkTaskCodes(renderSafeMarkdown(content), references) }}
      />
    </section>
  );
}

export function RelatedTitleButton({ suggestion, onSelectTask, copy }) {
  if (!suggestion.relatedUid || !onSelectTask) return null;
  return (
    <button type="button" class="btn btn-sm" onClick={() => onSelectTask(suggestion.relatedUid)}>
      {suggestion.relatedCode} {copy.viewTask}
    </button>
  );
}

function formatHandoff(prompt) {
  const split = prompt.indexOf('\n');
  if (split < 0) return prompt;
  try {
    return prompt.slice(0, split + 1) + JSON.stringify(JSON.parse(prompt.slice(split + 1)), null, 2);
  } catch { return prompt; }
}

function Handoff({ task, copy, copyText, load, agents, open, busy }) {
  const [preview, setPreview] = useState(null);
  const [message, setMessage] = useState('');
  const [loading, setLoading] = useState(false);
  const disabled = loading || busy;
  async function review(action) {
    if (disabled) return;
    setLoading(true);
    setMessage('');
    try {
      const latest = await load(task);
      setPreview(latest);
      if (!action) return;
      if (preview?.prompt !== latest.prompt) {
        setMessage(copy.handoffChanged);
        return;
      }
      if (action === 'copy') {
        setMessage(await copyText(latest.prompt) ? copy.handoffCopied : copy.handoffFailed);
      } else {
        await open(task, action, latest.prompt);
      }
    } catch (err) {
      setPreview(null);
      setMessage(err.message);
    } finally {
      setLoading(false);
    }
  }
  return (
    <section class="doc-section">
      <div class="doc-section-title">{copy.handoffTitle}</div>
      <button type="button" class="btn btn-sm" disabled={disabled} onClick={() => review()}>{copy.handoffPreview}</button>
      {preview && <>
        {preview.warnings.length > 0 && <p class="notice-box warn">{copy.handoffWarning} {preview.warnings.map(w => copy.handoffReasons?.[w] || w).join(', ')}</p>}
        {preview.truncated && <p>{copy.handoffShort}</p>}
        <pre style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere', maxHeight: '18rem', overflow: 'auto' }}>{formatHandoff(preview.prompt)}</pre>
        <div class="task-run-agents">
          <button type="button" class="btn btn-sm" disabled={disabled} onClick={() => review('copy')}>{copy.handoffCopy}</button>
          {open && agents.filter(a => a.available).map(a => (
            <button type="button" key={a.id} class="btn btn-primary task-run-btn" disabled={disabled}
              onClick={() => review(a)}>{fmt(copy.runInAgentSession, { agent: a.label })}</button>
          ))}
        </div>
      </>}
      {message && <p role="status">{message}</p>}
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
  canOpenWorkspaceFile = false,
  copyText = copyToClipboard,
  agentSessions = [],
  onRunInAgentSession = null,
  loadHandoff,
  loadTranscript,
  sessionArchive,
  handoffRoot,
  onSessionAction = null,
  dispatching,
  suggestion,
  onBack,
  navigation,
  detailScrollRef,
  onEditTask,
  onQuickStatusChange,
  onRunTask,
  onCopyRunPrompt,
  onRequestDelete,
  onRequestComplete,
  onRequestArchive = null,
  onSelectTask,
  onSelectRelated,
  onSelectGroup,
  groupCount,
  onAddSubtask,
  onReorderSubtasks = null,
  onOpenWorkspaceFile,
  canCommitTask = false,
  onRequestCommit = null,
  commitUrlTemplate = null,
  canOpenCommitLink = false,
  onOpenCommitLink = null,
}) {
  const [copiedFile, setCopiedFile] = useState('');
  const [copiedPromptCode, setCopiedPromptCode] = useState('');
  const [dragSubtaskUid, setDragSubtaskUid] = useState('');
  const [dragOverSubtaskUid, setDragOverSubtaskUid] = useState('');
  const [reorderingSubtasks, setReorderingSubtasks] = useState(false);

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
  // 완료·푸시 확인된 프로젝트 태스크만 즉시 아카이브할 수 있다(미완료·푸시 대기·이미 아카이브 제외).
  const canArchive =
    Boolean(onRequestArchive) &&
    !config.readOnly &&
    !isExternalSource &&
    item.kind === 'task' &&
    item.status === 'done' &&
    !item.pushPending &&
    !item.archivedAt;
  const canOpenFile = Boolean(canOpenWorkspaceFile) && Boolean(rootDir) && !isExternalSource;
  const isResumeState = item.status === 'paused' || item.status === 'in_progress';
  const showRunActions =
    Boolean(canRunTask) &&
    !isExternalSource &&
    item.kind === 'task' &&
    ['todo', 'paused', 'in_progress'].includes(item.status) &&
    !item.archivedAt;
  const showCommitAction = Boolean(
    canCommitTask &&
      onRequestCommit &&
      !config.readOnly &&
      !isExternalSource &&
      item.kind === 'task' &&
      item.status === 'ready' &&
      !item.archivedAt
  );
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

  async function handleCopyPath(filePath) {
    const ok = await copyText(filePath);
    if (ok) {
      setCopiedFile(filePath);
      setTimeout(() => setCopiedFile((prev) => (prev === filePath ? '' : prev)), 1200);
    }
  }

  const agentButtons =
    showRunFallback && onRunInAgentSession && Array.isArray(agentSessions) ? agentSessions : [];
  const unavailableAgents = agentButtons.filter((a) => !a.available);
  const agentHintId = item && item.uid ? `agent-session-hint-${item.uid}` : 'agent-session-hint';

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
  if (item.commitSha) {
    const shortSha = item.commitSha.slice(0, 7);
    // 현재 프로젝트 레코드만 링크한다(글로벌·미러 레코드는 다른 저장소의 커밋일 수 있음).
    // 푸시 대기 커밋은 원격에 아직 없어 404가 되므로 원격 반영이 확인된 뒤에만 링크한다.
    const commitUrl =
      !isExternalSource && canOpenCommitLink && item.commitLinkable !== false
        ? buildCommitUrl(commitUrlTemplate, item.commitSha)
        : null;
    const v = commitUrl ? (
      <a
        class="prop-link"
        href={commitUrl}
        target="_blank"
        rel="noopener noreferrer"
        title={fmt(copy.openCommit || 'Open commit {sha} on the remote repository', { sha: shortSha })}
        onClick={(e) => {
          if (typeof onOpenCommitLink !== 'function') return;
          e.preventDefault();
          onOpenCommitLink(commitUrl);
        }}
      >
        {shortSha}
      </a>
    ) : (
      shortSha
    );
    props.push({ k: copy.commitSha, v });
    if (item.kind === 'task' && item.pushPending) {
      props.push({ k: copy.pushStateLabel || 'Push', v: copy.pushPendingValue || 'Awaiting push' });
    } else if (item.kind === 'task' && item.pushedAt) {
      props.push({ k: copy.pushStateLabel || 'Push', v: String(item.pushedAt).slice(0, 10) });
    }
  }
  if (item.groupName && item.kind !== 'task') props.push({ k: copy.groupLabel || 'Group', v: item.groupName });
  if (item.owner) props.push({ k: copy.owner, v: item.owner });
  if (item.author) props.push({ k: copy.author, v: item.author });
  if (item.category) props.push({ k: copy.category || 'Category', v: item.category });
  if (item.kind === 'pattern') props.push({ k: copy.accessCount, v: String(item.accessCount || 0) });
  const related = item.relatedRecords || [];
  const { knowledge, backlinks, references } = taskRelations(related);
  function openReference(event) {
    const code = event.target.closest('[data-task-code]')?.dataset.taskCode;
    if (references.has(code)) onSelectRelated(references.get(code));
  }
  const linkedTasks = new Set(related.filter((ref) => ref.kind === 'task').map((ref) => ref.code.toUpperCase()));
  const isLinked = (code) => linkedTasks.has(String(code).trim().toUpperCase());
  const tags = (item.tags || []).filter((tag) => !isLinked(tag));
  if (item.relatedTaskCode && !isLinked(item.relatedTaskCode)) props.push({ k: copy.relatedTask || 'Related Task', v: item.relatedTaskCode });
  if (item.branch) props.push({ k: copy.branch || 'Branch', v: item.branch });
  // 제목 하단 타임라인: 모든 기록 유형에 생성 일시를, 완료된 태스크에는 완료 일시를 로컬 시간으로 표시한다.
  const docTimeline = [];
  const createdText = formatDateTime(item.createdAt);
  if (createdText) docTimeline.push({ k: copy.createdAt || 'Created', v: createdText, iso: item.createdAt });
  if (item.kind === 'task') {
    const completedIso = item.status === 'done' ? item.completedAt || item.archivedAt : null;
    const completedText = formatDateTime(completedIso);
    if (completedText) docTimeline.push({ k: copy.completedAt || 'Completed', v: completedText, iso: completedIso });
  }
  // ADR 날짜가 생성 일자와 같으면 타임라인과 중복이므로 속성에서 생략한다.
  if (item.date && item.date !== createdText.slice(0, 10)) props.push({ k: copy.date || 'Date', v: item.date });
  if (item.archivedAt) props.push({ k: copy.archivedAt, v: String(item.archivedAt).slice(0, 10) });
  const updatedText = formatDateTime(item.updatedAt);
  if (updatedText) props.push({ k: copy.updatedAt, v: updatedText });

  const fileList = item.kind === 'task' ? item.targets : item.relatedFiles;
  const fileSectionTitle = item.kind === 'task' ? copy.targets : copy.relatedFiles;

  const subtasks = Array.isArray(item.subtasks) ? item.subtasks : [];
  const subtaskSummary = item.subtaskSummary || (subtasks.length > 0
    ? {
        total: subtasks.length,
        done: subtasks.filter((s) => s.status === 'done').length,
        allDone: subtasks.every((s) => s.status === 'done'),
      }
    : null);
  const canAddSubtask = Boolean(canEdit && !item.parentUid && onAddSubtask);
  const canReorderSubtasks = Boolean(canEdit && !item.parentUid && subtasks.length > 1 && onReorderSubtasks);
  const hasManualSubtaskOrder = subtasks.some((s) => s && Number.isInteger(s.sortOrder));

  const submitVisualSubtaskOrder = async (nextVisual) => {
    if (!canReorderSubtasks || reorderingSubtasks) return;
    // 뷰어 목록은 DESC(#N -> #1)이므로 저장소 논리 단계 순서(ASC: #1 -> #N)로 뒤집어 전송한다.
    const orderedIds = nextVisual.slice().reverse().map((s) => s.uid);
    setReorderingSubtasks(true);
    try {
      await onReorderSubtasks(item, { orderedIds });
    } finally {
      setReorderingSubtasks(false);
    }
  };

  const handleMoveSubtask = (fromIdx, toIdx) => {
    if (!canReorderSubtasks || reorderingSubtasks) return;
    if (fromIdx < 0 || toIdx < 0 || fromIdx >= subtasks.length || toIdx >= subtasks.length || fromIdx === toIdx) {
      return;
    }
    const nextVisual = subtasks.slice();
    const [moved] = nextVisual.splice(fromIdx, 1);
    nextVisual.splice(toIdx, 0, moved);
    submitVisualSubtaskOrder(nextVisual);
  };

  const handleResetSubtaskOrder = async () => {
    if (!canReorderSubtasks || !hasManualSubtaskOrder || reorderingSubtasks) return;
    setReorderingSubtasks(true);
    try {
      await onReorderSubtasks(item, { reset: true });
    } finally {
      setReorderingSubtasks(false);
    }
  };
  const showAllSubtasksDoneCard = Boolean(
    item.kind === 'task' &&
      !config.readOnly &&
      !isExternalSource &&
      item.status !== 'done' &&
      subtaskSummary &&
      subtaskSummary.total > 0 &&
      subtaskSummary.allDone &&
      onRequestComplete
  );
  const subtaskPct =
    subtaskSummary && subtaskSummary.total > 0
      ? Math.round((subtaskSummary.done / subtaskSummary.total) * 100)
      : 0;

  return (
    <section class="detail-pane" aria-label="Record Detail">
      <DetailHeader
        key={item.uid}
        item={item}
        copy={copy}
        copyText={copyText}
        onBack={onBack}
        navigation={navigation}
        onEdit={canEdit ? onEditTask : null}
        onDelete={canDelete ? onRequestDelete : null}
        onArchive={canArchive ? onRequestArchive : null}
        onAdd={canAddSubtask && subtasks.length === 0 ? onAddSubtask : null}
      />

      <div class="detail-scroll" ref={detailScrollRef} key={item.uid}>
        <article class="detail-doc" onClick={openReference}>
          {item.kind === 'task' && (item.groupName || item.parentTask || item.parentCode) && (
            <div class="parent-breadcrumb-wrap">
              {item.groupName && (
                <button type="button" disabled={isExternalSource} onClick={() => onSelectGroup(item.groupName)}
                  class="parent-breadcrumb group-breadcrumb"
                  title={`${copy.groupLabel || 'Group'}: ${item.groupName}`}
                >
                  <FolderTree size={13} class="icon" aria-hidden="true" />
                  <span class="sr-only">{copy.groupLabel || 'Group'}</span>
                  <span class="parent-breadcrumb-title">{item.groupName}</span>
                  {groupCount > 0 && <span>({groupCount})</span>}
                </button>
              )}
              {!(item.parentTask || item.parentCode) ? null : item.parentTask && onSelectTask ? (
                <button
                  type="button"
                  class="parent-breadcrumb"
                  onClick={() => onSelectTask(item.parentTask.uid)}
                >
                  <ArrowUpRight size={13} class="icon" />
                  <span class="code-chip">{item.parentTask.code}</span>
                  <span class="parent-breadcrumb-title">{item.parentTask.title}</span>
                  <span class={`status-pill tone-${getStatusTone(getTaskViewStatus(item.parentTask))}`}>
                    {item.parentTask.statusLabel || item.parentTask.status}
                  </span>
                </button>
              ) : (
                <div class="parent-breadcrumb is-static">
                  <ArrowUpRight size={13} class="icon" />
                  <span class="code-chip">{item.parentCode}</span>
                  {item.parentTitle && (
                    <span class="parent-breadcrumb-title">{item.parentTitle}</span>
                  )}
                </div>
              )}
            </div>
          )}

          <div class="doc-header">
            <h2 class="doc-title" dangerouslySetInnerHTML={{ __html: linkTaskCodes(escapeHtml(item.title), references) }} />
            {docTimeline.length > 0 && (
              <div class="doc-timeline">
                {docTimeline.map((t) => (
                  <span class="doc-timeline-item" key={t.k}>
                    <span class="doc-timeline-label">{t.k}</span>
                    <time dateTime={t.iso}>{t.v}</time>
                  </span>
                ))}
              </div>
            )}
          </div>

          {showAllSubtasksDoneCard && (
            <div class="all-subtasks-done-card" role="region" aria-label={copy.allSubtasksDoneTitle}>
              <div class="all-subtasks-done-head">
                <CheckCircle2 size={15} class="icon" />
                <span>{copy.allSubtasksDoneTitle || 'All subtasks are complete'}</span>
              </div>
              <p class="all-subtasks-done-hint">
                {fmt(
                  copy.allSubtasksDoneHint ||
                    'All {total} subtask(s) are done. You can mark this parent task as complete.',
                  { total: subtaskSummary.total }
                )}
              </p>
              <div class="all-subtasks-done-actions">
                <button
                  type="button"
                  class="btn btn-sm btn-primary"
                  onClick={() => onRequestComplete(item)}
                >
                  <CheckCircle2 size={12} class="icon" />
                  <span>{copy.completeParentTask || 'Mark Parent Done'}</span>
                </button>
              </div>
            </div>
          )}

          {suggestion && !config.readOnly && (
            <div class="cleanup-suggestion-card" role="region" aria-label={copy.cleanupCardTitle}>
              <div class="cleanup-suggestion-head">
                <AlertTriangle size={14} class="icon" />
                <span>{copy.cleanupCardTitle}</span>
              </div>
              <p class="cleanup-suggestion-reason">{suggestion.reason}</p>
              <div class="cleanup-suggestion-actions">
                {suggestion.reasonCode === 'duplicate_or_superseded' ? (
                  <RelatedTitleButton suggestion={suggestion} onSelectTask={onSelectTask} copy={copy} />
                ) : suggestion.deletable ? (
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
              <MarkdownSection title={copy.purpose} content={item.purpose} references={references} />
              {item.results && item.results.length > 0 && (
                <section class="doc-section">
                  <div class="doc-section-title">{copy.results}</div>
                  <ul class="result-bullets">
                    {item.results.map((r, i) => (
                      <li
                        key={i}
                        class="md-content"
                        dangerouslySetInnerHTML={{ __html: linkTaskCodes(renderSafeInlineMarkdown(r), references) }}
                      />
                    ))}
                  </ul>
                </section>
              )}
              {subtasks.length > 0 && (
                <section class="doc-section subtask-section">
                  <div class="subtask-section-head">
                    <div class="subtask-section-title-wrap">
                      <span class="doc-section-title">
                        {copy.subtasksTitle || 'Subtasks'}
                      </span>
                      <span class={`progress-badge ${subtaskSummary && subtaskSummary.allDone ? 'is-complete' : ''}`}>
                        {subtaskSummary ? `${subtaskSummary.done}/${subtaskSummary.total}` : subtasks.length}
                      </span>
                    </div>
                    <div class="subtask-section-actions">
                      {canReorderSubtasks && hasManualSubtaskOrder && (
                        <button
                          type="button"
                          class="btn btn-sm"
                          disabled={reorderingSubtasks}
                          onClick={handleResetSubtaskOrder}
                          title={copy.resetSubtaskOrder || 'Reset Order'}
                        >
                          <RotateCcw size={12} class="icon" />
                          <span>{copy.resetSubtaskOrder || 'Reset Order'}</span>
                        </button>
                      )}
                      {canAddSubtask && (
                        <button
                          type="button"
                          class="btn btn-sm"
                          onClick={() => onAddSubtask(item)}
                        >
                          <Plus size={12} class="icon" />
                          <span>{copy.addSubtask || 'Add Subtask'}</span>
                        </button>
                      )}
                    </div>
                  </div>
                  <div class="progress-track" aria-hidden="true">
                    <div
                      class={`progress-fill ${subtaskSummary && subtaskSummary.allDone ? 'is-complete' : ''}`}
                      style={{ width: `${subtaskPct}%` }}
                    />
                  </div>
                  <div class="subtask-list">
                    {subtasks.map((sub, idx) => {
                      const subTone = getStatusTone(getTaskViewStatus(sub));
                      const isDragging = dragSubtaskUid === sub.uid;
                      const isDragOver = dragOverSubtaskUid === sub.uid && dragSubtaskUid !== sub.uid;
                      return (
                        <div
                          key={sub.uid}
                          class={`subtask-row ${isDragging ? 'is-dragging' : ''} ${isDragOver ? 'is-drag-over' : ''}`}
                          draggable={canReorderSubtasks && !reorderingSubtasks}
                          onDragStart={(e) => {
                            if (!canReorderSubtasks || reorderingSubtasks) return;
                            setDragSubtaskUid(sub.uid);
                            try {
                              e.dataTransfer.effectAllowed = 'move';
                              e.dataTransfer.setData('text/plain', sub.uid);
                            } catch (_) {}
                          }}
                          onDragOver={(e) => {
                            if (!canReorderSubtasks || !dragSubtaskUid) return;
                            e.preventDefault();
                            if (dragOverSubtaskUid !== sub.uid) setDragOverSubtaskUid(sub.uid);
                            try {
                              e.dataTransfer.dropEffect = 'move';
                            } catch (_) {}
                          }}
                          onDrop={(e) => {
                            if (!canReorderSubtasks) return;
                            e.preventDefault();
                            const sourceUid = dragSubtaskUid || (e.dataTransfer && e.dataTransfer.getData('text/plain')) || '';
                            const fromIdx = subtasks.findIndex((s) => s.uid === sourceUid);
                            setDragSubtaskUid('');
                            setDragOverSubtaskUid('');
                            if (fromIdx !== -1 && fromIdx !== idx) {
                              handleMoveSubtask(fromIdx, idx);
                            }
                          }}
                          onDragEnd={() => {
                            setDragSubtaskUid('');
                            setDragOverSubtaskUid('');
                          }}
                        >
                          {canReorderSubtasks && (
                            <span
                              class="subtask-drag-handle"
                              title={copy.dragSubtaskHint || 'Drag to reorder'}
                              aria-hidden="true"
                            >
                              <GripVertical size={13} class="icon" />
                            </span>
                          )}
                          <button
                            type="button"
                            class="subtask-row-main"
                            onClick={() => onSelectTask && onSelectTask(sub.uid)}
                          >
                            <span class="subtask-index-pill">#{subtasks.length - idx}</span>
                            <span class="code-chip">{sub.code}</span>
                            <span class="subtask-row-title">{sub.title}</span>
                            <span class={`status-pill tone-${subTone}`}>
                              <span class={`status-dot tone-${subTone}`} />
                              <span>{sub.statusLabel || sub.status}</span>
                            </span>
                          </button>
                          {canReorderSubtasks && (
                            <div class="subtask-reorder-btns">
                              <button
                                type="button"
                                class="subtask-move-btn"
                                disabled={idx === 0 || reorderingSubtasks}
                                aria-label={copy.moveSubtaskUp || 'Move up'}
                                title={copy.moveSubtaskUp || 'Move up'}
                                onClick={(e) => {
                                  e.stopPropagation();
                                  handleMoveSubtask(idx, idx - 1);
                                }}
                              >
                                <ChevronUp size={13} class="icon" />
                              </button>
                              <button
                                type="button"
                                class="subtask-move-btn"
                                disabled={idx === subtasks.length - 1 || reorderingSubtasks}
                                aria-label={copy.moveSubtaskDown || 'Move down'}
                                title={copy.moveSubtaskDown || 'Move down'}
                                onClick={(e) => {
                                  e.stopPropagation();
                                  handleMoveSubtask(idx, idx + 1);
                                }}
                              >
                                <ChevronDown size={13} class="icon" />
                              </button>
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                </section>
              )}
            </>
          )}

          {item.kind === 'pattern' && (
            <>
              <MarkdownSection title={copy.summary} content={item.summary} />
              <MarkdownSection title={copy.symptom} content={item.symptom} />
              <MarkdownSection title={copy.solution} content={item.solution} />
              {tags.length > 0 && (
                <section class="doc-section">
                  <div class="doc-section-title">{copy.tags}</div>
                  <div class="tag-list">
                    {tags.map((tg, i) => (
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
                        aria-label={`${copy.copyPath}: ${filePath}`}
                        title={copy.copyPath}
                        onClick={() => handleCopyPath(filePath)}
                      >
                        {copiedFile === filePath ? (
                          <Check size={11} class="icon" />
                        ) : (
                          <Copy size={11} class="icon" />
                        )}
                        <span class="file-action-label">
                          {copiedFile === filePath ? copy.copied : copy.copyPath}
                        </span>
                      </button>
                      {canOpenFile && (
                        <button
                          type="button"
                          class="btn btn-sm btn-ghost"
                          aria-label={`${copy.openFile}: ${filePath}`}
                          title={copy.openFile}
                          onClick={() => onOpenWorkspaceFile(filePath)}
                        >
                          <ExternalLink size={11} class="icon" />
                          <span class="file-action-label">{copy.openFile}</span>
                        </button>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            </section>
          )}

          <RelatedRecords records={item.kind === 'task' ? knowledge : related} copy={copy} onSelect={onSelectRelated} />
          {item.kind === 'task' && backlinks.length > 0 && (
            <details key={item.uid} class="doc-section task-backlinks">
              <summary>{copy.taskBacklinks} · {backlinks.length}</summary>
              <RelatedRecords records={backlinks} copy={copy} onSelect={onSelectRelated} nested />
            </details>
          )}

          {item.kind === 'task' && !isExternalSource && (
            <LinkedSessions key={handoffRoot + ':' + item.uid} loadTranscript={!config.readOnly && config.mode !== 'snapshot' && loadTranscript} task={item} copy={copy} busy={dispatching}
              canResume={config.mode === 'vscode' && !config.readOnly}
              onAction={onSessionAction} />
          )}

          {item.kind === 'task' && !isExternalSource && !config.readOnly && config.mode !== 'snapshot' && sessionArchive &&
            <ArchivePane key={handoffRoot + ':' + item.uid} task={item} labels={copy.archivePane} request={sessionArchive} />}

          {item.hasCheckpoint && !isExternalSource && !config.readOnly && loadHandoff &&
            ['todo', 'paused', 'in_progress'].includes(item.status) && !item.archivedAt && (
            <Handoff key={handoffRoot + ':' + item.uid} task={item} copy={copy} copyText={copyText}
              load={loadHandoff} agents={agentSessions} open={onRunInAgentSession} busy={dispatching} />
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
              {agentButtons.length > 0 && (
                <div class="task-run-agents" role="group" aria-label={copy.runTask || 'Run'}>
                  {agentButtons.map((agent) => {
                    // 2열 배치에서 잘리지 않도록 버튼에는 에이전트명만 표시하고,
                    // '새 세션으로 진행' 의미는 아이콘·툴팁·aria-label로 전달한다.
                    const fullLabel = fmt(copy.runInAgentSession || 'Run in New {agent} Session', {
                      agent: agent.label,
                    });
                    return (
                      <button
                        key={agent.id}
                        type="button"
                        class="btn btn-primary task-run-btn task-run-agent-btn"
                        disabled={!agent.available || dispatching || statusUpdating}
                        aria-label={fullLabel}
                        aria-describedby={!agent.available ? agentHintId : undefined}
                        title={
                          agent.available
                            ? fullLabel
                            : fmt(copy.agentNotInstalled || '{agent} is not installed.', {
                                agent: agent.label,
                              })
                        }
                        onClick={() => onRunInAgentSession(item, agent)}
                      >
                        <MessageSquarePlus size={13} class="icon" />
                        <span>{agent.label}</span>
                      </button>
                    );
                  })}
                </div>
              )}
              {unavailableAgents.length > 0 && (
                <p id={agentHintId} class="task-run-fallback-hint task-run-agent-hint">
                  {unavailableAgents
                    .map((a) =>
                      fmt(copy.agentNotInstalled || '{agent} is not installed.', { agent: a.label })
                    )
                    .join(' ')}
                </p>
              )}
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
                  : config.mode === 'vscode' && copy.vscodeRunHint
                    ? copy.vscodeRunHint
                    : copy.localViewRunHint ||
                    'Copy this prompt and paste it into your AI agent conversation to run or resume the task.'}
              </p>
            </section>
          )}

          {isExternalSource && copy.sourceExternalReadOnlyHint && (
            <div class="detail-commit-hint">{copy.sourceExternalReadOnlyHint}</div>
          )}

          {showCommitAction && (
            <div class="task-commit-bar" role="group" aria-label={copy.commitTask}>
              <button
                type="button"
                class="btn btn-primary task-run-btn"
                disabled={statusUpdating}
                onClick={() => onRequestCommit(item)}
              >
                <GitCommitHorizontal size={13} class="icon" />
                <span>{copy.commitTask || 'Commit'}</span>
              </button>
            </div>
          )}

          {!showCommitAction && item.kind === 'task' && item.status === 'ready' && (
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
