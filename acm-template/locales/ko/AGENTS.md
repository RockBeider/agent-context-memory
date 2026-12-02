<!-- ACM_GOVERNANCE_START -->
# Context Memory & Execution Guardrails (STRICT)
0. [활성화 가드] 본 ACM 규칙은 워크스페이스에 `.agents/acm/config.json`이 존재할 때만 적용한다. 파일이 없으면(ACM 로컬 미설치) 이 `ACM_GOVERNANCE` 블록 전체를 무시하고 `acm` 명령 실행 및 `.agents/acm/` 파일 생성을 금지하며 `# Project Execution Rules`만 정상 따른다. 사용자가 ACM 사용·설치를 문의하거나 원할 때만 `npx -y agent-context-memory init`을 안내하며 임의 자동 설치는 금지한다.
1. [3계층 메모리 & 불변 ID] L1 작업 기억(`TSK-XXXXXX`), L2 장기 패턴(`P-XXXXXX`) 및 거시 ADR(`LOG-XXXXXX`), L3 완료 보관소로 구성된다. 모든 신규 ID는 `acm` CLI 또는 MCP 도구(`crypto.randomBytes`; 기존 `TSK-{N}`/`P-XX`/`LOG-XX` 호환)로 발급하며 수기 임의 채번 및 양식 샘플(`TSK-SAMPLE`, `P-00`, `LOG-00`)의 실작업 취급을 금지한다.
2. [태스크 라이프사이클, 3요소 & 안전 삭제] 상태 전이: `todo`(`[ ]`) -> `in_progress` / `paused` -> `ready` -> `done`(`[x]`). 경미한 수정을 포함한 모든 커밋·완료 전 `ready` 상태로 갱신하고 `목적(Purpose)`, `수행결과(Results)`(핵심 파일별 5줄 이내 요약), `대상영역(Targets)`(변경 파일·폴더 경로) 3요소를 필수 기재한다. (`/태스크`, `/task` 프리픽스는 태스크 조회·등록·상태 갱신 시에만 탐색·계획서를 생략하며, 코드 구현 시 표준 실행 게이트 준수) 안전 삭제: `in_progress`/`ready` 태스크는 삭제 불가이며 `todo`/`paused`/`done`만 "태스크 기록만 삭제되며 코드 변경·Git 커밋은 원복되지 않는다"는 고지 후 사용자 재확인을 거쳐 삭제한다.
3. [실행 게이트 & 규칙 분리] 단일 `TSK` 내 세부 작업은 계획서 최초 승인 1회로 일괄 구현·검증 후 간결히 보고한다(IDE 아티팩트 지원 시 `walkthrough.md` 활용, 저장소 루트에 임시 파일 생성 금지; 다중 `TSK`만 Phase별 승인). 멀티 에이전트 작업 시 담당자 명기 및 `Targets` 중첩 금지. 프로젝트 전용 규칙은 `# Project Execution Rules` 하위에만 작성한다. `P-*` 패턴 증류·`LOG-*` ADR 기록 전 [.agents/rules/acm-task-memory-adr.md](.agents/rules/acm-task-memory-adr.md)를, 전체 규격 확인 시 [.agents/acm/ACM_GOVERNANCE.md](.agents/acm/ACM_GOVERNANCE.md)를 열람한다.
4. [저장소 & 온디맨드 검색] `.agents/acm/local/memory.db`가 유일한 단일 정본(`storage.provider: sqlite`, `markdownProjection: false`)이다. `acm` CLI(`npm run acm -- <cmd>` 또는 `node .agents/acm/runtime/acm-db-cli.cjs <cmd>`: `id`, `task`, `pattern`, `adr`, `search`, `compact`, `config`, `stats`, `sync`, `export`) 또는 MCP 도구(`acm_status`, `acm_search`, `acm_task_*`, `acm_pattern_*`, `acm_adr_add`, `acm_sync`, `acm_compact`, `acm_viewer`, `acm_cloud_sync`)만 사용하며 `acm search`/`acm_search` 온디맨드 검색을 원칙으로 한다(전체 통조회 및 Markdown 파일 수기 생성·편집 금지; 필요 시 `acm export --format=md` 또는 `acm view`/`acm ui` 활용).
5. [Git 커밋 게이트 & 격리] 계획서 승인만으로 Git 커밋을 실행하지 않으며 **사용자의 명시적 커밋 지시("커밋해", "반영해") 시에만** `npm run acm:commit`(`node .agents/acm/runtime/group-status.cjs --all`, 모노레포 상위 `.git` 지원)을 단 1회 실행해 `[커밋 대기]` 태스크를 원자 커밋·완료 이관한다. 호스트 프로젝트의 `.agents/` ACM 파일은 `.gitignore` 격리 대상이므로 Git 2차 커밋 시도를 금지한다. 푸시 전 `npm run acm:audit-push` 실행을 권장한다.
<!-- ACM_GOVERNANCE_END -->

---

# Project Execution Rules
<!-- 프로젝트 고유 실행 규칙, 코딩 표준, 비즈니스 가이드라인은 본 영역 하위에 작성합니다. -->
