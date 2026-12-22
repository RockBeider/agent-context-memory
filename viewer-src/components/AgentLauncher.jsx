import { useLayoutEffect, useRef, useState } from 'preact/hooks';
import { Check, ChevronDown, MessageSquarePlus } from 'lucide-preact';
import { fmt, pickAgentSession } from '../utils.js';

/**
 * 에이전트 새 세션 실행 분할 버튼.
 * 왼쪽은 마지막으로 성공한 에이전트를 바로 실행하고, 오른쪽 메뉴는 고른 에이전트를 바로 실행한다.
 * 에이전트가 늘어도 메뉴 항목만 늘어난다. 사용할 수 있는 에이전트가 없으면 렌더링하지 않는다.
 */
export function AgentLauncher({ agents, lastAgentId, copy, disabled, onLaunch }) {
  const [open, setOpen] = useState(false);
  const root = useRef(null);
  const toggle = useRef(null);
  const menu = useRef(null);
  const current = pickAgentSession(agents, lastAgentId);

  useLayoutEffect(() => {
    if (!open) return;
    menu.current?.scrollIntoView({ block: 'nearest' });
    menu.current?.querySelector('[aria-checked="true"]')?.focus();
    const closeOutside = (event) => {
      if (!root.current?.contains(event.target)) setOpen(false);
    };
    const escape = (event) => {
      if (event.key !== 'Escape') return;
      event.stopPropagation();
      setOpen(false);
      toggle.current?.focus();
    };
    document.addEventListener('pointerdown', closeOutside);
    document.addEventListener('focusin', closeOutside);
    document.addEventListener('keydown', escape, true);
    return () => {
      document.removeEventListener('pointerdown', closeOutside);
      document.removeEventListener('focusin', closeOutside);
      document.removeEventListener('keydown', escape, true);
    };
  }, [open]);

  if (!current) return null;
  const label = fmt(copy.runInAgentSession, { agent: current.label });

  function launch(agent) {
    if (disabled || !agent.available) return;
    if (open) toggle.current?.focus();
    setOpen(false);
    onLaunch(agent);
  }

  function moveFocus(event) {
    const items = [...menu.current.querySelectorAll('[role="menuitemradio"]')];
    const index = items.indexOf(document.activeElement);
    const next = {
      ArrowDown: (index + 1) % items.length,
      ArrowUp: (index - 1 + items.length) % items.length,
      Home: 0,
      End: items.length - 1,
    }[event.key];
    if (next === undefined) return;
    event.preventDefault();
    items[next].focus();
  }

  return (
    <div class="agent-launcher" ref={root}>
      <button type="button" class="btn btn-primary agent-launch-main" disabled={disabled}
        title={label} onClick={() => launch(current)}>
        <MessageSquarePlus size={13} class="icon" aria-hidden="true" />
        <span>{label}</span>
      </button>
      {agents.length > 1 && (
        <button type="button" ref={toggle} class="btn btn-primary agent-launch-toggle" disabled={disabled}
          aria-haspopup="menu" aria-expanded={open} aria-label={copy.chooseAgent} title={copy.chooseAgent}
          onClick={() => setOpen(!open)}
          onKeyDown={(event) => {
            if (event.key !== 'ArrowDown' || open) return;
            event.preventDefault();
            setOpen(true);
          }}>
          <ChevronDown size={14} aria-hidden="true" />
        </button>
      )}
      {open && !disabled && (
        <div class="more-popover" role="menu" aria-label={copy.chooseAgent} ref={menu} onKeyDown={moveFocus}>
          {agents.map((agent) => (
            // 설치되지 않은 항목도 키보드와 화면 낭독기로 사유를 확인할 수 있게 포커스를 허용한다.
            <button type="button" key={agent.id} role="menuitemradio" tabIndex={-1}
              class={agent.available ? 'menu-item' : 'menu-item menu-item-disabled'}
              aria-checked={agent.id === current.id} aria-disabled={!agent.available}
              title={agent.available ? undefined : fmt(copy.agentNotInstalled, { agent: agent.label })}
              onClick={() => launch(agent)}>
              <span class="agent-check">{agent.id === current.id && <Check size={13} aria-hidden="true" />}</span>
              <span class="menu-item-label">{agent.label}</span>
              {!agent.available && <span class="agent-unavailable">{copy.agentUnavailable}</span>}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
