<!-- ACM_GOVERNANCE_START -->
# Context Memory & Execution Guardrails (STRICT)
1. [ID 발급] 모든 `TSK-`/`P-`/`LOG-` ID는 `acm` CLI 또는 MCP 도구로 발급하며 수기 임의 채번 및 양식 샘플(`TSK-SAMPLE`, `P-00`, `LOG-00`)의 실작업 취급을 금지한다.
2. [태스크 라이프사이클 & ready 게이트] `todo` -> `in_progress` / `paused` -> `ready` -> `done`. 작업을 마쳐도 임의로 `ready`로 전환하지 않는다: 결과(3요소 초안 포함)를 보고하고 `in_progress`를 유지한 채 완료 여부와 커밋 여부를 매번 함께 묻고, 명시적 완료 확인 후에만 `ready`로 전환한다(커밋 지시도 완료 확인). 모든 커밋은 `ready` 상태와 `목적(Purpose)`, `수행결과(Results)`(핵심 파일별 5줄 이내), `대상영역(Targets)`(변경 경로) 3요소를 필수로 한다. 삭제는 `todo`/`paused`/`done`만 "ACM 기록만 삭제되며 코드·커밋은 원복되지 않는다"는 고지 후 사용자 재확인을 거쳐 수행한다. `/태스크`, `/task` 프리픽스는 태스크 기록 조회·갱신 시에만 탐색·계획서를 생략한다.
3. [실행 게이트] `TSK`별 계획 승인 1회(문제→파일·함수별 변경 순서→검증·기대 결과). 계획·보고는 네이티브 우선, Markdown 대화로 보완. 문서 파일은 요청·명시적 규칙만. 복수 `TSK`는 부모·`--parent`·단계별 승인. 주제별 `--group` 재사용(일회성은 선택). 프로젝트 규칙은 `# Project Execution Rules` 아래만.
4. [저장소 & 검색] `.agents/acm/local/memory.db`가 유일한 정본이다: `acm` CLI(`acm <cmd>` 또는 `npx -y agent-context-memory <cmd>`) 또는 MCP `acm_*` 도구만 사용하고, `acm search`/`acm_search`로 필요할 때만 검색하며(전체 통조회 금지) Markdown 메모리 파일을 수기 편집하지 않는다(스냅숏은 `acm export --format=md`).
5. [커밋 게이트] 계획·완료 승인만으로 커밋 금지. **명시적 커밋 지시("커밋해") 시 `acm commit`, 커밋 질문에 분명히 동의하면 `acm commit --commit=TSK-X`**을 1회 실행해 `ready` 태스크를 커밋·이관. 유형·범위 정정은 `--type`·`--scope`. `.agents/`는 별도 커밋 금지, 푸시 전 `acm audit-push` 실행.
6. [L2 지식] 착수·재개 시 연관(최대 5건)·추천 목록 검토. 필요한 본문만 읽고 재귀·미변경 재조회 생략. `ready`·커밋 L2 후보는 3·4절로 판단해 초안 제안 후 승인 시만 태스크에 연결·기록.
* [조건부 상세 규격] 이 블록 아래 Canonical Spec은 필요할 때만 해당 절을 열람한다: `P-*` 패턴 증류(3절), `LOG-*` ADR 조회·기록(4절), 비-Git 수동 이관(2.4절), 멀티 에이전트 병행 작업(5절), 저장소·클라우드·MCP 상세(6절).
* [CLI 빠른 참조] `acm task list` | `acm task show TSK-X` | `acm task add "제목" --parent=TSK-P --purpose="..."` | `acm task update TSK-X --status=in_progress` | `acm task update TSK-X --status=ready --purpose="..." --result="..." --result="..." --target=경로` | `acm search "키워드"` | `acm commit` (기계 판독 출력은 `--json`).
<!-- ACM_GOVERNANCE_END -->

---

# Agent Context Memory Governance Rules (표준 거버넌스 규격)

> 본 문서는 3계층 인지 메모리 시스템(Three-Tier Memory Model)의 런타임 표준 가드레일 규격입니다.
>
> **조건부 참조**: 에이전트는 진입 포인터 지시에 따라 세션마다 위 마커 블록만 열람하며, 아래 각 절은 블록의 `[조건부 상세 규격]` 조건에 해당할 때만 열람합니다.

---

## 0. 활성화 가드, 2계층 설정 조합 및 에이전트 탐색 규칙
1. **워크스페이스 활성화 가드**: 팀 공유 진입 규칙 파일(`AGENTS.md`, `CLAUDE.md`, `GEMINI.md`, `.clinerules` 등) 내 ACM 규칙은 현재 워크스페이스에 `.agents/acm/config.json`이 존재할 때만 적용됩니다. 파일이 없으면 에이전트는 `ACM_GOVERNANCE` 블록 전체를 무시하고(`acm` 명령 실행, `.agents/acm/` 파일 생성, 임의 자동 설치 금지) 프로젝트 고유 규칙만 정상 따릅니다.
2. **경량 열람 포인터 및 `.agents/acm/` 단일 격리**: 진입 규칙 파일에는 활성화 가드와 함께 `.agents/acm/ACM_GOVERNANCE.md` 상단 마커 블록(최대 12줄)만 세션마다 열람하도록 지시하는 3줄 포인터만 주입하며, 본 상세 규격은 블록에 명시된 조건에서만 해당 절을 열람합니다. 설치(`acm init`) 시 `agent-profiles.cjs`는 실행 중인 에이전트의 환경 변수(`AI_AGENT`, `CLAUDECODE`, `GEMINI_CLI`, `CODEX_*` 등, IDE 호스트보다 실행 주체 우선) > 프로젝트 루트 표식 > 호스트 설치 흔적(대화형 사전 선택에만 사용) 순의 계층 신호를 결합합니다. 실행 환경과 프로젝트 신호가 다르면 둘 다 적용(P ∪ R)하고, 프로젝트 신호가 복수·미감지·탐색 불가이면 사용자에게 선택받습니다. 감지된 각 에이전트가 읽는 범위에 포인터가 정확히 한 번 들어가도록, 포인터는 `AGENTS.md`(Codex, Cursor, Windsurf, Copilot, Antigravity, Cline/Roo, Grok, Kiro 등 AGENTS.md 지원 도구)에 두고, 진입 파일이 없는 Claude Code·Gemini CLI에는 한 줄 `@AGENTS.md` 임포트 브리지(`CLAUDE.md`/`GEMINI.md`, `meta.json`의 `bridgeFiles`에 기록하며 제거 시 수정되지 않은 경우에만 삭제)를 만들고, 이미 `AGENTS.md`를 임포트하는 진입 파일은 그대로 두며, 임포트하지 않는 기존 `CLAUDE.md`/`CLAUDE.local.md`/`GEMINI.md`에는 포인터를 직접 넣습니다. `ACM_AGENT_DETECTION=project`이면 프로젝트 표식만으로 감지합니다. 모든 ACM 런타임·규범·저장소는 `.agents/acm/` 내부에만 격리 배치됩니다(`.gitignore` 기본 2줄: `/.agents/acm/`, `/.acm-backup-*`).
3. **설정 기반 모듈러 규칙 조합 (`rule-composer.cjs`)**: `.agents/acm/ACM_GOVERNANCE.md` 최상단 마커 블록은 간결한 공통 작업 규칙(`1`~`3`, `[조건부 상세 규격]`·`[CLI 빠른 참조]` 항목 포함)에 설치 설정—저장소(`sqlite`, `sqlite+markdownProjection`, `markdown`), VCS(`git`, `non-git`), 클라우드 동기화(`acm cloud`)—별 모듈을 동적으로 조합합니다. `acm update`, `acm migrate`, `acm config set storage.markdownProjection|language`, `acm cloud setup/unlink/pull` 실행 시 미수정(`EXACT_MATCH`) 조합 블록과 포인터 언어만 자동 재동기화되며 사용자 수정(`MODIFIED`) 블록과 공유 진입 파일은 불필요한 변경 없이 보호됩니다. 마커 블록 아래 정본 명세(Canonical Spec)는 지문(`meta.json`의 `governanceBodyHash` 또는 알려진 릴리스 해시)으로 ACM 원본 그대로임이 확인될 때만 설정 언어로 교체되며, 수정된 명세는 그대로 유지됩니다.

---

## 1. 3대 정본 및 고유 식별자 규격
1. **작업 기억 (L1)**: SQLite DB(`.agents/acm/local/memory.db`의 `tasks` 테이블, 기본값) 또는 `.agents/acm/task/task.md`(`markdown` / `markdownProjection: true` 모드, 상시 **5KB 이하** 유지; 다중 `[커밋 대기]` 누적 시 일시 초과 허용)
   - 식별자: 영구 불변 6자리 단축 ID(`TSK-XXXXXX`, 영문자 시작 Crockford Base32, `acm` / `npx -y agent-context-memory` `task add` / `id` 또는 MCP 발급; 기존 `TSK-{N}` 호환). 임의 수기 채번을 금지하며 초기 샘플 `TSK-SAMPLE`은 파싱·실행에서 제외한다.
   - Markdown 서식 지원: 불릿형(`- [상태] **TSK-XXXXXX. 작업명**`) 또는 블록형(`### TSK-XXXXXX. 작업명` 하위 `- **상태**: [상태]`).
2. **장기 지식 (L2)**: SQLite DB(`patterns` 테이블 + FTS5) 또는 `.agents/acm/memory/patterns-index.md` / `patterns/`
   - 패턴 식별자: `P-XXXXXX` (`acm pattern add` / `acm id pattern` / MCP 발급; 기존 `P-{NN}` 호환; `P-00` 샘플 제외).
   - Markdown 모드에서는 `patterns/` 하위에 5~6줄 고밀도 요약 샤딩 파일(`patterns/P-XXXXXX-*.md` 또는 기존 `P-XX-*.md`)로 보관하며 `patterns-index.md`에 1행 요약을 등록한다.
3. **거시 ADR 로그 (L2)**: SQLite DB(`adrs` 테이블 + FTS5) 또는 `.agents/acm/memory/project-changelog.md`
   - 아키텍처 식별자: `LOG-XXXXXX` (`acm adr add` / `acm id adr` / MCP 발급; 기존 `LOG-{NN}` 호환; `LOG-00` 샘플 제외).
   - Markdown 구조: 최상단 `## 1. ADR Index Map` 요약 색인표 + 하단 `## 2. ADR 상세 기록`(`### [LOG-XXXXXX]` Prepend).
4. **콜드 아카이브 (L3)**: SQLite DB 완료 태스크(선택적 `.agents/acm/memory/archive/tasks-YYYY.jsonl` 압축 아카이브) 또는 `.agents/acm/task/task-completed.md`(Git 커밋 SHA 또는 비-Git 완료 타임스탬프 포함).

---

## 2. 작업 수명주기, 실행 게이트 및 Git 원자 커밋 거버넌스
1. **상태 라이프사이클**: `todo`(`[ ]`) -> `in_progress`(`[진행 중]`) / `paused`(`[보류]`) -> `ready`(`[커밋 대기]`, 검증 완료 및 사용자 완료 확인) -> `done`(`[x]`, 완료).
2. **커밋 대기 3요소 의무 기재**:
   - **사용자 확인 후 `ready` 전환**: 구현·검증 완료만으로 `ready`로 전환하지 않는다. 결과(3요소 초안 포함)를 보고하고 `in_progress`를 유지한 채, 실행 Tier·작업 길이·계획서/보고서 요구 여부와 무관하게 매번 사용자에게 완료 여부와 (Git 환경이면) 커밋 여부를 함께 확인한다. 사용자의 명시적 완료 확인 후에만 `ready`(`[커밋 대기] TSK-XXXXXX`)로 전환한다(명시적 커밋 지시는 완료 확인으로 간주).
   - **완료·커밋 동시 질문 (Git)**: 두 가지를 한 번에 묻되 답을 구분할 수 있게 묻고, 답변에 따라 처리한다. 비-Git 환경에서는 커밋을 묻지 않는다.
     - 완료 및 커밋: `ready`로 전환한 뒤 `acm commit --commit=TSK-XXXXXX`로 해당 태스크만 커밋한다.
     - 완료만: `ready`로 전환하고 커밋하지 않는다.
     - 커밋 의사 불분명(예: 완료만 뜻할 수도 있는 "응"): 커밋하지 않고 커밋 여부를 다시 묻는다.
     - 추가 수정 요청: `in_progress`를 유지한다.
   - 경미한 수정을 포함한 모든 커밋·완료는 `ready` 상태와 아래 3요소를 빠짐없이 갖춰야 한다:
     - `- **목적**:` 작업 배경 및 핵심 변경 목적 1줄 요약
     - `- **수행결과**:` 핵심 파일별 구체적 수정 내역 하위 불릿 (5줄 이내 요약)
     - `- **대상영역**:` 변경된 모든 파일 또는 디렉터리 경로 목록
3. **작업 실행 게이트 (Execution Gate)**:
   - **단일 태스크 원스톱 일괄 실행**: 단일 `TSK` 내 세부 작업은 계획서 최초 승인 1회 하에 중간 승인 없이 연속 실행·검증 후 간결히 보고한다.
   - **계획·결과 표시**: 에이전트의 기본 계획·보고 기능이나 아티팩트를 우선 사용한다. 사용할 수 없으면 대화에서 구조화된 Markdown으로 제시한다. 파일명·확장자·경로·표시 형식은 고정하지 않는다. 사용자 요청이나 명시적 프로젝트 규칙이 있을 때만 저장소에 계획서·보고서 파일을 생성한다. 표시 방식과 관계없이 기존 승인 절차를 따른다.
     - **계획**: 코드에서 확인한 현행 동작과 목표를 밝힌다. 단계별로 대상 파일·함수, 변경 내용과 이유, 검증 시나리오와 기대 결과를 연결한다. 복잡한 작업은 데이터 흐름과 영향 범위, 설계 선택 근거, 실패 처리와 호환성을 설명하고 가정과 승인할 쟁점을 구분한다. 단순 수정은 짧게 쓴다.
     - **결과**: 목적(Purpose), 수행결과(Results), 대상영역(Targets) 초안과 검증 결과를 보고하고, 미해결 사항이나 주의사항이 있으면 명시한다.
   - **다중 페이즈 게이트**: 복수의 독립 `TSK`로 분할된 대규모 프로젝트에 한해 Phase별 검증 보고 및 승인 후 진행. 큰 작업을 여러 Phase로 나누어 등록할 때는 먼저 상위 태스크를 생성하고 각 Phase 태스크를 `--parent <상위코드>`(MCP `parentCode`, Markdown `상위 태스크`, 1단계 계층)로 연결해 상위 태스크에서 진행률을 관리한다.
   - **태스크 그룹**: 같은 주제의 독립 작업은 기존 `--group`(MCP `groupName`)을 우선 재사용한다. 여러 작업에 걸친 새 주제에는 그룹을 만들고 일회성 작업은 생략할 수 있다. 단계 구분에는 `--parent`를 사용한다.
   - **태스크 전용 명령어 (`/태스크`, `/task`)**: `/태스크`, `/task` 프리픽스는 태스크 조회·추가·수정·상태 갱신 시에만 탐색·계획서를 생략하며, 코드 구현이 수반될 때는 표준 실행 게이트를 따른다.
4. **명시적 커밋 승인 게이트 (Commit Gate) 및 자동 이관**:
   - **명시적 승인 후 커밋 (Commit on Explicit Approval ONLY)**: 계획서 승인이나 완료 확인만으로 Git 커밋을 자동 실행하지 않는다. 사용자의 완료 확인으로 `ready` 전환된 뒤 **사용자의 명시적 커밋 지시("커밋해", "반영해")가 있거나 2.2절의 커밋 질문에 분명히 동의했을 때만** `acm commit`(`npx -y agent-context-memory commit`, 모노레포 상위 `.git` 지원)을 단 1회 실행한다. `acm commit`은 모든 `ready` 태스크를 커밋하므로, 커밋 질문에 동의한 경우에는 `--commit=TSK-XXXXXX`를 붙여 대기 중인 다른 태스크를 건드리지 않는다.
   - **보류된 공유 파일**: `acm commit`이 공유 파일을 보류하면 출력된 구간과 사유를 사용자에게 보여 준다. 사용자가 그 구간에 동의한 뒤에만 안내된 `--approve=<코드>` 또는 `--with=TSK-YYYYYY` 명령을 실행하며, 일반적인 커밋 지시를 이 동의로 간주하지 않는다. 내용이나 HEAD가 바뀌면 코드가 무효가 되므로 다시 확인받는다. 코드 없이 보류된 구간은 승인할 수 없으므로 그대로 보고하고, 사용자 확인 없이 Targets, 태스크 기록, 세션 이력을 고쳐 보류를 풀지 않는다. 상대 태스크가 아직 진행 중이면 `--with`는 커밋하지 않고 ready 태스크 전체를 상대의 커밋에 넣기로 기록한다. 먼저 사용자에게 묻고, 상대 태스크를 커밋할 때 표시되는 모든 변경을 다시 확인받는다. `--with=none`으로 취소한다.
   - **Git 환경 원스톱 커밋 및 자동 이관**: `acm commit`은 `[커밋 대기]` 태스크만 선별하여 `git diff --cached --check` 검증 -> 태스크별 원자 커밋(SHA 획득) -> SQLite 완료 처리(`markdown`/`markdownProjection: true` 시 `task-completed.md` 자동 이관)를 일괄 수행한다. 미등록 파일은 워킹 트리에 안전 보존된다. 커밋 유형은 태스크 제목, 범위는 변경 경로로 추정하므로, `--dry-run`에 표시된 제목이 틀리면 `acm commit --commit=TSK-XXXXXX --type=fix --scope=scripts`처럼 지정한다(단건 커밋 전용).
   - **비-Git 환경 수동/승인 이관**: 비-Git 환경(또는 커밋 없이 끝난 조사 작업)에서는 검증 결과 보고 및 사용자의 명시적 승인 확인 후 `acm task complete <코드> --reason="..." --approved`/`acm_task_complete`(`reason`, `approved: true`)(Markdown 모드는 `(Completed: YYYY-MM-DD / Non-Git)`)로 완료 이관한다. 사용자 확인 없이 `--approved`를 지정하지 않는다. 상위 태스크는 하위 태스크가 모두 완료된 뒤에만 이 방식으로 완료한다(사유 선택). 일반 태스크 등록·수정으로는 `done`을 지정할 수 없으며, `acm task complete --sha=<sha>`는 3요소를 갖춘 `ready` 태스크이고 저장소에 해당 커밋이 있을 때만 커밋 완료로 기록한다.
   - **`.agents/` 로컬 전용 비추적 엄수**: 호스트 프로젝트에서 `.agents/` ACM 자산은 `.gitignore` 대상 로컬 전용 파일이므로 별도 Git 2차 커밋을 시도하지 않는다.

---

## 3. 0토큰 온디맨드 검색 및 패턴 증류 규격 (`P-XXXXXX`)
1. **전수 통조회 100% 금지**: 세션 시작 시 SQLite 레코드 전체 조회나 `patterns/` 하위 파일 통독을 엄격히 금지한다.
2. **착수 시 관련 지식 힌트와 정밀 검색**: SQLite와 Markdown 모두 착수·재개 시 태스크 제목·목적·결과에 적힌 태스크 코드의 참조·역참조와 태스크에 연결된 패턴·ADR을 최대 5건 보여준다. 초과분은 건수만 표시한다. 목록이 없으면 필요할 때만 `acm task show <코드>` 또는 `acm_task_list`의 `idOrCode`로 확인한다. 태스크가 `in_progress`로 전환되면(`acm task add/update`, `acm_task_upsert`) ACM이 태스크 제목 키워드로 패턴·ADR을 검색해 관련 `P-*` / `LOG-*`를 최대 3건 출력한다(JSON·MCP 출력은 `knowledgeHints`). 관련 있는 기록은 착수 전에 확인한다(`acm pattern show` / `acm adr show`). 디버깅, 재발 문제, 설정·구조 작업에서는 키워드 검색도 수행한다: `sqlite` 모드에서는 `acm search` / `acm_search`(FTS5 BM25), `markdown` 모드에서는 `patterns-index.md` 요약열을 키워드 검색해 매칭된 `patterns/P-*-*.md`만 핀포인트 열람한다(`P-00` 샘플 제외).
3. **바이패스 프리픽스**: `/스킵`, `/태스크`, `/task` 프리픽스나 단순 질의 시 지식 검색을 생략한다.
4. **패턴 기록 기준**: (a) 근본 원인을 밝혀낸 디버깅, (b) 재발했거나 재발할 수 있는 문제(환경, 인코딩, 프로세스·페이저 멈춤, 동시성, 도구 함정 등), (c) 다른 곳에서도 재사용할 수 있는 해법이나 우회책을 패턴으로 기록한다. 오타 수정, 일회성 버그, 원인을 밝히지 못한 수정, 단순 기능 추가는 기록하지 않는다.
5. **후보 판정과 제안**: `ready` 전환(`acm task update --status=ready`, `acm_task_upsert`) 시와 `acm commit` 직후 ACM이 태스크의 목적(Purpose)·수행결과(Results)·대상영역(Targets)으로 L2 후보를 표시한다(패턴: 근본 원인·재발, 수정 유형, 재사용 어휘 / ADR: 4.4절). 표시는 규칙 기반 힌트일 뿐 결정이 아니다. 3.4절·4.3절 기준으로 판정하고, 해당하면 기록 초안(제목, 증상과 근본 원인, 해법, 관련 파일 / ADR은 배경, 결정, 영향)을 완료 보고나 커밋 보고에 넣어 사용자에게 묻는다. 승인 후에만 태스크와 연결해 기록하며(`acm pattern add --tag=TSK-X`, `acm adr add --task=TSK-X`), 연결된 태스크와 다른 태스크의 변경을 요약하는 릴리스·버전 상향 태스크는 후보로 표시되지 않는다. `acm stats`(및 `acm_status`)는 마지막 패턴·ADR 기록 이후 완료 태스크가 20건 이상이면 경고하고 최근 후보를 회고 검토용으로 보여준다.
6. **사후 지식 증류 (패턴 `P-XXXXXX`)**:
   - `sqlite` 모드(`.agents/acm/config.json`, `markdownProjection: false` 기본값)에서는 검증된 범용 재사용 솔루션에 한해 `acm` CLI(`acm <cmd>` 또는 `npx -y agent-context-memory <cmd>`: `pattern add`, `search`) 또는 MCP 도구(`acm_pattern_save`, `acm_pattern_get`, `acm_search`)로만 기록·조회하고 `supersedes` 버전 체이닝을 연결한다(Markdown 패턴 파일 수기 작성 금지).
   - `markdown` 모드에서는 불변 샤딩 파일(`.agents/acm/memory/patterns/P-XXXXXX-*.md`, `acm pattern add` / `id pattern` 또는 MCP 발급; `P-00`은 양식 샘플, 기존 `P-XX` 호환)을 5줄 압축 포맷(`**Date**:`, `**Category**:`, `**Symptom & Root Cause**:`, `**Solution Pattern**:`, `**Related Files**:`)으로 작성하고 `patterns-index.md`에 1행 요약을 추가한다.

---

## 4. 거시 아키텍처 ADR 색인 기반 조건부 열람·기록 규격 (`LOG-XXXXXX`)
1. **평소 전체 조회 금지**: 착수 시 자동 힌트(3.2절) 외에는 통상 작업 중 ADR / `project-changelog.md`를 조회하지 않는다(0토큰 유지).
2. **3대 조건부 이벤트 시 최상단 색인 조회**:
   - 1) 전역 인프라/설정 수정
   - 2) 회귀 결함 역추적
   - 3) 원격 대규모 머지 직후
   - 위 조건 발생 시에만 `sqlite` 모드에서는 `acm adr list` / `acm search --kind=adr`(`npx -y agent-context-memory ...`) 또는 `acm_search`를, `markdown` 모드에서는 `.agents/acm/memory/project-changelog.md` 상단 `ADR Index Map`(1~35라인) 슬라이스 또는 키워드 검색으로 `LOG-*`를 특정해 해당 블록만 열람한다.
3. **ADR 기록 기준**: 설정 체계, 아키텍처, 저장소·디렉터리 구조, 데이터 스키마, 의존성, 공용 인터페이스(CLI, MCP, 파일 포맷)를 대안 중에서 골라 바꾼 결정만 ADR로 기록한다. 통상 기능 구현, 버그 수정, 리팩터링, 문서 수정은 `task` 계층에만 둔다.
4. **후보 신호**: `ready`·커밋 힌트는 구조·설정 어휘(아키텍처, 스키마, 마이그레이션, 저장소 구조, 의존성, 폐기, 호환성, 공용 인터페이스, 개편 등)가 대상영역(Targets)의 설정·구조 경로(`package.json`, lock 파일, `*.config.*`, CI 워크플로, 마이그레이션, 스키마 파일, 거버넌스·진입 규칙 파일)나 광범위 변경(최상위 영역 3개 이상 또는 경로 10개 이상)과 함께 나타날 때 ADR 후보로 표시한다. 경로나 광범위 변경만으로는 후보가 되지 않는다. 판정과 제안은 3.5절을 따른다.
5. **거시 ADR 기록**: `sqlite` 모드에서는 `adr add --task=TSK-X` CLI 또는 `acm_adr_add`(`relatedTaskCode`)로 기록한다(Markdown 수기 편집 금지). `markdown` 모드에서는 `ADR Index Map` 1행 추가 및 상세 최상단에 `### [LOG-XXXXXX] [YYYY-MM-DD] 제목`(`acm adr add` / `id adr` 또는 MCP 발급; `LOG-00`은 양식 샘플 전용) 블록을 Prepend한다.

---

## 5. 멀티 에이전트 동시성 및 작업 영역 격리 거버넌스
1. **작업 배타적 점유**: 복수 에이전트 환경에서 태스크 착수 시 담당자(`owner`, `- [진행 중 (Agent: ID)]`)를 명기하고 타 에이전트가 진행 중인 태스크를 간섭하지 않는다.
2. **대상 영역 상호 배타성 (Path Isolation)**: 병렬 실행 태스크 간 `Targets` 경로 중첩을 금지한다(공통 파일 수정 시 직렬 수행).
3. **원자적 단축 ID 발급**: `TSK-XXXXXX`, `P-XXXXXX`, `LOG-XXXXXX`는 수기 생성하지 말고 `acm` CLI 또는 MCP 도구로 발급한다.
4. **Git 조작 직렬화**: `.git/index.lock` 충돌 방지를 위해 스테이징 및 커밋을 직렬 수행한다.

---

## 6. 저장소 모드, 런타임 격리, 로컬 뷰어, 클라우드 동기화 및 MCP 서버
1. **로컬 우선 SQLite 기본값(순수 DB 정본) 및 레거시 폴백**:
   - Node.js >= 22.13.0 환경에서 `acm init`은 `.agents/acm/config.json`을 `sqlite`(`.agents/acm/local/memory.db`, `.gitignore` 보호) 및 `storage.markdownProjection: false` 기본값으로 초기화합니다. 신규 `sqlite` 설치 시 빈 `.agents/acm/task/`·`.agents/acm/memory/` Markdown 스캐폴딩 생성을 생략해 SQLite DB와 FTS5 BM25 인덱스를 유일한 단일 정본으로 유지합니다(기존 Markdown 자산은 무손실 자동 이관).
   - Markdown 출력이 필요할 때는 `acm export --format=md`로 내보내거나 `--markdown-projection` / `acm config set storage.markdownProjection true`로 상시 태스크 투영을 활성화합니다.
   - 구버전 Node.js 또는 `--storage=markdown` 설정에서는 `markdown` 모드로 투명하게 폴백합니다.
2. **글로벌 실행 엔진 및 비파괴 업그레이드**:
   - 호스트 프로젝트의 `.agents/acm/`(`.gitignore` 격리)에는 설정·규범·메모리 데이터만 보관하며 런타임 스크립트 복사 및 `package.json` 스크립트 주입을 수행하지 않고 글로벌 `acm` CLI(`npx -y agent-context-memory`) 및 MCP 서버로 실행합니다.
   - `acm update`는 기존 태스크·메모리·`[KEEP]` 파일·사용자 수정 규칙을 보존하면서 레거시 로컬 런타임(`v1`, `scripts/acm/`, `.agents/acm/runtime/`) 정리, 미수정 `package.json` 스크립트 제거, 미수정(`EXACT_MATCH`) 규칙 블록 재조합 및 설치된 IDE 플러그인 동기화를 수행합니다.
   - `acm config set language <en|ko>`(`--dry-run`으로 미리 보기)로 언제든 언어를 전환합니다. `config.json`이 정본이고 `meta.json`은 이를 따르며, 미수정 규칙 블록·정본 명세·DB에서 생성되는 `task.md` 투영만 다시 생성하고 메모리 레코드는 번역하지 않습니다. 실행 중인 MCP 서버와 뷰어도 재시작 없이 변경을 반영합니다.
3. **구조화 CLI, 4채널 로컬 뷰어 및 무의존성 Stdio MCP 서버 (18개 도구)**:
   - `acm` CLI(`acm <cmd>` 또는 `npx -y agent-context-memory <cmd>`: `id`, `task`, `pattern`, `adr`, `search`, `compact`, `config`, `stats`, `migrate`, `export`, `import`, `cloud`), 4채널 뷰어(`acm ui`, `acm view`, 오프라인 HTML 내보내기, IDE MCP App `acm_viewer` / `ui://acm/viewer.html`), 또는 stdio MCP 서버(`acm mcp`, `acm mcp --sync-plugin`)를 사용합니다.
   - MCP 서버는 경량 `initialize.instructions`와 `roots/list` 다중 워크스페이스 자동 전환을 지원하며 **18개 도구**를 노출합니다: `acm_status`, `acm_search`, `acm_task_list`, `acm_session_archive`, `acm_task_transcript`, `acm_task_checkpoint`, `acm_task_upsert`, `acm_task_complete`, `acm_task_reorder`, `acm_task_delete`, `acm_pattern_save`, `acm_pattern_get`, `acm_adr_add`, `acm_sync`, `acm_compact`, `acm_viewer`, `acm_viewer_data`, `acm_cloud_sync`.
   - **상태 기반 태스크 삭제 및 정리 제안**: `in_progress`·`ready` 태스크는 삭제 불가이며 `todo`·`paused`·`done` 태스크만 삭제할 수 있습니다(`acm task delete <idOrCode> [-y|--yes]`, `acm_task_delete`, 뷰어 UI/TUI). 실행 전 반드시 **"태스크 기록만 삭제되며 실제 코드 변경·Git 커밋은 원복되지 않는다"**는 고지와 함께 사용자 재확인을 거쳐야 합니다.
4. **Git Orphan 브랜치 협업 (`acm sync`), 클라우드 동기화 (`acm cloud`) 및 푸시 위생 감사 (`audit-push`)**:
   - `acm sync`는 순수 Git Plumbing(`GIT_INDEX_FILE`)을 사용해 코드 브랜치를 건드리지 않고 전용 orphan 브랜치(`acm-memory`)로 패턴·ADR·완료 태스크를 동기화합니다.
   - `acm cloud` / `acm_cloud_sync`는 멀티 PC 환경 간 SQLite/Markdown 메모리, `config.json`, 선택적 커스텀 규칙을 Secret Scrubber 보호와 함께 `github-vault`, `google-drive` 또는 `local-folder`로 동기화합니다. `google-drive`는 브라우저 OAuth(PKCE)로 인증하고 숨김 Drive `appDataFolder`(`drive.appdata` 범위)에만 저장하며, Provider 자격 증명(GitHub 토큰, Google OAuth refresh token)은 `config.json`이 아닌 사용자 수준 `credentials.json`에만 보관합니다.
   - `acm audit-push`는 충돌 마커, 임시·스크래치 파일, `.agents/acm/local/*.db*`/WAL/SHM 파일, `.acm-backup-*`, `credentials.json`, `machine.json`의 원격 유출을 차단합니다.
5. **에이전트 샌드박스**:
   - Codex `workspace-write` 같은 샌드박스는 `.agents`와 `.git`을 읽기 전용으로 막아, DB를 열거나 쓸 수 없으므로 `acm` CLI가 조회까지 실패한다. 이때는 MCP `acm_*` 도구를 사용한다. MCP 서버는 샌드박스 밖에서 실행된다.
   - `acm commit`에 해당하는 MCP 도구는 없으므로 샌드박스 밖에서 실행하도록 사용자에게 승인받는다. DB나 Git 접근이 거부된 것을 비-Git 환경으로 보거나, 이를 피하려고 태스크를 수동 완료하지 않는다.
