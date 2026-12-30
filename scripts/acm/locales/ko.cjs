/**
 * scripts/acm/locales/ko.cjs
 *
 * Korean ('ko') message catalog for Agent Context Memory (ACM).
 */

module.exports = {
  cli: {
    scriptNotFound: '[오류] 실행 대상 스크립트를 찾을 수 없습니다: {{scriptName}}',
    execError: '[오류] 스크립트 실행 중 에러가 발생했습니다:',
    unsupportedLang: '[오류] 지원하지 않는 언어입니다: "{{lang}}". 지원 언어: en, ko',
    gitBlocked:
      '[오류] Git 저장소이지만 이 환경에서 Git 실행이 거부되어(권한 없음) 아무것도 하지 않았습니다. ' +
      'Codex workspace-write 같은 에이전트 샌드박스에서는 이 명령을 샌드박스 밖에서 실행하도록 승인받으십시오.',
    nonGitCommitSkip: '[안내] Git 환경이 아니므로 Git 커밋을 건너뜁니다.',
    nonGitCommitHint:
      '       작업 완료 후 사용자 확인을 받아 acm task complete <코드> --reason="..." --approved로 완료 처리하십시오(task-completed.md).',
    nonGitToolSkip: '[안내] Git 저장소가 아니거나 Git이 비활성화된 환경이므로 {{action}} 도구를 건너뜁니다.',
    installException: '[오류] 설치 중 예외가 발생했습니다:',
    uninstallException: '[오류] 제거 중 예외가 발생했습니다:',
    unknownCommand: '[오류] 알 수 없는 명령어: "{{command}}"\n',
    unsupportedAgent: '[오류] 지원하지 않는 에이전트입니다: "{{agent}}". 지원 값: {{supported}}',
    unsupportedStorage: '[오류] 지원하지 않는 저장소 방식입니다: "{{storage}}". 지원 방식: sqlite, markdown',
    unsupportedBackupFormat: '[오류] 지원하지 않는 백업 포맷입니다: "{{format}}". 지원 포맷: zip, tar.gz, dir',
    unsupportedBackupTarget: '[오류] 지원하지 않는 백업 저장 위치입니다: "{{target}}". 지원 위치: local, git, both',
    legacyRuntimeUpdateHint: '[ACM 안내] 이 프로젝트에 구버전 로컬 런타임이 남아 있습니다. "npx agent-context-memory update"를 실행하면 경량 글로벌 모드로 이관됩니다.',
    help: `
Agent Context Memory CLI (v{{version}})
Three-Tier Context Memory Governance & Task-Centric Engine

사용법:
  acm [명령어] [옵션]
  npx agent-context-memory [명령어] [옵션]
  또는 로컬 실행: node bin/agent-context-memory.js [명령어] [옵션]

명령어:
  hook <agent>            에이전트 hook의 세션 정보를 표준 입력으로 받아 로컬 태스크에 연결
  hook install [옵션]     세션 hook만 설치하고 소유권 기록 (--agent=claude,codex,gemini,copilot --dry-run --json)
  hook uninstall [옵션]   ACM이 설치한 세션 hook만 제거 (직접 수정한 등록은 유지)
  init [경로] [옵션]       (기본값) 지정된 경로(기본값: '.')에 Agent Context Memory 템플릿 설치
                           * 명령어 생략 시('npx agent-context-memory') 자동으로 init이 실행됩니다.
  update [경로] [옵션]     사용자 데이터 및 [보존] 파일을 유지한 채 ACM 프로젝트 설정·레거시 자산을 비파괴 업그레이드
  uninstall [경로] [옵션]  지정된 경로(기본값: '.')에서 ACM 자산 및 주입 내용 안전 롤백/제거 (별칭: remove)
  check-git               현재 환경의 Git 설치 유무 및 연동 상태 진단
  status [옵션]           작업 단위 Git 상태 점검 (group-status)
  commit [옵션]           작업 단위 개별 원자 커밋 실행 (기본값: --all)
  pull [options]          원격 변경사항 지능형 3-Way 병합 (smart-pull)
  resolve [옵션]          3-Way 충돌 정밀 하이브리드 결합 완결
  audit                   원격 브랜치 푸시 전 위생 및 정적 감사 (별칭: audit-push)
  id [task|pattern|adr]   무충돌 6자리 단축 ID 발급 (TSK-XXXXXX / P-XXXXXX / LOG-XXXXXX)
  task [하위명령]         로컬 저장소 태스크 관리 (list, add, update, complete, show, lease)
  pattern [하위명령]      지식 패턴 관리 (list, add, show, promote, delete; --global)
  adr [하위명령]          아키텍처 결정 기록(ADR) 관리 (list, add, show)
  search <검색어>         태스크·패턴·ADR 통합 검색 (--all-projects, --global, --include-global 지원)
  migrate [옵션]          sqlite <-> markdown 저장소 양방향 마이그레이션
  export [옵션]           전체 메모리 저장소 JSON, Markdown 또는 정적 HTML 내보내기
  import <파일> [옵션]    JSON 스냅샷을 메모리 저장소로 가져오기
  sync [옵션]             Git orphan 브랜치(acm-memory)와 공유 메모리 동기화
  mirror [하위명령]       외부 섀도 미러(~/.acm/mirrors/) 관리 및 복구
  cloud [하위명령]        DB·설정·선택적 커스텀 설정을 온라인 공간에 업로드/다운로드 (github-vault / google-drive / local-folder)
  compact [옵션]          오래된 완료 태스크 아카이빙, sync_log 정리 및 SQLite DB 최적화
  config [show|get|set]   보존 정책 및 저장소 설정 조회/변경 (.agents/acm/config.json)
  stats [--json]          메모리 저장소 건수, DB 용량 및 보존 정책 현황 출력
  stats --tokens [옵션]   Claude Code 세션 기록으로 ACM 토큰 오버헤드 측정
  view [옵션]             터미널 텍스트 또는 대화형 TUI(-i)로 로컬 메모리 조회
  ui [옵션]               원샷 로컬 루프백 브라우저 뷰어 실행 (http://127.0.0.1:43821)
  mcp [--print-config]    순수 stdio MCP 서버 실행 (또는 클라이언트 JSON 설정 출력)

옵션:
  -v, --version               현재 CLI 버전 출력
  -h, --help                  도움말 출력
  -f, --force                 확인 프롬프트 생략 및 강제 덮어쓰기/변조 규칙 강제 제거
  -l, --lang <en|ko>          설치/실행 언어 지정 (기본값: en)
  --lang=<en|ko>              --lang <en|ko> 와 동일
  --storage=<sqlite|markdown> 초기화 시 저장소 백엔드 지정 (Node >= 22.13 기본값: sqlite)
  --external-db[=<경로>]      (init/update) SQLite DB를 프로젝트 폴더 외부에 저장 (기본: ~/.acm/projects/<id>/memory.db)
  --markdown-projection       SQLite 모드에서 .agents/acm/task/*.md 자동 투영 활성화 (기본값: 비활성)
  --non-interactive           init/uninstall/status/pull/resolve 대화형 프롬프트 안전 생략 (ACM_NON_INTERACTIVE=1 / CI=true 감지)
  --dry-run                   실제 조작 없이 결과 미리보기
  --type=<유형>               (commit --commit=<ID> 전용) 추정 대신 쓸 커밋 유형 (feat, fix, docs, refactor, perf, test, chore 등)
  --scope=<범위>              (commit --commit=<ID> 전용) 추정 대신 쓸 커밋 범위
  --no-backup                 (uninstall 전용) .acm-backup-* 백업 생성 생략
  --purge-mirror              (uninstall 전용) 외부 섀도 미러(~/.acm/mirrors/<id>)도 함께 삭제
  --backup-format=<포맷>      (uninstall 전용) 백업 포맷: zip(기본값), tar.gz, dir
  --backup-target=<위치>      (uninstall 전용) 백업 저장 위치: local(기본값), git, both
  --backup-branch=<브랜치>    (init/uninstall) 백업용 Git orphan 브랜치 지정 (기본값: acm-backups)
  --backup-remote=<원격>      (init/uninstall) 백업 브랜치 Git 원격 지정 (기본값: origin)
  --restore-backup[=<대상>]   (init 전용) 기존 백업 복원 (latest, local, mirror, git, 파일명 또는 경로)
  --restore-mirror[=<id>]     (init 전용) 외부 섀도 미러(~/.acm/mirrors/)에서 복원
  --no-restore-backup         (init 전용) 백업/미러 탐색 및 복원 프롬프트 생략
  --mirror / --no-mirror      (init/update) 외부 섀도 미러 사용 여부 (기본값: 활성)
  --scrub / --no-scrub        (init/update/sync/mirror/cloud) 민감정보 마스킹(Secret Scrubber) 활성/비활성 지정
  --rule-file=<파일명>        규칙 파일 직접 지정 (쉼표 구분 다중 지정 가능)
  -r <파일명>                 --rule-file 의 축약형
  --agent=<에이전트>          에이전트 프로파일 직접 지정: standard, claude, gemini, cline (쉼표 구분 다중 지정)
  -a <에이전트>               --agent 의 축약형

예시:
  npx agent-context-memory
  npx agent-context-memory init --non-interactive --lang=ko --storage=sqlite --no-restore-backup
  npx agent-context-memory --force
  npx agent-context-memory init --storage=markdown
  npx agent-context-memory task list
  npx agent-context-memory search "원자 커밋"
  npx agent-context-memory mcp --print-config
  npx agent-context-memory status
  npx agent-context-memory commit
  npx agent-context-memory commit --commit=1
  npx agent-context-memory pull
  npx agent-context-memory audit
  npx agent-context-memory uninstall --dry-run
  npx agent-context-memory uninstall --non-interactive
`,
  },

  hookCli: {
    changedInstall: '[훅 설치] {{file}}',
    changedUninstall: '[훅 제거] {{file}}',
    previewInstall: '[미리보기] 훅을 설치하거나 갱신할 파일: {{file}}',
    previewUninstall: '[미리보기] 훅을 제거할 파일: {{file}}',
    adopted: '[소유권 확인] {{file}}: 이미 설치된 ACM 훅입니다. 파일 내용은 바뀌지 않습니다.',
    kept: '[유지] {{file}}: 직접 수정했거나 소유권 기록이 없는 등록은 그대로 둡니다.',
    skipped: '[건너뜀] {{file}}: 링크이거나 JSON으로 읽을 수 없어 바꾸지 않았습니다.',
    unchanged: '[변경 없음] 대상: {{agents}}',
    trust: '에이전트를 다시 시작하십시오. 프로젝트나 훅을 신뢰하도록 승인해야 할 수 있습니다.',
    codexApproved: '[Codex 훅 승인됨] {{path}} (드라이브 문자까지 같은 경로로 연 세션에서만 실행됩니다.)',
    codexChanged: '[Codex 훅 재승인 필요] 훅 내용이 바뀌었으면 이전 승인이 적용되지 않습니다.',
    codexPathMismatch: '[Codex 훅 승인 경로 다름] {{approvedPath}} 경로로만 승인되어, {{path}} 경로로 연 세션에서는 훅이 알림 없이 건너뛰어집니다.',
    codexMissing: '[Codex 훅 승인 필요] 승인 기록이 없습니다. 승인하기 전에는 Codex가 훅을 알림 없이 건너뛰어 세션이 연결되지 않습니다.',
    codexHowTo: '이 폴더를 Codex로 열어 프로젝트를 신뢰한 뒤, CLI는 /hooks, IDE 확장은 설정의 Hooks에서 ACM 훅을 승인하십시오.',
    noWorkspace: '[오류] ACM 설정({{file}})을 찾지 못했습니다. 먼저 "acm init"을 실행하십시오.',
    sqliteRequired: '[오류] 세션 훅은 SQLite 저장소에서만 동작합니다.',
    noMeta: '[오류] 설치 정보(meta.json)가 없어 소유권을 기록할 수 없습니다. 먼저 "acm update"를 실행하십시오.',
    ownershipUnreadable: '[오류] 소유권 기록을 읽거나 저장할 수 없습니다: {{file}}',
    invalidAgent: '[오류] 지원하지 않는 에이전트입니다: {{agent}} (claude, codex, gemini, copilot 중에서 지정하십시오.)',
    noAgent: '[오류] 이 프로젝트에서 사용하는 에이전트를 찾지 못했습니다. --agent=claude,codex처럼 지정하십시오.',
    unknownOption: '[오류] 알 수 없는 옵션입니다: {{option}}',
  },

  install: {
    usage: `=======================================================
  Agent Context Memory 템플릿 인스톨러
=======================================================

사용법:
  node scripts/acm/install-template.cjs [target-directory] [옵션]

옵션:
  --force, -f                 : 이미 존재하는 파일이 있을 경우 강제 덮어쓰기
  --lang=<en|ko>, -l          : 템플릿 및 CLI 언어 지정 (기본값: en)
  --storage=<sqlite|markdown> : 저장소 백엔드 선택 (Node >= 22.13 기본값: sqlite)
  --external-db[=<경로>]      : SQLite DB를 프로젝트 폴더 외부에 저장 (기본: ~/.acm/projects/<id>/memory.db)
  --markdown-projection       : SQLite 모드에서 .agents/acm/task/*.md 자동 투영 활성화 (기본값: 비활성)
  --non-interactive           : 대화형 프롬프트 생략 (기본값: en, sqlite, AGENTS.md; ACM_NON_INTERACTIVE=1 / CI=true 지원)
  --restore-backup[=<대상>]   : 기존 백업에서 복원 (latest, local, mirror, git, 파일명 또는 경로)
  --restore-mirror[=<id>]     : 외부 섀도 미러(~/.acm/mirrors/)에서 복원
  --no-restore-backup         : 백업/미러 자동 탐색 및 복원 프롬프트 건너뛰기
  --mirror / --no-mirror      : 외부 섀도 미러 사용 여부 지정 (기본값: 활성)
  --scrub / --no-scrub        : 섀도 미러 민감정보 자동 가림 여부 지정 (기본값: --no-scrub)
  --backup-branch=<이름>      : 백업용 Git orphan 브랜치 이름 재정의 (기본값: acm-backups)
  --backup-remote=<이름>      : 백업용 Git 원격 저장소 재정의 (기본값: origin)
  --rule-file=<파일명>        : 규칙을 적용할 대상 파일 직접 지정 (쉼표 구분 다중 지정 가능)
  -r <파일명>                 : --rule-file 의 축약형
  --agent=<에이전트>          : 에이전트 프로파일 직접 지정 (standard, claude, gemini, cline)
  -a <에이전트>               : --agent 의 축약형

예시:
  node scripts/acm/install-template.cjs .
  node scripts/acm/install-template.cjs D:/work/new-project --lang=ko
  node scripts/acm/install-template.cjs ./my-app --storage=markdown
  node scripts/acm/install-template.cjs ./my-app --rule-file=CLAUDE.md
  node scripts/acm/install-template.cjs ./my-app --force
`,
    missingTemplateDir: '[오류] 템플릿 소스 디렉터리가 존재하지 않습니다: {{dir}}',
    intro: 'Agent Context Memory (ACM) 설치 및 초기화',
    langPromptMessage: 'Select language / 언어를 선택하세요:',
    langOptionEnLabel: 'English (Default)',
    langOptionEnHint: 'Recommended default for AI coding agents & lower token usage',
    langOptionKoLabel: '한국어 (Korean)',
    langOptionKoHint: '한국어 거버넌스 문서 및 CLI 출력',
    langPromptFallback: '  Select language / 언어를 선택하세요 [1: English (Default), 2: 한국어 (Korean)] (default: 1): ',
    langSelected: '선택된 언어: {{label}}',
    storagePromptMessage: '기본 메모리 저장소 백엔드를 선택하세요:',
    storageOptionSqliteLabel: '로컬 SQLite DB (권장)',
    storageOptionSqliteHint: '내장 node:sqlite + FTS5 BM25 검색 (.agents/acm/local/memory.db), 추후 온라인 동기화 확장 지원',
    storageOptionMarkdownLabel: '레거시 Markdown 파일',
    storageOptionMarkdownHint: '기존 파일 기반 .agents/ 마크다운 거버넌스 (구버전 Node.js 호환)',
    storagePromptFallback: '  저장소 백엔드를 선택하세요 [1: 로컬 SQLite DB (권장), 2: 레거시 Markdown] (기본값: 1): ',
    storageSelected: '선택된 저장소: {{label}}',
    storageFallbackMarkdownWarn: '  [안내] 내장 node:sqlite는 Node.js >= 22.13.0이 필요합니다(현재: {{version}}). markdown 모드로 폴백합니다.',
    storageMigrated: '  [이관] 기존 Markdown 데이터를 SQLite DB로 자동 적재했습니다 (태스크: {{tasks}}, 완료: {{completedTasks}}, 패턴: {{patterns}}, ADR: {{adrs}}).',
    externalDbMarkdownConflict: '[오류] --external-db 옵션은 --storage=markdown과 함께 사용할 수 없습니다. 외부 DB 경로를 사용하려면 SQLite 저장소를 선택하십시오.',
    externalDbConfigured: '  [외부 DB] 프로젝트 외부 경로에 SQLite 저장소를 설정했습니다: {{path}}',
    externalDbReconnected: '  [외부 DB] 기존 외부 SQLite 데이터베이스에 다시 연결했습니다: {{path}}',
    externalDbMigrated: '  [외부 DB] SQLite 데이터베이스를 이관했습니다 {{from}} -> {{to}} (태스크={{tasks}}, 패턴={{patterns}}, ADR={{adrs}}).',
    backupPromptMessage: '기존 ACM 백업이 감지되었습니다. 복원하시겠습니까?',
    backupOptionRestoreLabel: '{{name}} 복원',
    backupOptionRestoreHint: '{{source}} | {{format}} | {{size}} | {{date}}',
    backupOptionFreshLabel: '신규 설치 (백업 무시)',
    backupOptionFreshHint: '이전 메모리를 복원하지 않고 새 템플릿으로 설치합니다',
    backupPromptFallback: '  기존 백업이 발견되었습니다:\n{{list}}\n  복원할 백업을 선택하세요 [1-{{count}}] (신규 설치: 0, 기본값: 1): ',
    backupSourceLocal: '로컬',
    backupSourceMirror: '외부 섀도 미러 (~/.acm/mirrors)',
    backupSourceGit: 'Git: {{branch}}',
    backupSelected: '선택된 복원 백업: {{name}} ({{source}})',
    backupRestored: '  [복원] {{name}} ({{source}})에서 {{count}}개 파일을 복원했습니다.',
    mirrorRestored: '  [미러 복원] 외부 섀도 미러({{projectId}})에서 복원 완료: 태스크={{tasks}}, 패턴={{patterns}}, ADR={{adrs}}.',
    mirrorSeeded: '  [미러 시딩] 최초 외부 섀도 미러 생성 완료 ({{projectId}}) -> {{dir}}',
    backupDetectedHint: '  [안내] ACM 백업 {{count}}건이 감지되었습니다 (최신: {{name}}, {{source}}). 복원하려면 --restore-backup 옵션을 함께 실행하세요.',
    backupNotFound: '지정한 복원 대상 백업을 찾을 수 없습니다: "{{spec}}"',
    backupInvalid: '유효하지 않거나 손상된 백업 "{{name}}": {{detail}}',
    summaryBackupRestored: '백업 복원 완료: {{name}} ({{source}}, {{count}}개 파일)',
    summaryMirrorRestored: '섀도 미러 복원 완료: {{projectId}} (태스크={{tasks}}, 패턴={{patterns}}, ADR={{adrs}})',
    targetAndMode: '대상 경로: {{targetDir}}\n모드: {{mode}}',
    modeForce: '강제 덮어쓰기 (--force)',
    modeSafe: '안전 보존 모드',
    gitEnabled: '{{version}} 감지됨 (Git 저장소 연동 활성화)',
    gitNonRepo: '{{version}} 감지됨 (비-Git 프로젝트: Git 연계 기능은 제한 모드로 동작)',
    gitMissing: 'Git이 감지되지 않았습니다 (비-Git 메모리 거버넌스 모드로 초기화)',
    gitDenied: 'Git 실행이 거부되었습니다(권한 없음). Git 저장소라면 샌드박스 밖에서 `acm init`을 다시 실행해 주십시오.',
    cancelled: '설치가 사용자에 의해 취소되었습니다.',
    cancelledCli: '\n[취소] 설치가 사용자에 의해 취소되었습니다.\n',
    specifiedRuleFiles: '지정된 규칙 파일: {{files}}',
    specifiedAgents: '지정된 에이전트 프로파일: {{agents}} -> {{files}}',
    detectedRuleFiles: '기존 AI 에이전트 규칙 파일 {{count}}건 자동 감지: {{files}}',
    detectedSingleAgent: '프로젝트 AI 에이전트 감지({{agents}}) -> {{files}} 에 포인터 적용',
    detectedRuntimeAgent: '실행 중인 AI 에이전트 감지({{agents}}) -> {{files}} 에 포인터 적용',
    detectedUnionAgents: '실행 에이전트와 프로젝트 신호가 달라 모두 적용({{agents}}) -> {{files}}',
    bridgeFilesPlanned: 'AGENTS.md를 읽지 않는 에이전트용 한 줄 @AGENTS.md 임포트 브리지: {{files}}',
    detectedMultipleAgents: '복수 AI 에이전트 환경 감지({{files}}) — 적용 대상을 선택하세요.',
    detectionUnreadable: '프로젝트 디렉터리를 탐색할 수 없어 적용 대상을 직접 선택합니다.',
    spinnerStart: '템플릿 파일 복제 및 거버넌스 규칙 동기화 중...',
    spinnerStop: '템플릿 자산 및 거버넌스 동기화 완료',
    summary:
      '템플릿 복제: 신규 {{created}}건 / 덮어씀 {{overwritten}}건 / 보존 {{skipped}}건' +
      '\n규칙 주입 대상: {{files}}' +
      '\npackage.json 스크립트 추가: {{addedCount}}건',
    summaryStorage: '저장소 백엔드: {{storage}} (.agents/acm/config.json)',
    nextStepsTitle: '다음 단계 가이드',
    outro: 'Agent Context Memory 설치가 완료되었습니다.',
    bannerStart: '  Agent Context Memory 설치 및 초기화 시작',
    bannerSource: '  출처 자산 : {{dir}}',
    bannerTarget: '  대상 경로 : {{dir}}',
    bannerLang: '  적용 언어 : {{lang}}',
    bannerStorage: '  저장소    : {{storage}}',
    bannerMode: '  옵션      : {{mode}}',
    bannerAgent: '  에이전트  : {{agent}} (명시적 지정)',
    bannerRule: '  규칙 대상 : {{ruleFile}} (명시적 지정)',
    bannerComplete: '  Agent Context Memory 설치가 완료되었습니다.',
    nextStepsHeading: '다음 단계 가이드:',
    step1Scan: '[1/3] AI 에이전트 규칙 파일 대상 스캔 및 결정 중...',
    step2Copy: '\n[2/3] 템플릿 시스템 파일 복제 중...',
    step2Stats: '  -> 복제 결과: 신규 {{created}}건 / 덮어씀 {{overwritten}}건 / 보존 {{skipped}}건\n',
    step3Rules: '[3/3] AI 에이전트 규칙 파일 동기화 중...',
    copyKeep: '  [보존] {{file}} (기존 파일 존재)',
    copyOverwrite: '  [덮어씀] {{file}}',
    copyCreate: '  [생성] {{file}}',
    hooksCreated: '  [생성] {{file}} (ACM 훅 등록 완료: {{keys}})',
    hooksMerged: '  [병합] {{file}} (기존 호스트 훅 보존, ACM 키 동기화: {{keys}})',
    hooksKept: '  [보존] {{file}} (ACM 훅이 이미 등록되어 있음)',
    hooksParseError: '  [경고] 기존 {{file}} 파일을 JSON 객체로 파싱할 수 없어 원본을 변경하지 않고 보존합니다.',
    pkgPostinstallSkip: '\n[추가 연동 1/2] postinstall 환경: 호스트 package.json 보호를 위해 스크립트 주입은 "npx agent-context-memory init" 실행 시 수행됩니다.',
    pkgSyncStart: '\n[추가 연동 1/2] 대상 package.json 스크립트 설정 중...',
    pkgParseWarn: '  [경고] 기존 package.json 파싱 실패. 스크립트 주입을 건너뜁니다.',
    pkgSynced: '  -> package.json 내 acm:* 스크립트 {{count}}개 항목 동기화 완료.',
    pkgMigrated: '  -> package.json 내 기존 scripts/acm/ 스크립트 {{count}}개를 .agents/acm/runtime/ 경로로 전환 완료.',
    legacyV2Migrated: '  [이관] 기존 scripts/acm/ 런타임({{count}}개 파일)을 격리된 .agents/acm/runtime/ 경로로 이관했습니다.',
    legacyV2GitTrackedHint: '  [안내] 기존 scripts/acm/ 하위 {{count}}개 파일이 Git에 추적되고 있었습니다. "git rm -r --cached scripts/acm" 또는 삭제 커밋으로 추적을 해제하세요.',
    legacyV2McpHint: '  [안내] IDE MCP 설정이 scripts/acm/mcp-server.cjs를 직접 가리키는 경우 .agents/acm/runtime/mcp-server.cjs로 갱신하세요 (npx 방식은 수정 불필요).',
    postinstallLegacyScriptsNotice: '  [안내] 호스트 package.json이 기존 scripts/acm/을 참조 중이므로 postinstall 중에는 기존 경로를 유지합니다. "npx agent-context-memory update"를 실행하면 .agents/acm/runtime/로 완전 전환됩니다.',
    gitignoreGitDetected: '\n[추가 연동 2/2] Git 환경 감지: .gitignore 동기화 중...',
    gitignoreNoGit: '\n[추가 연동 2/2] Git을 실행할 수 없어 .gitignore 동기화를 건너뜁니다.',
    gitignoreNonRepo: '\n[추가 연동 2/2] Git 저장소가 아니므로 .gitignore 동기화를 건너뜁니다.',
    gitignoreCreated: '  [생성] .gitignore ({{entries}} 등록 완료)',
    gitignorePreserved: '  [보존] .gitignore (이미 {{entries}} 항목 등록됨)',
    gitignoreAppended: '  [동기화] .gitignore ({{entries}} 등록 추가)',
    nextCd: '대상 프로젝트 이동: cd "{{dir}}"',
    nextTask: '작업 기억 정본 확인: .agents/acm/task/task.md',
    nextDbTip: '로컬 메모리 DB 관리: acm task list / acm search "<검색어>" (Markdown 내보내기: acm export --format=md)',
    nextRules: '거버넌스 규칙 점검: {{files}} 및 .agents/acm/ACM_GOVERNANCE.md',
    nextGitStatus: '작업 단위 커밋 상태 확인: acm status',
    nextNoGitNote: '[주의] Git을 실행할 수 없어 Git 커밋 도구는 제한 모드입니다.',
    nextNonRepoNote: '[주의] Git 저장소가 아니므로 Git 커밋 도구는 제한 모드입니다. 사용하려면 `git init`을 실행하세요.',
    postinstallStart: '\n[ACM postinstall] 호스트 프로젝트 감지에 따른 자동 초기화를 시작합니다...',
    postinstallWarn: '[ACM postinstall 경고] 자동 초기화 중 예외가 발생하여 건너뜁니다: {{message}}',
    postinstallUpgradeStart: '\n[ACM postinstall] 호스트 ACM 런타임 비파괴 자동 업그레이드를 시작합니다 ({{from}} -> {{to}})...',
    postinstallUpgradeDone: '[ACM postinstall] 런타임 업그레이드 완료: 갱신 {{overwritten}}건 / 신규 {{created}}건 / 보존 {{skipped}}건.',
    updateStart: '[ACM 업데이트] {{dir}} 프로젝트 ACM 설정 업그레이드 중 ({{from}} -> {{to}})...',
    updateDone: '[ACM 업데이트] v{{to}} (글로벌 엔진 모드) 업그레이드 완료: 구 런타임 {{removedRuntime}}건 정리 / 구 스크립트 {{removedScripts}}건 제거 / 보존 {{skipped}}건.',
    updateNotInitialized: '[오류] {{dir}} 경로에 ACM이 초기화되어 있지 않습니다 ("npx agent-context-memory init"을 먼저 실행하세요).',
    updateException: '[오류] 런타임 업그레이드 중 예외가 발생했습니다:',
    selfRepoBlocked: '[차단] {{dir}} 경로는 agent-context-memory 소스 저장소 자체(scripts/acm/이 단일 정본)입니다. 정본 소스 보호를 위해 init/update 실행을 차단합니다. 세션 hook만 설치하려면 "acm hook install"을 실행하십시오.',
    updateCancelled: '[취소] ACM 업데이트를 취소했습니다. 기존 프로젝트 파일은 그대로 유지됩니다.',
    mirrorPromptMessage: '외부 섀도 미러 백업 정책(~/.acm/mirrors/)을 선택하세요:',
    mirrorOptionRawLabel: '외부 미러 자동 백업 사용 - 원문 그대로 보관 (권장)',
    mirrorOptionRawHint: '폴더 삭제 시 100% 원문 복구 및 전 프로젝트 통합 검색 지원',
    mirrorOptionScrubLabel: '외부 미러 자동 백업 사용 - 비밀번호·API 키 자동 가림',
    mirrorOptionScrubHint: '미러 사본에서 인증 키 문자열을 자동 마스킹',
    mirrorOptionDisabledLabel: '외부 미러 사용 안 함',
    mirrorOptionDisabledHint: '현재 프로젝트 폴더 내부에만 메모리 저장',
    mirrorPromptFallback: '\n[ACM 업데이트] 외부 섀도 미러 백업 정책 (~/.acm/mirrors/):\n  1) 사용 - 원문 그대로 보관 (권장)\n  2) 사용 - 비밀번호·API 키 자동 가림\n  3) 외부 미러 사용 안 함\n선택 [1-3, 기본값 1]: ',
    updateCleanupPreviewHeader: '\n[ACM 업데이트] 구버전 로컬 런타임 이관 요약 (기존 데이터 및 [보존] 파일은 100% 유지됩니다):',
    updateCleanupPreviewRuntime: '  - 구 로컬 복사 런타임 파일 정리 : {{count}}개 파일',
    updateCleanupPreviewPkg: '  - package.json 내 미수정 구 스크립트 정리 : {{keys}}',
    updateCleanupPreviewMcp: '  - 로컬 경로 MCP/Hook 설정 글로벌(npx) 자동 전환 : {{files}}',
    updateCleanupPreviewV1: '  - 초기 v1 .agents/ 구조를 .agents/acm/ 구조로 승격 이관',
    updateCleanupConfirmMessage: '위 레거시 정리 및 글로벌 모드 전환을 일괄 적용할까요?',
    updateCleanupConfirmFallback: '위 레거시 정리 및 글로벌 모드 전환을 일괄 적용할까요? [Y/n]: ',
    legacyRuntimePruned: '  [정리] .agents/acm/runtime/ 하위 구 로컬 런타임 파일 {{count}}개를 제거했습니다.',
    legacyPkgPruned: '  [정리] package.json 내 미수정 구 ACM 스크립트 {{count}}개를 제거했습니다.',
    localMcpMigrated: '  [전환] {{file}} 내 로컬 런타임 참조를 표준 글로벌/npx 명령으로 전환했습니다 (백업 생성됨).',
    customRuleLegacyPathHint: '  [안내] 사용자 수정 규칙 파일 {{file}} ({{line}}행)에 구 로컬 런타임 경로 참조가 남아 있습니다. "acm <cmd>" 형식으로 변경을 권장합니다.',
    v1Promoted: '  [이관] 초기 v1 .agents/ 메모리 자산을 격리된 .agents/acm/ 경로로 승격 이관했습니다.',
  },

  uninstall: {
    usage: `=======================================================
  Agent Context Memory 템플릿 언인스톨러 (Uninstall)
=======================================================

사용법:
  node .agents/acm/runtime/uninstall-template.cjs [target-directory] [옵션]

옵션:
  --dry-run                : 실제 삭제 없이 제거 대상 시뮬레이션 출력
  --non-interactive        : 프롬프트 안전 생략 (기본 백업 수행 및 수정된 규칙 블록 보존)
  --force, -f              : 대화형 확인 프롬프트 생략 및 수정된 규칙 블록까지 강제 제거
  --no-backup              : .acm-backup-* 백업 생성 건너뛰기
  --purge-mirror           : 외부 섀도 미러(~/.acm/mirrors/<projectId>/)도 함께 삭제
  --backup-format=<포맷>   : 백업 포맷: zip(기본값), tar.gz, dir
  --backup-target=<위치>   : 백업 저장 위치: local(기본값), git, both
  --backup-branch=<이름>   : 백업용 Git orphan 브랜치 이름 (기본값: acm-backups)
  --backup-remote=<이름>   : 백업 브랜치 푸시용 원격 저장소 이름 (기본값: origin)
  --lang=<en|ko>, -l       : 출력 언어 지정
  --rule-file=<파일명>     : 규칙을 제거할 대상 파일 직접 지정 (쉼표 구분 다중 지정 가능)
  -r <파일명>              : --rule-file 의 축약형

예시:
  node scripts/acm/uninstall-template.cjs .
  node scripts/acm/uninstall-template.cjs ./my-app --dry-run
  node scripts/acm/uninstall-template.cjs ./my-app --non-interactive
  node scripts/acm/uninstall-template.cjs ./my-app --force
  node scripts/acm/uninstall-template.cjs ./my-app --force --backup-target=both --backup-format=tar.gz
`,
    bannerTitle: '  Agent Context Memory 제거(Uninstall) 및 롤백 시작',
    selfRepoBlocked: '[차단] {{dir}} 경로는 agent-context-memory 소스 저장소 자체입니다. 정본 저장소 자산 보호를 위해 uninstall 실행을 차단합니다. 세션 hook만 제거하려면 "acm hook uninstall"을 실행하십시오.',
    bannerTarget: '  대상 경로 : {{dir}}',
    bannerMode: '  실행 모드 : {{mode}}',
    modeDryRun: '시뮬레이션 모드 (--dry-run)',
    modeExecute: '실제 삭제 모드',
    bannerBackup: '  백업 정책 : {{backup}}',
    backupSkip: '백업 생략 (--no-backup)',
    backupActive: '안전 백업 활성화',
    backupActiveFormat: '활성화 (포맷={{format}}, 위치={{target}})',
    confirmPrompt: '\n정말 대상 프로젝트에서 Agent Context Memory를 제거하시겠습니까? (y/N): ',
    backupConfirmPrompt: '제거 전 ACM 데이터(.agents/acm)를 백업하시겠습니까?',
    backupConfirmFallback: '제거 전 ACM 데이터를 백업하시겠습니까? (Y/n): ',
    backupTargetPrompt: '백업을 저장할 위치를 선택하세요:',
    backupTargetLocalLabel: '로컬 프로젝트 아카이브 (.acm-backup-*)',
    backupTargetLocalHint: '프로젝트 루트에 압축 아카이브 파일로 백업',
    backupTargetGitLabel: 'Git orphan 브랜치 ({{branch}})',
    backupTargetGitHint: '격리 브랜치 {{branch}}에 스냅샷 커밋 저장 (원격 존재 시 자동 푸시)',
    backupTargetBothLabel: '둘 다 (Local + Git {{branch}})',
    backupTargetBothHint: '로컬 아카이브 생성과 Git 브랜치 {{branch}} 업로드를 함께 수행',
    backupTargetFallback: '백업 저장 위치 선택 [1: Local (기본값), 2: Git ({{branch}}), 3: Both]: ',
    gitBackupRequiresRepo: 'Git 백업(--backup-target=git|both)은 초기화된 Git 저장소에서만 사용할 수 있습니다.',
    invalidBackupRef: '유효하지 않은 Git 브랜치 또는 원격 이름입니다: "{{ref}}"',
    cancelled: '\n[취소] 사용자에 의해 제거 작업이 중단되었습니다.\n',
    step1: '\n[1/5] ACM 소유 디렉터리 검사 및 제거 중...',
    dirMissing: '  [미존재 건너뜀] {{path}}',
    dryBackup: '  [미리보기] 백업 디렉터리 생성 예정: {{backupDir}}',
    dryBackupArchive: '  [미리보기] 백업 아카이브({{format}}) 생성 예정: {{backupFile}}',
    dryBackupGit: '  [미리보기] Git 브랜치 {{branch}}(원격: {{remote}})에 백업 아카이브({{format}}) 저장 예정: {{backupFile}}',
    backupDone: '  [백업 완료] {{src}} -> {{dest}}',
    backupArchiveDone: '  [백업 완료] {{format}} 아카이브 생성: {{file}} ({{size}})',
    backupGitDone: '  [Git 백업 완료] {{branch}} 브랜치에 {{file}} 저장 (커밋: {{sha}})',
    backupGitPushWarn: '  [경고] 로컬 Git 백업 커밋은 완료되었으나 원격 "{{remote}}" 푸시에 실패했습니다: {{detail}}',
    dryDirDelete: '  [미리보기] 디렉터리 전체 삭제 예정: {{path}}',
    dirDeleted: '  [디렉터리 삭제] {{path}}',
    step2: '\n[2/5] ACM 배포 개별 파일 선별 삭제 중...',
    dryFileDelete: '  [미리보기] 파일 삭제 예정: {{path}}',
    fileDeleted: '  [파일 삭제] {{path}}',
    fileSkippedProtected: '  [보호 파일 보존] {{path}} (설치 전부터 존재하던 파일 보호)',
    dryFileSkippedProtected: '  [미리보기 보존] {{path}} (설치 전부터 존재하던 파일 보호)',
    hooksMissing: '  [건너뜀] {{file}} (파일 미존재)',
    hooksParseError: '  [경고] {{file}} 파일을 JSON 객체로 파싱할 수 없어 원본을 변경하지 않고 보존합니다.',
    hooksNoKeys: '  [보존] {{file}} (ACM 훅 키가 없어 원본 유지)',
    dryHooksDelete: '  [미리보기] {{file}} 삭제 예정 (ACM이 생성했고 잔여 키 없음)',
    dryHooksClean: '  [미리보기] {{file}}에서 ACM 훅 키 [{{keys}}] 제거 예정 (호스트 훅 보존)',
    dryHooksKeepEmpty: '  [미리보기] {{file}}에서 ACM 훅 키 제거 후 기존 빈 호스트 파일 보존 예정',
    hooksDeleted: '  [파일 삭제] {{file}} (ACM이 생성했고 잔여 키 없음)',
    hooksCleaned: '  [키 제거] {{file}}에서 ACM 훅 키 [{{keys}}] 제거 완료 (호스트 훅 보존)',
    hooksKeptEmpty: '  [보존] {{file}}에서 ACM 훅 키 제거 후 사전 존재 호스트 파일 보존',
    emptyDirCleaned: '  [빈 디렉터리 정리] {{dir}}',
    userFilesPreserved: '  [사용자 파일 보존] {{dir}} (잔존 파일 {{count}}개 보존)',
    step3: '\n[3/5] package.json 스크립트 원복 중...',
    pkgMissing: '  [건너뜀] package.json 파일 미존재',
    pkgParseWarn: '  [경고] package.json 파싱 실패로 스크립트 원복을 건너뜁니다.',
    pkgNoScripts: '  [건너뜀] scripts 필드 없음',
    dryScriptRemove: '  [미리보기] 스크립트 제거 예정: "{{key}}"',
    scriptRemoved: '  [스크립트 제거] "{{key}}": "{{cmd}}"',
    scriptModifiedKeep: '  [수정본 보존] "{{key}}" 명령어가 사용자에 의해 변경되어 있어 보존합니다.',
    pkgReverted: '  -> package.json 내 ACM 스크립트 {{count}}개 항목 원복 완료.',
    step4: '\n[4/5] .gitignore 무시 규칙 원복 중...',
    gitignoreMissing: '  [건너뜀] .gitignore 파일 미존재',
    dryGitignoreKeepEmpty: '  [미리보기] .gitignore (기존 사용자 파일 유지, ACM 엔트리만 제거 예정)',
    dryGitignoreDelete: '  [미리보기] .gitignore (ACM 외 내용 없어 파일 삭제 예정)',
    dryGitignoreRemoveEntries: '  [미리보기] .gitignore 내 .agent 엔트리 제거 예정',
    gitignoreKeptEmpty: '  [보존] .gitignore (기존 사용자 파일 유지, ACM 엔트리만 제거)',
    gitignoreDeleted: '  [파일 삭제] .gitignore (ACM 엔트리 외 내용이 없어 파일 삭제)',
    gitignoreStripped: '  [엔트리 제거] .gitignore 내 .agent 엔트리 절제 완료',
    gitignoreNone: '  [보존] .gitignore 내 ACM 관련 엔트리가 발견되지 않음',
    step5: '\n[5/5] AI 에이전트 규칙 파일 거버넌스 룰 절삭 중...',
    dryRuleMatch: '  [미리보기] {{file}} (거버넌스 블록 일치 -> 절삭 예정)',
    dryRuleModified: '  [미리보기 경고] {{file}} (거버넌스 블록 수정 감지 -> 사용자 확인 대상)',
    ruleRemovedFile: '  [규칙 파일 삭제] {{file}} (거버넌스 제거 후 빈 파일 정리)',
    ruleCleaned: '  [규칙 블록 절삭] {{file}} (거버넌스 제거 및 사용자 프롬프트 보존)',
    rulePreserved: '  [규칙 보존] {{file}} ({{detail}})',
    bridgeRemoved: '  [규칙 파일 삭제] {{file}} (ACM이 만든 @AGENTS.md 임포트 브리지)',
    bridgePreserved: '  [규칙 보존] {{file}} (설치 후 수정된 임포트 브리지; 필요 없으면 직접 삭제하세요)',
    dryBridgeRemove: '  [미리보기] {{file}} (수정되지 않은 ACM 임포트 브리지 -> 삭제 예정)',
    dryBridgePreserve: '  [미리보기] {{file}} (수정된 임포트 브리지 -> 보존 예정)',
    doneDryRun1: '  [완료] 시뮬레이션(Dry-run) 검사가 완료되었습니다.',
    doneDryRun2: '  실제 파일은 변경되지 않았습니다.',
    doneReal: '  Agent Context Memory 제거 및 롤백이 완료되었습니다.',
    backupListHeader: '보관된 백업 목록:',
    purgeMirrorPrompt: '외부 섀도 미러({{projectId}}, {{dir}})도 함께 삭제하시겠습니까?',
    purgeMirrorFallback: '외부 섀도 미러({{projectId}}, {{dir}})도 함께 삭제하시겠습니까? (y/N): ',
    dryMirrorPurge: '  [미리보기] 외부 섀도 미러 삭제 예정: {{projectId}} ({{dir}})',
    mirrorPurged: '  [미러 삭제] 외부 섀도 미러를 영구 삭제했습니다: {{projectId}} ({{dir}})',
    mirrorPreserved: '  [미러 보존] 외부 섀도 미러를 보존했습니다: {{projectId}} ({{dir}}). 복원: `acm init --restore-mirror` / 삭제: `--purge-mirror`',
    mirrorNotFound: '  [미러 안내] 이 프로젝트에 해당하는 외부 섀도 미러가 없습니다.',
  },

  rules: {
    optAgentsHint: '표준 공통 진입 규칙 (Antigravity, Codex, Cursor, Windsurf, Copilot 공통)',
    optClaudeHint: 'Claude Code 전용 진입 파일',
    optClaudeLocalHint: 'Claude Code 로컬 전용 (.gitignore 격리)',
    optGeminiHint: 'Gemini CLI 전용 진입 파일',
    optAntigravityLocalHint: 'Antigravity 로컬 전용 규칙 (.gitignore 격리, always_on)',
    optCursorMdcHint: 'Cursor IDE 전용 규칙 (.mdc frontmatter)',
    optCursorHint: 'Cursor IDE 구형식',
    optWindsurfRulesHint: 'Windsurf 전용 규칙 (.windsurf/rules/)',
    optWindsurfHint: 'Windsurf 구형식',
    optCopilotHint: 'GitHub Copilot 전용 진입 파일',
    optClineHint: 'Cline / Roo Code 전용 진입 파일',
    optCustomLabel: '직접 입력 (기타 규칙 파일명)',
    optCustomHint: '예: .github/copilot-instructions.md',
    detailNotExists: '파일이 존재하지 않음',
    detailNoMarker: 'ACM 거버넌스 마커 미존재',
    driftWarn: '\n  [경고] "{{file}}" 내 ACM 거버넌스 블록 내용이 원본과 다르게 수정되어 있습니다.',
    driftPrompt: '  -> 변경된 거버넌스 블록을 그래도 삭제하시겠습니까? (y/N): ',
    driftPreservedUser: '  [보존] 사용자 확인에 따라 "{{file}}" 내 수정된 거버넌스 블록을 보존합니다.',
    detailUserDeclined: '사용자가 삭제 거부함',
    driftPreservedNonInteractive: '  [보존] 비대화형 세션에서 수정된 거버넌스 블록이 감지되어 안전하게 보존합니다. (강제 삭제: --force)',
    detailNonInteractiveSafe: '비대화형 세션 안전 보존',
    detailRemovedEmpty: '거버넌스 외 내용이 없어 파일 삭제됨',
    detailCleaned: '거버넌스 블록 제거 및 사용자 내용 보존',
    fallbackNoRules: '\n  [안내] 대상 프로젝트에서 기존 AI 에이전트 규칙 파일이 감지되지 않았습니다.',
    fallbackMultiple: '\n  [안내] 복수의 AI 에이전트 환경({{files}})이 감지되었습니다. 적용할 규칙 파일을 확인하세요:',
    fallbackUnreadable: '\n  [안내] 프로젝트 디렉터리를 탐색할 수 없습니다({{error}}). 적용할 규칙 파일을 선택하세요:',
    fallbackExamples: '  대표 에이전트 예시: Claude(CLAUDE.md), Gemini(GEMINI.md), Cline(.clinerules), 표준(AGENTS.md)',
    fallbackPrompt: '  -> 사용할 규칙 파일명을 입력하세요 (기본값: AGENTS.md, 쉼표 구분 다중 지정 가능): ',
    clackNoRules: '대상 프로젝트에서 기존 AI 에이전트 규칙 파일이 감지되지 않았습니다.',
    clackMultipleDetected: '복수의 AI 에이전트 환경({{files}})이 감지되었습니다. .agents/acm/ACM_GOVERNANCE.md 열람 규칙을 추가할 파일을 선택하세요:',
    clackUnreadable: '프로젝트 파일을 자동 탐색할 수 없습니다({{error}}). .agents/acm/ACM_GOVERNANCE.md 열람 규칙을 추가할 파일을 선택하세요:',
    clackHostDetected: '프로젝트 규칙 파일은 없지만 호스트 설치 흔적에서 {{agents}}이(가) 확인됩니다. .agents/acm/ACM_GOVERNANCE.md 열람 규칙을 추가할 파일을 선택하세요:',
    clackSelectPrompt: '사용할 AI 에이전트 규칙 파일을 선택하세요 (↑/↓ 이동, Space 선택, Enter 확인):',
    clackCustomPrompt: '직접 추가할 규칙 파일명을 입력하세요 (쉼표 구분 다중 지정 가능):',
    clackCustomRequired: '최소 1개 이상의 파일명을 입력해야 합니다.',
    autoScanDetected: '  [자동 스캔] 대상 AI 에이전트 규칙 파일 {{count}}건 감지: {{files}}',
    autoScanRuntime: '  [자동 스캔] 실행 중인 AI 에이전트 감지({{signals}}).',
    autoScanUnion: '  [자동 스캔] 실행 에이전트({{runtime}})와 프로젝트 신호({{project}})가 달라 모두 적용합니다.',
    autoScanBridges: '  [자동 스캔] AGENTS.md를 읽지 않는 에이전트용 한 줄 @AGENTS.md 임포트 브리지: {{files}}',
    hostHint: '  [힌트] 호스트 설치 흔적에서 {{agents}}이(가) 확인됩니다. 적용하려면 --agent=<ids>로 지정하세요.',
    autoFallbackDefault: '  [자동 폴백] 감지된 에이전트 환경이 없어 AGENTS.md에 열람 포인터를 적용합니다.',
    autoFallbackMultiple: '  [자동 폴백] 비대화형 환경에서 복수 에이전트({{files}})가 감지되어 안전을 위해 AGENTS.md에 포인터를 적용합니다 (--agent 또는 --rule-file로 명시 가능).',
    autoFallbackUnreadable: '  [자동 폴백] 비대화형 환경에서 디렉터리를 탐색할 수 없어 AGENTS.md에 열람 포인터를 적용합니다.',
    ruleCreated: '  [규칙 생성] {{file}} (Agent Context Memory 거버넌스 주입)',
    ruleSynced: '  [규칙 동기화] {{file}} (기존 내용 보존 및 거버넌스 갱신)',
    bridgeCreated: '  [브리지 생성] {{file}} (한 줄 @AGENTS.md 임포트; 포인터는 AGENTS.md에만 둠)',
    pointerDeduped: '  [중복 제거] {{file}} (AGENTS.md를 이미 임포트하므로 중복 포인터 제거)',
    langDriftWarn: '[경고] 규칙 파일 언어가 config.json(language: {{lang}})과 다릅니다:',
    langDriftItem: '{{file}} ({{part}}): {{lang}}',
    langDriftPart_pointer: '진입 포인터',
    langDriftPart_governance: '상단 규칙 블록',
    langDriftPart_spec: '하단 Canonical Spec',
    langDriftPart_meta: 'language 항목',
    langDriftFix: '  동기화: {{command}} (또는 `acm update`)',
  },

  checkGit: {
    repoActive: '[환경 점검] {{version}} 감지됨 (Git 저장소 연동 활성화)',
    nonRepo: '[환경 점검] {{version}} 감지됨 (비-Git 프로젝트)',
    nonRepoDesc1: '[안내] 현재 대상 디렉터리는 Git 저장소(.git)가 아닙니다.',
    nonRepoDesc2: '  - 3계층 인지 메모리 거버넌스 및 문서 관리는 정상 작동합니다.',
    nonRepoDesc3: '  - 작업 단위 자동 커밋 등 Git 연계 기능은 비활성화 모드로 동작합니다.',
    nonRepoDesc4: '  - 추후 Git 기능을 사용하려면 `git init` 명령으로 저장소를 초기화하십시오.\n',
    noGitHeader: '[안내] 시스템에 Git이 설치되어 있지 않거나 PATH에 없습니다.',
    noGitLine1: '1. 3계층 인지 메모리 거버넌스 및 문서 관리 체계는 정상 배포 및 작동합니다.',
    noGitLine2: '2. 단, 아래 Git 연계 기능은 비활성화(제한 모드)됩니다:',
    noGitFeature1: '   - 작업 단위 자동 분류 커밋 도구 (group-status.cjs / commit)',
    noGitFeature2: '   - 커밋 SHA 기반 완료 검증 (비-Git 환경에서는 사용자 확인 기반 완료 지원)',
    noGitFeature3: '   - 지능형 3-Way 동기화 및 감사 파이프라인 (smart-pull / audit-push)',
    noGitInstallTip: '3. 모든 기능을 온전히 사용하시려면 추후 Git을 설치해 주십시오.',
    noGitDownloadUrl: '   공식 다운로드: https://git-scm.com/downloads',
    deniedHeader: '[안내] 이 환경에서 Git 실행이 거부되었습니다(권한 없음).',
    deniedTip: '3. Git 저장소라면 에이전트 샌드박스 밖에서 `acm init`을 다시 실행해 주십시오. Git 연동과 .gitignore 설정이 적용됩니다.',
  },

  groupStatus: {
    taskParseWarn: '[경고] task.md 파싱 실패:',
    patternTitle: '[{{id}}] {{category}} 패턴',
    memoryStatus: '메모리 ({{id}})',
    changelogPurposeFallback: '{{key}}: {{val}}',
    commitBodyPurpose: '- 목적: {{purpose}}',
    commitBodyDetails: '- 세부 내용:',
    bucketRulesTitle: '프로젝트 운영 규칙 및 거버넌스 규약 갱신',
    bucketRulesPurpose: 'GEMINI.md, AGENTS.md, README.md 등 거버넌스 및 규칙 문서 최신화',
    bucketMemoryTitle: '메모리 태스크 및 지식 베이스 동기화',
    bucketMemoryPurpose: '작업 정본(task) 및 패턴/체인지로그(memory) 문서 갱신',
    bucketScriptsTitle: '개발 및 자동화 스크립트 도구 갱신',
    bucketScriptsPurpose: '빌드, 형상관리 및 워크플로우 자동화 도구 개선',
    bucketUiTitle: 'UI 컴포넌트 및 스타일 레이아웃 보완',
    bucketUiPurpose: '디자인 토큰, 스타일시트 및 UI 컴포넌트 레이아웃 보완',
    bucketCoreTitle: '공통 설정 및 프로젝트 인프라 갱신',
    bucketCorePurpose: '패키지 매니페스트 및 전역 설정 파일 갱신',
    bucketMiscTitle: '태스크에 등록되지 않은 워킹 트리 변경사항',
    bucketMiscPurpose: '태스크의 대상영역(Targets)에 없는 변경 파일 (커밋 전에 태스크에 등록 권장)',
    statusAuxiliary: '보조 작업',
    statusUnregistered: '미등록 (태스크 등록 필요)',
    sourceAuto: '자동 분류',
    autoCompleteSqlite: '[자동 이관] {{tskId}} 완료 내역이 SQLite DB{{projMsg}}에 자동 기록되었습니다.',
    pushPendingHint: '[커밋 완료] {{tskId}}: 원격에 푸시되면 다음 조회(acm status·뷰어) 시 완료로 전환되고 커밋 링크가 연결됩니다.',
    pushConfirmed: '[푸시 확인] {{tskId}} 커밋({{sha}})이 원격에 반영되어 완료로 전환되었습니다.',
    pushPendingCompact: '[커밋 완료] 푸시 대기 {{count}}건',
    pushPendingList: '[커밋 완료] 푸시 대기 {{count}}건: {{codes}} (푸시 후 acm status 또는 뷰어에서 자동 확인, 수동: acm task pushed <code>)',
    autoCompleteSqliteProj: ' 및 task-completed.md 투영',
    autoCompleteSqliteWarn: '[경고] SQLite 완료 태스크 자동 이관 중 예외 발생: {{message}}',
    autoCompleteMd: '[자동 이관] {{tskId}} 완료 내역이 {{file}}에 자동 기록되었습니다.',
    completionFailed: '[오류] 커밋({{sha}})은 만들어졌지만 태스크를 완료로 기록하지 못했습니다.',
    completionFailedRow: '  - {{code}}: {{message}}',
    completionRecover: '  다시 커밋하지 마세요. 원인을 해결한 뒤 다음 명령으로 완료를 기록하세요.',
    unrecordedTitle: '[기록 누락] 커밋됐지만 완료로 기록되지 않은 태스크 {{count}}건. 커밋 내용을 확인한 뒤 다음 명령으로 완료를 기록하세요.',
    sharedMissingSha: '[오류] 공유 태스크 이관용 HEAD SHA를 확인할 수 없습니다: {{title}}',
    sharedArchiveLog: '\n>>> [공유 커밋 이관] {{title}} (선행 커밋 SHA: {{sha}})',
    commitExecLog: '\n>>> [커밋 실행] {{title}} ({{count}}개 파일)',
    errTempIndexInit: '[오류] 임시 인덱스 초기화 실패: {{detail}}',
    errTempIndexRm: '[오류] 임시 인덱스 git rm 실패: {{title}}',
    errTempIndexAdd: '[오류] 임시 인덱스 git add 실패: {{title}}',
    errConflictMarkers: '[오류] 미해소 충돌 마커(<<<<<<<) 감지:\n{{detail}}',
    errConflictCheckFailed: '[오류] 커밋 대상의 충돌 마커를 검사하지 못해 커밋하지 않았습니다:\n{{detail}}',
    errWriteTree: '[오류] git write-tree 실패: {{detail}}',
    errNoActualChanges: '[오류] 커밋할 실제 변경 경로가 없습니다: {{title}}',
    errCommitTree: '[오류] git commit-tree 실패:\n{{detail}}',
    errUpdateRef: '[오류] git update-ref 실패:\n{{detail}}',
    errGitRm: '[오류] git rm 실패: {{title}}',
    errGitAdd: '[오류] git add 실패: {{title}}',
    errGitCommit: '[오류] git commit 실패:\n{{detail}}',
    errIndexSnapshot: '[오류] 커밋 대상의 인덱스 항목을 읽지 못해 스테이징하지 않았습니다: {{title}}',
    indexRestored: '       커밋 대상의 스테이징을 이번 커밋 직전 상태로 되돌렸습니다(다른 스테이징은 건드리지 않음).',
    indexRestoreFailed: '[경고] {{files}}의 스테이징을 되돌리지 못했습니다. 다시 시도하기 전에 "git status"를 확인하세요.',
    precheckConflictMarkers: '{{code}}: 커밋 대상에 미해소 충돌 마커가 있습니다:\n{{detail}}',
    precheckConflictCheckFailed: '{{code}}: 커밋 대상의 충돌 마커를 검사하지 못했습니다:\n{{detail}}',
    readyResultsPerFileWarning:
      '[경고] {{code}}: {{file}}에 귀속된 Results가 {{count}}개입니다(파일당 핵심 결과 최대 {{limit}}개). 합치는 것을 검토하세요.',
    readyTargetsNoGitChangeWarning:
      '[경고] {{code}}: Git 변경과 일치하는 Targets가 없습니다({{targets}}). 이미 커밋됐거나 경로가 틀렸거나 변경이 없는 경로일 수 있습니다. 일치하는 대상이 생기기 전까지 acm commit은 이 태스크를 커밋하지 않습니다.',
    precheckGitFailed: '{{code}}: 커밋 대상을 검사하지 못했습니다: {{detail}}',
    partialHold: {
      noEvidence: '{{file}}: 이 작업에 확정된 변경 구간 기록이 없습니다.',
      base: '{{file}}: 기록된 기준 커밋이 현재 HEAD의 이전 커밋이 아닙니다.',
      newFile: '{{file}}: 기준 커밋에 없는 새 파일은 구간으로 나눌 수 없습니다.',
      title: '{{code}}: 공유 파일의 변경을 이 작업만으로 나눌 수 없어 보류했습니다.\n      {{detail}}',
      at: '{{file}}: {{line}}행 부근 (삭제 {{removed}}줄, 추가 {{added}}줄) - {{reason}}',
      whole: '{{file}}: 파일 전체 (삭제 {{removed}}줄, 추가 {{added}}줄) - {{reason}}',
      more: '... {{count}}줄 생략. 전체 내용: git diff -- "{{file}}"',
      estimated: '간접 근거만 있는 이 작업의 변경입니다({{tasks}}). 승인하면 커밋에 넣습니다.',
      bundled: '함께 지정한 작업이 이어서 고친 구간입니다({{tasks}}). 승인하면 한 커밋에 넣습니다.',
      reassigned: '다른 작업에 추정으로만 기록된 변경입니다({{tasks}}). 승인하면 이 작업의 커밋에 넣습니다.',
      left: '다른 작업의 변경으로 보입니다({{tasks}}). 커밋에 넣지 않고 작업 트리에 남깁니다.',
      unrecorded: '어느 작업에도 기록이 없습니다. 출처를 확인해 되돌리거나 다른 작업의 Targets에서 이 파일을 빼세요.',
      session: '다른 세션의 변경과 겹쳐 작업별로 나눌 수 없습니다({{tasks}}).',
      crossed: '같은 세션이 여러 작업에서 이어 고친 구간입니다({{tasks}}).',
      approve: '위 구간을 사용자에게 보여 주고 동의를 받은 뒤에만 실행하세요: {{command}}',
      approvalMismatch: '승인 코드가 현재 내용과 다릅니다. 아래 내용을 다시 확인하세요.',
      approvalUnneeded: '승인이 필요한 구간이 없습니다. --approve 없이 실행하세요.',
      bundle: '두 작업을 한 커밋으로 묶으려면 사용자에게 확인한 뒤 내용을 살펴보세요: {{command}}',
      joined: '함께 커밋할 작업들의 변경이 겹친 구간입니다({{tasks}}). 승인하면 한 커밋에 넣습니다.',
      own: '{{tasks}}의 변경입니다. 승인하면 한 커밋에 넣습니다.',
      joinedFile: '{{file}}: 파일의 모든 변경을 한 커밋에 넣습니다({{tasks}}).',
      joinTitle: '{{code}}: 여러 작업을 한 커밋으로 처리하기 전에 아래 변경을 확인하세요.\n      {{detail}}',
      deferTitle: '{{code}}: 진행 중인 작업에 커밋을 넘기기 전에 아래 변경을 확인하세요.\n      {{detail}}',
      join: '{{target}} 작업이 아직 진행 중입니다. {{code}} 전체를 {{target}}와 함께 커밋할지 사용자에게 묻고, 동의하면 내용을 살펴보세요: {{command}}',
      approveJoin: '사용자가 동의한 뒤에만 실행하세요. 지금은 커밋하지 않고 {{code}} 전체를 {{target}}의 커밋에 넣기로 기록합니다: {{command}}',
      bundleUnneeded: '두 작업이 함께 고친 구간이 없습니다. --with 없이 각각 커밋하세요.',
      changed: '{{file}}: 기록된 변경 구간이 현재 파일이나 HEAD와 다릅니다.',
      staged: '{{file}}: 기존 스테이징과 함께 안전하게 나눌 수 없습니다.',
      rename: '{{file}}: 이름 변경은 공유 파일과 함께 처리할 수 없습니다.',
      unsupported: '{{file}}: 구간으로 나눌 수 없는 형식 또는 변경입니다(바이너리, 삭제, 모드 변경 등).',
      hint: '변경 기록이 없는 경로는 한 작업의 Targets에만 남기세요. 기록이 있으면 태스크의 파일 이력과 스테이징을 확인한 뒤 다시 실행하세요.',
    },
    joinWaiting: '{{code}}: {{target}}와 함께 커밋 대기 중입니다. {{target}}가 준비되면 함께 커밋합니다. 따로 처리하려면: acm commit --commit={{code}} --with=none',
    joinWaitingReady: '{{code}}: {{target}}와 함께 커밋 대기 중입니다. 지금 커밋할 수 있습니다: acm commit --commit={{target}}',
    joinReview: '{{code}}: {{codes}}와 한 커밋으로 처리하므로 내용을 먼저 확인하세요: acm commit --commit={{code}}',
    joinParent: '{{code}}: 하위 태스크가 함께 커밋 대기 중이라 아직 커밋하지 않습니다.',
    joinSkipped: '[함께 커밋 대기] 일괄 커밋에서 제외한 태스크:',
    joinSaved: '[함께 커밋 대기] {{code}}는 아직 커밋하지 않았습니다. {{target}}를 커밋할 때 두 태스크의 변경을 확인하고 한 커밋으로 처리합니다.',
    joinCleared: '[해제] {{code}}와 {{target}}의 함께 커밋 대기를 풀었습니다. 이제 {{code}}를 따로 커밋할 수 있습니다.',
    joinNone: '[오류] {{code}}: 함께 커밋 대기 중인 태스크가 아닙니다.',
    jsonUnknownArg: '[오류] acm commit --json에서 쓸 수 없는 인자라 커밋하지 않았습니다: {{arg}}',
    approvalNeedsCommit: '[오류] --with와 --approve는 값과 함께 --commit=<TSK-XXXXXX>에만 사용할 수 있습니다.',
    labelNeedsCommit: '[오류] --type과 --scope는 값과 함께 --commit=<TSK-XXXXXX>에만 사용할 수 있습니다. 예: --type=fix',
    labelInvalidType: '[오류] 지원하지 않는 커밋 유형입니다: {{type}} (사용 가능: {{types}})',
    labelInvalidScope: '[오류] 커밋 범위로 쓸 수 없는 값입니다: {{scope}} (영문이나 숫자로 시작하고 영문, 숫자, -, _, ., /만 사용)',
    labelNoCommit: '[오류] 이 명령은 커밋을 만들지 않으므로 --type과 --scope를 쓸 수 없습니다. 실제로 커밋할 때 지정하세요.',
    batchStopped: '  [중단] 일괄 커밋이 {{code}}에서 멈췄습니다({{total}}개 중 {{step}}번째).',
    batchCommittedTitle: '  커밋 완료({{count}}건):',
    batchCommittedRow: '    - {{code}} (SHA: {{sha}}) {{header}}',
    batchCommittedNone: '  커밋 완료: 없음',
    batchFailedRow: '  실패: {{code}} ({{reason}})',
    batchIndexUnchanged: '    {{code}}의 인덱스는 바뀌지 않았습니다.',
    batchIndexRestored: '    {{code}}의 스테이징을 커밋 직전 상태로 되돌렸습니다.',
    batchIndexRestoreFailed: '    [경고] {{code}}의 스테이징을 되돌리지 못했습니다. "git status"를 확인하세요.',
    batchPendingRow: '  미처리({{count}}건): {{codes}}',
    batchPendingNone: '  미처리: 없음',
    batchRecordStopped: '  [중단] {{code}}의 완료 기록에 실패해 일괄 커밋을 멈췄습니다({{total}}건 중 {{step}}번째). 만들어진 커밋은 유지됩니다.',
    batchRecordRetry: '  완료 기록을 복구한 뒤 "acm commit --all"을 다시 실행하면 남은 작업을 커밋합니다.',
    batchRetryHint: '  재시도: {{code}}의 원인을 해결한 뒤 "acm commit --all"을 다시 실행하세요(남은 작업: {{codes}}).',
    commitSuccess: '[성공] 커밋 완료! (SHA: {{sha}})',
    commitHeader: '       헤더: {{header}}',
    nonGitCompact: '[비-Git 환경] Git 변경 감지 비활성화 | 활성 태스크: {{activeCount}}건 | 누적 패턴: {{patternCount}}건',
    nonGitHeader: '  Agent Context Memory 메모리 상태 점검 (비-Git 모드)',
    nonGitSub1: '  [안내] Git 저장소가 아니거나 Git이 비활성화된 환경입니다.',
    nonGitSub2: '         (파일 변경 감지 및 자동 커밋 비활성화, 메모리 뷰어 가동)',
    nonGitSec1: '[1] 작업 기억 정본 ({{storageLabel}}) - 활성 작업 {{count}}건:',
    nonGitNoActive: '    (현재 진행 중인 활성 태스크가 없습니다.)\n',
    nonGitPurpose: '       목적: {{purpose}}',
    nonGitTargets: '       대상 영역: {{targets}}',
    nonGitSec2: '[2] 변경 이력 메모리 (ADR) - 최근 {{count}}건:',
    nonGitNoAdr: '    (기록된 최근 체인지로그가 없습니다.)\n',
    nonGitSec3: '[3] 축적된 설계 패턴 및 해결책 - 총 {{count}}건:',
    nonGitNoPattern: '    (기록된 해결 패턴이 없습니다.)\n',
    nonGitFooterTitle: '  [비-Git 환경 작업 완료 안내]',
    nonGitFooter1: '  - 태스크 완료 시 사용자에게 검증 결과 보고 후 이관 여부를 확인받고,',
    nonGitFooter2: '    완료 이관(acm task complete <코드> --reason="..." --approved / task-completed.md)을 수행하십시오.',
    nonGitCommitBlocked: '[안내] Git 환경이 아니므로 Git 커밋을 실행할 수 없습니다.',
    nonGitCommitBlockedHint: '       작업 완료 후 사용자 확인을 득하여 완료 이관을 수행하십시오.',
    cleanCompact: '[CLEAN] 커밋할 변경사항 없음 (워킹 트리 깨끗함)',
    cleanBanner: '  [안내] 현재 워킹 트리가 깨끗합니다. (커밋할 파일 없음)',
    compactSummary: '[작업 단위 커밋 현황] 총 {{totalFiles}}개 파일 / {{groupCount}}개 작업',
    compactSharedCount: '{{count}}개 공유 파일',
    compactFileCount: '{{count}}개 파일',
    compactRow: '[작업 {{idx}}] {{status}} | {{title}} ({{countLabel}}) -> {{header}}',
    errNoMatchingGroup: '[오류] 일치하는 작업 그룹을 찾을 수 없습니다: {{arg}}',
    errNoReadyAll: '  [중단] 현재 작업 기억에 "[커밋 대기]" / "[Ready]" 상태로 매칭된 작업이 없습니다.',
    allOpenSubtasksAbort:
      '  [중단] 이번 일괄 커밋에 포함되지 않은 미완료 하위 서브태스크가 남은 "[커밋 대기]" 상위 태스크가 있어 아무것도 커밋하지 않았습니다.',
    commitEligibilityBlocked: '[차단] 커밋하지 않았습니다. {{message}}',
    unlinkedGroupCommitBlocked:
      '[차단] 커밋하지 않았습니다. "{{title}}"은(는) [커밋 대기] 태스크에 연결되지 않은 그룹입니다. 해당 파일을 태스크의 대상영역(Targets)에 넣고 [커밋 대기]로 전환하거나, 일반 git 명령으로 커밋하세요.',
    precheckAbort:
      '  [중단] 커밋 전 사전 검사에 실패한 태스크가 있어 아무것도 커밋하지 않았습니다. 아래 항목을 해결한 뒤 다시 실행하세요.',
    errNoReadyAllHint1: '         먼저 "acm task"(SQLite) 또는 task.md(Markdown)에 "[커밋 대기] TSK-K7M29A" 양식',
    errNoReadyAllHint2: '         (목적 / 수행결과 / 대상영역)으로 기록한 뒤 다시 실행하세요.',
    allStart: '  [커밋 대기 작업 순차 원자 커밋 시작] 총 {{count}}개 작업',
    allDone: '  [완료] 총 {{count}}개 작업의 개별 원자 커밋이 완료되었습니다.',
    allDoneRow: '- [작업 {{idx}}] (SHA: {{sha}}) {{header}}',
    preservedTitle: "[보존 안내] '[커밋 대기]' 태스크에 매핑되지 않은 파일 {{count}}건은",
    preservedSubtitle: '            오커밋 방지를 위해 워킹 트리에 안전하게 보존되었습니다:',
    reportTitle: '  Agent Context Memory 작업 단위(Task-Centric) 커밋 도구',
    reportPrinciple: '  [대원칙] 메모리 저장소 및 작업 정의를 기반으로 작업별 원자 커밋!',
    reportSummary: '[안내] 총 {{totalFiles}}개 파일이 {{groupCount}}개 작업 단위로 분류되었습니다:\n',
    reportSharedCount: '선행 태스크와 {{count}}개 파일 공유 - 커밋 시 직전 SHA로 자동 이관',
    reportFileCount: '{{count}}개 파일',
    reportGroupHeader: '[작업 {{idx}}] [{{status}}] {{title}} ({{countLabel}})',
    reportSource: '  출처: {{source}}',
    reportPurpose: '  목적: {{purpose}}',
    reportRenameSuffix: ' (이전: {{oldFile}})',
    reportSharedTag: '[공유]',
    reportCommitMsgLabel: '\n  [자동 생성 커밋 메시지]:',
    optionsTitle: '  [실행 옵션 안내]',
    optCommitOne: '  - 특정 작업만 커밋 : acm commit --commit=<번호|TSK-XXXXXX|접두사>',
    optCommitAll: '  - 전체 순차 커밋   : acm commit --all',
    optCompact: '  - 에이전트 요약    : acm status --compact',
    dryRunDone: '[드라이런 완료] 커밋을 실행하지 않고 종료합니다.',
    previewStart: '[미리보기] 커밋 대상 {{count}}개 작업(처리 순서):',
    previewJoin: '[미리보기] {{code}} 전체를 {{target}}의 커밋에 넣도록 등록합니다. {{code}}의 커밋은 만들지 않습니다.',
    previewRelease: '[미리보기] {{code}}와 {{target}}의 함께 커밋 대기를 풉니다. 아직 풀지 않았습니다.',
    previewBlocked: '[보류] 지금은 처리할 수 없습니다. 사유:',
    previewKept: '[제외] [커밋 대기] 태스크에 연결되지 않아 커밋하지 않을 파일 {{count}}건:',
    nonInteractiveSkip1: '[비대화형 세션] 대화형 프롬프트를 건너뛰고 정상 종료합니다.',
    nonInteractiveSkip2: '               커밋 실행 시 --commit=<번호> 또는 --all 옵션을 사용하세요.\n',
    promptSelect: '[선택] 커밋할 작업 번호를 입력하세요 (예: 1 또는 2, 전체는 all, 종료는 q): ',
    promptCancelled: '[종료] 커밋 작업을 취소했습니다.',
    promptNoReady: '\n[중단] 변경 파일과 연결된 "[커밋 대기]" 태스크가 없습니다.',
    promptAllStart: '\n[커밋 대기 작업 순차 원자 커밋 실행] 총 {{count}}개 작업',
    promptInvalidRange: '[오류] 1부터 {{max}} 사이의 숫자를 입력해주세요.',
  },

  smartPull: {
    bannerTitle: '  Agent Context Memory 스마트 원격 동기화 및 정밀 병합 엔진 (smart-pull)',
    virtualMergeLog: '[사전 진단] 인메모리 가상 병합(git merge-tree) 시뮬레이션 중 ({{remote}}/{{branch}})...',
    ruleImportExport: 'Import/Export 합집합 공존 결합',
    ruleJsonKeyValue: 'JSON 키-값 공존 결합',
    ruleFunctionBlock: '독립 함수/메서드 블록 순차 공존 결합',
    ruleJsxProps: 'JSX/HTML 태그 속성 공존 결합',
    ruleUnresolved: '자동 판정 불가 (수동 선택 또는 확인 필요)',
    fileNotFound: '파일 없음',
    gatesTitle: '  Agent Context Memory 병합 후 3대 품질 게이트 검증',
    gate1Start: '[게이트 1/3] 잔여 충돌 마커(<<<<<<<) 전수 검사...',
    gate1Fail: '  [실패] 잔여 충돌 마커가 검출되었습니다:\n',
    gate1Pass: '  -> 통과: 잔여 충돌 마커 0건.\n',
    gate2Start: '[게이트 2/3] 정적 분석 검증 (lint / typecheck)...',
    gate2Skip: '  -> [건너뜀] package.json에 lint/typecheck 스크립트가 정의되어 있지 않습니다.\n',
    gate2Run: '  -> 실행 중: npm run {{scriptName}}',
    gate2Fail: '  [실패] 정적 분석(npm run {{scriptName}}) 실패:\n',
    gate2Pass: '  -> 통과: 정적 분석 검증 완료.\n',
    gate3Start: '[게이트 3/3] 프로젝트 빌드 무결성 검증 (npm run build)...',
    gate3Skip: '  -> [건너뜀] package.json에 build 스크립트가 정의되어 있지 않습니다.\n',
    gate3Pass: '\n  -> 통과: 프로젝트 빌드 무결성 확인 완료.\n',
    gate3Fail: '\n  [실패] 프로젝트 빌드 실패. 소스 구문 또는 임포트를 확인하십시오.',
    manualNeeded: '[수동 선택 필요] 파일: {{filePath}} (청크 #{{chunkIdx}})',
    manualOurs: '<<< [로컬 HEAD (Ours)]:\n{{ours}}\n===',
    manualTheirs: '>>> [원격 변경사항 (Theirs)]:\n{{theirs}}',
    manualPromptTitle: '선택하십시오:',
    manualChoice1: '  1: 로컬 유지 (Keep Ours)',
    manualChoice2: '  2: 원격 수용 (Keep Theirs)',
    manualChoice3: '  3: 양쪽 결합 (Ours 후 Theirs 순차 배치)',
    manualChoice4: '  4: 양쪽 결합 (Theirs 후 Ours 순차 배치)',
    manualChoice5: '  5: 건너뛰기 (충돌 마커 유지, 직접 수동 수정)',
    manualQuestion: '선택 번호 (1-5): ',
    checkFetchStart: '[1/2] 원격 브랜치 정보 갱신 (git fetch {{remote}} {{branch}})...',
    checkFetchDone: '  -> 원격 동기화 완료.\n',
    checkFetchWarn: '  [경고] 원격 fetch 실패 (오프라인/네트워크). 로컬 캐시 기준으로 진단합니다.\n',
    checkSimStart: '[2/2] 가상 병합 사전 진단 시뮬레이션...',
    branchStatus: '\n[브랜치 상태] 로컬 ahead: {{ahead}}개 커밋 / 원격 behind: {{behind}}개 커밋',
    alreadyUpToDate: '\n[성공] 원격의 최신 커밋이 이미 로컬에 모두 반영되어 있습니다.',
    noMergeNeeded: '       별도의 병합(git pull/merge)이 필요하지 않습니다.\n',
    conflictsExpected: '[주의] 총 {{count}}개 파일에서 충돌(CONFLICT)이 예상됩니다:',
    conflictFileLine: '  [충돌 파일] {{file}}',
    autoMergeableTitle: '\n[안내] 아래 파일들은 충돌 없이 자동으로 병합됩니다:',
    autoMergeableLine: '  [자동 병합] {{file}}',
    checkResolutionHint1: '\n[해결 방법]',
    checkResolutionHint2: '  "npm run acm:pull" 을 실행하면 정밀 하이브리드 결합 엔진이',
    checkResolutionHint3: '  충돌을 자동으로 해소하고 3대 품질 게이트 검증 후 커밋을 완결합니다.\n',
    checkCleanSuccess: '\n[성공] 충돌 예상 파일이 없습니다! (100% 자동 병합 가능)',
    autoMergeTargetTitle: '\n[자동 병합 대상]:',
    checkCleanHint: '\n"npm run acm:pull" 로 안전하게 최신 변경사항을 병합하십시오.\n',
    resolveModeStart: '[충돌 해소 모드] 현재 워킹 트리의 충돌 파일 검사 중...',
    resolveAllStaged: '  -> 모든 충돌이 이미 해소되어 스테이징 완료된 상태입니다.',
    resolveProceedGates: '  -> 3대 품질 게이트 검증 및 머지 커밋 확정으로 진행합니다.\n',
    resolveNothing: '  -> 현재 충돌(Unmerged) 상태이거나 진행 중인 병합이 없습니다.\n',
    resolveDetectedCount: '  -> 총 {{count}}개의 충돌 파일이 감지되었습니다:\n',
    resolvingFile: '[정밀 병합 중] {{file}} ...',
    resolvingFilePull: '  [정밀 분석 및 결합] {{file}} ...',
    resolvedAllChunks: '  -> 성공: 총 {{count}}개 충돌 청크 자동 해소 완료!',
    resolvedAllChunksPull: '    -> 성공: {{count}}개 충돌 청크 자동 해소 완료!',
    chunkApplied: '     청크 #{{index}}: [{{rule}}] 적용',
    chunkAppliedPull: '       청크 #{{index}}: [{{rule}}] 적용',
    partialResolve: '  -> 주의: 일부 청크 자동 해소 불가 ({{resolved}}/{{total}} 해소됨)',
    partialResolvePull: '    -> 주의: 일부 청크 자동 해소 불가 ({{resolved}}/{{total}} 해소됨)',
    manualChoiceApplied: '     청크 #{{index}}: 사용자 수동 선택 반영 완료',
    manualChoiceAppliedPull: '       청크 #{{index}}: 사용자 수동 선택 반영 완료',
    markersRemainWarn: '  [경고] {{file}} 파일에 미해소 충돌 마커가 남아 있습니다.',
    markersRemainWarnPull: '    [경고] {{file}} 파일에 미해소 충돌 마커가 남아 있습니다.',
    resolveUnresolvedErr: '\n[오류] 일부 충돌이 자동으로 해소되지 않았습니다. 해당 파일을 직접 확인하십시오.\n',
    resolveDryRunDone: '\n[Dry-Run 완료] 실제 파일 쓰기 및 커밋은 수행되지 않았습니다.\n',
    gatesFailedHold: '\n[품질 게이트 실패] 3대 품질 게이트를 통과하지 못하여 커밋이 보류되었습니다.\n',
    creatingMergeCommit: '[머지 커밋 생성 중] 원자적 머지 커밋을 확정합니다...',
    mergeCommitMsg: 'merge: 원격({{remote}}/{{branch}}) 최신 변경사항 정밀 하이브리드 병합',
    resolveSuccess: '\n[성공] 정밀 하이브리드 병합 및 머지 커밋 완료! (Commit: {{sha}})\n',
    mergeCommitErr: '  [오류] 머지 커밋 실패:',
    pullStep1: '[1/5] 워킹 트리 상태 확인 중...',
    pullDirtyErr1: '\n[오류] 워킹 트리에 커밋되지 않은 변경사항이 있습니다.',
    pullDirtyErr2: '       먼저 "npm run acm:commit" 또는 stash로 작업본을 정리한 후 실행하십시오.\n',
    pullCleanOk: '  -> 워킹 트리 청결 상태 확인 완료.\n',
    pullStep2: '[2/5] 원격 저장소 동기화 (git fetch {{remote}} {{branch}})...',
    pullFetchOk: '  -> 원격 최신화 완료.\n',
    pullFetchErr: '  [오류] 원격 fetch 실패:',
    pullStep3: '[3/5] 사전 가상 병합 진단...',
    pullStatusLine: '  -> 로컬 ahead: {{ahead}}개 커밋 / 원격 behind: {{behind}}개 커밋',
    pullAlreadyLatest: '\n[안내] 이미 원격의 모든 최신 커밋이 반영되어 있습니다. 작업을 종료합니다.\n',
    pullFastForward: '\n[Fast-forward] 로컬 커밋이 없으므로 단순 Fast-forward 병합을 수행합니다...',
    pullFastForwardOk: '\n[성공] 최신 원격 변경사항 반영 완료.\n',
    pullStep4: '\n[4/5] 원격 브랜치 병합 실행 (git merge {{remote}}/{{branch}})...',
    pullCleanMergeOk: '  -> 충돌 없이 100% 자동 병합 완료!\n',
    pullConflictDetected: '  -> 충돌(Conflict) 발생 감지. 정밀 하이브리드 결합 엔진을 가동합니다.\n',
    pullBuildFailWarn: '\n[경고] 빌드 검증에 실패했습니다. 코드를 확인하십시오.\n',
    pullMergeOk: '\n[성공] 원격 병합이 완료되었습니다. (Commit: {{sha}})\n',
    pullStep5: '[5/5] 정밀 하이브리드 결합 엔진 가동...',
    pullConflictCount: '  -> 충돌 발생 파일 수: {{count}}개\n',
    pullUnresolvedWarn: '\n[주의] 자동 해소되지 않은 파일이 있습니다. 충돌 마커를 수동 수정한 후 "npm run acm:resolve"를 실행하십시오.\n',
    pullGatesFailed1: '\n[품질 게이트 실패] 3대 품질 게이트를 통과하지 못하여 머지 커밋 생성이 보류되었습니다.',
    pullGatesFailed2: '문제를 수정한 후 "npm run acm:resolve"를 실행하십시오.\n',
    pullCommitStart: '\n[머지 커밋 생성 중] 하이브리드 병합 커밋을 생성합니다...',
    pullSuccessBannerTitle: '  [성공] 원격 정밀 병합 및 품질 게이트 통과 완료!',
    pullSuccessSha: '  머지 커밋 SHA: {{sha}}',
    fatalErr: '\n[치명적 오류]:',
  },

  auditPush: {
    bannerTitle: '  Agent Context Memory 원격 푸시 사전 위생 감사 품질 게이트',
    gate1Start: '[1/3] 미해소 충돌 마커(<<<<<<<) 잔여 전수 검사...',
    gate1DetectErr: '  [오류] 미해소 충돌 마커 감지:',
    gate1Pass: '  -> 통과: 잔여 충돌 마커 없음.\n',
    gate1Fail: '  [오류] 충돌 마커 검사 실패:\n',
    gate2Start: '[2/3] 로컬 워킹 트리 상태 확인...',
    gate2Dirty: '  [주의] 현재 워킹 트리에 커밋되지 않은 수정/추가 파일이 있습니다:',
    gate2DirtyHint: '  -> push 전 "npm run acm:status"로 정리하거나 커밋하세요.\n',
    gate2Pass: '  -> 통과: 워킹 트리가 깨끗합니다.\n',
    gate3Start: '[3/3] 원격({{target}}) 대비 푸시 대기 파일 위생 감사...',
    gate3StartLocal: '[3/3] 푸시 대기 파일 위생 감사...',
    gate3NoRemote: '  [주의] 비교할 원격 브랜치가 없어 푸시할 커밋을 확인하지 못했습니다. 스테이징된 파일만 검사합니다.\n',
    gate3Fallback: '  [안내] {{target}} 비교 실패. HEAD 단독 검사로 대체합니다.',
    gate3NoDiff: '  -> 원격 대비 새로 푸시할 커밋이 없습니다 (이미 최신 동기화 상태).\n',
    gate3Count: '  [안내] 총 {{count}}개 파일이 푸시 대상에 포함되어 있습니다.',
    reasonTempScript: '1회성 임시 스크립트',
    reasonScratchScript: '1회성 스크래치 스크립트',
    reasonLocalTestScript: '로컬 단발성 테스트 스크립트',
    reasonReportTxt: '1회성 분석 보고서 텍스트',
    reasonTmpFile: '임시 파일 (*.tmp)',
    reasonBakFile: '백업 파일 (*.bak)',
    reasonLogFile: '로그 파일 (*.log)',
    reasonLocalDbFile: '로컬 SQLite DB 파일 (*.db / *.db-wal / *.db-shm)',
    reasonCloudBackup: 'ACM 백업 아카이브 (.acm-backup-*)',
    reasonCredentialsFile: '로컬 인증 정보 또는 머신 설정 파일',
    forbiddenDetected: '\n  [경고] 프로젝트에 불필요한 1회성/임시 파일이 푸시 대상에서 감지되었습니다:',
    remediationHeader: '\n  [조치 방법]: 아래 명령어로 제거 커밋 후 다시 시도하세요:',
    remediationCommit: '    git commit -m "chore: 1회성 스크립트 정리"\n',
    gate3Pass: '  -> 통과: 1회성 스크립트 및 불필요한 임시 파일 없음.\n',
    failBanner: '  [실패] 푸시 전 위생 감사 기준을 통과하지 못했습니다.',
    passBanner: '  [성공] 푸시 전 위생 감사 100% 통과! 안심하고 push 하세요.',
    passNoRemoteBanner: '  [통과] 검사한 항목에서 문제를 찾지 못했습니다. 이미 커밋된 파일은 검사하지 않았습니다.',
  },

  storage: {
    invalidTaskNumber: '유효하지 않은 태스크 번호입니다: {{num}}',
    invalidPatternNumber: '유효하지 않은 패턴 번호입니다: {{num}}',
    invalidAdrNumber: '유효하지 않은 ADR 번호입니다: {{num}}',
    ambiguousCodePrefix: '모호한 코드 접두사 "{{id}}": 복수 항목과 일치합니다: {{matches}}',
    invalidConfigJson: 'config.json 파싱 실패 ({{path}}): {{message}}',
    invalidProviderReg: '유효한 프로바이더 이름과 팩토리 함수가 필요합니다.',
    unknownProvider: '[설정 오류] 등록되지 않은 스토리지 프로바이더입니다: "{{name}}" (지원 목록: {{supported}})',
    readyMissingPurpose: '목적(purpose)',
    readyMissingResults: '수행결과(results)',
    readyMissingTargets: '대상영역(targets)',
    readyValidationError: '[검증 실패] [커밋 대기](ready) 상태 전환에는 3요소가 필수입니다. 누락 항목: {{missing}}',
    notWritable:
      '메모리 DB를 열거나 쓸 수 없습니다: {{dbPath}} ({{detail}})\n' +
      '  폴더에 쓸 수 없으면 조회도 실패합니다. Codex workspace-write 같은 에이전트 샌드박스는 .agents를 읽기 전용으로 막습니다.\n' +
      '  - 에이전트: MCP acm_* 도구를 쓰거나, 이 명령을 샌드박스 밖에서 실행하도록 승인받으십시오.\n' +
      '  - 계속 CLI를 쓰려면 샌드박스의 쓰기 허용 경로(Codex: sandbox_workspace_write.writable_roots)에 추가하십시오: {{dir}}',
    sqliteRequired:
      '[환경 오류] 로컬 SQLite 저장소는 Node.js >= 22.13.0의 내장 node:sqlite 모듈이 필요합니다. ' +
      '현재 버전({{version}})에서는 Node.js를 업그레이드하거나 --storage=markdown 옵션을 사용하십시오.',
    taskInputRequired: '태스크 입력 객체가 필요합니다.',
    taskTitleRequired: '태스크 제목(title)이 필요합니다.',
    taskNotFoundComplete: '완료 처리할 태스크를 찾을 수 없습니다: {{id}}',
    taskNotFoundPush: '푸시 확인 처리할 태스크를 찾을 수 없습니다: {{id}}',
    taskNotDoneForPush: '완료(done) 상태 태스크만 푸시 확인 처리할 수 있습니다: {{code}}',
    taskNotFoundArchive: '아카이브할 태스크를 찾을 수 없습니다: {{id}}',
    taskArchiveIdsRequired: '아카이브할 태스크 ID 또는 코드가 하나 이상 필요합니다.',
    taskArchiveNotDone: '완료(done) 상태 태스크만 아카이브할 수 있습니다: {{code}} (현재 상태: {{status}})',
    taskAlreadyArchived: '태스크 {{code}}는 이미 아카이브되어 있습니다.',
    taskArchivePushPending:
      '태스크 {{code}}는 커밋은 됐지만 아직 푸시되지 않았습니다. 푸시가 확인된 뒤 아카이브하십시오.',
    taskArchiveOpenSubtasks:
      '완료되지 않은 하위 서브태스크({{children}})가 남아 있어 상위 태스크 {{code}}를 아카이브할 수 없습니다.',
    taskArchiveUnsupported: '개별 태스크 아카이브는 SQLite 저장소에서만 지원됩니다.',
    taskNotFoundDelete: '삭제할 태스크를 찾을 수 없습니다: {{id}}',
    taskDeleteStatusBlocked:
      '상태가 "{{status}}"인 태스크({{code}})는 삭제할 수 없습니다 (진행 중·커밋 대기 태스크는 삭제 불가). 먼저 대기(todo) 또는 보류(paused) 상태로 변경하십시오.',
    taskDeleteNonRevertNotice:
      'ACM 태스크 삭제는 태스크 기록만 삭제하며, 실제 코드 변경 사항이나 Git 커밋은 원복되지 않습니다.',
    taskDeleteDoneWarning:
      '주의: {{code}}는 완료된 태스크입니다{{shaSuffix}}. 삭제 시 ACM 기록에서 제거되며 실제 Git 커밋은 유지됩니다.',
    hygieneDuplicate:
      '완료된 태스크 {{relatedCode}}와 동일한 제목입니다. 두 작업의 내용을 비교해 보세요.',
    hygieneEmptyPaused:
      '수행 결과와 대상 영역이 없는 보류 태스크입니다. 불필요하면 삭제하거나 이미 반영되었다면 완료 처리하십시오.',
    hygieneStale:
      '{{days}}일간 갱신되지 않은 미완료 태스크입니다. 재개, 완료 처리 또는 삭제를 검토하십시오.',
    hygienePauseFirstHint:
      '("{{status}}" 상태는 직접 삭제 불가 — 삭제하려면 먼저 보류/대기로 전환하십시오.)',
    taskNotFound: '태스크를 찾을 수 없습니다: {{id}}',
    parentTaskNotFound: '상위 태스크를 찾을 수 없거나 삭제되었습니다: {{id}}',
    parentSelfReference: '태스크 {{code}}는 자기 자신을 상위 태스크로 지정할 수 없습니다.',
    parentMaxDepthExceeded:
      '{{code}}는 이미 서브태스크이므로 하위에 다시 중첩할 수 없습니다 (1단계 부모-서브태스크 계층만 지원).',
    parentHasChildrenCannotNest:
      '{{code}}는 이미 하위 서브태스크를 보유하고 있어 다른 태스크의 서브태스크로 이동할 수 없습니다.',
    subtaskReorderUnsupported: '현재 저장소는 서브태스크 순서 변경을 지원하지 않습니다.',
    subtaskReorderInvalidInput:
      'orderedIds, moveId와 beforeId/afterId/index 중 정확히 하나, 또는 reset: true를 지정하십시오.',
    subtaskReorderNotChild: '태스크 {{id}}는 {{parent}}의 서브태스크가 아닙니다.',
    subtaskReorderDuplicate: '순서 목록에 중복된 서브태스크({{code}})가 포함되어 있습니다.',
    subtaskReorderSelfTarget: '서브태스크 {{code}}를 자기 자신을 기준으로 이동할 수 없습니다.',
    subtaskReorderIndexRange: '유효하지 않은 위치 번호 "{{index}}"입니다. 1 이상 {{max}} 이하의 정수를 지정하십시오.',
    subtaskReorderNoChildren: '상위 태스크 {{code}}에 순서를 변경할 서브태스크가 없습니다.',
    commitJoinStatus: '{{code}}는 ready, {{target}}는 진행 중이거나 ready인 서로 다른 태스크여야 함께 커밋할 수 있습니다.',
    commitJoinParent: '{{code}}와 {{target}}는 상위·하위 태스크이므로 함께 커밋할 수 없습니다. 하위 태스크를 먼저 커밋하세요.',
    commitJoinChained: '{{code}} 또는 {{target}}가 이미 다른 함께 커밋 대기에 포함되어 있습니다. 기존 대기를 먼저 푸세요.',
    commitJoinReleased: '[함께 커밋 해제] {{code}}와 {{target}}의 함께 커밋 대기가 풀렸습니다. {{code}}를 다시 커밋해 처리 방법을 확인하세요.',
    taskDeleteActiveSubtasksBlocked:
      '진행 중 또는 커밋 대기 상태의 하위 서브태스크({{children}})가 남아 있어 상위 태스크 {{code}}를 삭제할 수 없습니다.',
    commitTaskNotFound: '태스크 {{id}}를 찾을 수 없어(삭제 또는 누락) 커밋할 수 없습니다.',
    commitTaskNotReady: '태스크 {{code}} 상태가 {{status}}입니다. [커밋 대기] 태스크만 커밋할 수 있습니다.',
    commitTaskReadyIncomplete:
      '태스크 {{code}}가 [커밋 대기] 상태이지만 필수 요소가 비어 있습니다: {{missing}}. `acm task update {{code}} --status=ready --purpose=... --result=... --target=...`로 채운 뒤 다시 실행하세요.',
    taskDoneTransitionBlocked:
      '일반 등록·수정으로는 {{code}}를 완료(done)로 바꿀 수 없어 상태를 변경하지 않았습니다. Git 작업은 [커밋 대기](목적·수행결과·대상영역)로 전환한 뒤 `acm commit`으로 커밋하세요. 비Git·조사·상위 태스크는 사용자 승인 후 `acm task complete <코드> --reason="..." --approved`(MCP: acm_task_complete의 reason과 approved: true)로 완료하세요.',
    taskAlreadyDone: '태스크 {{code}}는 이미 완료 상태여서 변경하지 않았습니다.',
    taskCompletionInvalidType: '알 수 없는 완료 유형 "{{type}}"입니다. 다음 중 하나를 사용하세요: {{allowed}}.',
    taskCompletionApprovalRequired:
      '{{code}}를 "{{type}}" 유형으로 완료하려면 사용자의 명시적 승인이 필요해 변경하지 않았습니다. 사용자에게 먼저 확인한 뒤 --approved(MCP: approved: true, 뷰어: 확인)를 지정하세요.',
    taskCompletionReasonRequired:
      '{{code}}를 수동 완료하려면 비어 있지 않은 사유가 필요해 변경하지 않았습니다. --reason="..."(MCP·뷰어: reason)를 지정하세요.',
    taskCompletionRequiresReady:
      '{{code}}를 커밋 완료로 처리하려면 목적·수행결과·대상영역을 갖춘 [커밋 대기] 상태여야 해 변경하지 않았습니다(상태: {{status}}, 누락: {{missing}}). `acm commit`을 사용하거나 --reason과 --approved로 수동 완료하세요.',
    taskCompletionShaRequired:
      '{{code}}를 커밋 완료로 처리하려면 커밋 SHA(--sha / commitSha)가 필요해 변경하지 않았습니다.',
    taskCompletionShaNotFound:
      '이 Git 저장소에서 커밋 "{{sha}}"를 찾을 수 없어 {{code}}를 완료하지 않았습니다. SHA를 확인하거나 --reason과 --approved로 수동 완료하세요.',
    taskCompletionGitUnavailable:
      'Git 저장소가 아닌 워크스페이스여서 {{code}}를 커밋 완료로 처리할 수 없습니다. --reason과 --approved로 수동 완료하세요.',
    taskCompletionNotParent:
      '{{code}}에는 하위 태스크가 없어 상위 태스크 완료로 처리할 수 없습니다. --reason과 --approved로 수동 완료하세요.',
    taskCompleteOpenSubtasksBlocked:
      '완료되지 않은 하위 서브태스크({{children}})가 남아 있어 상위 태스크 {{code}}를 완료 처리할 수 없습니다. 하위 서브태스크를 먼저 완료하거나, 후속 과제로 분리하려면 `acm task update <하위 코드> --parent=none`으로 상위 연결을 해제하십시오.',
    taskReadyOpenSubtasksWarning:
      '[경고] {{code}}에 완료되지 않은 하위 서브태스크({{children}})가 있습니다. 완료하거나 `acm task update <하위 코드> --parent=none`으로 상위 연결을 해제하기 전까지 커밋(acm commit)이 차단됩니다.',
    leaseOwnerRequired: 'Lease 점유자(owner) 식별자가 필요합니다.',
    leaseTaskNotFoundSet: 'Lease를 설정할 태스크를 찾을 수 없습니다: {{id}}',
    leaseTaskNotFoundRelease: 'Lease를 해제할 태스크를 찾을 수 없습니다: {{id}}',
    patternInputRequired: '패턴 입력 객체가 필요합니다.',
    patternSupersedesNotFound: '대체 대상 패턴을 찾을 수 없습니다: {{ref}}',
    patternTitleRequired: '패턴 제목(title)이 필요합니다.',
    adrInputRequired: 'ADR 입력 객체가 필요합니다.',
    adrTitleRequired: 'ADR 제목(title)이 필요합니다.',
    snapshotInvalid: '유효한 스냅샷 객체가 필요합니다.',
    defaultCategory: '일반',
  },

  dbCli: {
    help: `
ACM 메모리 DB CLI

사용법:
  acm <명령어> [하위명령] [옵션]

명령어:
  id [task|pattern|adr] [--count=N]                  무충돌 단축 ID 발급
  archive [status|policy|save|cleanup|delete|share]  로컬 사본 관리와 공유 미리보기
  task [list|add|update|complete|delete|show|lease]  태스크 관리
  pattern [list|add|show]                            지식 패턴 관리
  adr [list|add|show]                                아키텍처 결정 기록(ADR) 관리
  search <검색어>                                    전체 메모리 FTS5 BM25 통합 검색
  migrate --to=<sqlite|markdown>                     SQLite DB와 Markdown 파일 간 마이그레이션
  export [--format=json|md] [--out=<경로>]           메모리 저장소 스냅샷 내보내기
  import <파일> [--strategy=merge|skip|replace]        스냅샷을 메모리 저장소로 가져오기
  sync [--pull|--push|--status] [--dry-run]          Git orphan 브랜치를 통한 공유 메모리 동기화
  mirror [status|list|sync|restore|purge]            외부 섀도 미러(~/.acm/mirrors/) 관리
  compact [--dry-run] [--days=N]                     오래된 완료 태스크 아카이빙, sync_log 정리 및 DB 최적화
  config [show|get|set]                              .agents/acm/config.json 설정 조회 및 변경
  stats [--json]                                     DB 건수, 용량 및 보존 설정 현황 출력
  stats --tokens [--since=..] [--last=N] [--json]    Claude Code 세션 기록으로 ACM 토큰 오버헤드 측정

공통 옵션:
  --json                 JSON 형식으로 출력
  --lang=<en|ko>         CLI 출력 언어 지정
  -h, --help             명령어별 도움말 표시
`,
    taskHelp: `
사용법: acm task <하위명령> [옵션]

하위명령:
  list [--status=todo|in_progress|ready|unpushed|done|paused] [--parent=<idOrCode>] [--group=<name>] [--all|--done] [--json]
  show <idOrCode> [--json]
  add [제목] [--title=...] [--status=...] [--purpose=...] [--result=...] [--target=...] [--parent=<idOrCode>] [--group=...] [--owner=...] [--stdin] [--skip-validation] [--json]
  update <idOrCode> [--title=...] [--status=...] [--purpose=...] [--result=...] [--target=...] [--parent=<idOrCode|none>] [--group=...] [--owner=...] [--stdin] [--skip-validation] [--json]
  complete <idOrCode> [--sha=<sha>] [--type=commit|manual|parent] [--reason=...] [--approved] [--json]
  pushed <idOrCode> [--sha=<sha>] [--json]   (커밋 완료(푸시 대기) 태스크를 원격 반영 확인 처리)
  reorder <parentIdOrCode> [<child1> <child2> ... | --order=<c1,c2,...> | --move=<child> (--before=<id>|--after=<id>|--index=<1..N>) | --reset] [--stdin] [--json]
  delete <idOrCode> [-y|--yes] [--json]   (별칭: rm, remove)
  lease <idOrCode> --owner=<agentId> [--ttl=600] [--release] [--force] [--json]
  transcript <idOrCode> [--agent=... --session=...] [--search=... --case-sensitive] [--limit=1..100] [--cursor=...] [--json]  로컬 대화 조회 및 검색
  checkpoint <idOrCode> [--limit=1..8] [--stdin] [--json]  SQLite 인수인계 조회 또는 JSON 갱신(expectedVersion 필수)
  handoff <idOrCode> [--json]  최신 체크포인트와 현재 파일 상태를 비교해 인수인계 자료 생성

안내:
  - 진행 중(in_progress) 및 커밋 대기(ready) 상태 태스크는 삭제할 수 없습니다 (대기·보류·완료만 가능).
  - ACM 태스크 삭제는 태스크 기록만 삭제하며, 실제 코드 변경 사항이나 Git 커밋은 원복되지 않습니다.
  - add/update로는 완료(done)를 지정할 수 없습니다. Git 작업은 "acm commit"으로 완료합니다.
  - complete: commit(Git, 목적·수행결과·대상영역을 갖춘 [커밋 대기] + 실제 커밋 --sha), manual(--approved + --reason, 비Git·조사 작업 등),
    parent(하위 태스크 모두 완료 + --approved). --type 생략 시 Git에서 --reason 없이 준 --sha는 commit, 하위 태스크가 있으면 parent, 그 외는 manual입니다.
`,
    patternHelp: `
사용법: acm pattern <하위명령> [옵션]

하위명령:
  list [--category=...] [--scope=project|global|all] [--global] [--include-global] [--all-projects] [--include-superseded] [--json]
  show <idOrCode> [--scope=auto|project|global] [--global] [--json]
  add [제목] [--scope=shared|local|global] [--global] [--title=...] [--category=...] [--summary=...] [--symptom=...] [--solution=...] [--file=...] [--tag=...] [--supersedes=<uid|code>] [--author=...] [--stdin] [--json]
  promote <idOrCode> [--supersedes=<uid|code>] [--author=...] [--json]
  delete <idOrCode> --global [-y|--yes] [--json]   (별칭: rm, remove)
`,
    adrHelp: `
사용법: acm adr <하위명령> [옵션]

하위명령:
  list [--limit=20] [--json]
  show <idOrCode> [--json]
  add [제목] [--date=YYYY-MM-DD] [--summary=...] [--area=...] [--task=TSK-XXXXXX] [--branch=...] [--context=...] [--decision=...] [--impact=...] [--author=...] [--stdin] [--json]
`,
    idHelp: `
사용법: acm id [task|pattern|adr] [옵션]

옵션:
  --count=<1..20>   발급할 무충돌 단축 ID 개수 (기본값: 1)
  --json            JSON 형식으로 출력
`,
    invalidIdKind: '[오류] 유효하지 않은 ID 유형입니다: "{{kind}}". task, pattern, adr 중 하나를 지정하십시오.',
    invalidIdCount: '[오류] 유효하지 않은 --count 값입니다: "{{count}}". 1에서 20 사이의 정수를 지정하십시오.',
    searchHelp: `
사용법: acm search <검색어> [옵션]

옵션:
  --kind=all|task|pattern|adr      엔티티 유형 필터 (기본값: all)
  --scope=project|global|all       검색 범위 (기본값: project)
  --all-projects                   현재 프로젝트 + ~/.acm/global/ + ~/.acm/mirrors/* 통합 검색
  --global                         ~/.acm/global/ 전역 공통 패턴만 검색
  --include-global                 현재 프로젝트 검색에 ~/.acm/global/ 포함
  --project=<idOrName>             전 프로젝트 검색 시 특정 프로젝트 ID 또는 이름으로 필터
  --limit=10                       최대 결과 수
  --budget=0                       출력 전체의 토큰 예산 (0 = 무제한). 넘치는 결과는 빼고 건수를 표시
  --json                           JSON 형식으로 출력
  --detail=full|summary            --json 출력의 기록 상세 수준 (기본값: full)
`,
    migrateHelp: `
사용법: acm migrate --to=<sqlite|markdown> [옵션]

옵션:
  --to=<sqlite|markdown>  대상 저장소 백엔드
  --dry-run               파일이나 설정을 변경하지 않고 이관 건수만 미리보기
  --json                  JSON 형식으로 출력
`,
    exportHelp: `
사용법: acm export [옵션]

옵션:
  --format=json|md|html  내보내기 형식 (기본값: json)
  --out=<경로>           출력 파일(json/html) 또는 디렉터리(md) 경로
  --include-deleted      소프트 삭제된 레코드 포함 (json 전용)
  --no-scrub             html 내보내기 시 Secret Scrubber 비활성화 (비권장)
  --json                 JSON 요약 출력
`,
    importHelp: `
사용법: acm import <파일|-> [옵션]

옵션:
  --strategy=merge|skip|replace  가져오기 충돌 처리 전략 (기본값: merge)
  --stdin                        표준 입력(stdin)에서 JSON 스냅샷 읽기
  --json                         JSON 형식으로 출력
`,
    unknownCommand: '[오류] 알 수 없는 DB 명령어입니다: "{{command}}"',
    unknownSubcommand: '[오류] "{{command}}"의 알 수 없는 하위 명령어입니다: "{{subcommand}}"',
    missingArg: '[오류] 필수 인자가 누락되었습니다: {{arg}}',
    invalidJsonStdin: '[오류] stdin JSON 입력 파싱에 실패했습니다: {{message}}',
    invalidStrategy: '[오류] 잘못된 가져오기 전략입니다: "{{strategy}}". merge, skip, replace 중 하나를 지정하십시오.',
    invalidFormat: '[오류] 잘못된 내보내기 형식입니다: "{{format}}". json, md 또는 html을 지정하십시오.',
    invalidTargetProvider: '[오류] 잘못된 마이그레이션 대상입니다: "{{to}}". sqlite 또는 markdown을 지정하십시오.',
    fileNotFound: '[오류] 입력 파일을 찾을 수 없습니다: {{file}}',
    notFound: '[오류] 레코드를 찾을 수 없습니다: {{id}}',
    execError: '[오류] {{message}}',
    noResults: '(일치하는 레코드가 없습니다.)',
    taskListHeader: '[태스크] ({{provider}}) - 총 {{count}}건:',
    patternListHeader: '[패턴] ({{provider}}) - 총 {{count}}건:',
    patternListGlobalHeader: '[전역 패턴] ({{provider}}) - 총 {{count}}건:',
    patternListAllHeader: '[패턴] (범위={{scope}}) - 총 {{count}}건:',
    adrListHeader: '[ADR] ({{provider}}) - 총 {{count}}건:',
    searchHeader: '[검색: "{{query}}"] - {{count}}건 일치:',
    searchScopeHeader: '[검색: "{{query}}"] (범위={{scope}}) - {{count}}건 일치:',
    invalidScope: '[오류] 유효하지 않은 scope 값입니다: "{{scope}}".',
    searchOmitted: '(토큰 예산 때문에 {{count}}건을 표시하지 않았습니다.)',
    invalidSearchDetail: '[오류] 유효하지 않은 상세 수준입니다: "{{detail}}". summary, full 중 하나를 지정하십시오.',
    invalidSearchScope: '[오류] 유효하지 않은 검색 범위입니다: "{{scope}}". project, global, all 중 하나를 지정하십시오.',
    taskCreated: '[태스크 등록] {{code}}: {{title}} [{{status}}]',
    taskUpdated: '[태스크 갱신] {{code}}: {{title}} [{{status}}]',
    commitWith: '{{target}}와 함께 커밋 대기',
    taskCompleted: '[태스크 완료] {{code}}: {{title}} (커밋/참조: {{sha}})',
    taskPushed: '[푸시 확인] {{code}}: {{title}} (커밋: {{sha}})',
    taskPushedUnsupported: '푸시 확인 처리는 SQLite 저장소에서만 지원합니다.',
    taskReordered: '[서브태스크 순서 변경] {{parent}}: {{count}}건 갱신됨.',
    taskReorderReset: '[서브태스크 순서 초기화] {{parent}}: {{count}}건 기본 순서로 복원됨.',
    taskDeleted:
      '[태스크 삭제] {{code}}: {{title}} [{{status}}] (ACM 태스크 기록만 삭제됨; 코드 및 Git 커밋은 원복되지 않음)',
    taskDeleteCancelled: '[취소] 태스크 삭제가 취소되었습니다: {{code}}',
    taskDeleteConfirmHeader: '[태스크 삭제 재확인] {{code}}: {{title}} [{{status}}]',
    taskDeleteDetachNotice:
      '안내: 이 상위 태스크에 연결된 서브태스크 {{count}}건은 함께 삭제되지 않고 독립 태스크로 전환됩니다.',
    taskDeleteConfirmPrompt: '이 ACM 태스크 기록을 삭제하시겠습니까? (y/N): ',
    taskDeleteNeedsYes:
      '[재확인 필요] {{code}}({{title}}) 삭제를 확정하려면 --yes(-y) 옵션을 함께 지정하십시오. 안내: ACM 태스크 삭제는 태스크 기록만 삭제하며, 실제 코드 변경 사항이나 Git 커밋은 원복되지 않습니다.',
    cleanupSuggestionsHeader:
      '[정리 제안] 완료 또는 삭제로 정리가 필요한 태스크 {{count}}건:',
    cleanupSuggestionItem: '  - {{code}} [{{status}}]: {{reason}}',
    cleanupSuggestionCompare:
      '    -> 비교: npm run acm -- task show {{code}} | npm run acm -- task show {{relatedCode}}',
    cleanupSuggestionActions:
      '    -> 완료 처리(사용자 승인 후): npm run acm -- task complete {{code}} --reason="..." --approved | 삭제: npm run acm -- task delete {{code}}',
    cleanupSuggestionPauseFirst:
      '    -> 완료 처리(사용자 승인 후): npm run acm -- task complete {{code}} --reason="..." --approved | 삭제 전 보류 전환: npm run acm -- task update {{code}} --status=paused',
    leaseAcquired: '[Lease 점유] {{code}} -> {{owner}} (만료: {{expiresAt}})',
    leaseBusy: '[Lease 충돌] {{code}}는 현재 {{holder}}가 점유 중입니다 (만료: {{expiresAt}})',
    leaseReleased: '[Lease 해제] {{code}}',
    patternSaved: '[패턴 저장] {{code}} (v{{version}}): {{title}}',
    patternSavedGlobal: '[전역 패턴 저장] {{code}} (v{{version}}): {{title}} ({{path}})',
    patternPromoted: '[패턴 전역 승격] {{fromCode}} -> {{code}}: {{title}} ({{path}})',
    patternDeleteGlobalOnly: '[오류] 패턴 삭제는 전역 패턴(--global 또는 --scope=global)에서만 지원됩니다.',
    patternDeleteConfirmPrompt: '~/.acm/global/에서 이 전역 패턴을 삭제하시겠습니까? (y/N): ',
    patternDeleteNeedsYes: '[재확인 필요] 전역 패턴 {{code}}({{title}}) 삭제를 확정하려면 --yes(-y) 옵션을 함께 지정하십시오.',
    patternDeleteCancelled: '[취소] 전역 패턴 삭제가 취소되었습니다: {{code}}',
    patternDeletedGlobal: '[전역 패턴 삭제] {{code}}: {{title}}',
    adrSaved: '[ADR 저장] {{code}} [{{date}}]: {{title}}',
    migrateDryRun: '[미리보기] 마이그레이션 예정 ({{from}} -> {{to}}): 태스크={{tasks}}, 완료={{completedTasks}}, 패턴={{patterns}}, ADR={{adrs}}',
    migrateDone: '[이관 완료] 저장소가 "{{to}}"(으)로 전환되었습니다: 태스크={{tasks}}, 완료={{completedTasks}}, 패턴={{patterns}}, ADR={{adrs}}',
    migrateAlready: '[안내] 저장소 설정이 이미 "{{to}}"입니다. 레코드를 동기화했습니다.',
    exportJsonDone: '[JSON 내보내기 완료] 스냅샷 저장됨: {{out}}',
    exportMdDone: '[Markdown 내보내기 완료] 마크다운 파일 생성됨: {{out}}',
    exportHtmlDone: '[HTML 내보내기 완료] 오프라인 뷰어 스냅샷 저장됨: {{out}}',
    importDone: '[가져오기 완료] 전략={{strategy}}: 태스크={{tasks}}, 패턴={{patterns}}, ADR={{adrs}}, 건너뜀={{skipped}}',
    syncHelp: `
사용법: acm sync [옵션]

옵션:
  --pull                 원격 공유 메모리를 가져와 로컬 SQLite DB와 구조적으로 병합
  --push                 시크릿 스크러빙 후 orphan 브랜치에 스냅샷 커밋 및 원격 푸시
  --status               동기화 브랜치 상태, 공유 건수 및 최근 동기화 이력 조회
  --dry-run              실제 커밋/DB 변경 없이 병합·마스킹 예정 건수만 미리보기
  --branch=<이름>        동기화 대상 브랜치 지정 (기본값: acm-memory)
  --remote=<이름>        원격 저장소 지정 (기본값: origin)
  --scrub                이번 실행에 아웃바운드 Secret Scrubber 강제 활성화
  --no-scrub             아웃바운드 Secret Scrubber 비활성화 (비권장)
  --json                 JSON 형식으로 출력
`,
    syncInvalidRef: '[오류] 유효하지 않은 Git 브랜치 또는 원격 이름입니다: "{{ref}}"',
    syncRequiresSqlite: '[오류] Git orphan 동기화는 SQLite 저장소 모드에서만 동작합니다. 먼저 "acm migrate --to=sqlite"를 실행하십시오.',
    syncNonGitSkip: '[안내] Git 환경이 아니므로 Git orphan 동기화를 건너뜁니다.',
    syncStatusHeader: '[동기화 상태] 브랜치={{branch}} 원격={{remote}} 로컬SHA={{localSha}} 원격SHA={{remoteSha}} 최근동기화={{lastSync}}',
    syncDryRun: '[미리보기] 동기화 예정 ({{direction}} -> {{branch}}): 수신={{pulled}}, 송신={{pushed}}, 충돌해소={{conflictsResolved}}, 마스킹={{redactedCount}}',
    syncDone: '[동기화 완료] {{direction}} -> {{branch}} (커밋={{commitSha}}): 수신={{pulled}}, 송신={{pushed}}, 충돌해소={{conflictsResolved}}, 마스킹={{redactedCount}}',
    syncScrubWarn: '[Secret Scrubber] 동기화 전 민감정보 {{count}}건을 자동 마스킹했습니다 ({{types}}).',
    compactHelp: `
사용법: acm compact [옵션]

옵션:
  --dry-run              DB나 파일을 변경하지 않고 정리 예정 대상만 미리보기
  --days=<N>             retention.doneTaskFtsDays 일회성 재정의 (-1 = 무제한, 0 = 즉시)
  --sync-log-max=<N>     retention.syncLogMaxRows 일회성 재정의 (-1 = 무제한)
  --no-vacuum            FTS5 optimize, WAL 체크포인트 및 VACUUM 건너뛰기
  --export-archive       아카이브된 태스크를 .agents/acm/memory/archive/tasks-YYYY.jsonl로 백업
  --json                 JSON 형식으로 출력
`,
    configHelp: `
사용법: acm config <하위명령> [옵션]

하위명령:
  show                        현재 설정 전체 보기 (기본값)
  get <key>                   특정 설정 값 조회 (예: retention.doneTaskFtsDays, language)
  set <key> <value>           .agents/acm/config.json 설정 값 변경
                              변경 가능 키: language, retention.doneTaskFtsDays,
                              retention.doneTaskProjectionLimit, retention.syncLogMaxRows,
                              retention.stalePatternDays, retention.tombstoneRetentionDays,
                              storage.dbPath, storage.markdownProjection, sync.autoScrub,
                              mirror.enabled, mirror.autoScrub, mirror.maxHistory, mirror.dir,
                              viewer.autoRefreshIntervalSec, viewer.listInitialSize,
                              viewer.listPageSize
  set language <en|ko>        언어 전환: 수정되지 않은 ACM 규칙 블록, meta.json, task.md 투영만
                              다시 동기화 (메모리 데이터는 번역·변경하지 않음)
  --dry-run                   (set language) 파일을 쓰지 않고 변경/유지 대상만 미리 보기
  --json                      JSON 형식으로 출력
`,
    mirrorHelp: `
사용법: acm mirror <하위명령> [옵션]

하위명령:
  status                        현재 프로젝트의 섀도 미러 상태 조회 (기본값)
  list                          ~/.acm/mirrors/ 전체 프로젝트 미러 목록 조회
  sync [--scrub|--no-scrub]     즉시 섀도 미러 스냅샷 기록 (별칭: now, backup)
  restore [projectId]           섀도 미러 스냅샷을 현재 프로젝트로 복원
                                옵션: --project=<id>, --history=<파일명>, --strategy=merge|skip|replace, --dry-run
  purge [projectId]             프로젝트 섀도 미러 영구 삭제
                                옵션: --project=<id>, --all, -y|--yes, --dry-run
  --json                        JSON 형식으로 출력
`,
    statsHelp: `
사용법: acm stats [옵션]
        acm stats --tokens [토큰 옵션]

옵션:
  --json                 JSON 형식으로 출력

토큰 옵션 (--tokens):
  Claude Code 세션 기록(~/.claude/projects/<인코딩된 cwd>/*.jsonl, CLAUDE_CONFIG_DIR 반영)을 읽어
  API 호출 간 컨텍스트 증가분을 문자 비율로 ACM 범주와 명령별로 나누고,
  컴팩션 전까지의 캐시 재읽기를 포함한 가중 비용 비율을 보고합니다.
  --sessions-dir=<dir>   세션 기록 디렉터리 (기본값: 현재 프로젝트의 디렉터리)
  --session=<id|경로>    세션 하나만 분석 (id, id 접두어 또는 .jsonl 경로)
  --since=<날짜>         이 시각 이후 시작한 세션만 (YYYY-MM-DD 또는 ISO)
  --until=<날짜>         이 시각 이전 시작한 세션만 (날짜만 주면 그날 전체 포함)
  --last=<N>             (다른 필터 적용 후) 최근 N개 세션만
  --top=<N>              표시할 명령 수 (기본값: 10)
  --weights=<i,cw,cr,o>  입력·캐시쓰기·캐시읽기·출력 가중치 (기본값: 1,2,0.1,5)
`,
    invalidIntFlag: '[오류] {{flag}} 옵션 값이 올바르지 않습니다: "{{value}}". -1 이상의 정수를 입력하십시오.',
    compactSkipped: '[정리 건너뜀] "{{provider}}" 저장소 모드에서는 DB 정리가 생략됩니다.',
    compactDryRun: '[미리보기] 정리 예정: 아카이브 대상 태스크={{archivedTasks}}건, sync_log 정리={{prunedSyncLogs}}건, DB 크기={{sizeBefore}}',
    compactDone: '[정리 완료] 아카이브 태스크={{archivedTasks}}건, sync_log 정리={{prunedSyncLogs}}건, DB 크기={{sizeBefore}} -> {{sizeAfter}} (회수 {{reclaimed}})',
    compactArchiveFiles: '  [콜드 백업] 저장 경로: {{files}}',
    configHeader: '[ACM 설정] 저장소={{provider}} 명시설정={{explicit}}',
    configUnknownKey: '[오류] 존재하지 않는 설정 키입니다: "{{key}}"',
    configInvalidValue: '[오류] "{{key}}"에 대한 잘못된 설정 값입니다: "{{value}}"',
    configImmutableOrUnknown: '[오류] 알 수 없거나 읽기 전용 설정 키입니다: "{{key}}"',
    configUpdated: '[설정 변경] {{key}} = {{value}}',
    configLanguageDryRun: '[미리 보기] language: {{from}} -> {{to}} (파일 변경 없음)',
    configLanguageMeta: '  [meta.json] language: {{from}} -> {{to}}',
    configLanguageWillUpdate: '  변경 예정: {{files}}',
    configLanguageWillKeep: '  유지 예정 (사용자 수정됨): {{files}}',
    configLanguageRulesSynced: '  [규칙 동기화] {{files}}',
    configLanguageRulesPreserved: '  [유지: 사용자 수정됨] {{files}}',
    configLanguageProjectionPlanned: '  task.md 투영을 "{{lang}}"(으)로 다시 생성할 예정',
    configLanguageProjection: '  [투영] task.md를 "{{lang}}"(으)로 다시 생성함',
    configLanguageSelfRepo:
      '  [건너뜀] ACM 패키지 저장소로 감지되어 규칙 파일은 변경하지 않음 (config.json만 변경).',
    configLanguageEnvOverride:
      '  [경고] 실행 시 ACM_LANG={{env}}가 config.language보다 우선 적용됩니다. "{{lang}}"을(를) 쓰려면 ACM_LANG을 해제하세요.',
    externalDbSqliteOnly: '[오류] storage.dbPath는 storage.provider가 "sqlite"일 때만 변경할 수 있습니다.',
    configDbPathMigrated: '  [DB 이관] {{from}} -> {{to}} (태스크={{tasks}}, 패턴={{patterns}}, ADR={{adrs}})',
    statsHeader: '[ACM 현황] 저장소={{provider}} 스키마=v{{schemaVersion}} DB크기={{size}}',
    statsExternalDb: '  DB 경로  : {{path}} (외부 저장소)',
    statsTasks: '  태스크   : 전체={{total}}, 활성={{active}}, 대기={{ready}}, 완료={{done}}, 아카이브={{archived}}',
    statsPatterns: '  패턴     : 전체={{total}}, 활성={{active}}, 대체됨={{superseded}}, 아카이브={{archived}}',
    statsAdrs: '  ADR      : 전체={{total}} | sync_log={{syncLogs}}',
    statsGlobal: '  전역패턴 : 전체={{total}}, 활성={{active}} ({{path}})',
    statsRetention: '  보존정책 : doneTaskFtsDays={{doneTaskFtsDays}}, doneTaskProjectionLimit={{doneTaskProjectionLimit}}, syncLogMaxRows={{syncLogMaxRows}}',
    tokenStatsHeader: '[ACM 토큰 오버헤드] 세션={{sessions}} 호출={{calls}} 가중비용={{cost}} (가중치 입력 {{wi}} / 캐시쓰기 {{wcw}} / 캐시읽기 {{wcr}} / 출력 {{wo}})',
    tokenStatsDir: '  기록 위치 : {{dir}}',
    tokenStatsFilter: '  필터      : {{filter}}',
    tokenStatsAcmTotal: '  ACM 합계  : 가중비용의 {{ratio}} ({{cost}})',
    tokenStatsCategoryHeader: '  범주별:',
    tokenStatsCategoryRow: '    {{label}}{{ratio}} 횟수={{count}} 토큰={{tokens}}',
    tokenStatsCommandHeader: '  명령별 상위 {{top}}개:',
    tokenStatsCommandRow: '    {{key}}{{category}}{{ratio}} 횟수={{count}} 토큰={{tokens}}',
    tokenStatsBucketHeader: '  세션 길이별(호출 수):',
    tokenStatsBucketRow: '    {{bucket}} 세션={{sessions}} ACM={{ratio}} (최소 {{min}} / 최대 {{max}})',
    tokenStatsSessionHeader: '  세션별:',
    tokenStatsSessionTruncated: '    (전체 {{total}}개 중 최근 {{shown}}개 표시, 전체는 --json)',
    tokenStatsSessionRow: '    {{started}}  {{id}}  호출={{calls}} 컴팩션={{compactions}} ACM={{ratio}}',
    tokenStatsNote: '  참고: 고정 지시문(진입 포인터, MCP 서버 지시문)은 세션별 토큰/문자 비율로 환산한 추정치이며, 시스템 프롬프트에 직접 들어가는 내용(로드된 도구 스키마 등)은 측정하지 않습니다.',
    tokenStatsEmpty: '[ACM 토큰 오버헤드] 분석할 세션 기록이 없습니다: {{dir}}',
    tokenStatsDirMissing: '[오류] Claude Code 세션 기록 디렉터리를 찾을 수 없습니다: {{dir}} (--sessions-dir로 지정하십시오)',
    tokenStatsInvalidWeights: '[오류] --weights 값이 올바르지 않습니다: "{{value}}". 입력,캐시쓰기,캐시읽기,출력 순서의 0 이상 숫자 4개를 입력하십시오 (예: 1,2,0.1,5).',
    tokenStatsInvalidDate: '[오류] 날짜 형식이 올바르지 않습니다: "{{value}}". YYYY-MM-DD 또는 ISO 날짜·시각을 입력하십시오.',
    tokenStatsInvalidInt: '[오류] {{flag}} 옵션 값이 올바르지 않습니다: "{{value}}". 1 이상의 정수를 입력하십시오.',
    tokenStatsCatInstructions: '고정 지시문',
    tokenStatsCatGovernance: '거버넌스 읽기',
    tokenStatsCatTaskCli: '태스크 CLI',
    tokenStatsCatCommit: 'commit',
    tokenStatsCatCliOther: '기타 ACM CLI',
    tokenStatsCatMcp: 'MCP',
    mirrorStatusHeader: '[섀도 미러] projectId={{projectId}} enabled={{enabled}} autoScrub={{autoScrub}}',
    mirrorStatusMissing: '(이 프로젝트에 아직 생성된 섀도 미러 스냅샷이 없습니다.)',
    mirrorListHeader: '[섀도 미러 목록] ({{dir}}) - 총 {{count}}개 프로젝트:',
    mirrorSyncDone: '[미러 동기화 완료] {{projectId}} -> {{dir}} (태스크={{tasks}}, 패턴={{patterns}}, ADR={{adrs}}, 마스킹={{scrubbed}})',
    mirrorSyncUnchanged: '[미러 최신 상태] {{projectId}} ({{dir}}) 스냅샷이 이미 최신입니다.',
    mirrorSyncSkipped: '[미러 동기화 건너뜀] 사유: {{reason}}',
    mirrorSyncScrubWarn: '[Secret Scrubber] 미러 사본에서 민감정보 {{count}}건을 자동 마스킹했습니다 ({{types}}).',
    mirrorRestoreDone: '[미러 복원 완료] {{projectId}} (전략={{strategy}}): 태스크={{tasks}}, 패턴={{patterns}}, ADR={{adrs}}',
    mirrorRestoreDryRun: '[미리보기] 미러 복원 예정 {{projectId}} (전략={{strategy}}): 태스크={{tasks}}, 패턴={{patterns}}, ADR={{adrs}}',
    mirrorRestoreHistoryNotice: '  [이력 폴백] 주 스냅샷을 읽을 수 없거나 손상되어 이력 스냅샷({{file}})으로 자동 복구했습니다.',
    mirrorPurgeDone: '[미러 삭제 완료] {{projectId}} 제거됨 ({{dir}}, 확보 {{size}})',
    mirrorPurgeDryRun: '[미리보기] 미러 삭제 예정: {{projectId}} ({{dir}}, {{size}})',
    mirrorPurgeAllDone: '[전체 미러 삭제 완료] {{count}}개 프로젝트 미러 삭제됨 (확보 {{size}})',
    mirrorPurgeConfirmPrompt: '이 외부 섀도 미러를 영구 삭제하시겠습니까? (y/N): ',
    mirrorPurgeNeedsYes: '[재확인 필요] 섀도 미러를 영구 삭제하려면 --yes (-y) 또는 --force (-f) 옵션을 함께 지정하십시오.',
    mirrorPurgeCancelled: '[취소] 섀도 미러 삭제가 취소되었습니다.',
    mirrorNotFound: '[미러 안내] "{{id}}"에 해당하는 섀도 미러를 찾을 수 없습니다.',
  },

  knowledge: {
    relatedHeader: '[관련 지식] {{items}}',
    relatedHint: '  -> 관련이 있으면 착수 전에 확인하십시오(acm pattern show <P-코드> / acm adr show <LOG-코드>).',
    candidatePattern: '[L2 후보] {{code}} 패턴(P-) 후보 - 근거: {{reasons}}',
    candidateAdr: '[L2 후보] {{code}} ADR(LOG-) 후보 - 근거: {{reasons}}',
    candidateHint:
      '  -> 거버넌스 3·4절 기준으로 판정해 기록 초안을 사용자에게 제안하고, 승인 후 기록하십시오(acm pattern add --tag={{code}} / acm adr add --task={{code}}).',
    reasonRootCause: '근본 원인·재발({{terms}})',
    reasonFix: '수정 유형({{terms}})',
    reasonReuse: '재사용 해법({{terms}})',
    reasonStructure: '구조·설정 결정({{terms}})',
    reasonConfigPath: '설정·구조 파일({{terms}})',
    reasonBreadth: '광범위 변경(최상위 {{dirs}}개 영역, {{files}}개 경로)',
    healthLine:
      '  L2 지식  : 패턴={{patterns}}(마지막 {{lastPattern}}), ADR={{adrs}}(마지막 {{lastAdr}}), 마지막 기록 이후 완료 태스크={{since}}',
    usageLine: '  L2 활용  : 검색 노출={{search}}, 추천 노출={{suggest}}, 상세 열람={{open}} ({{since}}부터, 이 PC 기준)',
    usageNeverOpened: '             열람한 적 없음: 패턴 {{patterns}}/{{patternTotal}}, ADR {{adrs}}/{{adrTotal}}',
    usageStale: '             {{days}}일 이상 열람·수정하지 않은 패턴 {{count}}건: {{codes}}',
    staleWarning:
      '[L2 경고] 마지막 패턴·ADR 기록 이후 태스크 {{since}}건이 완료되었습니다(기준 {{threshold}}건). 재사용할 지식이 기록되지 않고 있습니다.',
    staleNoCandidates: '  최근 완료 태스크 {{recent}}건에서 기록 후보를 찾지 못했습니다.',
    staleCandidatesHeader: '  최근 완료 태스크 {{recent}}건 중 기록 후보 {{count}}건:',
    staleCandidateItem: '    - {{code}} [{{kinds}}] {{title}}',
    staleCandidatesHint:
      '  -> acm task show <코드>로 내용을 확인하고 거버넌스 3·4절 기준에 맞으면 사용자에게 기록을 제안하십시오.',
    lookupPartialFailed: '[L2 경고] 지식 조회 일부가 실패했습니다({{sources}}): {{detail}}. 표시된 힌트가 불완전할 수 있습니다.',
    lookupFailed: '[L2 경고] 지식 조회가 실패했습니다({{sources}}): {{detail}}. 관련 지식과 기록 후보를 확인하지 못했습니다.',
    healthUnknown: '  L2 지식: 판단 불가 - {{sources}}을(를) 읽지 못했습니다({{detail}}). 정체 진단을 건너뛰었습니다.',
    srcPatternSearch: '패턴 검색',
    srcAdrSearch: 'ADR 검색',
    srcPatternList: '패턴 목록',
    srcAdrList: 'ADR 목록',
    srcTaskList: '태스크 목록',
    srcAssess: '지식 판정',
  },

  mcp: {
    help: `
ACM Stdio MCP 서버

사용법:
  npx agent-context-memory mcp [옵션]
  node .agents/acm/runtime/mcp-server.cjs [옵션]

옵션:
  --print-config         MCP 클라이언트용 JSON 설정 스니펫 출력
  --sync-plugin          Antigravity 플러그인 또는 IDE MCP 설정 파일 비파괴 자동 동기화
  --ide=<목록>           대상 IDE: antigravity(기본값), vscode, cursor, claude, windsurf, all
  --scope=<범위>         설정 범위: project 또는 global (IDE별 기본값 지원)
  --dedupe-global        ~/.gemini/config/mcp_config.json 내 중복 agent-context-memory 항목 정리 (백업 생성)
  --dry-run              파일을 변경하지 않고 동기화 결과만 미리보기
  --json                 --print-config 또는 --sync-plugin 결과를 순수 JSON으로 출력
  --root=<경로>          대상 워크스페이스 루트 경로 (기본값: 현재 디렉터리)
  -l, --lang <en|ko>     CLI 안내 및 검증 오류 언어 지정
  -h, --help             도움말 표시
`,
    printConfigHeader: '[ACM MCP] 바로 붙여넣을 수 있는 MCP 클라이언트 JSON 설정 스니펫 (대상 경로: {{rootDir}}):',
    printConfigNote: '안내: 위 "mcpServers" 항목 중 하나를 Antigravity, Claude Code, Cursor 등의 MCP 설정 파일에 병합하세요. 로그는 stderr로만 출력되며 stdio로 JSON-RPC 2.0 통신합니다.',
    syncHeader: '[ACM MCP 동기화] IDE 플러그인/MCP 설정 동기화 결과 (v{{version}}):',
    syncItem: '  - {{ide}}: [{{status}}] {{files}}',
    syncDuplicateWarn: '    [안내] {{path}} 에 중복 등록이 감지되었습니다. --dedupe-global 옵션으로 백업 후 안전하게 정리할 수 있습니다.',
    syncDeduped: '    [정리 완료] {{path}} 의 중복 항목을 제거했습니다 (백업: {{backup}}).',
    syncParseError: '    [경고] {{file}} JSON 파싱 실패({{error}})로 원본 파일을 보존했습니다.',
    syncInvalidIde: '[오류] 지원하지 않는 IDE 대상입니다: "{{ide}}". 지원 목록: {{supported}}',
  },

  viewer: {
    viewHelp: `
사용법: acm view [옵션]

옵션:
  --tab=<tasks|patterns|adrs|archive>  조회할 탭 선택 (기본값: tasks)
  --status=<all|active|ready|done|...> 태스크 상태 필터 (기본값: all)
  --scope=<project|global|all|all-projects>  패턴/검색 범위 (기본값: project)
  --global                             --scope=global 축약 (전역 공통 패턴만)
  --include-global                     --scope=all 축약 (현재 프로젝트 + ~/.acm/global/)
  --all-projects                       --scope=all_projects 축약 (+ ~/.acm/mirrors/*)
  --project=<idOrName>                 전 프로젝트 검색 시 특정 projectId/이름 필터
  --search=<검색어>, -q <검색어>       저장소 내 키워드 검색
  --id=<코드|UID>                      단일 레코드 상세 조회
  --limit=<N>                          최대 표시 건수 (기본값: 50)
  -i, --interactive                    대화형 터미널 UI 실행 (TTY 전용)
  --read-only                          대화형 TUI에서 쓰기 액션 비활성화
  --no-color                           ANSI 컬러 출력 비활성화
  --json                               JSON 형식으로 출력
`,
    uiHelp: `
사용법: acm ui [옵션]

옵션:
  --port=<N>                           루프백 HTTP 포트 (기본값: 43821, 사용 중 시 자동 폴백)
  --no-open                            시스템 브라우저 자동 실행 건너뛰기
  --read-only                          UI에서 태스크 편집 및 DB 정리 기능 비활성화
  --tab=<tasks|patterns|adrs|archive>  초기 활성 탭 (기본값: tasks)
  -l, --lang <en|ko>                   뷰어 UI 언어 지정
`,
    invalidTab: '[오류] 잘못된 뷰어 탭입니다: "{{tab}}". tasks, patterns, adrs, archive 중 하나를 지정하십시오.',
    invalidStatus: '[오류] 잘못된 태스크 상태 필터 또는 값입니다: "{{status}}".',
    invalidScope: '[오류] 잘못된 뷰어 범위입니다: "{{scope}}". project, global, all, all_projects 중 하나를 지정하십시오.',
    invalidPort: '[오류] 잘못된 포트 번호입니다: "{{port}}". 0에서 65535 사이의 정수를 지정하십시오.',
    doneTransitionBlocked: '[오류] 뷰어에서는 태스크를 직접 "done" 상태로 전환할 수 없습니다. 명시적 Git 커밋(acm commit)을 사용하십시오.',
    doneTaskImmutable: '[오류] 이미 완료된 태스크({{code}})는 뷰어에서 수정할 수 없습니다.',
    readOnlyBlocked: '[오류] 뷰어가 읽기 전용(--read-only) 모드로 실행 중입니다.',
    uninitializedWorkspaceBlocked:
      '[오류] ACM이 초기화되지 않은 디렉터리({{rootDir}})에서는 쓰기 작업을 수행할 수 없습니다. 프로젝트 폴더에서 "npx -y agent-context-memory init"을 먼저 실행하십시오.',
    pluginWorkspaceBlocked:
      '[오류] IDE 플러그인 또는 내부 설정 디렉터리({{rootDir}})는 ACM 워크스페이스로 열 수 없습니다.',
    deleteConfirmRequired: '[오류] 태스크({{code}}) 삭제에는 명시적 재확인(confirm: true)이 필요합니다.',
    completeConfirmRequired:
      '[오류] 뷰어에서 태스크({{code}}) 완료 처리에는 명시적 재확인(confirm: true)이 필요합니다.',
    archiveConfirmRequired:
      '[오류] 뷰어에서 태스크({{code}})를 아카이브하려면 명시적 재확인(confirm: true)이 필요합니다.',
    commitConfirmRequired:
      '[오류] 뷰어에서 커밋을 실행하려면 명시적 재확인(confirm: true)이 필요합니다.',
    commitNonGitBlocked:
      '[오류] Git 저장소가 아닌 워크스페이스에서는 커밋을 실행할 수 없습니다.',
    commitNotReady:
      '[오류] 태스크 {{code}} 상태가 {{status}}입니다. [커밋 대기] 태스크만 커밋할 수 있습니다.',
    commitApprovalSingleOnly:
      '[오류] 승인 코드와 태스크 묶기는 단독 커밋에만 사용할 수 있습니다. 보류된 태스크를 하나씩 커밋하세요.',
    commitInProgress:
      '[오류] 이 워크스페이스에서 다른 커밋이 이미 실행 중입니다. 잠시 후 다시 시도하세요.',
    commitEmptyMessage: '[오류] 커밋 메시지는 비어 있을 수 없습니다.',
    commitFailed: '[오류] 커밋 실패: {{detail}}',
    nonTtyFallback: '[안내] 비대화형 터미널이 감지되어 TUI 대신 정적 뷰어 출력을 표시합니다.',
    clackUnavailableFallback:
      '[안내] 현재 환경에서 @clack/prompts를 불러올 수 없어 대화형 TUI 대신 정적 뷰어 출력을 표시합니다.',
    serverStarted: '[ACM UI] 로컬 루프백 뷰어가 실행되었습니다: {{url}}',
    serverReadOnlyNote: '         모드: 읽기 전용 (--read-only)',
    serverStopHint: '         종료하려면 Ctrl+C를 누르십시오.',
    serverClosed: '[ACM UI] 로컬 뷰어 서버가 종료되었습니다.',
  },

  cloud: {
    help: `
사용법: acm cloud <하위명령> [옵션]

하위 명령:
  setup               온라인 동기화 Provider 설정 (github-vault, google-drive 또는 local-folder)
  status              로컬 vs 원격 리비전 및 온라인 동기화 상태 조회
  list                원격 저장소/폴더에 등록된 전체 프로젝트 목록 조회
  push                원격 변경사항 선병합 후 DB/MD 메모리·설정·선택적 커스텀 설정 업로드
  pull                원격 스냅샷 다운로드, 사전 백업 생성 후 로컬 병합/복원
  diff                변경 없이 로컬과 원격의 차이(레코드·공유 설정·커스텀 파일) 비교
  unlink              현재 프로젝트의 온라인 동기화 연결 해제
  logout              로컬에 저장된 온라인 인증 정보 삭제 (~/.acm/credentials.json, 특정 Provider는 --provider=<이름>)
  branch <동작>       (github-vault) 금고 브랜치를 프로필처럼 관리: list | create | switch | reset | delete
  profile <동작>      (모든 Provider) 이 프로젝트의 클라우드 프로필 관리: list | create | clone | rename |
                      switch | reset | delete

setup 옵션:
  --provider=<이름>         Provider 지정: github-vault, google-drive 또는 local-folder
  --repo=<owner/repo>       비공개 GitHub 금고 저장소명 (기본값: <사용자>/acm-memory-vault)
  --branch=<이름>           GitHub 금고 브랜치 (기본값: main)
  --token=<pat>             GitHub 토큰 (~/.acm/credentials.json에만 격리 저장, 프로젝트에 미저장)
  --no-create-repo          대상 비공개 저장소가 없을 때 자동 생성하지 않음
  --folder=<경로>           로컬 클라우드 동기화 폴더 경로 (OneDrive / Google Drive 앱 / iCloud / Dropbox)
  --client-id=<ID>          (google-drive) 직접 발급한 OAuth Desktop 클라이언트 ID (또는 ACM_GDRIVE_CLIENT_ID)
  --client-secret=<값>      (google-drive) OAuth Desktop 클라이언트 Secret (또는 ACM_GDRIVE_CLIENT_SECRET)
  --no-browser              (google-drive) 브라우저를 열지 않고 인증 URL만 출력
  --project-id=<ID>         자동 생성되는 프로젝트 식별자 직접 지정
  --include-custom-config   ACM 기본 자산 외 프로젝트별 커스텀 규칙/스킬/에이전트 설정도 함께 동기화
  --no-custom-config        프로젝트별 커스텀 설정 제외 (기본값)
  --scrub                   업로드 전 민감정보 마스킹(Secret Scrubber) 활성화
  --no-scrub                업로드 전 민감정보 마스킹(Secret Scrubber) 비활성화 (기본: 활성)
  --non-interactive         프롬프트 없이 비대화형 실행
  --dry-run                 원격/로컬 변경 없이 미리보기
  --json                    JSON 형식으로 출력

push / pull 옵션:
  --strategy=<merge|replace>  (pull) 병합(기본값) 또는 로컬 레코드 교체
  --apply-root-rules          (pull) Git 추적 중인 루트 규칙 파일(AGENTS.md 등) 덮어쓰기 허용
  --no-backup                 (pull) 적용 전 .acm-backup-cloud-*.zip 사전 백업 생성 건너뛰기
  --force                     (push) 원격 선병합 없이 강제 덮어쓰기 업로드
  --prefer=<newer|local|remote>
                              (push/pull) 차이가 있는 레코드·설정·파일을 프롬프트 없이 결정:
                              newer = 레코드는 최근 수정 우선, 설정·파일은 방향 기준(push=로컬, pull=원격) (기본값)
                              local / remote = 항상 해당 쪽 사용
  --direction=<push|pull>     (diff) 권장 쪽을 정하는 비교 방향 (기본값: push)

  대화형 터미널에서 push/pull(merge)은 먼저 로컬과 원격의 차이를 보여주고 '모두 로컬 / 모두 원격 /
  항목별 선택 / 최근 수정 우선' 중에서 고르게 합니다. 권장 쪽: push=로컬, pull=원격.
  한쪽에만 있는 레코드는 항상 자동으로 합칩니다.
  SQLite 저장소에서는 마지막 동기화 이후 양쪽이 모두 고친 레코드를 필드별로 합칩니다. 양쪽이 다르게
  바꾼 필드는 최근 수정 쪽을 쓰고 버려진 값을 충돌로 표시합니다. 이런 레코드가 있으면 자동 병합을
  권장합니다. local / remote를 고르면 레코드 전체에 적용합니다.

logout 옵션:
  --revoke                    (google-drive) Google 계정에서 ACM 접근 권한까지 철회합니다. 같은 Google 계정을
                              쓰는 모든 PC가 로그아웃되며, 각 PC에서 setup을 다시 실행해야 합니다.
                              지정하지 않으면 이 PC에 저장된 토큰만 삭제합니다.

branch (github-vault 프로필) 사용법:
  프로필 브랜치 이름은 자동 발급됩니다: <projectId>--<6자 코드> (예: my-app-1a2b3c4d--K7M29A).
  switch/delete에서 이름을 생략하면 대화형 터미널에서 목록으로 고릅니다.
  acm cloud branch [list]                 기본·현재 브랜치와 이 프로젝트의 프로필, 브랜치별 슬롯(리비전, 갱신 시각, PC) 조회
      --all                               다른 프로젝트 브랜치까지 모두 표시
  acm cloud branch create                 새 프로필 생성 (현재 브랜치 HEAD 복제, 이름 자동 발급)
      --from=<브랜치>                     현재 브랜치 대신 지정 브랜치에서 복제
      --empty                             프로젝트가 없는 빈 초기 커밋에서 시작
      --switch                            생성 직후 새 프로필로 전환
  acm cloud branch switch [이름]          프로필처럼 전환: 사전 백업 후 로컬 메모리를 해당 브랜치 슬롯으로
                                          교체 (브랜치에 아직 슬롯이 없으면 로컬 데이터 유지)
      --create [--from=<b>|--empty]       이름 없이 새 프로필을 발급·생성한 뒤 전환
      --no-backup / --apply-root-rules / --skip-custom-config   pull과 동일
  acm cloud branch reset [이름]           브랜치에서 현재 프로젝트 슬롯만 삭제 (이력 보존, 기본: 현재 브랜치)
      --all                               브랜치 전체를 빈 초기 커밋으로 강제 재설정
                                          (모든 프로젝트와 해당 브랜치 이력 제거)
  acm cloud branch delete [이름]          브랜치 삭제 (현재 사용 중이거나 저장소 기본 브랜치는 불가)
  -y, --yes                               확인 프롬프트 생략 (--non-interactive / --json 실행 시 필수)
  --dry-run                               원격/로컬 변경 없이 미리보기

profile 사용법 (github-vault, google-drive, local-folder):
  프로필은 같은 Provider에 이 프로젝트의 메모리를 따로 보관합니다. ID는 6자 코드로 자동 발급되며
  "default"는 원래 저장 위치입니다. push / pull은 항상 현재 프로필을 대상으로 합니다.
  acm cloud profile [list]                이 프로젝트의 프로필 조회 (ID, 이름, 리비전, 현재·기본 표시)
  acm cloud profile create [--name=<이름>]  빈 프로필 생성
      --from=<ID>                         다른 프로필을 복제해 생성 (clone과 동일)
  acm cloud profile clone <ID> [--name=]  <ID> 프로필을 복제해 새 프로필 생성
  acm cloud profile rename <ID> --name=<이름>  표시 이름 변경 (default 불가)
  acm cloud profile switch [ID]           백업 후 로컬 메모리를 해당 프로필 데이터로 교체
                                          (프로필이 비어 있으면 로컬 유지). 병합 Pull과 달리 합치지
                                          않으므로, 현재 프로필에 Push하지 않은 로컬 변경은 백업에만 남습니다.
      --skip-custom-config                프로필의 커스텀 설정 파일을 적용하지 않음
  acm cloud profile reset [ID]            프로필의 원격 데이터 비우기 (기본: 현재 프로필, 로컬은 유지)
  acm cloud profile delete [ID]           프로필 삭제 (기본·현재 프로필은 불가)
  -y, --yes                               확인 프롬프트 생략 (--non-interactive / --json 실행 시 필수)
  --dry-run                               원격/로컬 변경 없이 미리보기
`,
    notConfigured: '[오류] 이 프로젝트에 온라인 동기화가 설정되지 않았습니다. 먼저 `acm cloud setup`을 실행하십시오.',
    providerRequired: '[오류] 온라인 동기화 Provider를 지정하십시오 (--provider=github-vault|google-drive|local-folder).',
    unsupportedProvider: '[오류] 지원하지 않는 온라인 Provider입니다: "{{provider}}". 지원 목록: {{supported}}',
    invalidProjectId: '[오류] 잘못된 projectId입니다: "{{projectId}}". 영문 소문자, 숫자, ".", "_", "-"만 사용할 수 있습니다.',
    invalidStrategy: '[오류] 잘못된 pull 전략입니다: "{{strategy}}". "merge" 또는 "replace"를 지정하십시오.',
    githubTokenMissing:
      '[오류] GitHub 인증 토큰을 찾을 수 없습니다. ACM_GITHUB_TOKEN 설정, `gh auth login` 실행, 또는 --token=<pat>를 지정하십시오.',
    folderMissing: '[오류] 로컬 클라우드 동기화 폴더 경로가 필요합니다 (--folder=<경로>).',
    githubPrivateRepoHint: '개인 GitHub 계정에 비공개(Private) 저장소가 생성·사용됩니다 (무료, 멀티 PC 동기화)',
    localFolderHint: 'PC의 OneDrive / Google Drive 앱 / iCloud / Dropbox 동기화 폴더 사용 (토큰 불필요)',
    githubPrivateNotice:
      '[안내] github-vault 방식을 선택하면 개인 GitHub 계정에 비공개(Private) 저장소가 생성·사용됩니다. 보안을 위해 공개(Public) 저장소는 허용되지 않습니다.',
    githubPromptToken: 'GitHub Personal Access Token(PAT, repo 권한 포함)을 입력하십시오:',
    githubPromptRepo: '사용할 비공개 금고 저장소명을 입력하십시오 ([owner/]repo):',
    githubPromptCreateRepo:
      '비공개 저장소 "{{repo}}"가 아직 없습니다. 지금 GitHub에 새 비공개(Private) 저장소를 생성해 연결할까요?',
    githubRepoNotFoundHint:
      '[안내] --no-create-repo 옵션을 제거하고 다시 실행하거나 GitHub에서 비공개 저장소를 먼저 생성하십시오.',
    githubRepoPublicError:
      '[오류] 대상 저장소 "{{repo}}"는 공개(Public) 저장소입니다. 민감한 작업 문맥 유출 방지를 위해 공개 저장소는 차단됩니다.',
    githubRepoCreatePermError:
      '[오류] 비공개 저장소 "{{repo}}"를 생성할 토큰 권한이 부족합니다. Classic 토큰의 "repo" 또는 Fine-grained 토큰의 "Administration: Read & Write" 권한을 확인하십시오.',
    githubPrivateRepoCreated: '[Cloud] 새 비공개(Private) GitHub 금고 저장소를 생성했습니다: {{repo}} ({{url}})',
    githubPrivateRepoWouldCreate: '[Dry-Run] 새 비공개(Private) GitHub 금고 저장소를 생성할 예정입니다: {{repo}} ({{url}})',
    githubPrivateRepoLinked: '[Cloud] 기존 비공개(Private) GitHub 금고 저장소에 연결했습니다: {{repo}} ({{url}})',
    localFolderLinked: '[Cloud] 로컬 클라우드 동기화 폴더에 연결했습니다: {{folder}}',
    setupCancelled: '[Cloud] 온라인 동기화 설정을 취소했습니다.',
    promptProvider: '사용할 온라인 동기화 방식을 선택하십시오:',
    promptFolder: '로컬 클라우드 동기화 폴더 경로를 입력하십시오 (예: OneDrive/Google Drive 폴더):',
    promptProjectSlot: '원격에 등록된 프로젝트가 발견되었습니다. 연결할 슬롯을 선택하십시오:',
    promptProjectSlotNew: '새 프로젝트 슬롯 생성/사용: {{projectId}}',
    promptProjectId: '프로젝트 식별자(projectId):',
    promptIncludeCustomConfig:
      'ACM 기본 파일 외 프로젝트별 커스텀 설정(.agents/rules/* 등)도 함께 동기화할까요?',
    promptAutoScrub: '업로드 전 민감정보 자동 마스킹(Secret Scrubber)을 활성화할까요? (권장)',
    setupDone: '[Cloud] 설정 완료: provider={{provider}} projectId={{projectId}} customConfig={{includeCustomConfig}}',
    statusHeader: '[Cloud 상태] provider={{provider}} projectId={{projectId}} state={{syncState}}',
    listEmpty: '[Cloud] 원격 저장소에 등록된 프로젝트가 없습니다.',
    listHeader: '[Cloud] 원격 프로젝트 목록 ({{count}}건):',
    pushDone: '[Cloud Push] projectId={{projectId}} rev={{revision}} 업로드={{pushed}} 원격병합={{pulled}} 충돌해결={{conflicts}} 마스킹={{redacted}}',
    pushDryRun: '[Cloud Push Dry-Run] projectId={{projectId}} 다음리비전={{revision}} 업로드예정={{pushed}} 원격병합예정={{pulled}} 마스킹={{redacted}}',
    pullEmpty: '[Cloud Pull] projectId={{projectId}}에 대한 원격 스냅샷이 아직 없습니다.',
    pullDone: '[Cloud Pull] projectId={{projectId}} rev={{revision}} 전략={{strategy}} 가져옴={{pulled}} 충돌해결={{conflicts}} 사전백업={{backup}}',
    pullDryRun: '[Cloud Pull Dry-Run] projectId={{projectId}} rev={{revision}} 전략={{strategy}} 가져올항목={{pulled}} 충돌={{conflicts}}',
    pullSkippedRootRules: '[안내] Git 추적 보호로 루트 규칙 파일 덮어쓰기를 건너뛰었습니다: {{files}} (강제 적용은 --apply-root-rules)',
    unlinkDone: '[Cloud] 현재 프로젝트의 온라인 동기화 연결을 해제했습니다 (projectId={{projectId}}).',
    logoutDone: '[Cloud] 로컬에 저장된 온라인 인증 정보를 삭제했습니다 (provider={{provider}}).',
    gdriveRevokeHint:
      '[안내] Google 계정의 ACM 접근 권한은 아직 남아 있습니다. 철회하려면(이 계정을 쓰는 모든 PC가 로그아웃됨) `acm cloud logout --provider=google-drive --revoke`를 실행하거나 https://myaccount.google.com/permissions 에서 ACM을 제거하십시오.',
    gdriveRevoked:
      '[Cloud] 이 Google 계정의 ACM Google Drive 접근 권한을 철회했습니다. 같은 계정을 쓰는 다른 PC에서는 `acm cloud setup --provider=google-drive`를 다시 실행해야 합니다.',
    gdriveRevokeAlready: '[Cloud] Google 접근 권한이 이미 철회되었거나 만료되어 철회할 것이 없습니다.',
    gdriveRevokeSkipped: '[안내] 이 PC에는 Google Drive 인증 정보가 없어 철회할 것이 없습니다.',
    gdriveRevokeFailed:
      '[경고] Google 접근 권한을 철회하지 못했습니다 ({{error}}). 로컬 인증 정보는 삭제했습니다. 직접 철회하려면 https://myaccount.google.com/permissions 에서 ACM을 제거하십시오.',
    revokeUnsupported: '[오류] --revoke는 google-drive에만 사용할 수 있습니다 (provider={{provider}}). 아무것도 삭제하지 않았습니다.',
    gdriveHint: 'Google Drive의 숨김 앱 전용 폴더에 저장 (브라우저 로그인, drive.appdata 권한만 사용)',
    gdriveNotice:
      '[안내] google-drive는 Google Drive의 ACM 전용 숨김 앱 데이터 폴더(scope: drive.appdata)에만 메모리를 저장하며, 다른 Drive 파일에는 접근하지 않습니다.',
    gdriveOpeningBrowser: '[Cloud] Google 로그인을 위해 브라우저를 엽니다...',
    gdriveOpenManually:
      '[Cloud] 이 PC의 브라우저에서 아래 URL을 열어 ACM을 인증하십시오 (SSH 환경에서는 127.0.0.1 콜백 포트를 포워딩하십시오):',
    gdriveBrowserFailed: '[Cloud] 브라우저를 자동으로 열지 못했습니다. 아래 URL을 직접 여십시오:',
    gdriveWaiting: '[Cloud] Google 인증 완료를 기다리는 중입니다 (5분 후 타임아웃)...',
    gdriveLinked: '[Cloud] Google Drive 앱 데이터 폴더에 연결했습니다 (계정: {{account}})',
    gdriveWouldAuthorize: '[Dry-Run] Google Drive 인증(drive.appdata 권한)을 위해 브라우저를 열 예정입니다.',
    gdriveAuthRequired:
      '[오류] 이 PC에서 Google Drive 인증이 되어 있지 않습니다. `acm cloud setup --provider=google-drive`를 실행하십시오.',
    gdriveReauthRequired:
      '[오류] Google Drive 인증이 만료되었거나 철회되었습니다 (invalid_grant). `acm cloud setup --provider=google-drive`를 다시 실행하십시오.',
    gdriveClientMissing:
      '[오류] Google OAuth 클라이언트 ID가 설정되지 않았습니다. ACM_GDRIVE_CLIENT_ID / ACM_GDRIVE_CLIENT_SECRET 환경변수를 설정하거나 --client-id / --client-secret을 지정하십시오.',
    gdriveAuthTimeout: '[오류] Google 인증 대기 시간(5분)이 초과되었습니다. setup을 다시 실행해 브라우저에서 로그인을 완료하십시오.',
    branchUnsupported: '[오류] 브랜치 프로필은 github-vault에서만 사용할 수 있습니다 (현재 provider: {{provider}}). 모든 Provider의 프로필은 `acm cloud profile`로 관리하십시오.',
    branchNameRequired: '[오류] 대상 브랜치를 지정하십시오. `acm cloud branch list`로 이름을 확인하거나, 대화형 터미널에서 이름 없이 실행해 목록에서 고르십시오.',
    branchNameAutoOnly: '[오류] 프로필 브랜치 이름은 자동으로 발급되므로 직접 지정할 수 없습니다: "{{branch}}". 이름 없이 `acm cloud branch create`(또는 `switch --create`)를 실행하십시오.',
    branchNameIssueFailed: '[오류] 프로젝트 "{{projectId}}"의 새 프로필 이름을 발급하지 못했습니다(이름 충돌 반복). 잠시 후 다시 시도하십시오.',
    branchPickPrompt: '대상 금고 브랜치를 고르십시오',
    branchNewProfileLabel: '새 프로필(이름 자동 발급)',
    branchPickNone: '[Cloud] 고를 수 있는 금고 브랜치가 없습니다.',
    branchListHidden: '  (다른 프로젝트 브랜치 {{hidden}}개 숨김, --all로 전체 표시)',
    branchInvalidName: '[오류] 잘못된 브랜치 이름입니다: "{{branch}}". 영문, 숫자, ".", "_", "-"만 사용할 수 있고 영문/숫자로 시작해야 합니다 ("/" 불가).',
    branchNotFound: '[오류] 금고 브랜치 "{{branch}}"가 {{repo}}에 없습니다. 새 프로필은 이름 없이 `acm cloud branch create`로 만드십시오.',
    branchExists: '[오류] 금고 브랜치 "{{branch}}"가 이미 있습니다.',
    branchIsDefault: '[오류] "{{branch}}"는 저장소 기본 브랜치라 삭제할 수 없습니다.',
    branchDeleteCurrent: '[오류] "{{branch}}"는 이 워크스페이스가 현재 사용 중인 브랜치입니다. 먼저 다른 브랜치로 전환하십시오.',
    branchListEmpty: '[Cloud] 금고 저장소에 브랜치가 없습니다.',
    branchListHeader: '[Cloud] {{repo}} 금고 브랜치 ({{count}}개, 프로젝트={{projectId}}):',
    branchListNoSlot: '슬롯 없음',
    branchCreated: '[Cloud] 금고 브랜치 "{{branch}}"를 생성했습니다 ({{source}}).',
    branchCreateDryRun: '[Dry-Run] 금고 브랜치 "{{branch}}"를 생성할 예정입니다 ({{source}}).',
    branchSourceEmpty: '빈 브랜치',
    branchSourceFrom: '{{from}}에서 복제',
    branchAlreadyCurrent: '[Cloud] 이미 금고 브랜치 "{{branch}}"를 사용 중입니다.',
    branchSwitchedReplaced: '[Cloud] 금고 브랜치 "{{branch}}"로 전환했습니다 (이전: {{previous}}). 로컬 메모리를 rev {{revision}}으로 교체했습니다 ({{pulled}}건, 백업={{backup}}).',
    branchSwitchedKept: '[Cloud] 금고 브랜치 "{{branch}}"로 전환했습니다 (이전: {{previous}}). 이 프로젝트 슬롯이 아직 없어 로컬 메모리를 유지했습니다. `acm cloud push`로 업로드하십시오.',
    branchSwitchDryRun: '[Dry-Run] 금고 브랜치 "{{branch}}"로 전환할 예정입니다 (이전: {{previous}}): {{effect}}',
    branchSwitchDryRunReplace: '로컬 메모리가 rev {{revision}}으로 교체됩니다 ({{pulled}}건).',
    branchSwitchDryRunKeep: '이 프로젝트 슬롯이 없어 로컬 메모리는 유지됩니다.',
    branchResetProjectDone: '[Cloud] 금고 브랜치 "{{branch}}"에서 프로젝트 슬롯 "{{projectId}}"를 삭제했습니다 (파일 {{files}}개).',
    branchResetProjectNoop: '[Cloud] 금고 브랜치 "{{branch}}"에 프로젝트 "{{projectId}}" 슬롯이 없어 리셋할 내용이 없습니다.',
    branchResetAllDone: '[Cloud] 금고 브랜치 "{{branch}}"를 빈 초기 커밋으로 리셋했습니다 (제거된 프로젝트: {{projects}}).',
    branchResetDryRun: '[Dry-Run] 금고 브랜치 "{{branch}}"를 리셋할 예정입니다 (범위={{scope}}, 파일={{files}}개, 프로젝트={{projects}}).',
    branchResetLocalHint: '[안내] 로컬 메모리는 변경되지 않았습니다. 다시 업로드하려면 `acm cloud push`를 실행하십시오.',
    branchDeleted: '[Cloud] 금고 브랜치 "{{branch}}"를 삭제했습니다.',
    branchDeleteDryRun: '[Dry-Run] 금고 브랜치 "{{branch}}"를 삭제할 예정입니다.',
    branchConfirmSwitch: '금고 브랜치 "{{branch}}"로 전환할까요? 브랜치에 이 프로젝트 슬롯이 있으면 로컬 메모리가 그 내용으로 교체됩니다 (--no-backup이 아니면 사전 백업 생성).',
    branchConfirmResetProject: '금고 브랜치 "{{branch}}"에서 프로젝트 슬롯 "{{projectId}}"를 삭제할까요? (로컬 메모리는 변경되지 않습니다.)',
    branchConfirmResetAll: '금고 브랜치 "{{branch}}" 전체를 비울까요? 모든 프로젝트와 해당 브랜치 이력이 제거됩니다.',
    branchConfirmDelete: '금고 브랜치 "{{branch}}"를 삭제할까요? GitHub에서 해당 브랜치 이력이 제거됩니다.',
    branchConfirmRequired: '[오류] 데이터를 변경하는 브랜치 작업입니다. 확인하려면 --yes(-y)를, 미리보기는 --dry-run을 지정해 다시 실행하십시오.',
    branchCancelled: '[Cloud] 브랜치 작업을 취소했습니다.',
    branchUnknownAction: '[오류] 알 수 없는 branch 동작입니다: "{{action}}". list, create, switch, reset, delete 중 하나를 지정하십시오.',
    profileListHeader: '[Cloud] {{provider}} 프로젝트 {{projectId}}의 프로필 ({{count}}개):',
    profileCreated: '[Cloud] 빈 프로필 {{id}}("{{name}}")를 만들었습니다.',
    profileCloned: '[Cloud] {{from}}을 복제해 프로필 {{id}}("{{name}}")를 만들었습니다.',
    profileSwitchHint: '  `acm cloud profile switch {{id}}`로 전환할 수 있습니다.',
    profileRenamed: '[Cloud] 프로필 {{id}}의 이름을 "{{name}}"(으)로 바꿨습니다.',
    profileSwitchDryRun: '[Dry-Run] 프로필 {{id}}로 전환할 예정입니다 (백업 후 로컬 메모리를 해당 데이터로 교체).',
    profileAlreadyCurrent: '[Cloud] 이미 프로필 {{id}}를 사용 중입니다.',
    profileSwitchedReplaced: '[Cloud] 프로필 {{id}}로 전환했습니다. 로컬 메모리를 해당 데이터로 교체했습니다 (백업={{backup}}).',
    profileSwitchedKept: '[Cloud] 프로필 {{id}}로 전환했습니다. 아직 데이터가 없어 로컬 메모리를 유지했습니다 (백업={{backup}}). `acm cloud push`로 업로드하십시오.',
    profileReset: '[Cloud] 프로필 {{id}}의 원격 데이터를 비웠습니다. 로컬 메모리는 변경되지 않았습니다.',
    profileDeleted: '[Cloud] 프로필 {{id}}를 삭제했습니다.',
    profileConfirmSwitch: '프로필 "{{id}}"로 전환할까요? 백업을 만든 뒤 로컬 메모리를 그 프로필 데이터로 교체합니다. 병합 Pull과 달리 합치지 않으므로, 현재 프로필에 Push하지 않은 로컬 변경은 백업에만 남습니다.',
    profileConfirmReset: '프로필 "{{id}}"의 원격 데이터를 비울까요? 해당 리비전이 삭제되며 로컬 메모리는 변경되지 않습니다.',
    profileConfirmDelete: '프로필 "{{id}}"와 원격 데이터를 삭제할까요?',
    profileConfirmRequired: '[오류] 데이터를 변경하는 프로필 작업입니다. 확인하려면 --yes(-y)를, 미리보기는 --dry-run을 지정해 다시 실행하십시오.',
    profileCancelled: '[Cloud] 프로필 작업을 취소했습니다.',
    profileIdRequired: '[오류] 프로필 ID를 지정하십시오. `acm cloud profile list`로 확인하거나, 대화형 터미널에서 ID 없이 실행해 목록에서 고르십시오.',
    profileNameRequired: '[오류] 새 표시 이름을 --name=<이름>으로 지정하십시오.',
    profilePickPrompt: '프로필을 고르십시오',
    profilePickNone: '[Cloud] 고를 수 있는 프로필이 없습니다.',
    profileUnknownAction: '[오류] 알 수 없는 profile 동작입니다: "{{action}}". list, create, clone, rename, switch, reset, delete 중 하나를 지정하십시오.',
    profileErrNotFound: '[오류] 이 프로젝트에 해당 프로필이 없습니다. `acm cloud profile list`로 ID를 확인하십시오.',
    profileErrProtected: '[오류] 기본·현재 프로필은 삭제할 수 없고, 기본 프로필은 이름을 바꿀 수 없습니다.',
    profileErrAutoId: '[오류] 프로필 ID는 자동으로 발급됩니다. 표시 이름은 --name=<이름>으로 지정하십시오.',
    profileErrInvalidId: '[오류] 잘못된 프로필 ID입니다.',
    profileErrInvalidName: '[오류] 표시 이름은 제어 문자 없이 1~100자로 입력하십시오.',
    profileErrIdFailed: '[오류] 새 프로필 ID를 발급하지 못했습니다. 다시 시도하십시오.',
    profileErrStale: '[오류] 그사이 프로필 상태가 바뀌었습니다. 목록을 새로 고친 뒤 다시 시도하십시오.',
    profileErrSharedBranch: '[오류] 다른 데이터가 있는 브랜치라 삭제할 수 없습니다. 대신 reset을 사용하십시오.',
    profileErrReadFailed: '[오류] 원격에서 프로필 목록을 읽지 못했습니다.',
    profileErrForked: '[오류] 원격에 병합되지 않은 동시 변경이 있습니다. 먼저 `acm cloud push`로 병합한 뒤 다시 시도하십시오.',
    profileErrOutcomeUnknown: '[오류] 원격 변경이 적용되었는지 확인하지 못했습니다. 로컬 동기화 상태는 유지했습니다. 목록을 새로 고쳐 확인한 뒤 다시 시도하십시오.',
    remoteReset: '[오류] push를 시작한 뒤 원격이 초기화되거나 삭제되어 저장하지 않았고 자동 재시도도 하지 않았습니다. 원격을 확인한 뒤 저장하려면 push를 다시 실행하십시오.',
    lockBusy: '[오류] 다른 작업이 동기화 폴더를 사용 중입니다. 실행 중인 ACM 작업이 없고 해당 프로세스가 끝났다면 {{path}} 파일을 지운 뒤 다시 시도하십시오.',
    profileErrBackupFailed: '[오류] 전환 전 백업을 만들지 못했습니다. 아무것도 변경하지 않았습니다.',
    profileErrRecoveryFailed: '[오류] 전환에 실패했고 로컬 파일을 복구하지 못했습니다. 백업에서 복원하십시오: {{backup}}',
    invalidDirection: '[오류] 잘못된 비교 방향입니다: "{{direction}}". push 또는 pull을 지정하십시오.',
    diffHeader: '[Cloud 비교] {{direction}}: {{flow}} (원격 rev {{remoteRevision}}, 갱신 {{remoteUpdatedAt}}, PC {{remoteMachine}})',
    diffHeaderShort: '[Cloud 비교] {{direction}}: {{flow}} (원격 rev {{remoteRevision}})',
    diffFlowPush: '로컬 -> 원격',
    diffFlowPull: '원격 -> 로컬',
    diffNoRemote: '[Cloud 비교] 원격에 이 프로젝트 슬롯이 아직 없습니다. push하면 로컬 내용이 그대로 업로드됩니다.',
    diffNone: '[Cloud 비교] 로컬과 원격의 내용이 같습니다.',
    diffRecordsSummary: '  레코드: 차이 {{conflicts}}건 / 로컬에만 {{localOnly}}건 / 원격에만 {{remoteOnly}}건 / 동일 {{identical}}건 (한쪽에만 있는 레코드는 자동으로 합칩니다)',
    diffRecordLine: '  - [{{kind}}] {{code}} "{{title}}" | 로컬 {{localTime}} | 원격 {{remoteTime}} | 최근 수정: {{newer}}',
    diffNewerSame: '동일 시각',
    diffSideLocal: '로컬',
    diffSideRemote: '원격',
    diffSideAuto: '자동 병합',
    diffFieldConflict: '양쪽 수정',
    diffAutoMerge: '      자동 병합 가능: 양쪽이 바꾼 필드가 겹치지 않습니다',
    diffAutoMergeOverlap: '      자동 병합 가능: 겹친 필드({{fields}})는 최근 수정 쪽을 씁니다',
    fieldConflictHeader: '[Cloud 충돌] 양쪽이 다르게 바꾼 필드 {{count}}건 (최근 수정 쪽 사용):',
    fieldConflictLine: '  - [{{kind}}] {{code}} "{{title}}" | {{field}} | 사용: {{kept}}',
    fieldConflictKept: '      사용한 값: {{value}}',
    fieldConflictDiscarded: '      버려진 값: {{value}}',
    diffConfigHeader: '  공유 설정 차이 {{count}}건:',
    diffFilesSummary: '  커스텀 설정 파일: 변경 {{changed}}개 / 로컬에만 {{localOnly}}개 / 원격에만 {{remoteOnly}}개',
    diffFileLine: '  - {{path}} (로컬 {{localSize}} / 원격 {{remoteSize}}, 로컬에만 있는 줄 {{localLines}} / 원격에만 있는 줄 {{remoteLines}})',
    diffFileBinary: '  - {{path}} (바이너리, 로컬 {{localSize}} / 원격 {{remoteSize}})',
    diffFileLocalOnly: '  - {{path}} (로컬에만 있음: {{effect}})',
    diffEffectUpload: '업로드됨',
    diffEffectKeepLocal: '로컬 유지',
    diffFileRemoteOnlyPush: '  - {{path}} (원격에만 있음: 로컬 선택 시 원격에서 제거, 원격 선택 시 유지)',
    diffFileRemoteOnlyPull: '  - {{path}} (원격에만 있음: 로컬에 추가)',
    diffMore: '      ... 외 {{count}}줄',
    diffPromptBulk: '차이가 있는 {{count}}개 항목을 어떻게 처리할까요? ({{direction}} 권장: {{recommended}})',
    diffBulkLocal: '모두 로컬 버전 사용',
    diffBulkRemote: '모두 원격 버전 사용',
    diffBulkEach: '항목별로 선택',
    diffBulkNewer: '최근 수정 우선 (레코드는 수정 시각 기준, 설정·파일은 push=로컬 / pull=원격)',
    diffBulkAuto: '자동 병합 (한쪽만 바꾼 필드는 모두 유지, 겹친 필드는 최근 수정 우선, 설정·파일은 push=로컬 / pull=원격)',
    diffBulkCancel: '취소',
    diffRecommendedHint: '권장',
    diffPromptItem: '[{{index}}/{{total}}] {{label}}: 어느 쪽 버전을 사용할까요?',
    diffCancelled: '[Cloud] 작업을 취소했습니다. 변경된 내용은 없습니다.',
    pushChoicesSummary: '[Cloud 선택 적용] 선택으로 결정한 레코드={{records}}건, 원격 설정 채택={{config}}, 원격 파일 채택/유지={{files}}',
    pullChoicesSummary: '[Cloud 선택 적용] 선택으로 결정한 레코드={{records}}건, 로컬 유지 설정={{config}}, 로컬 유지 파일={{files}}',
  },
};
