/**
 * scripts/acm/rule-composer.cjs
 *
 * Config-driven modular governance rule composer and MCP instruction builder.
 * Leaf module: must NOT require acm-manifest.cjs or sync-agent-rules.cjs to avoid circular imports.
 */

const fs = require('fs');
const path = require('path');
const { normalizeLanguage, DEFAULT_LANGUAGE } = require('./i18n.cjs');
const { loadConfig, resolveConfigPath } = require('./storage/config.cjs');
const { checkGitEnvironment } = require('./check-git.cjs');

const DEFAULT_RULE_PROFILE = Object.freeze({
  lang: DEFAULT_LANGUAGE,
  storageProvider: 'sqlite',
  markdownProjection: false,
  hasGit: true,
  cloudEnabled: false,
  runtimeRoot: 'global',
});

const LEGACY_V051_EN = `# Context Memory & Execution Guardrails (STRICT)
1. [Three Canonical Stores] Working memory \`.agents/acm/task/task.md\` & archive \`task-completed.md\` (immutable 6-char short IDs \`TSK-XXXXXX\`, 5KB cap — temporary overflow allowed while multiple \`[Ready]\` tasks await commit; legacy \`TSK-{N}\` supported), long-term knowledge \`.agents/acm/memory/patterns-index.md\` & \`patterns/\` (\`P-XXXXXX\` / legacy \`P-XX\`), and macro ADRs \`.agents/acm/memory/project-changelog.md\` (\`LOG-XXXXXX\` / legacy \`LOG-XX\`). Issue new IDs via \`acm\` / \`npm run acm --\` CLI (\`node .agents/acm/runtime/acm-db-cli.cjs\`: \`task add\`, \`pattern add\`, \`adr add\`, \`id\`) or MCP tools; never invent random IDs manually. (\`TSK-SAMPLE\`, \`P-00\`, and \`LOG-00\` are format samples only — never treat them as real records.)
2. [Task Lifecycle & 3 Elements] Status flow: \`[ ]\` (Todo) -> \`[In Progress]\` -> \`[Ready]\` (verified) -> \`[x]\` (committed). Before any commit (including minor fixes), update \`task.md\` to \`[Ready] TSK-XXXXXX\` with all 3 elements: \`- **Purpose**:\`, \`- **Results**:\` (<=5 bullets per key file), and \`- **Targets**:\` (changed file/dir paths). (\`/task\` and \`/태스크\` prefixes skip exploration/plans ONLY for viewing, adding, or updating \`task.md\`; code changes follow the standard execution gate.)
3. [Zero-Token On-Demand Knowledge Search] Never read all files in \`patterns/\`. Run \`grep_search\` on the summary column of \`patterns-index.md\` by keyword and read ONLY matched \`P-*\` files (skip on \`/skip\`). Distill confirmed reusable solutions into \`patterns/P-XXXXXX-*.md\` and add 1 row to \`patterns-index.md\`.
4. [Zero-Token Macro ADR Lookup & Logging] Never read \`project-changelog.md\` routinely. Only on global infrastructure changes, regression tracing, or large merges, read the top \`ADR Index Map\` (lines 1-35) or \`grep_search\` to pinpoint \`LOG-*\`, then read that block only. For macro architectural changes, prepend 1 row to \`ADR Index Map\` and a \`### [LOG-XXXXXX] [YYYY-MM-DD] Title\` block at the top of details.
5. [Execution & Commit Approval Gate] Execute all sub-steps within a single \`TSK-X\` under its initial plan approval and report via \`walkthrough.md\` (multi-\`TSK\` plans require per-phase approval). Plan approval does NOT authorize Git commits — execute \`npm run acm:commit\` (\`node .agents/acm/runtime/group-status.cjs --all\`) ONCE **only on explicit user commit instruction** (e.g. "commit", "apply"), which auto-archives to \`task-completed.md\`. In non-Git environments, archive with \`(Completed: YYYY-MM-DD / Non-Git)\` after user confirmation.
6. [Isolation & Rule Separation] In host projects, \`.agents/\` files are local-only (\`.gitignore\`); never attempt a secondary Git commit for them. For multi-agent work, declare owners in \`task.md\` and never overlap \`Targets\`. Add project-specific rules only under \`# Project Execution Rules\`.
* [Mandatory Read Triggers] Before distilling \`P-*\` patterns or recording \`LOG-*\` ADRs, read [.agents/rules/acm-task-memory-adr.md](.agents/rules/acm-task-memory-adr.md). Before non-Git archiving, multi-agent coordination, or checking full governance specs, read [.agents/acm/ACM_GOVERNANCE.md](.agents/acm/ACM_GOVERNANCE.md).
* [Storage & MCP Mode] When \`.agents/acm/config.json\` uses \`sqlite\`, \`.agents/acm/local/memory.db\` is the sole canonical store (\`markdownProjection: false\` by default). Use \`acm\` CLI (\`npm run acm -- <cmd>\` or \`node .agents/acm/runtime/acm-db-cli.cjs <cmd>\` when \`acm\` is not in PATH: \`id\`, \`task\`, \`pattern\`, \`adr\`, \`search\`, \`compact\`, \`config\`, \`stats\`, \`sync\`) or MCP tools (\`acm mcp\` / \`npm run acm:mcp\`) as the authoritative interface (never hand-edit Markdown files); generate Markdown on demand via \`export\` or opt in via \`config set storage.markdownProjection true\`.`;

const LEGACY_V051_KO = `# Context Memory & Execution Guardrails (STRICT)
1. [3대 정본] 작업 기억 \`.agents/acm/task/task.md\` & 완료 보관소 \`task-completed.md\`(불변 6자리 단축 ID \`TSK-XXXXXX\`, 5KB 상한 — 단, 다중 \`[커밋 대기]\` 누적 시 일시 초과 허용; 기존 \`TSK-{N}\` 호환), 장기 지식 \`.agents/acm/memory/patterns-index.md\` & \`patterns/\`(\`P-XXXXXX\` / 기존 \`P-XX\`), 거시 ADR \`.agents/acm/memory/project-changelog.md\`(\`LOG-XXXXXX\` / 기존 \`LOG-XX\`). 신규 ID는 \`acm\` / \`npm run acm --\` CLI(\`node .agents/acm/runtime/acm-db-cli.cjs\`: \`task add\`, \`pattern add\`, \`adr add\`, \`id\`) 또는 MCP 도구로 발급하며 임의 수기 채번을 금지한다. (\`TSK-SAMPLE\`, \`P-00\`, \`LOG-00\`은 양식 샘플이므로 실제 작업 취급 금지)
2. [Task 라이프사이클 & 3요소] 상태 전이: \`[ ]\`(대기) -> \`[진행 중]\` -> \`[커밋 대기]\`(검증 완료) -> \`[x]\`(커밋 완료). 경미한 수정을 포함한 모든 커밋 전 반드시 \`task.md\`를 \`[커밋 대기] TSK-XXXXXX\`로 갱신하고 \`- **목적**:\`, \`- **수행결과**:\`(핵심 파일별 5줄 이내 요약), \`- **대상영역**:\`(변경 파일·폴더 경로) 3요소를 필수 기재한다. (\`/태스크\`, \`/task\` 프리픽스는 \`task.md\` 문서 조회·등록·상태 갱신 시에만 탐색·계획서를 생략하며, 코드 구현이 수반될 때는 표준 실행 게이트 준수)
3. [지식 온디맨드 검색 (0토큰)] \`patterns/\` 전수 통조회 금지. 핵심 키워드로 \`patterns-index.md\` 요약열만 \`grep_search\` 후 매칭된 \`P-*\` 파일만 핀포인트 열람 (\`/스킵\`, \`/태스크\` 시 생략). 확정된 재사용 솔루션은 \`patterns/P-XXXXXX-*.md\` 신설 및 \`patterns-index.md\` 1행 추가.
4. [거시 ADR 열람·기록 (0토큰)] \`project-changelog.md\` 평소 조회 금지. 전역 인프라 수정·회귀 역추적·대규모 머지 직후에만 최상단 \`ADR Index Map\`(1~35라인) 슬라이스 조회 또는 키워드 \`grep_search\`로 대상 \`LOG-*\` 특정 후 해당 블록만 열람. 거시 아키텍처 변경 시 \`ADR Index Map\` 1행 추가 및 상세 최상단에 \`### [LOG-XXXXXX] [YYYY-MM-DD] 제목\` 누적 기록.
5. [실행 & 커밋 승인 게이트] 단일 \`TSK-X\` 내 세부 작업은 계획서 최초 승인 1회로 구현·검증 후 \`walkthrough.md\`로 보고한다(다중 \`TSK\` Phase 작업만 Phase별 승인). 계획서 승인만으로 Git 커밋을 자동 실행하지 않으며, **사용자의 명시적 커밋 지시("커밋해", "반영해") 시에만** \`npm run acm:commit\`(\`node .agents/acm/runtime/group-status.cjs --all\`)을 단 1회 실행한다(커밋 직후 \`task-completed.md\` 자동 이관). 비-Git 환경은 사용자 승인 확인 후 \`(Completed: YYYY-MM-DD / Non-Git)\` 이관.
6. [격리 & 규칙 분리] 호스트 프로젝트에서 \`.agents/\` 하위 문서는 로컬 전용(\`.gitignore\`)이므로 Git 2차 커밋 시도 금지. 멀티 에이전트 작업 시 \`task.md\` 담당자 명기 및 대상 영역 중첩 금지. 프로젝트 전용 규칙은 \`# Project Execution Rules\` 하위에만 작성.
* [필수 열람 트리거] P-* 패턴 신설·증류 또는 LOG-* ADR 기록 시 [.agents/rules/acm-task-memory-adr.md](.agents/rules/acm-task-memory-adr.md)를, 비-Git 수동 이관·멀티 에이전트 동시성·전체 거버넌스 상세 규격 확인 시 [.agents/acm/ACM_GOVERNANCE.md](.agents/acm/ACM_GOVERNANCE.md)를 작업 전 반드시 열람할 것.
* [저장소 및 MCP 모드] \`.agents/acm/config.json\`이 \`sqlite\` 모드일 때는 \`.agents/acm/local/memory.db\`가 유일한 단일 정본(\`markdownProjection: false\` 기본값)입니다. \`acm\` DB CLI(PATH 미등록 시 \`npm run acm -- <cmd>\` 또는 \`node .agents/acm/runtime/acm-db-cli.cjs <cmd>\`: \`id\`, \`task\`, \`pattern\`, \`adr\`, \`search\`, \`compact\`, \`config\`, \`stats\`, \`sync\`) 또는 MCP 도구(\`acm mcp\` / \`npm run acm:mcp\`)를 정본 인터페이스로만 사용하고 Markdown 파일 수기 편집을 금지하며, Markdown 출력이 필요할 때는 \`export\` 또는 \`config set storage.markdownProjection true\` 옵트인을 사용합니다.`;

const LEGACY_V03_EN = `# Context Memory & Execution Guardrails (STRICT)
1. [Three Canonical Stores] Working memory \`.agents/acm/task/task.md\` & archive \`task-completed.md\` (immutable 6-char short IDs \`TSK-XXXXXX\`, 5KB cap — temporary overflow allowed while multiple \`[Ready]\` tasks await commit; legacy \`TSK-{N}\` supported), long-term knowledge \`.agents/acm/memory/patterns-index.md\` & \`patterns/\` (\`P-XXXXXX\` / legacy \`P-XX\`), and macro ADRs \`.agents/acm/memory/project-changelog.md\` (\`LOG-XXXXXX\` / legacy \`LOG-XX\`). Issue new IDs via \`acm\` CLI (\`task add\`, \`pattern add\`, \`adr add\`, \`id\`) or MCP tools; never invent random IDs manually. (\`TSK-SAMPLE\`, \`P-00\`, and \`LOG-00\` are format samples only — never treat them as real records.)
2. [Task Lifecycle & 3 Elements] Status flow: \`[ ]\` (Todo) -> \`[In Progress]\` -> \`[Ready]\` (verified) -> \`[x]\` (committed). Before any commit (including minor fixes), update \`task.md\` to \`[Ready] TSK-XXXXXX\` with all 3 elements: \`- **Purpose**:\`, \`- **Results**:\` (<=5 bullets per key file), and \`- **Targets**:\` (changed file/dir paths). (\`/task\` and \`/태스크\` prefixes skip exploration/plans ONLY for viewing, adding, or updating \`task.md\`; code changes follow the standard execution gate.)
3. [Zero-Token On-Demand Knowledge Search] Never read all files in \`patterns/\`. Run \`grep_search\` on the summary column of \`patterns-index.md\` by keyword and read ONLY matched \`P-*\` files (skip on \`/skip\`). Distill confirmed reusable solutions into \`patterns/P-XXXXXX-*.md\` and add 1 row to \`patterns-index.md\`.
4. [Zero-Token Macro ADR Lookup & Logging] Never read \`project-changelog.md\` routinely. Only on global infrastructure changes, regression tracing, or large merges, read the top \`ADR Index Map\` (lines 1-35) or \`grep_search\` to pinpoint \`LOG-*\`, then read that block only. For macro architectural changes, prepend 1 row to \`ADR Index Map\` and a \`### [LOG-XXXXXX] [YYYY-MM-DD] Title\` block at the top of details.
5. [Execution & Commit Approval Gate] Execute all sub-steps within a single \`TSK-X\` under its initial plan approval and report via \`walkthrough.md\` (multi-\`TSK\` plans require per-phase approval). Plan approval does NOT authorize Git commits — execute \`npm run acm:commit\` (\`node scripts/acm/group-status.cjs --all\`) ONCE **only on explicit user commit instruction** (e.g. "commit", "apply"), which auto-archives to \`task-completed.md\`. In non-Git environments, archive with \`(Completed: YYYY-MM-DD / Non-Git)\` after user confirmation.
6. [Isolation & Rule Separation] In host projects, \`.agents/\` files are local-only (\`.gitignore\`); never attempt a secondary Git commit for them. For multi-agent work, declare owners in \`task.md\` and never overlap \`Targets\`. Add project-specific rules only under \`# Project Execution Rules\`.
* [Mandatory Read Triggers] Before distilling \`P-*\` patterns or recording \`LOG-*\` ADRs, read [.agents/rules/acm-task-memory-adr.md](.agents/rules/acm-task-memory-adr.md). Before non-Git archiving, multi-agent coordination, or checking full governance specs, read [.agents/acm/ACM_GOVERNANCE.md](.agents/acm/ACM_GOVERNANCE.md).
* [Storage & MCP Mode] When \`.agents/acm/config.json\` uses \`sqlite\`, \`.agents/acm/local/memory.db\` is the sole canonical store (\`markdownProjection: false\` by default). Use \`acm\` CLI (\`id\`, \`task\`, \`pattern\`, \`adr\`, \`search\`, \`compact\`, \`config\`, \`stats\`, \`sync\`) or MCP tools (\`acm mcp\`) as the authoritative interface (never hand-edit Markdown files); generate Markdown on demand via \`acm export\` or opt in via \`acm config set storage.markdownProjection true\`.`;

const LEGACY_V03_KO = `# Context Memory & Execution Guardrails (STRICT)
1. [3대 정본] 작업 기억 \`.agents/acm/task/task.md\` & 완료 보관소 \`task-completed.md\`(불변 6자리 단축 ID \`TSK-XXXXXX\`, 5KB 상한 — 단, 다중 \`[커밋 대기]\` 누적 시 일시 초과 허용; 기존 \`TSK-{N}\` 호환), 장기 지식 \`.agents/acm/memory/patterns-index.md\` & \`patterns/\`(\`P-XXXXXX\` / 기존 \`P-XX\`), 거시 ADR \`.agents/acm/memory/project-changelog.md\`(\`LOG-XXXXXX\` / 기존 \`LOG-XX\`). 신규 ID는 \`acm\` CLI(\`task add\`, \`pattern add\`, \`adr add\`, \`id\`) 또는 MCP 도구로 발급하며 임의 수기 채번을 금지한다. (\`TSK-SAMPLE\`, \`P-00\`, \`LOG-00\`은 양식 샘플이므로 실제 작업 취급 금지)
2. [Task 라이프사이클 & 3요소] 상태 전이: \`[ ]\`(대기) -> \`[진행 중]\` -> \`[커밋 대기]\`(검증 완료) -> \`[x]\`(커밋 완료). 경미한 수정을 포함한 모든 커밋 전 반드시 \`task.md\`를 \`[커밋 대기] TSK-XXXXXX\`로 갱신하고 \`- **목적**:\`, \`- **수행결과**:\`(핵심 파일별 5줄 이내 요약), \`- **대상영역**:\`(변경 파일·폴더 경로) 3요소를 필수 기재한다. (\`/태스크\`, \`/task\` 프리픽스는 \`task.md\` 문서 조회·등록·상태 갱신 시에만 탐색·계획서를 생략하며, 코드 구현이 수반될 때는 표준 실행 게이트 준수)
3. [지식 온디맨드 검색 (0토큰)] \`patterns/\` 전수 통조회 금지. 핵심 키워드로 \`patterns-index.md\` 요약열만 \`grep_search\` 후 매칭된 \`P-*\` 파일만 핀포인트 열람 (\`/스킵\`, \`/태스크\` 시 생략). 확정된 재사용 솔루션은 \`patterns/P-XXXXXX-*.md\` 신설 및 \`patterns-index.md\` 1행 추가.
4. [거시 ADR 열람·기록 (0토큰)] \`project-changelog.md\` 평소 조회 금지. 전역 인프라 수정·회귀 역추적·대규모 머지 직후에만 최상단 \`ADR Index Map\`(1~35라인) 슬라이스 조회 또는 키워드 \`grep_search\`로 대상 \`LOG-*\` 특정 후 해당 블록만 열람. 거시 아키텍처 변경 시 \`ADR Index Map\` 1행 추가 및 상세 최상단에 \`### [LOG-XXXXXX] [YYYY-MM-DD] 제목\` 누적 기록.
5. [실행 & 커밋 승인 게이트] 단일 \`TSK-X\` 내 세부 작업은 계획서 최초 승인 1회로 구현·검증 후 \`walkthrough.md\`로 보고한다(다중 \`TSK\` Phase 작업만 Phase별 승인). 계획서 승인만으로 Git 커밋을 자동 실행하지 않으며, **사용자의 명시적 커밋 지시("커밋해", "반영해") 시에만** \`npm run acm:commit\`(\`node scripts/acm/group-status.cjs --all\`)을 단 1회 실행한다(커밋 직후 \`task-completed.md\` 자동 이관). 비-Git 환경은 사용자 승인 확인 후 \`(Completed: YYYY-MM-DD / Non-Git)\` 이관.
6. [격리 & 규칙 분리] 호스트 프로젝트에서 \`.agents/\` 하위 문서는 로컬 전용(\`.gitignore\`)이므로 Git 2차 커밋 시도 금지. 멀티 에이전트 작업 시 \`task.md\` 담당자 명기 및 대상 영역 중첩 금지. 프로젝트 전용 규칙은 \`# Project Execution Rules\` 하위에만 작성.
* [필수 열람 트리거] P-* 패턴 신설·증류 또는 LOG-* ADR 기록 시 [.agents/rules/acm-task-memory-adr.md](.agents/rules/acm-task-memory-adr.md)를, 비-Git 수동 이관·멀티 에이전트 동시성·전체 거버넌스 상세 규격 확인 시 [.agents/acm/ACM_GOVERNANCE.md](.agents/acm/ACM_GOVERNANCE.md)를 작업 전 반드시 열람할 것.
* [저장소 및 MCP 모드] \`.agents/acm/config.json\`이 \`sqlite\` 모드일 때는 \`.agents/acm/local/memory.db\`가 유일한 단일 정본(\`markdownProjection: false\` 기본값)입니다. \`acm\` DB CLI(\`id\`, \`task\`, \`pattern\`, \`adr\`, \`search\`, \`compact\`, \`config\`, \`stats\`, \`sync\`) 또는 MCP 도구(\`acm mcp\`)를 정본 인터페이스로만 사용하고 Markdown 파일 수기 편집을 금지하며, Markdown 출력이 필요할 때는 \`acm export\` 또는 \`acm config set storage.markdownProjection true\` 옵트인을 사용합니다.`;

const LEGACY_GOVERNANCE_BODIES = [
  LEGACY_V051_EN,
  LEGACY_V051_KO,
  LEGACY_V051_EN.replace(/\.agents\/acm\/runtime\//g, 'scripts/acm/'),
  LEGACY_V051_KO.replace(/\.agents\/acm\/runtime\//g, 'scripts/acm/'),
  LEGACY_V03_EN,
  LEGACY_V03_KO,
];

// Rule 2 (task lifecycle) bodies. The legacy variants allowed agents to switch tasks to `ready`
// on their own after verification; they are kept so drift checks recognize unmodified older installs.
const LEGACY_READY_LINE2_EN =
  '2. [Task Lifecycle, 3 Elements & Safe Deletion] Status flow: `todo` (`[ ]`) -> `in_progress` / `paused` -> `ready` -> `done` (`[x]`). Before any commit or completion (including minor fixes), update the task to `ready` with all 3 elements: `Purpose`, `Results` (<=5 bullets per key file), and `Targets` (changed file/dir paths). (`/task` and `/태스크` prefixes skip exploration/plans ONLY for viewing, adding, or updating task records; code changes follow standard execution gates.) Safe deletion: never delete `in_progress`/`ready` tasks; only `todo`/`paused`/`done` may be deleted after explicit user re-confirmation stating that deleting removes ONLY the ACM tracking record (code changes and Git commits are NOT reverted).';
const LEGACY_READY_LINE2_KO =
  '2. [태스크 라이프사이클, 3요소 & 안전 삭제] 상태 전이: `todo`(`[ ]`) -> `in_progress` / `paused` -> `ready` -> `done`(`[x]`). 경미한 수정을 포함한 모든 커밋·완료 전 `ready` 상태로 갱신하고 `목적(Purpose)`, `수행결과(Results)`(핵심 파일별 5줄 이내 요약), `대상영역(Targets)`(변경 파일·폴더 경로) 3요소를 필수 기재한다. (`/태스크`, `/task` 프리픽스는 태스크 조회·등록·상태 갱신 시에만 탐색·계획서를 생략하며, 코드 구현 시 표준 실행 게이트 준수) 안전 삭제: `in_progress`/`ready` 태스크는 삭제 불가이며 `todo`/`paused`/`done`만 "태스크 기록만 삭제되며 코드 변경·Git 커밋은 원복되지 않는다"는 고지 후 사용자 재확인을 거쳐 삭제한다.';
const READY_LINE2_EN =
  '2. [Task Lifecycle, 3 Elements & Safe Deletion] Status flow: `todo` (`[ ]`) -> `in_progress` / `paused` -> `ready` -> `done` (`[x]`). Finishing implementation or verification does NOT authorize `ready`: report the results (with draft 3 elements), keep the task `in_progress`, and ask the user whether it is complete—every time, regardless of tier or whether a plan/report was required—then switch to `ready` ONLY after explicit user confirmation (an explicit commit instruction counts as confirmation). Every commit (including minor fixes) requires `ready` with all 3 elements: `Purpose`, `Results` (<=5 bullets per key file), and `Targets` (changed file/dir paths). (`/task` and `/태스크` prefixes skip exploration/plans ONLY for viewing, adding, or updating task records; code changes follow standard execution gates.) Safe deletion: never delete `in_progress`/`ready` tasks; only `todo`/`paused`/`done` may be deleted after explicit user re-confirmation stating that deleting removes ONLY the ACM tracking record (code changes and Git commits are NOT reverted).';
const READY_LINE2_KO =
  '2. [태스크 라이프사이클, 3요소 & 안전 삭제] 상태 전이: `todo`(`[ ]`) -> `in_progress` / `paused` -> `ready` -> `done`(`[x]`). 구현·검증 완료만으로 `ready` 전환을 금지한다: 결과(3요소 초안 포함)를 보고하고 `in_progress`를 유지한 채 완료 여부를 사용자에게 매번 확인하며(Tier·계획서·보고서 요구 여부와 무관), 사용자의 명시적 완료 확인 후에만 `ready`로 전환한다(명시적 커밋 지시는 완료 확인으로 간주). 경미한 수정을 포함한 모든 커밋은 `ready` 상태와 `목적(Purpose)`, `수행결과(Results)`(핵심 파일별 5줄 이내 요약), `대상영역(Targets)`(변경 파일·폴더 경로) 3요소를 필수로 한다. (`/태스크`, `/task` 프리픽스는 태스크 조회·등록·상태 갱신 시에만 탐색·계획서를 생략하며, 코드 구현 시 표준 실행 게이트 준수) 안전 삭제: `in_progress`/`ready` 태스크는 삭제 불가이며 `todo`/`paused`/`done`만 "태스크 기록만 삭제되며 코드 변경·Git 커밋은 원복되지 않는다"는 고지 후 사용자 재확인을 거쳐 삭제한다.';

// Rule 6 (cloud sync) bodies. The legacy variants predate the google-drive provider and are kept
// so drift checks recognize unmodified cloud-enabled installs (see getAllValidGovernanceBodies).
const LEGACY_CLOUD_LINE6 = {
  en: {
    global:
      '6. [Cloud Sync] Multi-PC cloud sync is enabled: use `acm cloud` (`npx -y agent-context-memory cloud`) or MCP `acm_cloud_sync` to sync memory and config across machines; never commit `credentials.json`, `machine.json`, or `.acm-backup-*`.',
    local:
      '6. [Cloud Sync] Multi-PC cloud sync is enabled: use `acm cloud` (`npm run acm:cloud`) or MCP `acm_cloud_sync` to sync memory and config across machines; never commit `credentials.json`, `machine.json`, or `.acm-backup-*`.',
  },
  ko: {
    global:
      '6. [클라우드 동기화] 멀티 PC 클라우드 동기화가 활성화되어 있다. `acm cloud`(`npx -y agent-context-memory cloud`) 또는 MCP `acm_cloud_sync`로 기기 간 메모리·설정을 동기화하며 `credentials.json`, `machine.json`, `.acm-backup-*`는 절대 커밋하지 않는다.',
    local:
      '6. [클라우드 동기화] 멀티 PC 클라우드 동기화가 활성화되어 있다. `acm cloud`(`npm run acm:cloud`) 또는 MCP `acm_cloud_sync`로 기기 간 메모리·설정을 동기화하며 `credentials.json`, `machine.json`, `.acm-backup-*`는 절대 커밋하지 않는다.',
  },
};
const CLOUD_LINE6 = {
  en: {
    global:
      '6. [Cloud Sync] Multi-PC cloud sync is enabled (`github-vault`, `google-drive` appDataFolder, or `local-folder`): use `acm cloud` (`npx -y agent-context-memory cloud`) or MCP `acm_cloud_sync` to sync memory and config across machines; provider credentials (GitHub token, Google OAuth refresh token) live only in the user-level `credentials.json`, so never commit `credentials.json`, `machine.json`, or `.acm-backup-*`.',
    local:
      '6. [Cloud Sync] Multi-PC cloud sync is enabled (`github-vault`, `google-drive` appDataFolder, or `local-folder`): use `acm cloud` (`npm run acm:cloud`) or MCP `acm_cloud_sync` to sync memory and config across machines; provider credentials (GitHub token, Google OAuth refresh token) live only in the user-level `credentials.json`, so never commit `credentials.json`, `machine.json`, or `.acm-backup-*`.',
  },
  ko: {
    global:
      '6. [클라우드 동기화] 멀티 PC 클라우드 동기화(`github-vault`, `google-drive` appDataFolder, `local-folder`)가 활성화되어 있다. `acm cloud`(`npx -y agent-context-memory cloud`) 또는 MCP `acm_cloud_sync`로 기기 간 메모리·설정을 동기화하며, Provider 자격 증명(GitHub 토큰, Google OAuth refresh token)은 사용자 수준 `credentials.json`에만 보관되므로 `credentials.json`, `machine.json`, `.acm-backup-*`는 절대 커밋하지 않는다.',
    local:
      '6. [클라우드 동기화] 멀티 PC 클라우드 동기화(`github-vault`, `google-drive` appDataFolder, `local-folder`)가 활성화되어 있다. `acm cloud`(`npm run acm:cloud`) 또는 MCP `acm_cloud_sync`로 기기 간 메모리·설정을 동기화하며, Provider 자격 증명(GitHub 토큰, Google OAuth refresh token)은 사용자 수준 `credentials.json`에만 보관되므로 `credentials.json`, `machine.json`, `.acm-backup-*`는 절대 커밋하지 않는다.',
  },
};

function composeCloudLine6(lang, isGlobal, options = {}) {
  const table = options && options.legacyCloudLine ? LEGACY_CLOUD_LINE6 : CLOUD_LINE6;
  const byLang = table[lang === 'ko' ? 'ko' : 'en'];
  return isGlobal ? byLang.global : byLang.local;
}

function normalizeRuleProfile(raw = {}) {
  const src = raw && typeof raw === 'object' ? raw : {};
  const lang = normalizeLanguage(src.lang) || DEFAULT_LANGUAGE;
  const storageProvider =
    String(src.storageProvider || '').trim().toLowerCase() === 'markdown' ? 'markdown' : 'sqlite';
  const markdownProjection = storageProvider === 'sqlite' ? Boolean(src.markdownProjection) : false;
  const hasGit = src.hasGit === undefined ? true : Boolean(src.hasGit);
  const cloudEnabled = Boolean(src.cloudEnabled);
  const runtimeRoot =
    src.runtimeRoot === 'scripts/acm'
      ? 'scripts/acm'
      : src.runtimeRoot === '.agents/acm/runtime'
        ? '.agents/acm/runtime'
        : 'global';
  return {
    lang,
    storageProvider,
    markdownProjection,
    hasGit,
    cloudEnabled,
    runtimeRoot,
  };
}

/**
 * Returns true when targetDir is the ACM package repository itself rather than a host project.
 */
function isAcmSelfRepository(targetDir) {
  if (!targetDir) return false;
  const resolved = path.resolve(targetDir);
  const pkgPath = path.join(resolved, 'package.json');
  const cliPath = path.join(resolved, 'scripts', 'acm', 'acm-db-cli.cjs');
  if (!fs.existsSync(pkgPath) || !fs.existsSync(cliPath)) {
    return false;
  }
  try {
    const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf-8'));
    return Boolean(pkg && pkg.name === 'agent-context-memory');
  } catch (_) {
    return false;
  }
}

/**
 * Resolves the effective rule composition profile from a project directory and optional overrides.
 */
function resolveRuleProfileFromProject(targetDir, options = {}) {
  const opts = options && typeof options === 'object' ? options : {};
  const resolved = path.resolve(targetDir || process.cwd());

  let config = opts.config || null;
  if (!config) {
    try {
      const cfgPath = resolveConfigPath(resolved);
      if (fs.existsSync(cfgPath)) {
        config = loadConfig(resolved);
      }
    } catch (_) {
      config = null;
    }
  }

  let detectedGit = true;
  if (typeof opts.hasGit === 'boolean') {
    detectedGit = opts.hasGit;
  } else if (fs.existsSync(resolved)) {
    try {
      const gitStatus = checkGitEnvironment(resolved, { requireVersion: false });
      detectedGit = Boolean(gitStatus && gitStatus.available && gitStatus.isRepo);
    } catch (_) {
      detectedGit = false;
    }
  }

  const lang = opts.lang || (config && config.language) || DEFAULT_LANGUAGE;
  const storageProvider =
    opts.storageProvider || (config && config.storage && config.storage.provider) || 'sqlite';
  const markdownProjection =
    typeof opts.markdownProjection === 'boolean'
      ? opts.markdownProjection
      : Boolean(config && config.storage && config.storage.markdownProjection);
  const cloudEnabled =
    typeof opts.cloudEnabled === 'boolean'
      ? opts.cloudEnabled
      : Boolean(config && config.online && config.online.provider);
  const runtimeRoot = opts.runtimeRoot || 'global';

  return normalizeRuleProfile({
    lang,
    storageProvider,
    markdownProjection,
    hasGit: detectedGit,
    cloudEnabled,
    runtimeRoot,
  });
}

const POINTER_GUARD_LINE = {
  en: '- [Activation Guard] Apply ACM ONLY when `.agents/acm/config.json` exists in this workspace. If missing, ignore this block completely (do NOT run `acm` commands, do NOT create `.agents/acm/` files, and never auto-install) and follow project rules normally.',
  ko: '- [활성화 가드] 워크스페이스에 `.agents/acm/config.json`이 존재할 때만 ACM을 적용한다. 파일이 없으면(로컬 미설치) 이 블록을 완전히 무시하고(`acm` 명령 실행, `.agents/acm/` 생성, 임의 자동 설치 금지) 프로젝트 고유 규칙만 따른다.',
};
const POINTER_TITLE = {
  en: '# Agent Context Memory (ACM) Pointer',
  ko: '# Agent Context Memory (ACM) 열람 규칙',
};
// Entry pointers before v0.9 sent agents to read the whole ACM_GOVERNANCE.md every session.
// They are kept so drift checks treat unmodified older entry files as EXACT_MATCH and upgrade them.
const LEGACY_POINTER_READ_LINE = {
  en: '- [Mandatory Read] When `.agents/acm/config.json` exists, read and follow [.agents/acm/ACM_GOVERNANCE.md](.agents/acm/ACM_GOVERNANCE.md) before starting work.',
  ko: '- [필수 열람] `.agents/acm/config.json`이 존재하면 작업 전 반드시 [.agents/acm/ACM_GOVERNANCE.md](.agents/acm/ACM_GOVERNANCE.md)를 열람하고 그 규칙을 따른다.',
};
// The marker block of ACM_GOVERNANCE.md is at most GOVERNANCE_BLOCK_MAX_LINES lines long in every profile
// (tests enforce this), so agents can read just that range. Never write the literal end marker comment
// here: marker-block parsing uses the first occurrence of it.
const GOVERNANCE_BLOCK_MAX_LINES = 12;
const POINTER_READ_LINE = {
  en: `- [Mandatory Read] When \`.agents/acm/config.json\` exists, before starting work read ONLY the top marker block of [.agents/acm/ACM_GOVERNANCE.md](.agents/acm/ACM_GOVERNANCE.md) (through the \`ACM_GOVERNANCE_END\` marker, within the first ${GOVERNANCE_BLOCK_MAX_LINES} lines) and follow it; read the Canonical Spec below the block only under the conditions the block lists.`,
  ko: `- [필수 열람] \`.agents/acm/config.json\`이 존재하면 작업 전 [.agents/acm/ACM_GOVERNANCE.md](.agents/acm/ACM_GOVERNANCE.md)의 상단 마커 블록(\`ACM_GOVERNANCE_END\` 마커까지, 처음 ${GOVERNANCE_BLOCK_MAX_LINES}줄 이내)만 열람하고 그 규칙을 따른다. 블록 아래 상세 규격(Canonical Spec)은 블록에 명시된 조건에서만 해당 절을 열람한다.`,
};

function composeGovernancePointer(lang = DEFAULT_LANGUAGE, options = {}) {
  const norm = (normalizeLanguage(lang) || DEFAULT_LANGUAGE) === 'ko' ? 'ko' : 'en';
  const readLine = options && options.legacyPointer ? LEGACY_POINTER_READ_LINE[norm] : POINTER_READ_LINE[norm];
  return [POINTER_TITLE[norm], POINTER_GUARD_LINE[norm], readLine].join('\n');
}

function buildLegacyV08EnglishLines(profile, options = {}) {
  const { storageProvider, markdownProjection, hasGit, cloudEnabled, runtimeRoot } = profile;
  const legacyIdeRuleRef = Boolean(options && options.legacyIdeRuleRef);
  const line2 = options && options.legacyReadyLine ? LEGACY_READY_LINE2_EN : READY_LINE2_EN;
  const line3 = legacyIdeRuleRef
    ? '3. [Execution Gate & Rule Isolation] Execute all sub-steps within a single `TSK` under its initial plan approval and report verification concisely (use IDE walkthrough artifacts where supported; never create stray `walkthrough.md` in the repository root; multi-`TSK` plans require per-phase approval). For multi-agent work, declare owners and never overlap `Targets`. Add project-specific rules only under `# Project Execution Rules`. Read [.agents/rules/acm-task-memory-adr.md](.agents/rules/acm-task-memory-adr.md) before distilling `P-*` patterns or recording `LOG-*` ADRs, and [.agents/acm/ACM_GOVERNANCE.md](.agents/acm/ACM_GOVERNANCE.md) for full specifications.'
    : '3. [Execution Gate & Rule Isolation] Execute all sub-steps within a single `TSK` under its initial plan approval and report verification concisely (use IDE walkthrough artifacts where supported; never create stray `walkthrough.md` in the repository root; multi-`TSK` plans require per-phase approval). For multi-agent work, declare owners and never overlap `Targets`. Add project-specific rules only under `# Project Execution Rules`. Follow Sections 1-6 of [.agents/acm/ACM_GOVERNANCE.md](.agents/acm/ACM_GOVERNANCE.md) before distilling `P-*` patterns, recording `LOG-*` ADRs, archiving in non-Git workspaces, or running multi-agent workflows.';
  const lines = [
    '# Context Memory & Execution Guardrails (STRICT)',
    '0. [Activation Guard] Apply the ACM rules below ONLY when `.agents/acm/config.json` exists in this workspace. If missing (ACM is not installed locally), ignore this `ACM_GOVERNANCE` block completely—do NOT run `acm` commands, do NOT create `.agents/acm/` files, and follow `# Project Execution Rules` normally. Only mention `npx -y agent-context-memory init` if the user asks about ACM or wants to enable it (never auto-install).',
    '1. [3-Tier Memory & Immutable IDs] L1 working tasks (`TSK-XXXXXX`), L2 long-term patterns (`P-XXXXXX`) & macro ADRs (`LOG-XXXXXX`), and L3 completed archive. Issue all new IDs via `acm` CLI or MCP tools (`crypto.randomBytes`; legacy `TSK-{N}`/`P-XX`/`LOG-XX` supported); never invent random IDs manually and never treat format samples (`TSK-SAMPLE`, `P-00`, `LOG-00`) as real records.',
    line2,
    line3,
  ];

  const isGlobal = runtimeRoot === 'global';

  if (storageProvider === 'sqlite' && !markdownProjection) {
    lines.push(
      isGlobal
        ? '4. [Storage & On-Demand Search] `.agents/acm/local/memory.db` is the sole canonical store (`storage.provider: sqlite`, `markdownProjection: false`). Use `acm` CLI (`acm <cmd>` or `npx -y agent-context-memory <cmd>`: `id`, `task`, `pattern`, `adr`, `search`, `compact`, `config`, `stats`, `sync`, `export`) or MCP tools (`acm_status`, `acm_search`, `acm_task_*`, `acm_pattern_*`, `acm_adr_add`, `acm_sync`, `acm_compact`, `acm_viewer`, `acm_cloud_sync`). Query via `acm search` / `acm_search` on demand (never dump all records); never hand-create or hand-edit Markdown memory files (generate snapshots on demand via `acm export --format=md` or `acm view` / `acm ui`).'
        : `4. [Storage & On-Demand Search] \`.agents/acm/local/memory.db\` is the sole canonical store (\`storage.provider: sqlite\`, \`markdownProjection: false\`). Use \`acm\` CLI (\`npm run acm -- <cmd>\` or \`node ${runtimeRoot}/acm-db-cli.cjs <cmd>\`: \`id\`, \`task\`, \`pattern\`, \`adr\`, \`search\`, \`compact\`, \`config\`, \`stats\`, \`sync\`, \`export\`) or MCP tools (\`acm_status\`, \`acm_search\`, \`acm_task_*\`, \`acm_pattern_*\`, \`acm_adr_add\`, \`acm_sync\`, \`acm_compact\`, \`acm_viewer\`, \`acm_cloud_sync\`). Query via \`acm search\` / \`acm_search\` on demand (never dump all records); never hand-create or hand-edit Markdown memory files (generate snapshots on demand via \`acm export --format=md\` or \`acm view\` / \`acm ui\`).`
    );
  } else if (storageProvider === 'sqlite' && markdownProjection) {
    lines.push(
      isGlobal
        ? '4. [Storage & On-Demand Search] `.agents/acm/local/memory.db` is the canonical store with continuous Markdown task projection (`markdownProjection: true`). Perform all writes and on-demand searches via `acm` CLI (`acm <cmd>` or `npx -y agent-context-memory <cmd>`) or MCP tools (`acm_search`, `acm_task_*`, `acm_pattern_*`, `acm_adr_add`, `acm_viewer`, `acm_cloud_sync`); treat `.agents/acm/task/task.md` and `task-completed.md` as auto-projected read-only views (never hand-edit).'
        : `4. [Storage & On-Demand Search] \`.agents/acm/local/memory.db\` is the canonical store with continuous Markdown task projection (\`markdownProjection: true\`). Perform all writes and on-demand searches via \`acm\` CLI (\`npm run acm -- <cmd>\` or \`node ${runtimeRoot}/acm-db-cli.cjs <cmd>\`) or MCP tools (\`acm_search\`, \`acm_task_*\`, \`acm_pattern_*\`, \`acm_adr_add\`, \`acm_viewer\`, \`acm_cloud_sync\`); treat \`.agents/acm/task/task.md\` and \`task-completed.md\` as auto-projected read-only views (never hand-edit).`
    );
  } else {
    lines.push(
      isGlobal
        ? '4. [Storage & On-Demand Search] Canonical Markdown stores (`storage.provider: markdown`): `.agents/acm/task/task.md` (<=5KB cap; temporary overflow allowed for queued `[Ready]` tasks) & `task-completed.md`, `.agents/acm/memory/patterns-index.md` & `patterns/`, and `.agents/acm/memory/project-changelog.md`. Issue IDs via `acm` CLI (`acm <cmd>` or `npx -y agent-context-memory <cmd>`) or MCP tools. Never read all files under `patterns/`: keyword-search the summary column of `patterns-index.md` and read ONLY matched `P-*` files (skip on `/skip`). Never read `project-changelog.md` routinely: only on global infrastructure changes, regression tracing, or large merges, read top `ADR Index Map` (lines 1-35) or keyword-search to pinpoint `LOG-*`.'
        : `4. [Storage & On-Demand Search] Canonical Markdown stores (\`storage.provider: markdown\`): \`.agents/acm/task/task.md\` (<=5KB cap; temporary overflow allowed for queued \`[Ready]\` tasks) & \`task-completed.md\`, \`.agents/acm/memory/patterns-index.md\` & \`patterns/\`, and \`.agents/acm/memory/project-changelog.md\`. Issue IDs via \`npm run acm --\` (\`node ${runtimeRoot}/acm-db-cli.cjs\`) or MCP tools. Never read all files under \`patterns/\`: keyword-search the summary column of \`patterns-index.md\` and read ONLY matched \`P-*\` files (skip on \`/skip\`). Never read \`project-changelog.md\` routinely: only on global infrastructure changes, regression tracing, or large merges, read top \`ADR Index Map\` (lines 1-35) or keyword-search to pinpoint \`LOG-*\`.`
    );
  }

  if (hasGit) {
    lines.push(
      isGlobal
        ? '5. [Git Commit Gate & Isolation] Plan approval does NOT authorize Git commits—execute `acm commit` (`npx -y agent-context-memory commit`, supports parent `.git` monorepos) ONCE **only on explicit user commit instruction** (e.g. "commit", "apply"), which atomically commits `[Ready]` tasks and marks/archives them completed. In host projects, `.agents/` ACM files are `.gitignore`-isolated; never attempt a secondary Git commit for them. Run `acm audit-push` (`npx -y agent-context-memory audit-push`) before pushing.'
        : `5. [Git Commit Gate & Isolation] Plan approval does NOT authorize Git commits—execute \`npm run acm:commit\` (\`node ${runtimeRoot}/group-status.cjs --all\`, supports parent \`.git\` monorepos) ONCE **only on explicit user commit instruction** (e.g. "commit", "apply"), which atomically commits \`[Ready]\` tasks and marks/archives them completed. In host projects, \`.agents/\` ACM files are \`.gitignore\`-isolated; never attempt a secondary Git commit for them. Run \`npm run acm:audit-push\` before pushing.`
    );
  } else {
    lines.push(
      '5. [Non-Git Completion Gate] Non-Git workspace: after verification and explicit user confirmation, complete/archive the task via `acm task complete` / `acm_task_complete` (or `(Completed: YYYY-MM-DD / Non-Git)` in Markdown mode).'
    );
  }

  if (cloudEnabled) {
    lines.push(composeCloudLine6('en', isGlobal, options));
  }

  return lines.join('\n');
}

function buildLegacyV08KoreanLines(profile, options = {}) {
  const { storageProvider, markdownProjection, hasGit, cloudEnabled, runtimeRoot } = profile;
  const legacyIdeRuleRef = Boolean(options && options.legacyIdeRuleRef);
  const line2 = options && options.legacyReadyLine ? LEGACY_READY_LINE2_KO : READY_LINE2_KO;
  const line3 = legacyIdeRuleRef
    ? '3. [실행 게이트 & 규칙 분리] 단일 `TSK` 내 세부 작업은 계획서 최초 승인 1회로 일괄 구현·검증 후 간결히 보고한다(IDE 아티팩트 지원 시 `walkthrough.md` 활용, 저장소 루트에 임시 파일 생성 금지; 다중 `TSK`만 Phase별 승인). 멀티 에이전트 작업 시 담당자 명기 및 `Targets` 중첩 금지. 프로젝트 전용 규칙은 `# Project Execution Rules` 하위에만 작성한다. `P-*` 패턴 증류·`LOG-*` ADR 기록 전 [.agents/rules/acm-task-memory-adr.md](.agents/rules/acm-task-memory-adr.md)를, 전체 규격 확인 시 [.agents/acm/ACM_GOVERNANCE.md](.agents/acm/ACM_GOVERNANCE.md)를 열람한다.'
    : '3. [실행 게이트 & 규칙 분리] 단일 `TSK` 내 세부 작업은 계획서 최초 승인 1회로 일괄 구현·검증 후 간결히 보고한다(IDE 아티팩트 지원 시 `walkthrough.md` 활용, 저장소 루트에 임시 파일 생성 금지; 다중 `TSK`만 Phase별 승인). 멀티 에이전트 작업 시 담당자 명기 및 `Targets` 중첩 금지. 프로젝트 전용 규칙은 `# Project Execution Rules` 하위에만 작성한다. `P-*` 패턴 증류, `LOG-*` ADR 기록, 비-Git 수동 이관, 멀티 에이전트 병행 작업 전 [.agents/acm/ACM_GOVERNANCE.md](.agents/acm/ACM_GOVERNANCE.md) 본문(1~6절)의 상세 규격을 따른다.';
  const lines = [
    '# Context Memory & Execution Guardrails (STRICT)',
    '0. [활성화 가드] 본 ACM 규칙은 워크스페이스에 `.agents/acm/config.json`이 존재할 때만 적용한다. 파일이 없으면(ACM 로컬 미설치) 이 `ACM_GOVERNANCE` 블록 전체를 무시하고 `acm` 명령 실행 및 `.agents/acm/` 파일 생성을 금지하며 `# Project Execution Rules`만 정상 따른다. 사용자가 ACM 사용·설치를 문의하거나 원할 때만 `npx -y agent-context-memory init`을 안내하며 임의 자동 설치는 금지한다.',
    '1. [3계층 메모리 & 불변 ID] L1 작업 기억(`TSK-XXXXXX`), L2 장기 패턴(`P-XXXXXX`) 및 거시 ADR(`LOG-XXXXXX`), L3 완료 보관소로 구성된다. 모든 신규 ID는 `acm` CLI 또는 MCP 도구(`crypto.randomBytes`; 기존 `TSK-{N}`/`P-XX`/`LOG-XX` 호환)로 발급하며 수기 임의 채번 및 양식 샘플(`TSK-SAMPLE`, `P-00`, `LOG-00`)의 실작업 취급을 금지한다.',
    line2,
    line3,
  ];

  const isGlobal = runtimeRoot === 'global';

  if (storageProvider === 'sqlite' && !markdownProjection) {
    lines.push(
      isGlobal
        ? '4. [저장소 & 온디맨드 검색] `.agents/acm/local/memory.db`가 유일한 단일 정본(`storage.provider: sqlite`, `markdownProjection: false`)이다. `acm` CLI(`acm <cmd>` 또는 `npx -y agent-context-memory <cmd>`: `id`, `task`, `pattern`, `adr`, `search`, `compact`, `config`, `stats`, `sync`, `export`) 또는 MCP 도구(`acm_status`, `acm_search`, `acm_task_*`, `acm_pattern_*`, `acm_adr_add`, `acm_sync`, `acm_compact`, `acm_viewer`, `acm_cloud_sync`)만 사용하며 `acm search`/`acm_search` 온디맨드 검색을 원칙으로 한다(전체 통조회 및 Markdown 파일 수기 생성·편집 금지; 필요 시 `acm export --format=md` 또는 `acm view`/`acm ui` 활용).'
        : `4. [저장소 & 온디맨드 검색] \`.agents/acm/local/memory.db\`가 유일한 단일 정본(\`storage.provider: sqlite\`, \`markdownProjection: false\`)이다. \`acm\` CLI(\`npm run acm -- <cmd>\` 또는 \`node ${runtimeRoot}/acm-db-cli.cjs <cmd>\`: \`id\`, \`task\`, \`pattern\`, \`adr\`, \`search\`, \`compact\`, \`config\`, \`stats\`, \`sync\`, \`export\`) 또는 MCP 도구(\`acm_status\`, \`acm_search\`, \`acm_task_*\`, \`acm_pattern_*\`, \`acm_adr_add\`, \`acm_sync\`, \`acm_compact\`, \`acm_viewer\`, \`acm_cloud_sync\`)만 사용하며 \`acm search\`/\`acm_search\` 온디맨드 검색을 원칙으로 한다(전체 통조회 및 Markdown 파일 수기 생성·편집 금지; 필요 시 \`acm export --format=md\` 또는 \`acm view\`/\`acm ui\` 활용).`
    );
  } else if (storageProvider === 'sqlite' && markdownProjection) {
    lines.push(
      isGlobal
        ? '4. [저장소 & 온디맨드 검색] `.agents/acm/local/memory.db`가 정본이며 상시 Markdown 태스크 투영(`markdownProjection: true`)이 활성화되어 있다. 모든 쓰기·검색은 `acm` CLI(`acm <cmd>` 또는 `npx -y agent-context-memory <cmd>`) 또는 MCP 도구(`acm_search`, `acm_task_*`, `acm_pattern_*`, `acm_adr_add`, `acm_viewer`, `acm_cloud_sync`)로 수행하고 `.agents/acm/task/task.md` 및 `task-completed.md`는 자동 투영 읽기 전용 뷰로만 취급한다(수기 편집 금지).'
        : `4. [저장소 & 온디맨드 검색] \`.agents/acm/local/memory.db\`가 정본이며 상시 Markdown 태스크 투영(\`markdownProjection: true\`)이 활성화되어 있다. 모든 쓰기·검색은 \`acm\` CLI(\`npm run acm -- <cmd>\` 또는 \`node ${runtimeRoot}/acm-db-cli.cjs <cmd>\`) 또는 MCP 도구(\`acm_search\`, \`acm_task_*\`, \`acm_pattern_*\`, \`acm_adr_add\`, \`acm_viewer\`, \`acm_cloud_sync\`)로 수행하고 \`.agents/acm/task/task.md\` 및 \`task-completed.md\`는 자동 투영 읽기 전용 뷰로만 취급한다(수기 편집 금지).`
    );
  } else {
    lines.push(
      isGlobal
        ? '4. [저장소 & 온디맨드 검색] 정본 Markdown 저장소(`storage.provider: markdown`): `.agents/acm/task/task.md`(5KB 상한, 다중 `[커밋 대기]` 누적 시 일시 초과 허용) & `task-completed.md`, `.agents/acm/memory/patterns-index.md` & `patterns/`, `.agents/acm/memory/project-changelog.md`. ID 발급은 `acm` CLI(`acm <cmd>` 또는 `npx -y agent-context-memory <cmd>`) 또는 MCP 도구를 사용한다. `patterns/` 전수 통조회를 금지하고 `patterns-index.md` 요약열 키워드 검색 후 매칭된 `P-*` 파일만 열람한다(`/스킵` 시 생략). `project-changelog.md`는 평소 조회 금지이며 전역 인프라 수정·회귀 역추적·대규모 머지 시에만 상단 `ADR Index Map`(1~35라인) 또는 키워드 검색으로 `LOG-*`를 특정해 열람한다.'
        : `4. [저장소 & 온디맨드 검색] 정본 Markdown 저장소(\`storage.provider: markdown\`): \`.agents/acm/task/task.md\`(5KB 상한, 다중 \`[커밋 대기]\` 누적 시 일시 초과 허용) & \`task-completed.md\`, \`.agents/acm/memory/patterns-index.md\` & \`patterns/\`, \`.agents/acm/memory/project-changelog.md\`. ID 발급은 \`npm run acm --\`(\`node ${runtimeRoot}/acm-db-cli.cjs\`) 또는 MCP 도구를 사용한다. \`patterns/\` 전수 통조회를 금지하고 \`patterns-index.md\` 요약열 키워드 검색 후 매칭된 \`P-*\` 파일만 열람한다(\`/스킵\` 시 생략). \`project-changelog.md\`는 평소 조회 금지이며 전역 인프라 수정·회귀 역추적·대규모 머지 시에만 상단 \`ADR Index Map\`(1~35라인) 또는 키워드 검색으로 \`LOG-*\`를 특정해 열람한다.`
    );
  }

  if (hasGit) {
    lines.push(
      isGlobal
        ? '5. [Git 커밋 게이트 & 격리] 계획서 승인만으로 Git 커밋을 실행하지 않으며 **사용자의 명시적 커밋 지시("커밋해", "반영해") 시에만** `acm commit`(`npx -y agent-context-memory commit`, 모노레포 상위 `.git` 지원)을 단 1회 실행해 `[커밋 대기]` 태스크를 원자 커밋·완료 이관한다. 호스트 프로젝트의 `.agents/` ACM 파일은 `.gitignore` 격리 대상이므로 Git 2차 커밋 시도를 금지한다. 푸시 전 `acm audit-push`(`npx -y agent-context-memory audit-push`) 실행을 권장한다.'
        : `5. [Git 커밋 게이트 & 격리] 계획서 승인만으로 Git 커밋을 실행하지 않으며 **사용자의 명시적 커밋 지시("커밋해", "반영해") 시에만** \`npm run acm:commit\`(\`node ${runtimeRoot}/group-status.cjs --all\`, 모노레포 상위 \`.git\` 지원)을 단 1회 실행해 \`[커밋 대기]\` 태스크를 원자 커밋·완료 이관한다. 호스트 프로젝트의 \`.agents/\` ACM 파일은 \`.gitignore\` 격리 대상이므로 Git 2차 커밋 시도를 금지한다. 푸시 전 \`npm run acm:audit-push\` 실행을 권장한다.`
    );
  } else {
    lines.push(
      '5. [비-Git 완료 게이트] 비-Git 워크스페이스: 검증 보고 및 사용자 명시적 확인 후 `acm task complete`/`acm_task_complete`(Markdown 모드는 `(Completed: YYYY-MM-DD / Non-Git)`)로 완료 이관한다.'
    );
  }

  if (cloudEnabled) {
    lines.push(composeCloudLine6('ko', isGlobal, options));
  }

  return lines.join('\n');
}

/**
 * Command names for the compact marker block: the global `acm` engine, or a legacy local runtime.
 */
function resolveCliNames(runtimeRoot) {
  if (runtimeRoot === 'global') {
    return {
      cli: 'acm',
      cliUsage: '`acm <cmd>` or `npx -y agent-context-memory <cmd>`',
      commit: 'acm commit',
      commitOne: 'acm commit --commit=TSK-X',
      auditPush: 'acm audit-push',
      cloud: 'acm cloud',
    };
  }
  return {
    cli: 'npm run acm --',
    cliUsage: `\`npm run acm -- <cmd>\` or \`node ${runtimeRoot}/acm-db-cli.cjs <cmd>\``,
    commit: 'npm run acm:commit',
    commitOne: 'npm run acm:commit -- --commit=TSK-X',
    auditPush: 'npm run acm:audit-push',
    cloud: 'npm run acm:cloud',
  };
}

/**
 * True for every compact-block variant released before agents asked about completion and commit together.
 * Those variants must keep the previous rule 2 and rule 5 wording for drift checks.
 */
function usesSeparateCommitQuestion(options) {
  const o = options || {};
  return Boolean(
    o.legacyCommitQuestion ||
      o.legacyLinks ||
      o.legacyBeforeGroups ||
      o.legacyBriefPlan ||
      o.legacyReporting ||
      o.legacyNoKnowledgeLine
  );
}

/**
 * Compact marker block (v0.9+): the only part of ACM_GOVERNANCE.md agents read every session.
 * Keeps working rules only; the Canonical Spec below it is read on the listed triggers.
 */
function buildCompactEnglishLines(profile, options = {}) {
  const { storageProvider, markdownProjection, hasGit, cloudEnabled, runtimeRoot } = profile;
  const n = resolveCliNames(runtimeRoot);
  const separateCommitQuestion = usesSeparateCommitQuestion(options);
  // legacyNoKnowledgeLine: v0.9 개발 중(Phase 1) 블록. 지식 규칙이 없고 클라우드 규칙이 6번이다.
  const withKnowledge = !(options && options.legacyNoKnowledgeLine);
  const lines = [
    '# Context Memory & Execution Guardrails (STRICT)',
    '1. [IDs] Issue every `TSK-`/`P-`/`LOG-` ID via `acm` CLI or MCP tools; never invent IDs or treat format samples (`TSK-SAMPLE`, `P-00`, `LOG-00`) as real records.',
    separateCommitQuestion
      ? '2. [Task Lifecycle & Ready Gate] `todo` -> `in_progress` / `paused` -> `ready` -> `done`. Finishing implementation or verification does NOT authorize `ready`: report results with draft 3 elements, keep the task `in_progress`, and ask the user every time; switch to `ready` ONLY after explicit confirmation (an explicit commit instruction counts). Every commit needs `ready` with `Purpose`, `Results` (<=5 bullets per key file), and `Targets` (changed paths). Delete only `todo`/`paused`/`done` tasks after user re-confirmation that only the ACM record is removed (code and commits are NOT reverted). `/task`, `/태스크` skip exploration/plans only for task-record edits.'
      : '2. [Task Lifecycle & Ready Gate] `todo` -> `in_progress` / `paused` -> `ready` -> `done`. Finished work does NOT authorize `ready`: report results with draft 3 elements, keep status `in_progress`, and ask every time ' +
      (hasGit ? 'if complete AND whether to commit now' : 'if complete') +
      '; switch to `ready` ONLY on explicit confirmation (a commit instruction counts). Every commit needs `ready` with `Purpose`, `Results` (<=5 bullets per key file), and `Targets` (changed paths). Delete only `todo`/`paused`/`done` tasks after user re-confirmation that only the ACM record is removed (code/commits are NOT reverted). `/task`, `/태스크` skip exploration/plans only for task-record edits.',
    !withKnowledge || options?.legacyReporting
      ? '3. [Execution Gate] Run all steps of one `TSK` under its first plan approval and report concisely (no stray `walkthrough.md` in the repo root). Multi-`TSK` work: create a parent task, link phases via `--parent`, and get approval per phase. Project-specific rules go only under `# Project Execution Rules`.'
      : options?.legacyBriefPlan
        ? '3. [Execution Gate] Run each `TSK` under its initial plan approval. Prefer native planning and reporting tools or artifacts. Otherwise use structured Markdown in chat. Create plan or report files in the repo only if requested by the user or required by explicit project rules. For multiple `TSK`s, create a parent, link phases via `--parent`, and get approval per phase. Project-specific rules go only under `# Project Execution Rules`.'
        : options?.legacyBeforeGroups
          ? '3. [Execution Gate] One plan approval per `TSK`. Plans by scope: observed issue → file/function changes in order → tests and expected results. Prefer native planning/reporting tools. Fill gaps with structured Markdown in chat. Repo plan/report files only on user request or explicit project rule. Multiple `TSK`s require a parent, `--parent` and per-phase approval. Project rules only under `# Project Execution Rules`.'
          : '3. [Execution Gate] One plan approval per `TSK`. Plan by scope: issue → file/function changes in order → tests and expected results. Prefer native planning/reporting, then structured Markdown in chat. Repo plans/reports only by user request or explicit project rule. Multi-`TSK`: parent, `--parent`, phase approvals. Reuse `--group` by topic (optional for one-offs). Project rules only under `# Project Execution Rules`.',
  ];

  if (storageProvider === 'sqlite' && !markdownProjection) {
    lines.push(
      `4. [Storage & Search] \`.agents/acm/local/memory.db\` is the sole canonical store: use \`acm\` CLI (${n.cliUsage}) or MCP \`acm_*\` tools; search on demand via \`acm search\` / \`acm_search\` (never dump all records) and never hand-edit Markdown memory files (\`acm export --format=md\` for snapshots).`
    );
  } else if (storageProvider === 'sqlite' && markdownProjection) {
    lines.push(
      `4. [Storage & Search] \`.agents/acm/local/memory.db\` is the canonical store with auto-projected read-only \`.agents/acm/task/task.md\` / \`task-completed.md\` (\`markdownProjection: true\`; never hand-edit): write via \`acm\` CLI (${n.cliUsage}) or MCP \`acm_*\` tools and search on demand via \`acm search\` / \`acm_search\` (never dump all records).`
    );
  } else {
    lines.push(
      `4. [Storage & Search] Canonical Markdown stores (\`storage.provider: markdown\`): \`.agents/acm/task/task.md\` (<=5KB; temporary overflow for queued \`ready\` tasks) & \`task-completed.md\`, \`.agents/acm/memory/patterns-index.md\` & \`patterns/\`, and \`.agents/acm/memory/project-changelog.md\`. Issue IDs via \`acm\` CLI (${n.cliUsage}) or MCP tools. Never read all \`patterns/\` files or \`project-changelog.md\` routinely: keyword-search \`patterns-index.md\` / the top \`ADR Index Map\` (lines 1-35) and read only matched \`P-*\` / \`LOG-*\` entries.`
    );
  }

  if (hasGit) {
    lines.push(
      separateCommitQuestion
        ? `5. [Commit Gate] Plan approval does NOT authorize commits: run \`${n.commit}\` ONCE only on an explicit user commit instruction (e.g. "commit"); it commits \`ready\` tasks atomically and archives them. Never commit \`.agents/\` ACM files separately; run \`${n.auditPush}\` before pushing.`
        : !options.legacyCommitLabel
          ? `5. [Commit Gate] Plan/completion approval NEVER authorizes commits: run \`${n.commit}\` (all \`ready\` tasks) ONCE only on explicit commit instruction or \`${n.commitOne}\` on a clear yes to the commit question. Wrong type/scope: \`--type\`/\`--scope\`. Never commit \`.agents/\` separately; run \`${n.auditPush}\` before pushing.`
          : `5. [Commit Gate] Plan/completion approval alone NEVER authorizes commits: run \`${n.commit}\` ONCE only on an explicit commit instruction or \`${n.commitOne}\` on a clear yes to the commit question. It commits and archives \`ready\` tasks. Never commit \`.agents/\` ACM files separately; run \`${n.auditPush}\` before pushing.`
    );
  } else {
    lines.push(
      '5. [Non-Git Completion Gate] Non-Git workspace: after verification and explicit user confirmation, complete the task via `acm task complete TSK-X` / `acm_task_complete` (or `(Completed: YYYY-MM-DD / Non-Git)` in Markdown mode).'
    );
  }

  if (withKnowledge) {
    lines.push(
      options.legacyLinks || options.legacyBeforeGroups || options.legacyBriefPlan || options.legacyReporting
        ? '6. [L2 Knowledge] Check the related `P-`/`LOG-` records printed on the switch to `in_progress` before starting; when `ready` or commit output flags an L2 candidate, judge it by §3/§4, propose a draft record to the user, and record it, linked to the task, only after approval.'
        : '6. [L2 Knowledge] On start/resume review links (max 5) and suggestions. Read relevant details only, skip unchanged rereads and recursion. For `ready`/commit L2 candidates apply §3/§4, propose a draft and link it to the task only after approval.'
    );
  }

  if (cloudEnabled) {
    lines.push(
      `${withKnowledge ? 7 : 6}. [Cloud Sync] Multi-PC cloud sync is enabled: use \`${n.cloud}\` or MCP \`acm_cloud_sync\`; provider credentials live only in the user-level \`credentials.json\`, so never commit \`credentials.json\`, \`machine.json\`, or \`.acm-backup-*\`.`
    );
  }

  lines.push(
    '* [Conditional Spec] Read the matching section of the Canonical Spec below this block ONLY when needed: `P-*` pattern distillation (§3), `LOG-*` ADR lookup/recording (§4), non-Git archiving (§2.4), multi-agent work (§5), storage/cloud/MCP details (§6).',
    `* [CLI Quick Reference] \`${n.cli} task list\` | \`${n.cli} task show TSK-X\` | \`${n.cli} task add "Title" --parent=TSK-P --purpose="..."\` | \`${n.cli} task update TSK-X --status=in_progress\` | \`${n.cli} task update TSK-X --status=ready --purpose="..." --result="..." --result="..." --target=path\` | \`${n.cli} search "keyword"\` | ${
      hasGit ? `\`${n.commit}\`` : `\`${n.cli} task complete TSK-X\``
    } (add \`--json\` for machine-readable output).`
  );

  return lines.join('\n');
}

function buildCompactKoreanLines(profile, options = {}) {
  const { storageProvider, markdownProjection, hasGit, cloudEnabled, runtimeRoot } = profile;
  const n = resolveCliNames(runtimeRoot);
  const withKnowledge = !(options && options.legacyNoKnowledgeLine);
  const cliUsageKo = n.cliUsage.replace(' or ', ' 또는 ');
  const separateCommitQuestion = usesSeparateCommitQuestion(options);
  const lines = [
    '# Context Memory & Execution Guardrails (STRICT)',
    '1. [ID 발급] 모든 `TSK-`/`P-`/`LOG-` ID는 `acm` CLI 또는 MCP 도구로 발급하며 수기 임의 채번 및 양식 샘플(`TSK-SAMPLE`, `P-00`, `LOG-00`)의 실작업 취급을 금지한다.',
    separateCommitQuestion
      ? '2. [태스크 라이프사이클 & ready 게이트] `todo` -> `in_progress` / `paused` -> `ready` -> `done`. 구현·검증 완료만으로 `ready` 전환을 금지한다: 결과(3요소 초안 포함)를 보고하고 `in_progress`를 유지한 채 완료 여부를 사용자에게 매번 확인하며, 명시적 완료 확인 후에만 `ready`로 전환한다(명시적 커밋 지시는 완료 확인으로 간주). 모든 커밋은 `ready` 상태와 `목적(Purpose)`, `수행결과(Results)`(핵심 파일별 5줄 이내), `대상영역(Targets)`(변경 경로) 3요소를 필수로 한다. 삭제는 `todo`/`paused`/`done`만 "ACM 기록만 삭제되며 코드·커밋은 원복되지 않는다"는 고지 후 사용자 재확인을 거쳐 수행한다. `/태스크`, `/task` 프리픽스는 태스크 기록 조회·갱신 시에만 탐색·계획서를 생략한다.'
      : '2. [태스크 라이프사이클 & ready 게이트] `todo` -> `in_progress` / `paused` -> `ready` -> `done`. 작업을 마쳐도 임의로 `ready`로 전환하지 않는다: 결과(3요소 초안 포함)를 보고하고 `in_progress`를 유지한 채 ' +
      (hasGit ? '완료 여부와 커밋 여부를 매번 함께 묻고' : '완료 여부를 매번 묻고') +
      ', 명시적 완료 확인 후에만 `ready`로 전환한다(커밋 지시도 완료 확인). 모든 커밋은 `ready` 상태와 `목적(Purpose)`, `수행결과(Results)`(핵심 파일별 5줄 이내), `대상영역(Targets)`(변경 경로) 3요소를 필수로 한다. 삭제는 `todo`/`paused`/`done`만 "ACM 기록만 삭제되며 코드·커밋은 원복되지 않는다"는 고지 후 사용자 재확인을 거쳐 수행한다. `/태스크`, `/task` 프리픽스는 태스크 기록 조회·갱신 시에만 탐색·계획서를 생략한다.',
    !withKnowledge || options?.legacyReporting
      ? '3. [실행 게이트] 단일 `TSK`의 세부 작업은 계획서 최초 승인 1회로 일괄 수행하고 간결히 보고한다(저장소 루트에 `walkthrough.md` 등 임시 파일 생성 금지). 다중 `TSK` 작업은 부모 태스크를 만들고 `--parent`로 Phase를 연결하며 Phase별 승인을 받는다. 프로젝트 전용 규칙은 `# Project Execution Rules` 하위에만 작성한다.'
      : options?.legacyBriefPlan
        ? '3. [실행 게이트] `TSK`별 계획 승인 1회로 일괄 수행. 계획·결과는 네이티브 기능 우선, 불가 시 구조화된 Markdown 대화로 보고. 저장소 내 보고 파일은 사용자 요청·명시적 프로젝트 규칙에 한한다. 다중 `TSK`는 부모 생성·`--parent` 연결·단계별 승인 필수. 프로젝트 규칙은 `# Project Execution Rules` 하위에만 둔다.'
        : options?.legacyBeforeGroups
          ? '3. [실행 게이트] `TSK`별 계획 승인 1회(확인한 문제→파일·함수별 변경 순서→검증·기대 결과). 계획·결과는 네이티브 우선, 구조화된 Markdown 대화로 보완. 계획·보고 파일은 요청·명시적 규칙에 한함. 다중 `TSK`는 부모 생성·`--parent` 연결·단계별 승인. 프로젝트 규칙은 `# Project Execution Rules` 아래만.'
          : '3. [실행 게이트] `TSK`별 계획 승인 1회(문제→파일·함수별 변경 순서→검증·기대 결과). 계획·보고는 네이티브 우선, Markdown 대화로 보완. 문서 파일은 요청·명시적 규칙만. 복수 `TSK`는 부모·`--parent`·단계별 승인. 주제별 `--group` 재사용(일회성은 선택). 프로젝트 규칙은 `# Project Execution Rules` 아래만.',
  ];

  if (storageProvider === 'sqlite' && !markdownProjection) {
    lines.push(
      `4. [저장소 & 검색] \`.agents/acm/local/memory.db\`가 유일한 정본이다: \`acm\` CLI(${cliUsageKo}) 또는 MCP \`acm_*\` 도구만 사용하고, \`acm search\`/\`acm_search\`로 필요할 때만 검색하며(전체 통조회 금지) Markdown 메모리 파일을 수기 편집하지 않는다(스냅숏은 \`acm export --format=md\`).`
    );
  } else if (storageProvider === 'sqlite' && markdownProjection) {
    lines.push(
      `4. [저장소 & 검색] \`.agents/acm/local/memory.db\`가 정본이며 \`.agents/acm/task/task.md\`/\`task-completed.md\`는 자동 투영되는 읽기 전용 뷰다(\`markdownProjection: true\`, 수기 편집 금지): 쓰기는 \`acm\` CLI(${cliUsageKo}) 또는 MCP \`acm_*\` 도구로 하고 \`acm search\`/\`acm_search\`로 필요할 때만 검색한다(전체 통조회 금지).`
    );
  } else {
    lines.push(
      `4. [저장소 & 검색] 정본 Markdown 저장소(\`storage.provider: markdown\`): \`.agents/acm/task/task.md\`(5KB 상한, \`ready\` 대기 누적 시 일시 초과 허용) & \`task-completed.md\`, \`.agents/acm/memory/patterns-index.md\` & \`patterns/\`, \`.agents/acm/memory/project-changelog.md\`. ID는 \`acm\` CLI(${cliUsageKo}) 또는 MCP 도구로 발급한다. \`patterns/\` 전수 조회와 \`project-changelog.md\` 평시 조회를 금지하고 \`patterns-index.md\`/상단 \`ADR Index Map\`(1~35라인) 키워드 검색으로 매칭된 \`P-*\`/\`LOG-*\`만 열람한다.`
    );
  }

  if (hasGit) {
    lines.push(
      separateCommitQuestion
        ? `5. [커밋 게이트] 계획서 승인만으로 커밋하지 않으며 **사용자의 명시적 커밋 지시("커밋해", "반영해") 시에만** \`${n.commit}\`을 단 1회 실행해 \`ready\` 태스크를 원자 커밋·완료 이관한다. \`.agents/\` ACM 파일은 별도로 커밋하지 않으며 푸시 전 \`${n.auditPush}\`를 실행한다.`
        : !options.legacyCommitLabel
          ? `5. [커밋 게이트] 계획·완료 승인만으로 커밋 금지. **명시적 커밋 지시("커밋해") 시 \`${n.commit}\`, 커밋 질문에 분명히 동의하면 \`${n.commitOne}\`**을 1회 실행해 \`ready\` 태스크를 커밋·이관. 유형·범위 정정은 \`--type\`·\`--scope\`. \`.agents/\`는 별도 커밋 금지, 푸시 전 \`${n.auditPush}\` 실행.`
          : `5. [커밋 게이트] 계획·완료 승인만으로 커밋하지 않는다. **명시적 커밋 지시("커밋해") 시 \`${n.commit}\`, 커밋 질문에 분명히 동의하면 \`${n.commitOne}\`**을 1회 실행해 \`ready\` 태스크를 커밋·이관한다. \`.agents/\` ACM 파일은 별도로 커밋하지 않으며 푸시 전 \`${n.auditPush}\`를 실행한다.`
    );
  } else {
    lines.push(
      '5. [비-Git 완료 게이트] 비-Git 워크스페이스: 검증 보고 및 사용자 명시적 확인 후 `acm task complete TSK-X`/`acm_task_complete`(Markdown 모드는 `(Completed: YYYY-MM-DD / Non-Git)`)로 완료 이관한다.'
    );
  }

  if (withKnowledge) {
    lines.push(
      options.legacyLinks || options.legacyBeforeGroups || options.legacyBriefPlan || options.legacyReporting
        ? '6. [L2 지식] `in_progress` 전환 시 표시되는 관련 `P-`/`LOG-`는 착수 전 확인하고, `ready`·커밋 출력의 L2 후보는 3·4절로 판정해 사용자에게 기록 초안을 제안하며 승인 시에만 태스크와 연결해 기록한다.'
        : '6. [L2 지식] 착수·재개 시 연관(최대 5건)·추천 목록 검토. 필요한 본문만 읽고 재귀·미변경 재조회 생략. `ready`·커밋 L2 후보는 3·4절로 판단해 초안 제안 후 승인 시만 태스크에 연결·기록.'
    );
  }

  if (cloudEnabled) {
    lines.push(
      `${withKnowledge ? 7 : 6}. [클라우드 동기화] 멀티 PC 클라우드 동기화가 활성화되어 있다: \`${n.cloud}\` 또는 MCP \`acm_cloud_sync\`를 사용하며, Provider 자격 증명은 사용자 수준 \`credentials.json\`에만 보관되므로 \`credentials.json\`, \`machine.json\`, \`.acm-backup-*\`는 절대 커밋하지 않는다.`
    );
  }

  lines.push(
    '* [조건부 상세 규격] 이 블록 아래 Canonical Spec은 필요할 때만 해당 절을 열람한다: `P-*` 패턴 증류(3절), `LOG-*` ADR 조회·기록(4절), 비-Git 수동 이관(2.4절), 멀티 에이전트 병행 작업(5절), 저장소·클라우드·MCP 상세(6절).',
    `* [CLI 빠른 참조] \`${n.cli} task list\` | \`${n.cli} task show TSK-X\` | \`${n.cli} task add "제목" --parent=TSK-P --purpose="..."\` | \`${n.cli} task update TSK-X --status=in_progress\` | \`${n.cli} task update TSK-X --status=ready --purpose="..." --result="..." --result="..." --target=경로\` | \`${n.cli} search "키워드"\` | ${
      hasGit ? `\`${n.commit}\`` : `\`${n.cli} task complete TSK-X\``
    } (기계 판독 출력은 \`--json\`).`
  );

  return lines.join('\n');
}

/**
 * Composes the canonical governance rule body tailored to the given installation profile.
 * options.legacyComposition selects the pre-v0.9 (long) marker block, and options.legacyNoKnowledgeLine the
 * compact block before the knowledge reuse rule; both are kept only for drift checks.
 */
function composeGovernanceRule(rawProfile = {}, options = {}) {
  const profile = normalizeRuleProfile(rawProfile);
  if (options && options.legacyComposition) {
    return profile.lang === 'ko'
      ? buildLegacyV08KoreanLines(profile, options)
      : buildLegacyV08EnglishLines(profile, options);
  }
  return profile.lang === 'ko'
    ? buildCompactKoreanLines(profile, options)
    : buildCompactEnglishLines(profile, options);
}

function* governanceProfiles() {
  const langs = ['en', 'ko'];
  const storageModes = [
    ['sqlite', false],
    ['sqlite', true],
    ['markdown', false],
  ];
  const gitModes = [true, false];
  const cloudModes = [false, true];
  const runtimeRoots = ['global', '.agents/acm/runtime', 'scripts/acm'];

  for (const lang of langs) {
    for (const [storageProvider, markdownProjection] of storageModes) {
      for (const hasGit of gitModes) {
        for (const cloudEnabled of cloudModes) {
          for (const runtimeRoot of runtimeRoots) {
            yield { lang, storageProvider, markdownProjection, hasGit, cloudEnabled, runtimeRoot };
          }
        }
      }
    }
  }

}

/**
 * Returns all valid governance bodies across pointers, current/legacy profile combinations,
 * and legacy v0.3-v0.5.1 canonical bodies so drift checks never false-positive.
 */
function getAllValidGovernanceBodies() {
  const bodies = new Set();
  for (const lang of ['en', 'ko']) {
    bodies.add(composeGovernancePointer(lang));
    bodies.add(composeGovernancePointer(lang, { legacyPointer: true }));
  }
  for (const profile of governanceProfiles()) {
    const { cloudEnabled } = profile;
    // Current compact marker block (v0.9+) and its pre-knowledge-rule variant.
    bodies.add(composeGovernanceRule(profile));
    bodies.add(composeGovernanceRule(profile, { legacyCommitLabel: true }));
    bodies.add(composeGovernanceRule(profile, { legacyCommitQuestion: true }));
    bodies.add(composeGovernanceRule(profile, { legacyBeforeGroups: true }));
    bodies.add(composeGovernanceRule(profile, { legacyBriefPlan: true }));
    bodies.add(composeGovernanceRule(profile, { legacyReporting: true }));
    bodies.add(composeGovernanceRule(profile, { legacyNoKnowledgeLine: true }));
    // Pre-v0.9 long marker block and its historical wording variants.
    for (const legacyIdeRuleRef of [false, true]) {
      for (const legacyReadyLine of [false, true]) {
        // 클라우드 비활성 프로필은 6번 규칙이 없으므로 legacyCloudLine 변형이 불필요하다.
        for (const legacyCloudLine of cloudEnabled ? [false, true] : [false]) {
          bodies.add(
            composeGovernanceRule(profile, {
              legacyComposition: true,
              legacyIdeRuleRef,
              legacyReadyLine,
              legacyCloudLine,
            })
          );
        }
      }
    }
  }

  for (const legacyBody of LEGACY_GOVERNANCE_BODIES) {
    bodies.add(legacyBody);
  }

  return Array.from(bodies);
}

/**
 * Returns concise workspace-safe instructions for the MCP initialize response.
 */
function composeMcpInstructions() {
  return [
    'Agent Context Memory (ACM) MCP server is connected.',
    'Only call ACM tools when ".agents/acm/config.json" exists in the active workspace; otherwise ignore ACM, do not create ".agents/acm/" files, and never auto-install without explicit user consent.',
    'When installed, read only the top marker block of ".agents/acm/ACM_GOVERNANCE.md" (its Canonical Spec below only on the triggers the block lists) and use acm_status / acm_search / acm_task_* for three-tier memory and task-centric commits.',
  ].join(' ');
}

// 연관 기록 규칙 도입 직전 배포된 모든 프로필을 보존한다.
for (const profile of governanceProfiles()) {
  LEGACY_GOVERNANCE_BODIES.push(composeGovernanceRule(profile, { legacyLinks: true }));
}

module.exports = {
  DEFAULT_RULE_PROFILE,
  GOVERNANCE_BLOCK_MAX_LINES,
  LEGACY_GOVERNANCE_BODIES,
  normalizeRuleProfile,
  isAcmSelfRepository,
  resolveRuleProfileFromProject,
  composeGovernancePointer,
  composeGovernanceRule,
  getAllValidGovernanceBodies,
  composeMcpInstructions,
};
