<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/assets/banner-dark.svg" />
    <img src="docs/assets/banner-light.svg" alt="Agent Context Memory (ACM): 로컬 퍼스트 컨텍스트 메모리, 4채널 뷰어, 작업 단위 Git 엔진" width="820" />
  </picture>
</p>

<p align="center">
  <strong>
    가벼운 로컬 퍼스트 컨텍스트 메모리, 4채널 로컬 뷰어 &amp; 작업 단위 Git 엔진.
  </strong><br/>
  Antigravity IDE, Claude Code, Cursor, Windsurf, Codex, Copilot, OpenCode 및 모든 MCP 클라이언트를 쓰는 1인 개발자와 소규모 팀을 위해 설계했습니다.
</p>

<p align="center">
  <a href="./README.md">English</a> &nbsp;&bull;&nbsp; <strong>한국어</strong>
</p>

<p align="center">
  <a href="https://www.npmjs.com/package/agent-context-memory"><img src="https://img.shields.io/npm/v/agent-context-memory?color=CB3837&label=npm&style=for-the-badge&logo=npm" alt="npm version" /></a>
  <a href="https://nodejs.org"><img src="https://img.shields.io/badge/Node.js-%3E%3D22.13.0-339933?style=for-the-badge&logo=node.js&logoColor=white" alt="Node.js >= 22.13.0" /></a>
  <a href="./LICENSE"><img src="https://img.shields.io/github/license/rockbeider/agent-context-memory?color=2563EB&style=for-the-badge" alt="MIT License" /></a>
  <a href="https://github.com/rockbeider/agent-context-memory/stargazers"><img src="https://img.shields.io/github/stars/rockbeider/agent-context-memory?style=for-the-badge&color=EAB308&logo=github" alt="GitHub Stars" /></a>
</p>

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/assets/stats-dark.svg" />
    <img src="docs/assets/stats-light.svg" alt="ACM 핵심 지표: 18개 MCP 도구, 4개 뷰어 채널, 외부 DB 0개, 47/47 테스트 스위트" width="720" />
  </picture>
</p>

<p align="center">
  <a href="#quick-start">빠른 시작</a> &bull;
  <a href="#beginner-guide">비개발자 가이드</a> &bull;
  <a href="#viewer">뷰어</a> &bull;
  <a href="#agents">지원 도구</a> &bull;
  <a href="#architecture">아키텍처</a> &bull;
  <a href="#cloud-sync">클라우드 동기화</a> &bull;
  <a href="#mcp-server">MCP 서버</a> &bull;
  <a href="#cli-reference">CLI 레퍼런스</a> &bull;
  <a href="#why-acm">장점 비교</a> &bull;
  <a href="#structure">폴더 구조</a> &bull;
  <a href="https://acm.rockbeider.dev/privacy/">개인정보처리방침</a> &bull;
  <a href="https://acm.rockbeider.dev/terms/">서비스 약관</a>
</p>

<br/>

---

<br/>

**Agent Context Memory (ACM)** 는 외부 서버나 복잡한 설정 없이 바로 동작합니다. 새 세션을 열 때마다 긴 대화 로그나 문서를 통째로 다시 붙여넣지 않아도, 현재 진행 중인 작업과 재사용 패턴·주요 설계 결정(ADR)만 토큰 예산 안에서 정확히 이어줍니다.

- **글로벌 단일 엔진 아키텍처 (호스트 비오염)**: 호스트 프로젝트에는 `.agents/acm/`(`.gitignore` 자동 격리) 내부에 설정·거버넌스 규칙·메모리 데이터만 남기며, 런타임 스크립트 복사·`postinstall` 훅·`package.json` 스크립트 주입을 전혀 수행하지 않습니다. 모든 명령은 글로벌 `acm` CLI(`npx -y agent-context-memory`)와 stdio MCP 서버로 바로 실행됩니다.

- **로컬 SQLite + FTS5 + 선택적 외부 DB (`--external-db`)**: `.agents/acm/local/memory.db`(`node:sqlite`, 외부 DB 서버 불필요)에 작업·패턴·ADR을 충돌 없는 6자리 단축 ID(`TSK-XXXXXX`, `P-XXXXXX`, `LOG-XXXXXX`)로 저장하며, 필요 시 `--external-db`로 프로젝트 폴더 외부 경로에 SQLite 파일을 둘 수 있습니다.

- **자동 외부 섀도 미러링 (`~/.acm/mirrors/`) &amp; 폴더 삭제 자동 복구**: SQLite 또는 Markdown 변경 시 `~/.acm/mirrors/<projectId>/`에 SHA-256 무결성이 검증된 원자적 JSON 스냅샷을 자동 미러링하고 이력을 순환 보관합니다. 프로젝트 폴더를 실수로 삭제하거나 재생성해도 `acm init` 시 미러를 자동 탐지해 기억을 즉시 복원합니다.

- **전역 공통 패턴 (`~/.acm/global/`) &amp; 무데몬 전 프로젝트 통합 검색**: 여러 프로젝트에서 공통으로 쓰이는 해결 패턴을 `~/.acm/global/`에 저장·승격하고, 상주 데몬 없이 현재 프로젝트·전역 저장소·모든 미러를 단일 패스로 통합 검색(`acm search --all-projects`)합니다.

- **4채널 로컬 뷰어 &amp; 무설정 stdio MCP 서버 (18개 도구)**: `acm_viewer`(IDE MCP App), `acm ui`(브라우저 UI), `acm view`(터미널 정적/TUI), 오프라인 HTML 스냅샷에서 미러 상태·외부 DB·전역/타 프로젝트 패턴을 바로 조회하며, 다중 워크스페이스 `rootDir` 격리를 갖춘 18도구 stdio JSON-RPC 2.0 MCP 서버(`acm mcp`)로 연결됩니다.

- **선택형 멀티 PC 클라우드 동기화 (`acm cloud`)**: 필요 시 무료 Private GitHub 저장소(`github-vault`), Google Drive 숨김 앱 데이터 폴더(`google-drive`) 또는 로컬 클라우드 폴더(`local-folder`)를 연결해, 프로젝트 Git 이력을 오염시키지 않고 SQLite/Markdown 메모리·`config.json`·선택적 커스텀 규칙을 여러 PC 간 동기화합니다.

<br/>

---

<br/>

<h2 id="quick-start">1. 빠른 시작 (설치 및 실행)</h2>

> [!TIP]
> 터미널이나 개발 용어가 낯설다면 바로 아래의 [비개발자를 위한 따라하기 가이드](#beginner-guide)를 순서대로 따라 해보세요.

명령어 한 줄로 어떤 폴더에든 ACM을 바로 설치할 수 있습니다. 대화형 설치에서는 **언어**(`en` 기본 또는 `ko`), **저장 방식**(`sqlite` 권장 또는 `markdown`), 대상 에이전트 규칙 파일을 선택합니다.

```bash
# 1. 대화형 설치: 언어, 저장 방식(SQLite 권장), 에이전트 규칙 파일 선택
npx -y agent-context-memory

# 또는 비대화형 / AI 에이전트 / CI 설치 (프롬프트 및 백업 복원 프롬프트 건너뛰기)
npx -y agent-context-memory init --non-interactive --no-restore-backup
npx -y agent-context-memory init --lang=ko --storage=sqlite --non-interactive --no-restore-backup

# SQLite DB를 프로젝트 폴더 외부에 저장 (기본값: ~/.acm/projects/<projectId>/memory.db)
npx -y agent-context-memory init --external-db

# 특정 에이전트 프로파일 또는 규칙 파일 지정 적용 (쉼표 구분)
npx -y agent-context-memory ./my-project --agent=claude
npx -y agent-context-memory ./my-project --rule-file=CLAUDE.md,AGENTS.md

# 2. 설치 직후 바로 실행 (`npm i -g agent-context-memory` 설치 시 `acm` 단축 명령 직접 사용 가능)
npx agent-context-memory ui                     # 일회성 로컬 브라우저 뷰어 실행
npx agent-context-memory view                   # 터미널에서 메모리 조회
npx agent-context-memory status                 # 작업별 파일 묶음 미리보기 (비-Git: 메모리 뷰어)
npx agent-context-memory mcp --print-config     # IDE용 MCP 설정 JSON 출력
```

> [!NOTE]
> 내장 `node:sqlite` 사용을 위해 **Node.js `>=22.13.0`** 이 필요합니다. ACM은 Node 22의 `node:sqlite` `ExperimentalWarning`을 내부적으로 선택 억제하여 다른 경고는 유지한 채 `--json` CLI 및 stdio MCP 출력 파싱이 깨지지 않습니다.
>
> `.agents/acm/`(또는 예전 `.agents/`)에 기존 Markdown 기록이 있으면 설치 시 SQLite로 자동 임포트되며, 기존 로컬 백업·외부 섀도 미러(`~/.acm/mirrors/`)·Git 백업(`acm-backups`)도 자동 탐지해 복원(`--restore-backup`, `--restore-mirror`)할 수 있습니다.

<details>
<summary><strong>글로벌 단일 엔진 아키텍처, 레거시 마이그레이션 (<code>acm update</code>) &amp; 섀도 미러</strong></summary>

<br/>

- **무복사 글로벌 엔진 (`schemaVersion: 3`)**: 호스트 프로젝트의 `.agents/acm/runtime/`이나 `scripts/acm/`에 런타임 스크립트를 복사하지 않으며, 호스트 `package.json`에도 스크립트를 주입하지 않습니다. 글로벌 `acm` CLI(`npm i -g agent-context-memory` 또는 `npx -y agent-context-memory`)가 단일 실행 엔진으로 동작합니다.
- **조건부 대화형 마이그레이션 마법사 (`acm update`)**: 기존 v1, `scripts/acm/`, `.agents/acm/runtime/` 설치 프로젝트에서 `npx agent-context-memory update`를 실행하면 구 런타임 파일과 미수정 `package.json` `acm:*` 스크립트를 정리하고, 로컬 MCP 경로를 전환하며, 초기 섀도 미러 시딩·미수정(`EXACT_MATCH`) 규칙 블록·기존 Antigravity 플러그인을 갱신합니다. 사용자 작업·기억·`[보존]` 파일·커스텀 규칙은 모두 안전하게 보존됩니다(필요 시에만 0~3문항 확인, `--non-interactive`로 완전 무프롬프트 가능).
- **자동 외부 섀도 미러링**: SQLite 또는 Markdown 변경 시 `~/.acm/mirrors/<projectId>/`에 SHA-256 무결성이 검증된 원자적 JSON 스냅샷을 저장합니다(`history/`에 기본 3건 이력 보관). `acm uninstall` 시에도 기본적으로 미러를 보존하므로(`--purge-mirror` 제외), 프로젝트 폴더 삭제 후 재설치 시 `acm init`으로 즉시 복구할 수 있습니다.

</details>

<details>
<summary><strong>다른 설치 방법 (전역 CLI, 로컬 패키지 실행 &amp; 고급 옵션)</strong></summary>

<br/>

```bash
# 방법 B. 전역 명령어 ('acm' — 가장 빠른 일상 실행 방식)
npm install -g agent-context-memory
acm
acm --lang=ko
acm ui
acm view

# 방법 C. 체크아웃된 패키지 진입점 직접 실행
node /path/to/agent-context-memory/bin/agent-context-memory.js init ./my-project --lang=ko --rule-file=CLAUDE.md,GEMINI.md

# 고급 npx 옵션
ACM_NON_INTERACTIVE=1 npx -y agent-context-memory init --lang=ko   # macOS / Linux / Git Bash
npx -y agent-context-memory init --external-db                     # SQLite DB를 ~/.acm/projects/<id>/memory.db에 저장
npx -y agent-context-memory init --external-db="~/acm-dbs/app.db"  # 사용자 지정 외부 SQLite DB 경로
npx -y agent-context-memory init --markdown-projection             # SQLite와 .agents/acm/task/*.md 동시 유지
npx -y agent-context-memory init --storage=markdown                # Markdown 파일 전용 모드
npx -y agent-context-memory init --restore-backup=latest           # 미러/로컬/Git 백업에서 복원
npx -y agent-context-memory init --restore-mirror                  # ~/.acm/mirrors/에서 바로 복원
npx -y agent-context-memory init --no-mirror                       # 자동 외부 섀도 미러링 비활성화
npx -y agent-context-memory --force                                # 기존 ACM 템플릿 파일 강제 덮어쓰기
```

**Windows 터미널 (PowerShell / CMD)** — `VAR=...` 대신 각 셸의 환경변수 문법을 사용하세요:

```powershell
# Windows PowerShell
$env:ACM_LANG="ko"; npx -y agent-context-memory init
$env:ACM_NON_INTERACTIVE="1"; npx -y agent-context-memory init --lang=ko --storage=sqlite --no-restore-backup
```

```bat
:: Windows 명령 프롬프트 (CMD)
set ACM_LANG=ko && npx -y agent-context-memory init
set ACM_NON_INTERACTIVE=1 && npx -y agent-context-memory init --lang=ko --storage=sqlite --no-restore-backup
```

</details>

<details>
<summary><strong>전체 <code>init</code> / <code>update</code> / <code>uninstall</code> 옵션 레퍼런스</strong></summary>

<br/>

| 플래그 | 적용 대상 | 설명 |
| :--- | :--- | :--- |
| `-f`, `--force` | `init` / `update` / `uninstall` | 프롬프트 생략; `init` 시 템플릿 덮어쓰기, `uninstall` 시 변조된 규칙 블록 강제 제거 |
| `-l`, `--lang <en\|ko>` | 전체 | 설치 및 런타임 언어 설정 (`en` 기본 또는 `ko`). 설치 후에는 `acm config set language <en\|ko>`로 전환 |
| `--storage=<sqlite\|markdown>` | `init` | 저장소 백엔드 선택 (Node `>= 22.13` 기본값 `sqlite`) |
| `--external-db[=<path>]` | `init` / `update` | SQLite DB를 프로젝트 폴더 외부에 배치 (기본: `~/.acm/projects/<projectId>/memory.db`; `update` 시 비파괴 이관) |
| `--markdown-projection` / `--no-markdown-projection` | `init` | SQLite 모드에서 `.agents/acm/task/*.md` 자동 투영 활성/비활성 (기본: 비활성) |
| `--non-interactive` | `init` / `update` / `uninstall` / Git | 프롬프트 안전 생략 (`ACM_NON_INTERACTIVE=1` 또는 `CI=true` 자동 감지) |
| `-a`, `--agent=<ids>` | `init` | 에이전트 프로파일 직접 지정: `standard`, `claude`, `gemini`, `cline` (쉼표 구분). `AGENTS.md` 포인터 1개와, 진입 파일이 없는 Claude/Gemini용 한 줄 `@AGENTS.md` 브리지로 배치 |
| `-r`, `--rule-file=<files>` | `init` / `uninstall` | 대상 규칙 파일 지정 (쉼표 구분, 예: `CLAUDE.md,AGENTS.md`) |
| `--mirror` / `--no-mirror` | `init` / `update` | 외부 섀도 미러(`~/.acm/mirrors/`) 활성 또는 비활성 (기본: 활성) |
| `--scrub` / `--no-scrub` | `init` / `update` / `mirror` / `sync` / `cloud` | 채널·실행별 Secret Scrubber 마스킹 제어 (미러 기본: `--no-scrub`, `sync`/`cloud` 기본: `--scrub`) |
| `--restore-backup[=<ref>]` | `init` | 기존 백업 복원 (`latest`, `local`, `mirror`, `git`, 파일명 또는 경로) |
| `--restore-mirror[=<id>]` | `init` | 외부 섀도 미러(`~/.acm/mirrors/`)에서 직접 복원 |
| `--no-restore-backup` | `init` | 백업·섀도 미러 탐색 및 복원 프롬프트 건너뛰기 |
| `--dry-run` | `uninstall` / `mirror` / DB / Git | 실제 파일이나 Git 변경 없이 결과만 미리보기 |
| `--no-backup` | `uninstall` | 제거 시 `.acm-backup-*` 백업 생성 건너뛰기 |
| `--purge-mirror` / `--no-purge-mirror` | `uninstall` | 제거 시 외부 섀도 미러(`~/.acm/mirrors/<id>`)를 삭제하거나 명시적으로 보존 (기본: 보존) |
| `--backup-format=<zip\|tar.gz\|dir>` | `uninstall` | 백업 아카이브 형식 지정 (기본값: `zip`) |
| `--backup-target=<local\|git\|both>` | `uninstall` | 백업 저장 위치 선택: 로컬, Git orphan 브랜치, 또는 둘 다 (기본값: `local`) |
| `--backup-branch=<branch>` | `init` / `uninstall` | 백업용 Git orphan 브랜치명 변경 (기본값: `acm-backups`) |
| `--backup-remote=<remote>` | `init` / `uninstall` | 백업 브랜치용 Git 원격 저장소명 변경 (기본값: `origin`) |

</details>

<br/>

---

<br/>

<h2 id="beginner-guide">2. 비개발자를 위한 따라하기 가이드</h2>

개발 경험이 없어도 AI 코딩 도구(Antigravity IDE, Cursor, Claude Code, Windsurf 등)로 프로젝트를 만들고 있다면 아래 5단계를 순서대로 따라 하시면 됩니다. 어려운 개발 용어나 서버 설정을 외울 필요가 전혀 없습니다.

### 시작 전 준비 (1분)

- **회원가입·외부 서버·API 키 불필요**: 모든 기억은 내 컴퓨터에만 안전하게 저장됩니다.

- **Node.js (`v22.13` 이상) 설치**: [nodejs.org](https://nodejs.org)에 들어가 일반 프로그램처럼 최신 LTS 버전을 설치해 주세요.

- **AI 에디터 안에서 터미널 열기**: Antigravity, Cursor 또는 VS Code에서 내 프로젝트 폴더를 연 뒤, `Ctrl + ~` (또는 상단 메뉴 `Terminal -> New Terminal`)를 눌러 아래쪽 입력창(터미널)을 엽니다. `node -v`를 입력해 `v22.13.0` 이상이 나오면 준비 끝입니다.

<br/>

### Step 1. 프로젝트에 ACM 설치하기

열어 둔 터미널에 아래 명령어를 그대로 복사해 붙여넣고 `Enter`를 누릅니다:

```bash
npx -y agent-context-memory
```

화면에 3가지 질문이 순서대로 나오면 방향키와 `Enter`로 선택하세요:

1. **언어 선택**: `한국어 (Korean)` 선택

2. **저장 방식 선택**: **로컬 SQLite DB (권장)** 선택 (한 파일에 빠르고 깔끔하게 저장됩니다)

3. **사용 중인 AI 도구 자동 감지/선택**: ACM이 설치를 실행 중인 AI 에이전트(환경 변수로 Claude Code, Codex 등 확인)와 프로젝트에서 이미 쓰는 도구(`CLAUDE.md`, `GEMINI.md`, `.clinerules`, 또는 Antigravity/Codex/Cursor/Windsurf/Copilot 등 `AGENTS.md` 지원 도구)를 함께 감지해 모두 적용합니다. 프로젝트에 여러 도구가 섞여 있거나 아무것도 감지되지 않은 경우에만 방향키와 `Space`로 선택 후 `Enter`를 누릅니다.

> [!TIP]
> **터미널 질문에 답하기 번거롭다면?** AI 채팅창에 아래 문장을 그대로 복사해서 시키세요:
>
> `이 프로젝트에 agent-context-memory를 한국어, SQLite 기본 설정으로 설치해 줘. (npx -y agent-context-memory init --lang=ko --storage=sqlite --non-interactive --no-restore-backup)`

<br/>

### Step 2. 평소처럼 AI와 대화하며 작업하기

설치가 끝나면 매번 명령어를 외워 입력할 필요가 없습니다. AI가 자동으로 규칙 파일(`AGENTS.md` / `CLAUDE.md`)을 읽고 작업 기억을 챙겨 줍니다.

채팅창에 아래처럼 평범하게 말하면 됩니다:

- **새 작업을 시작할 때**: `"로그인 화면 디자인 수정하는 태스크 등록하고 바로 시작해 줘."`

- **새 채팅창을 열어 이어 할 때**: `"이전에 진행 중이던 ACM 태스크 확인해서 이어서 작업해 줘."`

- **방금 해결한 방법을 기억시키고 싶을 때**: `"방금 해결한 오류 해결법을 다음에 또 안 헤매게 ACM 패턴(또는 모든 프로젝트에서 쓰는 전역 패턴)으로 저장해 줘."`

<br/>

### Step 3. 저장된 기억을 웹 브라우저로 한눈에 보기

AI가 무엇을 기억하고 있는지 코드 파일 대신 일반 웹 앱처럼 눈으로 보고 싶을 때, 터미널에 아래 명령어를 입력하세요:

```bash
npx agent-context-memory ui
```

웹 브라우저가 자동으로 열립니다. **태스크**, **패턴**, **ADR**, **아카이브** 탭을 눌러 목록을 확인하고, 패턴·검색 범위(`현재 프로젝트`, `+ 전역`, `전역만`, `전체 프로젝트`)를 전환하거나 태스크를 직접 추가·수정할 수 있습니다. 다 본 뒤에는 터미널로 돌아와 `Ctrl + C`를 누르면 바로 종료됩니다.

> [!NOTE]
> Antigravity IDE처럼 MCP 연결을 지원하는 환경에서는 터미널 없이 AI 채팅창에 `"ACM 뷰어 열어 줘"`라고 말하기만 해도 에디터 옆 패널에 바로 띄울 수 있습니다. [아래 뷰어 미리보기 화면 보기](#viewer).

<br/>

### Step 4. 작업 마무리 및 안전하게 저장하기

AI는 코딩이 끝나도 스스로 커밋하거나 푸시하지 않습니다. 결과를 보고하면서 작업이 끝났는지, Git을 쓰는 폴더라면 지금 커밋할지도 한 번에 묻습니다. 답하기 전까지 태스크는 `진행 중` 상태로 남고, 완료를 확인해야 **`[커밋 대기]` (`Ready`)** 로 넘어갑니다. 결과물을 먼저 확인한 뒤 답하세요:

- **Git을 쓰는 프로젝트라면**: `"완료, 커밋도 해 줘"`라고 답하면 완료 처리와 커밋이 한 번에 끝나고, `"완료, 커밋은 나중에"`라고 답하면 `[커밋 대기]`로 남습니다. 커밋하겠다는 뜻이 분명하지 않으면 커밋하지 않습니다. 나중에 커밋할 때는 AI에게 `"이 태스크 커밋해 줘"`라고 말하거나 터미널에 `npx agent-context-memory commit`(또는 `acm commit`)을 실행합니다. 해당 작업 파일만 깔끔하게 커밋되고 카드가 **완료**로 이동합니다.

- **Git을 안 쓰는 일반 폴더여도 괜찮습니다**: AI에게 `"이 태스크 완료 처리해 줘"`라고 말하면 Git 오류 없이 작업 기록만 안전하게 완료 보관함으로 옮겨 줍니다.

> [!TIP]
> **실수로 프로젝트 폴더를 지워도 안전할까요? / 여러 PC를 오가며 작업하나요?** ACM은 프로젝트 외부(`~/.acm/mirrors/`)에 자동 섀도 미러를 저장하므로 폴더를 다시 만들고 `acm init`만 실행해도 기억을 바로 복구해 줍니다. 회사·집 PC 간 동기화가 필요할 때는 선택 기능인 [멀티 PC 온라인 동기화(`acm cloud`)](#cloud-sync)를 연결하면 됩니다.

<br/>

### Step 5. 나중에 지우고 싶을 때

더 이상 필요 없다면 터미널에 아래 한 줄만 입력하면 깔끔하게 제거됩니다:

```bash
npx agent-context-memory uninstall
```

지우기 전에 기존 기록을 `.zip` 파일로 먼저 백업해 주며, 외부 섀도 미러는 기본적으로 보존(함께 삭제하려면 `--purge-mirror` 옵션 지정)한 채 내가 짠 코드와 기존 AI 지침은 건드리지 않고 ACM 파일만 정확히 골라 지워 줍니다.

<br/>

### 자주 나오는 용어 5가지 쉬운 풀이

| 용어 | 비개발자를 위한 쉬운 뜻 |
| :--- | :--- |
| **Task (태스크)** | 지금 진행 중인 일을 적어 두는 **"할 일 카드"** (`대기` -> `진행 중` -> `커밋 대기` -> `커밋 완료`(푸시 대기) -> `완료`) |
| **Pattern (패턴)** | 다음에 같은 문제를 또 만나지 않도록 적어 두는 **"해결 노하우 메모"** (프로젝트 전용 또는 모든 프로젝트 공용 `전역` 저장 가능) |
| **ADR** | "왜 이 방식을 선택했는지" 큰 결정 이유를 남기는 **"설계 메모"** |
| **섀도 미러 (Shadow Mirror)** | 폴더를 실수로 지워도 복구할 수 있도록 프로젝트 밖에 자동 저장되는 **"안전 복구 사본"** (`~/.acm/mirrors/`) |
| **MCP** | AI가 터미널 명령어 대신 전용 도구 버튼을 직접 눌러 작업할 수 있게 이어 주는 **"플러그인 연결 통로"** |

<br/>

---

<br/>

<h2 id="viewer">3. 4채널 로컬 뷰어 &amp; IDE MCP App</h2>

숨겨진 `.agents/acm/` 파일이나 원시 SQLite 테이블을 직접 열어보지 않아도 프로젝트 전체 메모리와 섀도 미러 상태·외부 DB 여부·전역/타 프로젝트 패턴까지 한눈에 확인하고 관리할 수 있습니다. 4가지 채널 모두 공용 Read-Model(`scripts/acm/viewer/read-model.cjs`)과 외부 CDN 없는 오프라인 Preact 번들로 동작합니다.

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/assets/viewer-preview-dark.svg" />
    <img src="docs/assets/viewer-preview-light.svg" alt="ACM 로컬 뷰어 미리보기: 왼쪽 2단 분할 브라우저 UI(acm ui) 및 오른쪽 컴팩트 IDE 사이드 패널(acm_viewer)" width="100%" />
  </picture><br/>
  <sub>왼쪽: 일회성 로컬 브라우저 UI (<code>acm ui</code>, Wide 2-Pane 분할 화면) &nbsp;&bull;&nbsp; 오른쪽: IDE MCP App 사이드 패널 (<code>acm_viewer</code>, Task Hygiene 정리 배너 &amp; 대화 실행 위임)</sub>
</p>

<br/>

<table>
  <tr>
    <td width="50%" valign="top">
      <strong>IDE 사이드 패널 / 사이드바 (MCP App)</strong><br/>
      <code>acm_viewer</code> &middot; <code>ui://acm/viewer.html</code><br/><br/>
      MCP Apps 지원 호스트(<code>text/html;profile=mcp-app</code>)의 <code>aux_pane</code> 또는 <code>global</code> 사이드바에 내장 렌더링됩니다.<br/><br/>
      &#8226; Compact-First 1-Pane 드릴다운 &amp; Wide 2-Pane Split 레이아웃<br/>
      &#8226; IDE 다크/라이트 테마 &amp; CSS 변수 실시간 동기화<br/>
      &#8226; 4개 탭 (태스크, 패턴, ADR, 아카이브) + FTS 검색<br/>
      &#8226; 2줄 헤더: 프로젝트 선택상자(열린 폴더, 최근 프로젝트 순)와 동작 버튼, 탭과 상태·정렬·보기·범위를 담은 깔때기 및 해제 가능한 조건 알약<br/>
      &#8226; 최종 변경·생성 일시 기준 정렬, GitHub / GitLab / Bitbucket 커밋 SHA 링크<br/>
      &#8226; 패턴·검색 범위 필터 (<code>현재 프로젝트</code> / <code>+ 전역</code> / <code>전역만</code> / <code>전체 프로젝트</code>) 및 외부 출처 읽기 전용 보호 배지<br/>
      &#8226; 더보기 팝오버 진단 정보: 저장소(외부 DB 표시), 섀도 미러 상태, 전역 패턴 건수<br/>
      &#8226; <strong>더보기 &rarr; ACM 설정</strong>: 자동 갱신, 보기 방식, 정렬, 테마, 목록 표시 건수를 한곳에서 변경<br/>
      &#8226; Task Hygiene 인라인 카드(<code>보류</code> / <code>삭제</code>), 원클릭 상태 필, <code>삭제</code> 확인 모달 &amp; <code>readOnly</code> 가드<br/>
      &#8226; <code>ui/message</code> 작업 위임 (<code>진행</code> / <code>재개</code> / <code>새 대화로 진행</code>), 영속 워크스페이스 레지스트리(<code>~/.acm/workspaces.json</code>) &amp; <code>dataSignature</code> 자동 갱신
    </td>
    <td width="50%" valign="top">
      <strong>일회성 로컬 브라우저 UI</strong><br/>
      <code>acm ui</code> &middot; <code>npx agent-context-memory ui</code><br/><br/>
      상주 데몬 없이 Node 내장 <code>http</code> 루프백 서버를 실행하고 기본 브라우저를 자동으로 엽니다.<br/><br/>
      &#8226; <code>http://127.0.0.1:43821</code> 바인딩 (사용 중이면 <code>43840</code>까지 폴백)<br/>
      &#8226; <code>Ctrl+C</code>로 즉시 종료 (백그라운드 데몬 없음)<br/>
      &#8226; Host/Origin 검증 + 세션별 CSRF 토큰 적용<br/>
      &#8226; 패턴·전 프로젝트 통합 검색 범위 칩 및 외부 출처 읽기 전용 보호 배지<br/>
      &#8226; 더보기 팝오버 미러 상태·전역 패턴 건수·외부 DB 표기 및 포커스·가시 상태 <code>dataSignature</code> 자동 갱신<br/>
      &#8226; 키보드 단축키 (<code>/</code>, <code>j</code>/<code>k</code>, <code>Esc</code>), 태스크 생성/편집, Dry-Run Compact 모달 &amp; JSON/HTML 저장
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <strong>터미널 뷰어 (정적 / 대화형 TUI)</strong><br/>
      <code>acm view</code> &middot; <code>npx agent-context-memory view</code><br/><br/>
      기본값으로 구조화된 텍스트 또는 <code>--json</code>을 출력하며, <code>-i</code> 옵션으로 대화형 TUI를 엽니다.<br/><br/>
      &#8226; 탭, 상태, 범위(<code>--global</code>, <code>--include-global</code>, <code>--all-projects</code>), 프로젝트, 검색어, 단축 ID 필터링<br/>
      &#8226; 외부 DB 표기, 섀도 미러 상태, 전역 패턴 건수 및 <code>[global]</code>/<code>[mirror:...]</code> 출처 배지 출력<br/>
      &#8226; Non-TTY / CI 셸 및 <code>@clack/prompts</code> 미설치 환경에서는 정적 뷰로 안전 폴백
    </td>
    <td width="50%" valign="top">
      <strong>오프라인 HTML 스냅샷</strong><br/>
      <code>acm export --format=html --out=...</code><br/><br/>
      보관이나 팀 공유를 위한 독립 실행형 읽기 전용 단일 HTML 보고서를 생성합니다.<br/><br/>
      &#8226; 외부 네트워크 요청이 없는 자체 내장 Preact 번들<br/>
      &#8226; 프로젝트 탭 + 마스킹된 <code>globalPatterns</code> 포함 (오프라인 <code>현재 프로젝트</code> / <code>+ 전역</code> / <code>전역만</code> 필터 지원)<br/>
      &#8226; 내보내기 전 Secret Scrubber 민감정보 자동 마스킹 (<code>--no-scrub</code>으로만 해제 가능)
    </td>
  </tr>
</table>

<br/>

```bash
# 터미널 뷰어 (기본: 정적 텍스트, -i 추가 시 대화형 TUI)
npx agent-context-memory view --tab=tasks --status=ready
npx agent-context-memory view --tab=patterns --include-global
npx agent-context-memory view --tab=patterns --all-projects --json
npx agent-context-memory view --search="sqlite" --all-projects --project=my-app
npx agent-context-memory view --id=K7M2
npx agent-context-memory view -i --read-only

# 일회성 로컬 루프백 브라우저 UI (Ctrl+C로 즉시 종료)
npx agent-context-memory ui
npx agent-context-memory ui --tab=patterns --port=43825 --no-open

# 독립 실행형 읽기 전용 HTML 스냅샷 내보내기
npx agent-context-memory export --format=html --out=.agents/acm/viewer-snapshot.html
```

<details>
<summary><strong>뷰어 CLI 플래그 레퍼런스 (<code>acm view</code>, <code>acm ui</code>)</strong></summary>

<br/>

| 명령어 | 지원 플래그 |
| :--- | :--- |
| `acm view` | `--tab=<tasks\|patterns\|adrs\|archive>`, `--status=<all\|active\|todo\|in_progress\|ready\|paused\|done>`, `--scope=<project\|global\|all\|all-projects>`, `--global`, `--include-global`, `--all-projects`, `--project=<idOrName>`, `--search=<검색어>` / `-q <검색어>`, `--id=<코드\|UID>`, `--limit=<N>` (기본 `50`), `-i` / `--interactive`, `--read-only`, `--no-color`, `--json`, `-l` / `--lang <en\|ko>` |
| `acm ui` | `--port=<N>` (기본 `43821`, 최대 `43840` 자동 폴백), `--no-open`, `--read-only`, `--tab=<tasks\|patterns\|adrs\|archive>`, `-l` / `--lang <en\|ko>` |

</details>

<br/>

<h3 id="vscode-extension">VS Code 확장 (VSIX, Activity Bar 사이드바)</h3>

같은 뷰어 UI를 독립 VS Code 확장(`extensions/vscode/`)으로도 제공합니다. Activity Bar의 **ACM Memory** 아이콘을 누르면 사이드바에 뷰어가 열리며, MCP 호스트나 브라우저가 필요 없습니다. 확장은 npm 패키지와 별도로 배포되며 npm 패키지에는 **포함되지 않습니다**.

- **VS Code**: [Visual Studio Marketplace](https://marketplace.visualstudio.com/items?itemName=agent-context-memory.acm-memory-viewer)에서 **ACM Memory Viewer**를 설치하거나 `code --install-extension agent-context-memory.acm-memory-viewer`를 실행합니다.
- **VS Code 기반 편집기(Cursor, Windsurf, Antigravity, VSCodium 등)**: [Open VSX](https://open-vsx.org/extension/agent-context-memory/acm-memory-viewer)에서 설치합니다.

소스에서 직접 빌드하려면:

```bash
# VSIX 빌드 (저장소 루트에서 실행, 최초 1회 `npm --prefix extensions/vscode install` 필요)
npm run vscode:package

# VS Code에 설치
code --install-extension extensions/vscode/acm-memory-viewer-<version>.vsix
```

- **사이드바 & 에디터 탭**: Activity Bar 사이드바가 기본 화면입니다(Secondary Sidebar로 이동 가능). 뷰 제목 버튼이나 `ACM: Open ACM Memory in Editor` 명령으로 같은 뷰어를 에디터 탭에서 열 수 있습니다.
- **실시간 반영**: CLI, MCP 서버, 다른 에이전트가 `.agents/acm/`을 변경하면 뷰어가 자동으로 갱신됩니다.
- **Workspace Trust**: 신뢰하지 않는 워크스페이스에서는 읽기 전용입니다(태스크 수정·삭제·정리·커밋 비활성화).
- **백엔드 진단**: `ACM: Show ACM Viewer Backend Info` 명령으로 현재 백엔드(`inProcess` / `worker`)를 확인할 수 있습니다.

| 설정 | 기본값 | 설명 |
| :--- | :--- | :--- |
| `acm.backend` | `auto` | `auto`는 `node:sqlite`를 쓸 수 있으면 VS Code 확장 호스트 안에서, 아니면 별도 Node.js 프로세스에서 ACM을 실행합니다. `inProcess` / `worker`는 한쪽으로 고정합니다. |
| `acm.nodePath` | `node` | 별도 프로세스에 사용할 Node.js 실행 파일 (머신 범위 설정) |

> [!NOTE]
> **SQLite 저장소의 Node.js 요구 사항**: 최신 VS Code는 `node:sqlite`를 지원하는 Node.js 런타임을 내장하고 있어 별도 Node.js 설치 없이 동작합니다. 구버전 VS Code나 일부 VS Code 기반 편집기에는 `node:sqlite`가 없을 수 있으며, 이때는 확장이 시스템 Node.js를 별도 프로세스로 실행하므로 **Node.js 22.13 이상**이 `PATH`에 있어야 합니다(또는 `acm.nodePath` 지정). Markdown 저장소를 쓰는 워크스페이스는 이 조건 없이 동작합니다.

> [!NOTE]
> **확장 릴리스**: 확장 버전은 항상 루트 패키지 버전과 같으며, `extensions/vscode/CHANGELOG.md`에 해당 버전 항목이 있어야 합니다(`tests/vscode-extension.test.cjs`가 검사). `v*.*.*` 태그를 푸시하면 `.github/workflows/release-vscode.yml`이 테스트·패키징 후 같은 VSIX를 VS Code Marketplace와 Open VSX 모두에 Trusted Publishing(OIDC, 저장 토큰 불필요)으로 게시합니다. 이미 게시된 버전은 건너뜁니다.

<br/>

---

<br/>

<h2 id="agents">4. 지원하는 AI 코딩 도구</h2>

ACM은 프로젝트 내부 **`.agents/acm/`**(`.gitignore`에 `/.agents/acm/`, `/.acm-backup-*` 등록)에 설정·거버넌스 규범·메모리 데이터만 격리 보관하며, 실행은 외부의 단일 글로벌 `acm` CLI / MCP 엔진이 담당합니다. 진입 규칙 파일에는 활성화 가드와 `.agents/acm/ACM_GOVERNANCE.md` 상단 마커 블록(작업 규칙과 CLI 예시, 최대 12줄)만 열람하도록 지시하는 3줄 포인터(`<!-- ACM_GOVERNANCE_START -->`)만 삽입하고(블록 아래 상세 규격은 패턴·ADR 기록, 비-Git 이관, 멀티 에이전트 작업 시에만 해당 절 열람), 실제 프로젝트 설정(저장소·Git·클라우드)별 동적 규칙 조합은 `.agents/acm/ACM_GOVERNANCE.md` 한 곳에서 관리됩니다:

- **`AGENTS.md` 단일 포인터**: 각 에이전트가 읽는 범위에 포인터가 정확히 한 번만 들어갑니다. 포인터는 `AGENTS.md`에 두며, Antigravity IDE, Codex(ChatGPT), Cursor, Windsurf, GitHub Copilot, Cline/Roo Code, Grok Build, Kiro, OpenCode 등 `AGENTS.md` 지원 도구가 이를 직접 읽습니다(비대화형 폴백도 동일).
- **한 줄 임포트 브리지** (`CLAUDE.md`, `GEMINI.md`): Claude Code와 Gemini CLI는 기본적으로 `AGENTS.md`를 읽지 않으므로, 진입 파일이 없으면 `@AGENTS.md` 한 줄짜리 파일을 만듭니다(`meta.json`의 `bridgeFiles`에 기록하며, `acm uninstall`은 수정되지 않은 경우에만 삭제). 이미 `AGENTS.md`를 임포트하는 진입 파일은 그대로 두고, 자체 내용이 있는 기존 `CLAUDE.md` / `CLAUDE.local.md` / `GEMINI.md`에는 포인터를 직접 넣어 `AGENTS.md` 본문 전체가 끌려 들어가지 않게 합니다.
- **계층형 감지**: (1) 설치를 실행 중인 에이전트의 환경 변수(`AI_AGENT`, `CLAUDECODE`, `GEMINI_CLI`, `CODEX_*`, `CURSOR_AGENT`, `COPILOT_*`; IDE보다 실행 주체 우선), (2) 프로젝트 루트 표식, (3) 홈 디렉터리의 설치 흔적(`~/.claude`, `~/.gemini`, `~/.codex` 등, 대화형 선택 프롬프트의 사전 선택에만 사용) 순으로 판단합니다. 실행 에이전트와 프로젝트 신호가 다르면 둘 다 적용합니다. 프로젝트 표식만 쓰려면 `ACM_AGENT_DETECTION=project`, 직접 지정하려면 `--agent` / `--rule-file`을 사용하고, `AGENTS.md`를 읽지 않는 구버전 Cline은 `--rule-file=.clinerules`로 지정하세요.

<table>
  <tr>
    <td align="center" width="25%">
      <img src="https://svgl.app/library/antigravity.svg" alt="Antigravity IDE" width="44" height="44" /><br/><br/>
      <strong>Antigravity IDE</strong><br/>
      <sub><code>AGENTS.md</code> 포인터 + MCP App 사이드 패널</sub>
    </td>
    <td align="center" width="25%">
      <img src="https://github.com/anthropics.png?size=120" alt="Claude Code" width="44" height="44" /><br/><br/>
      <strong>Claude Code</strong><br/>
      <sub><code>CLAUDE.md</code> + 18개 MCP 도구 + 작업별 커밋</sub>
    </td>
    <td align="center" width="25%">
      <picture>
        <source media="(prefers-color-scheme: dark)" srcset="https://svgl.app/library/cursor_dark.svg" />
        <img src="https://svgl.app/library/cursor_light.svg" alt="Cursor" width="44" height="44" />
      </picture><br/><br/>
      <strong>Cursor</strong><br/>
      <sub><code>.cursorrules</code> / <code>.mdc</code> + 3단계 메모리 + MCP</sub>
    </td>
    <td align="center" width="25%">
      <picture>
        <source media="(prefers-color-scheme: dark)" srcset="https://svgl.app/library/windsurf-dark.svg" />
        <img src="https://svgl.app/library/windsurf-light.svg" alt="Windsurf" width="44" height="44" />
      </picture><br/><br/>
      <strong>Windsurf</strong><br/>
      <sub><code>.windsurfrules</code> + Cascade 가드레일 + MCP</sub>
    </td>
  </tr>
  <tr>
    <td align="center" width="25%">
      <img src="https://github.com/openai.png?size=120" alt="Codex CLI" width="44" height="44" /><br/><br/>
      <strong>Codex CLI</strong><br/>
      <sub><code>AGENTS.md</code> + ADR Index 조회 + MCP</sub>
    </td>
    <td align="center" width="25%">
      <picture>
        <source media="(prefers-color-scheme: dark)" srcset="https://svgl.app/library/github_dark.svg" />
        <img src="https://svgl.app/library/github_light.svg" alt="GitHub Copilot" width="44" height="44" />
      </picture><br/><br/>
      <strong>GitHub Copilot</strong><br/>
      <sub><code>copilot-instructions.md</code> + 작업 워크플로</sub>
    </td>
    <td align="center" width="25%">
      <img src="https://github.com/opencode-ai.png?size=120" alt="OpenCode" width="44" height="44" /><br/><br/>
      <strong>OpenCode</strong><br/>
      <sub><code>AGENTS.md</code> + 키워드 검색 + MCP</sub>
    </td>
    <td align="center" width="25%">
      <img src="docs/assets/logo.svg" alt="Any MCP Client" width="44" height="44" /><br/><br/>
      <strong>모든 MCP 클라이언트</strong><br/>
      <sub>무설정 stdio JSON-RPC 2.0 + <code>rootDir</code> 격리</sub>
    </td>
  </tr>
</table>

<details>
<summary><strong>규칙 파일 매핑 및 연동 구성 요소 상세</strong></summary>

<br/>

| AI 코딩 도구 | 대상 규칙 파일 | 연동 구성 요소 |
| :--- | :--- | :--- |
| **Antigravity IDE** | `AGENTS.md` (포인터) | `.agents/acm/` 격리 작업 공간(동적 조합 `ACM_GOVERNANCE.md`) 및 **MCP App 사이드 패널/사이드바 (`acm_viewer` / `ui://acm/viewer.html`)** |
| **Claude Code** | `CLAUDE.md` (기존 파일: 포인터, 없으면 한 줄 `@AGENTS.md` 브리지) | 포인터를 정확히 한 번만 읽도록 배치, `acm mcp` (18개 도구, `acm mcp --sync-plugin --ide=claude` 비파괴 설정 병합) 및 글로벌 `acm commit` 기반 작업별 분리 커밋·자동 이관 |
| **Cursor** | `AGENTS.md` (포인터; 필요 시 `--rule-file`로 `.cursor/rules/*.mdc` 선택) | `.agents/acm/ACM_GOVERNANCE.md` 기반 3단계 메모리 규칙, 5KB 상한 작업 추적 및 stdio MCP 연동 (`acm mcp --sync-plugin --ide=cursor`) |
| **Windsurf** | `AGENTS.md` (포인터; 필요 시 `--rule-file`로 `.windsurf/rules/*.md` 선택) | Cascade 작업 가드레일, 작업 상태 기반 맥락 정렬 및 stdio MCP 연동 (`acm mcp --sync-plugin --ide=windsurf`) |
| **Codex / Copilot (VS Code)** | `AGENTS.md` (포인터; 필요 시 `--rule-file`로 `copilot-instructions.md` 선택) | 표준 메모리 규칙, `ADR Index Map` 빠른 이력 조회, 작업 단위 Git 워크플로 및 `.vscode/mcp.json` (`acm mcp --sync-plugin --ide=vscode`)·Copilot Chat MCP App Webview (`acm_viewer`) |
| **Gemini CLI / Cline** | `GEMINI.md` (기존 파일: 포인터, 없으면 `@AGENTS.md` 브리지) / `AGENTS.md` (Cline/Roo, 포인터) | 포인터를 정확히 한 번만 읽도록 배치, 경량 키워드 검색 및 `acm` CLI / MCP 워크플로 |
| **OpenCode** | `AGENTS.md` (포인터) | 마크다운 규칙 포인터, 경량 키워드 검색 및 `acm` CLI / MCP 워크플로 |

</details>

<br/>

---

<br/>

<h2 id="architecture">5. 아키텍처, 라이프사이클 &amp; 글로벌 메모리 엔진</h2>

ACM은 지금 하는 일(L1), 재사용 지식(L2), 끝난 일 기록(L3)을 명확히 분리합니다. 기본 설정에서는 **`.agents/acm/local/memory.db`**(`node:sqlite` + FTS5 BM25)가 프로젝트의 단일 정본 저장소이며(`storage.markdownProjection: false`), `~/.acm/`(`ACM_HOME`) 하위의 외부 저장소가 무데몬 섀도 미러링, 전역 공통 패턴, 선택적 외부 DB 배치를 담당합니다.

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/assets/architecture-dark.svg" />
    <img src="docs/assets/architecture-light.svg" alt="ACM 3단계 아키텍처: L0 기본 규칙, 단일 정본 SQLite 저장소 (L1 작업 기억, L2 장기 지식, L3 완료 아카이브) 및 뷰어 / MCP / CLI-Git 인터페이스" width="100%" />
  </picture>
</p>

<br/>

### 작업 라이프사이클

```mermaid
flowchart TD
  Todo["[ ] 할 일 등록 (TSK-XXXXXX)"] --> InProgress["[진행 중] 개발 및 테스트"]
  InProgress <--> Paused["[보류]"]
  InProgress -- "사용자 완료 확인" --> Ready["[커밋 대기] 목적 / 수행결과 / 대상영역 기록"]
  Ready --> GitCheck{"Git 사용 가능?"}
  GitCheck -- "예" --> Commit["acm commit (충돌 점검 + 작업별 분리 커밋 + SHA)"]
  GitCheck -- "아니오" --> NonGit["작업 결과 보고 & 사용자 승인 후 아카이브"]
  Commit --> RemoteCheck{"원격 저장소 있음?"}
  RemoteCheck -- "예" --> Committed["[커밋 완료] 원격 푸시 대기"]
  Committed -- "git push 후 acm status / 뷰어 조회 시 자동 확인" --> Done["[x] 완료 (L3 아카이브 + 커밋 SHA 링크)"]
  RemoteCheck -- "아니오" --> Done
  NonGit --> Done
```

> **커밋 완료와 완료**: 원격이 설정된 저장소에서 `acm commit`하거나 `acm task complete --sha`, MCP `acm_task_complete`, 뷰어로 커밋 완료한 태스크는 먼저 `커밋 완료`(푸시 대기)로 표시됩니다. 커밋이 원격 추적 브랜치에 반영되면 다음 `acm status`, MCP `acm_status`, 뷰어 조회 때 자동으로 `완료`로 바뀌고, 그때부터 뷰어의 커밋 SHA가 원격 커밋 페이지로 연결됩니다(푸시 전 링크는 404가 되므로 연결하지 않습니다). 네트워크 없이 로컬 원격 추적 ref로 판정하며, rebase·amend로 SHA가 바뀌어도 커밋 제목의 `[TSK-XXXXXX]` 태그로 찾아 SHA를 갱신합니다. 태그 없이 squash된 경우 `acm task pushed <코드>`로 직접 처리할 수 있습니다. 저장 상태값은 그대로 `done`이므로 이전 버전 ACM과도 호환됩니다.

> **커밋은 됐는데 완료 기록에 실패한 경우**: DB 오류 등으로 완료를 기록하지 못하면 커밋은 그대로 두고 종료 코드 1로 끝나며, 복구 명령을 표시합니다. 다시 커밋하지 말고 원인을 해결한 뒤 `acm task complete <코드> --sha=<SHA>`를 실행하세요. 이후에도 `acm status`와 MCP `acm_status`(`unrecordedCommits`)가 커밋 제목의 `[TSK-XXXXXX]` 태그로 이런 태스크를 찾아 알려 줍니다. 커밋 제목에서 태그를 지웠다면 찾을 수 없습니다. `acm commit --all`은 그 자리에서 멈추며, 완료를 기록한 뒤 다시 실행하면 남은 작업을 커밋합니다.

> **커밋 미리보기**: `acm commit --commit=TSK-X`나 `acm commit --all`에 `--dry-run`을 붙이면 대상 태스크, 파일, 커밋 메시지, 보류 사유만 보여 줍니다. `--with` 등록과 해제(`--with=none`)를 포함해 아무것도 바꾸지 않습니다. 종료 코드는 실제 실행과 같아서, 보류될 커밋이면 1로 끝납니다. Git 커밋 훅은 실행하지 않으므로 훅이 거부할 커밋은 미리 알 수 없습니다.

> **커밋 유형과 범위 지정**: 커밋 제목의 유형은 태스크 제목의 단어로, 범위는 변경 파일의 경로로 추정합니다. 추정이 맞지 않으면 `acm commit --commit=TSK-X --type=fix --scope=scripts`처럼 지정하세요. 하나만 지정하면 나머지는 추정한 값을 씁니다. 유형은 `feat`, `fix`, `docs`, `refactor`, `perf`, `test`, `chore`, `build`, `ci`, `style`, `revert` 중에서 고릅니다. 태스크마다 유형이 다르므로 `--all`에는 쓸 수 없고, 진행 중인 태스크에 커밋을 넘길 때도 쓸 수 없습니다. `--dry-run`을 붙이면 바뀐 제목을 미리 볼 수 있습니다.

<br/>

### 에이전트 세션 연결

뷰어의 태스크 카드에는 최근 활동한 에이전트와 시각이 표시됩니다. 상세 화면의 **연결된 세션**에서 세션 ID를 확인하고 재개 명령을 복사할 수 있습니다. 신뢰된 VS Code 작업 공간에서 Claude Code나 Codex 확장이 설치되어 있으면 **세션 열기**로 기존 대화를 IDE 안에서 바로 엽니다. 확장이 없고 CLI가 PATH에 있으면 같은 버튼으로 터미널에서 재개합니다. 터미널은 현재 프로젝트 폴더에서 실행하므로 이전 작업 폴더가 이동했거나 원문이 삭제되었다면 재개에 실패할 수 있습니다.

SQLite 프로젝트에서 `acm init`은 프로젝트나 실행 환경에서 확인한 Claude Code, Codex, Gemini CLI, VS Code Chat(Copilot)에 세션 보고 hook을 추가합니다. `--agent=claude,codex,gemini,copilot`으로 제품을 직접 선택할 수도 있습니다. 홈 디렉터리 흔적이나 일반 `AGENTS.md`만으로는 설치하지 않습니다.

설정 위치는 각각 `.claude/settings.local.json`, `.codex/hooks.json`, `.gemini/settings.json`, `.github/hooks/acm.json`입니다. 기존 설정을 병합하며 JSON으로 읽을 수 없는 파일은 건너뜁니다. 에이전트에서 프로젝트와 hook을 신뢰하도록 승인해야 할 수 있습니다(Codex는 아래 참고). 전역 설치는 `acm`, npx 설치는 오프라인 npm 캐시가 필요합니다. ACM이 설치한 hook의 대상 도구가 늘어나면 `acm update`로 갱신합니다. 직접 수정한 등록이나 소유권 기록이 없는 등록은 바꾸지 않습니다.

hook만 따로 설치하거나 제거할 수도 있습니다. 규칙 파일과 템플릿은 바꾸지 않으며, `acm init`과 `acm update`가 차단되는 ACM 소스 저장소에서도 사용할 수 있습니다.

```bash
acm hook install --agent=claude,codex   # --dry-run으로 미리보기, --json으로 결과 출력
acm hook uninstall                      # ACM이 설치한 등록만 제거
```

`--agent`를 생략하면 설치는 프로젝트와 실행 환경에서 감지한 제품, 제거는 소유권이 기록된 제품이 대상입니다. `acm hook install`은 지운 등록을 다시 설치하고, 소유권 기록이 없어도 ACM이 만드는 것과 똑같은 등록이면 ACM의 것으로 기록합니다. 직접 수정한 등록은 그대로 둡니다. `acm hook uninstall`로 제거한 hook은 이후 `acm update`가 다시 설치하지 않습니다.

**Codex에서 hook 승인하기**: Codex는 프로젝트를 신뢰해도 hook을 따로 승인하기 전에는 실행하지 않습니다. `codex exec`에서는 알림도 없이 건너뜁니다. 프로젝트 폴더를 Codex로 열어 신뢰한 뒤, Codex CLI에서는 `/hooks`, IDE 확장에서는 설정의 **Hooks**에서 ACM hook을 승인하세요. `acm init`, `acm update`, `acm hook install`은 Codex 설정을 읽어 승인 상태를 알려 줍니다. ACM이 승인을 대신 기록하지는 않습니다.

- hook 내용이 바뀌면 다시 승인해야 합니다.
- 승인은 경로 표기별로 저장됩니다. Windows에서 `D:\`로 승인하고 `d:\`로 연 세션에서는 hook이 실행되지 않으므로, 그 세션에서 한 번 더 승인하세요.

**에이전트 샌드박스에서 사용하기**: Codex의 `workspace-write` 샌드박스는 작업 폴더 안에서도 `.agents`와 `.git`을 읽기 전용으로 막습니다. 그래서 에이전트가 샌드박스에서 실행한 `acm` 명령은 조회까지 실패합니다. MCP `acm_*` 도구는 샌드박스 밖에서 실행되므로 그대로 쓸 수 있습니다. `acm commit`은 샌드박스 밖에서 실행하도록 승인하세요. CLI로 태스크를 조회하고 갱신하려면 `~/.codex/config.toml`에 DB 폴더를 추가합니다. `.agents`만 추가하면 동작하지 않습니다.

```toml
[sandbox_workspace_write]
writable_roots = ["/path/to/project/.agents/acm/local"]
```

VS Code 뷰어의 실행 버튼은 마지막으로 성공한 에이전트로 새 세션을 엽니다. 다른 에이전트는 옆의 화살표 메뉴에서 선택하면 바로 실행됩니다. 설치되지 않은 에이전트는 메뉴에 비활성 상태로 표시됩니다.

로컬 Windows에서 Codex 확장을 설치한 경우 메뉴에서 **Codex**를 선택하면 사이드바에 새 대화가 열립니다. 뷰어는 Windows PowerShell과 UI Automation으로 포커스된 빈 Codex 입력창에만 프롬프트를 채웁니다. 작성 중인 초안이 있거나 입력이 확인되지 않으면 사이드바를 확인하세요. PATH에 Codex CLI가 있으면 **Codex CLI**로 터미널을 따로 열 수 있습니다. 사이드바를 지원하지 않는 환경에서는 **Codex**가 터미널을 엽니다. Codex와 Gemini CLI 터미널에서는 빈 입력창이 준비되면 프롬프트를 한 번만 자동으로 채웁니다. 로그인·설정 질문이 떠 있거나 이미 입력한 내용이 있으면 채우지 않습니다. 30초 안에 입력창을 확인하지 못하면 **프롬프트 채우기** 버튼이 나오므로 직접 채우세요. 전송은 항상 직접 합니다.

VS Code 뷰어의 새 세션 버튼은 프롬프트에 `[acm-launch:TSK-X:nonce]`를 추가합니다. 내용을 검토하고 **10분 안에 직접 전송**하세요. Claude Code와 Codex는 `UserPromptSubmit`, Gemini CLI는 `BeforeAgent`, VS Code Chat은 호환 제출 이벤트를 사용합니다. 제출 hook이 활성화되어 세션 ID와 작업 경로를 제공해야 연결됩니다. 미지원 런타임, 수동 복사, 기존 세션 재개에는 새 연결을 보장하지 않습니다.

ACM은 워크스페이스·태스크·제품에 묶인 일회용 토큰의 해시와 만료 정보만 로컬 DB에 저장합니다. 소비 시 삭제하고 만료분은 다음 발급 때 정리합니다. 연결 자체는 태스크 상태를 변경하지 않습니다. 에이전트의 대화 기록이나 URI 처리 과정에는 토큰이 남을 수 있습니다. 같은 프로젝트와 제품의 다른 세션에서 먼저 사용할 수 있으므로 제출 전 프롬프트를 공유하지 마세요.

에이전트가 `acm task update` 또는 MCP `acm_task_upsert`로 기존 태스크를 `in_progress`로 전환하면 `acm hook <agent>`가 표준 입력에서 이벤트를 읽습니다. `cd <프로젝트> && acm task update ...; git status`처럼 다른 명령과 묶어도 출력에서 갱신 성공이 확인되면 연결합니다. 갱신이 실패했거나, 인용문이나 조건문 안에 있거나, 뒤에 `task update`가 또 있거나, `cd`로 다른 프로젝트에 가서 실행한 경우에는 연결하지 않습니다. 다른 태스크로 전환하거나 세션이 끝나면 작업 구간을 닫습니다. 끝난 세션을 재개해 프롬프트를 보내면, 종료할 때 연결돼 있던 태스크가 아직 `in_progress`인 경우 다시 연결합니다. 종료와 재개 사이의 변경은 이 세션의 파일 이력에 남기지 않습니다. 세션 ID, 작업 경로, 제공된 원문 경로와 시각만 로컬 DB에 기록하며 대화 본문과 도구 출력은 복사하지 않습니다. 태스크 스냅샷에는 세션 정보가 포함되지 않습니다. DB 파일 자체를 백업하면 세션 정보도 포함됩니다.

SQLite에서 도구 실행 후 hook을 지원하는 세션은 연결 시점부터 파일 이력도 남깁니다. 태스크 상세의 **파일 이력**에서 최근 100건의 생성·수정·삭제·참조와 산출물 표시를 확인하세요. 직접 편집(Codex의 `apply_patch`, Claude Code의 `NotebookEdit` 포함)은 편집 내용을 되돌려 기준 커밋과 비교하고, 그 편집만으로 만들어진 구간이면 확정으로 표시합니다. 비교할 수 없으면 이벤트와 파일 상태로 판정합니다. 셸 실행(Claude Code의 `PowerShell` 도구 포함) 등 간접 근거는 추정, 기존 변경과 겹치거나 귀속이 모호하면 불명으로 표시합니다. 셸 명령이 0이 아닌 코드로 끝나도 그 전에 바꾼 파일은 추정으로 기록하며, 실패한 명령으로는 태스크를 연결하지 않습니다. 이전 버전에서 설치한 Claude Code hook에는 `acm update`를 실행해야 적용됩니다. 파일 읽기, 태스크 전환, 세션 종료 때 발견한 변경은 그 세션의 이력에 남기지 않습니다. **Targets 후보**는 검토용이며 자동으로 스테이징하지 않습니다. hook 없이 MCP만 연결되면 일시적인 작업 표시만 제공하며 재개할 수 없습니다.

Git 저장소 루트에서는 상태와 HEAD 기준 변경 구간을, 비Git 폴더에서는 파일 해시를 비교합니다. 로컬 DB에는 상대 경로, 시각, 근거, 해시와 구간 정보가 남습니다. 파일 본문과 diff는 저장하지 않습니다. 숨김 경로와 알려진 비밀·임시 파일명은 제외하지만 일반 파일명에 포함된 민감정보까지 판별할 수는 없습니다. 프로젝트당 최근 이벤트 2,048건과 활성 작업 구간 최대 32개의 기준 상태(각 256 KiB)를 유지합니다. 한 번에 최대 512개 파일과 8 MiB를 검사하며 파일당 1 MiB, 이벤트 64건, 상세 구간 분석 8개 파일(각 32구간)로 제한합니다. hook 입력은 1 MiB까지 읽으며, `NotebookEdit`는 편집 전후 전문을 전달하므로 큰 노트북은 빠질 수 있습니다. 한도 초과, HEAD 변경, 저장소 하위 폴더, hook 누락 시 이력이 빠질 수 있습니다.

#### 연결된 세션의 대화 조회 및 검색

SQLite 프로젝트에서는 CLI에서 `acm task transcript <태스크코드> --json`을 실행하면 세션이 여러 개인 경우 선택 목록이 표시됩니다. 세션이 여러 태스크에 연결됐다면 해당 세션의 다른 작업 대화도 포함될 수 있습니다.

```sh
acm task transcript <태스크코드> --agent=codex --session=<세션ID> --search="테스트" --limit=30 --json
```

- MCP에서는 `acm_task_transcript`에 `idOrCode`, `agent`, `sessionId`를 전달하세요. `search`는 일반 문자열 검색이며 `caseSensitive: true`(CLI `--case-sensitive`)로 대소문자를 구분합니다. 검색어는 256자까지입니다. CLI 인자는 셸 기록에 남을 수 있습니다.
- 최신 메시지부터 기본 30개, 최대 100개를 반환합니다. 요청당 최대 1 MiB를 읽고 메시지당 8 KiB, 응답 128 KiB로 제한합니다. `hasMore`가 참이면 같은 검색 조건으로 `nextCursor`를 `cursor`(CLI `--cursor=...`)에 전달하세요. 빈 페이지에도 다음 구간이 있을 수 있습니다. 파일이 교체되면 커서 없이 다시 시작하세요.
- 훅이 전달한 로컬 JSONL 중 Codex의 `sessions` 아래 rollout, Claude Code의 `projects` 아래 세션, Gemini CLI의 `~/.gemini/tmp/<프로젝트>/chats` 아래 메타데이터가 있는 기록을 지원합니다. VS Code Chat, 구형 JSON, 경로 미제공, 원본 삭제 시 사용 가능한 최신 체크포인트를 표시합니다.
- 기본 설정에서는 직접 요청할 때만 읽으며 원문 사본이나 검색 색인을 만들지 않습니다. 도구 이벤트와 내부 추론을 제외하고 알려진 인증정보를 가린 뒤 검색합니다. 대화에 붙여 넣은 파일이나 민감정보가 남을 수 있으므로 MCP 응답을 포함해 공유 전 검토하세요. 손상되거나 읽기 한도보다 큰 레코드는 경고와 함께 건너뜁니다. 원본을 찾을 수 없으면 같은 태스크와 세션의 압축 보관본을 먼저 확인하고, 보관본도 읽지 못하면 최신 체크포인트를 제공합니다.

#### 세션 보관 및 정제본 공유

SQLite 프로젝트의 태스크 상세에서 **연결된 세션 → ···**를 열면 세션별 사본을 관리하고 체크포인트에서 인수인계용 요약을 만들 수 있습니다. 프로젝트 전체에 적용되는 정책과 사용량, 정리 미리보기는 **더보기 → ACM 설정 → 세션 보관 설정**에서 확인하세요.

| 모드 | 압축 데이터 한도 | 보존 기간 | 수집 대상 |
|---|---:|---:|---|
| 경량 `light` | 0 | 없음 | 세션 정보와 체크포인트 요약만 유지 |
| 균형 `balanced` (기본) | 50 MiB | 30일 | 체크포인트에서 선택한 요구·결정·실패·해결 및 발췌. 패치와 파일 사본은 직접 선택 |
| 전체 `full` | 500 MiB | 90일 | 지원하는 세션 종료 훅에서 원문 보관. 패치와 파일 사본은 직접 선택 |
| 사용자 지정 `custom` | 1~10240 MiB | 1~3650일 | `transcript`, `patch`, `artifact` 중 선택. 원문 선택 시 종료 훅에서 수집 |

**전체 원문은 도구 출력과 민감정보를 포함할 수 있습니다.** 사본은 암호화하지 않습니다. 신뢰하는 프로젝트에서만 활성화하세요. 조회할 때 8단계의 메시지 필터와 마스킹을 적용합니다. 종료 훅이 없거나 기록 중인 파일은 수동 보관을 사용하세요. 기존 세션을 소급 수집하지 않습니다.

```sh
acm archive status --json
acm archive policy --mode=full
acm archive policy --mode=custom --max-mib=100 --days=30 --types=transcript,patch,artifact --overflow=stop
acm archive save <태스크코드> --agent=codex --session=<세션ID>
acm archive save <태스크코드> --agent=codex --session=<세션ID> --kind=patch --path=src/app.js
acm archive cleanup --dry-run
acm archive delete --agent=codex --session=<세션ID>
acm archive share <태스크코드> --fields=requirements,decisions,next --preview
```

- 패치는 HEAD 기준 해당 파일의 Git 변경분(최대 8 MiB)이며 `--kind=artifact`는 현재 파일 사본입니다. 최근 세션 이력에서 변경이 확인된 일반 파일만 선택하세요. 동일 태스크·세션·대상은 마지막 저장본으로 교체됩니다.
- 사본과 정책은 `.agents/acm/local/archives/sessions.db`에 프로젝트별로 저장합니다. 256 KiB 조각을 gzip으로 압축하고 동일 내용은 한 번만 저장합니다. 한도는 중복 제거 후 압축 데이터 기준이며 SQLite 관리 영역과 체크포인트는 별도입니다. 자동 동기화, 태스크 내보내기, ACM 백업·복원에서 이 디렉터리를 제외합니다. PC 전체 백업이나 프로젝트 폴더 복사에는 포함될 수 있습니다.
- 기본 `stop`은 한도 초과 시 저장을 취소합니다. `--overflow=oldest`는 저장할 때 만료된 사본과 한도 초과분을 오래된 순으로 자동 정리합니다. 예약 실행은 없습니다. 모드 전환만으로 사본을 지우지 않습니다. 수동 정리와 세션 삭제는 에이전트 원본 및 체크포인트를 유지합니다.
- 정리·삭제·공유는 먼저 미리보기를 확인하세요. 승인한 경우에만 같은 명령에서 `--dry-run` 또는 `--preview`를 빼고 `--confirm --review=<반환된 review 값>`을 추가하세요. 공유는 선택된 체크포인트 필드를 정제해 로컬에 출력합니다. 외부로 전송하지 않습니다. 이름이나 민감정보가 남았는지 직접 확인하세요.
- MCP `acm_session_archive`에서 `action`으로 같은 하위 명령을 선택합니다. 정책은 `policy` 객체, 공유 필드는 `fields` 배열, 확인은 `confirm: true`와 `review`로 전달합니다.

#### 태스크 인수인계 체크포인트

SQLite 프로젝트에서 `acm task checkpoint <태스크코드> --json`으로 최신 요약과 `version`을 조회합니다. 저장할 때는 같은 명령에 `--stdin`을 추가하고 아래와 같은 JSON을 표준 입력으로 전달하세요. MCP에서는 `acm_task_checkpoint`에 `idOrCode`를 전달해 조회하고, 저장할 때만 아래 객체를 `patch`로 전달합니다. 에이전트가 직접 작성한 요약을 사용하며 외부 요약 API를 호출하지 않습니다.

```json
{"expectedVersion":0,"requirements":"기존 설정 유지","completed":"설정 병합 구현","verification":"단위 테스트 통과","remaining":"설치 검증","next":"임시 폴더에서 재설치","files":["src/config.js"]}
```

최초 저장은 `expectedVersion: 0`입니다. 이후에는 조회한 버전을 사용하세요. 다른 세션이 먼저 저장하면 최신 요약을 다시 읽고 변경을 합쳐야 합니다. 생략한 요약 항목은 유지되고 빈 문자열은 해당 항목을 지웁니다. 빈 요약과 한도 초과는 거절하며 동일한 내용과 출처의 연속 저장은 건너뜁니다.

- 예시의 다섯 요약 항목과 `decisions`(결정), `failures`(실패)는 각각 UTF-8 2 KiB까지입니다. `files`는 프로젝트 상대 경로 최대 20개(각 300바이트)이며 요약 JSON 전체는 24 KiB까지입니다. Git HEAD는 확인할 수 있을 때 자동 기록됩니다. 작성 세션을 표시하려면 해당 태스크에 연결된 `agent`와 `sessionId`를 함께 지정하세요.
- 기본 `balanced` 모드는 직접 선별한 `excerpt`만 1 KiB까지 추가로 받습니다. `mode: "light"`로 저장하면 이전 이력의 발췌도 삭제되고 이후 경량 모드가 유지됩니다. 대화 원문을 자동 수집하지 않습니다. 알려진 비밀 값은 마스킹하지만 민감정보는 입력 전에 제거하세요.
- 태스크별 최근 8개 버전을 보존합니다. `--limit=8` 또는 MCP `limit`으로 조회하세요. 원문이 없어도 로컬 DB에서 읽을 수 있습니다. 태스크 스냅샷에는 제외되며 DB 자체의 백업에는 포함됩니다.

#### 다른 에이전트로 이어받기

체크포인트가 있는 태스크에서 `acm task handoff <태스크코드>`를 실행하면 다른 에이전트에게 전달할 프롬프트가 표시됩니다. `--json`을 추가하면 경고와 생략 여부도 확인할 수 있습니다. MCP에서는 `acm_task_checkpoint`에 `idOrCode`와 `handoff: true`를 전달합니다. 조회와 저장은 별도 요청으로 처리하세요.

뷰어에서 대기·보류·진행 중인 태스크의 **다른 에이전트로 이어받기**를 열고 미리보기를 검토한 후 복사하세요. 신뢰한 VS Code 워크스페이스에서는 설치된 대상 에이전트를 선택해 새 세션을 열 수도 있습니다. 프롬프트와 일회용 토큰을 직접 전송하면 지원되는 제출 hook이 같은 태스크에 연결합니다. 일반 복사에는 토큰이 포함되지 않습니다. 이전 제품이나 원본 대화는 필요하지 않으며 과거 지시와 승인은 승계되지 않습니다.

새 체크포인트는 브랜치와 참조 파일의 해시를 로컬에 기록합니다. 인수인계 시 현재 브랜치·커밋·파일을 다시 비교합니다. 비교 기준이 없는 이전 기록, Git 정보 부재, 누락된 파일, 심볼릭 링크, 파일당 1 MiB 또는 총 8 MiB 검사 한도를 넘는 경우에는 경고를 확인하세요. 프롬프트는 UTF-8 8 KiB 이내로 제한하며 최신 요약과 선별된 발췌, 참조 파일의 상태 및 최근 작업 근거만 포함합니다. 파일 본문이나 대화 원문은 읽어 전달하지 않습니다.

#### 공유 파일 부분 커밋

SQLite 세션으로 추적한 공유 파일은 CLI·뷰어·MCP에서 커밋 직전에 기록된 변경 구간을 Git과 다시 대조합니다. 미리보기에는 원본 줄 번호와 삭제·추가 줄 수를 표시합니다. 임시 인덱스로 각 ready 태스크를 개별 커밋하며, 다른 세션의 수정은 작업 트리에 남고 별도로 스테이징한 변경도 유지됩니다. 완료되지 않은 태스크(보류 포함)가 둘 이상 같은 경로를 Targets로 지정하면 세션 기록이 없어도 파일 전체를 한 태스크에 자동 배정하지 않습니다. 디렉터리와 그 안의 파일을 각각 지정한 경우도 같습니다. 아직 시작하지 않은 태스크는 변경 기록이 있을 때만 포함합니다.

자동 분리는 Git이 추적하는 UTF-8 텍스트에서 귀속이 확정되고 겹치지 않는 구간만 지원합니다. 한 세션이 여러 태스크를 오가며 서로 다른 구간을 편집해도 태스크별로 나눕니다. 같은 세션이 같은 태스크의 확정 구간을 다시 직접 편집하면 확정을 유지하고 최종 내용을 커밋합니다. 다른 파일만 커밋되어 HEAD가 이동한 경우에는 기존 기록을 그대로 사용합니다. 공유 파일 자체가 커밋으로 바뀌면 그 전후의 기록을 이어서 비교하지 않으므로 보류될 수 있습니다. 다른 태스크·세션이나 셸의 변경과 겹치거나 원래 값으로 되돌린 구간은 보류합니다. 두 세션이 같은 파일을 거의 동시에 편집한 경우도 보류하며, 이때 에이전트의 편집 도구가 한쪽 수정을 덮어썼을 수 있으니 파일 내용을 확인하세요. 근거 부족, 구간 변경, 스테이징 충돌, 새 파일, 삭제, 바이너리, 이름 변경 시 분리를 보류하고 경로와 사유를 표시합니다. 변경 기록이 없는 경로는 한 태스크의 Targets에만 남기면 파일 전체가 그 태스크로 커밋됩니다. 완료되지 않은 다른 태스크의 변경 기록이 있으면 Targets를 정리해도 보류되며, 아래 조건에 맞으면 확인 후 커밋할 수 있습니다. 다만 기록된 파일 내용이 이후 커밋에 그대로 들어갔다면 그 기록은 커밋을 막지 않습니다. 재시도 전에 파일 이력과 스테이징을 확인하세요. 푸시 전에는 `acm audit-push`를 실행하세요. 스테이징의 충돌 마커도 별도로 검사합니다. 로컬 Sentinel은 검사 결과와 태스크별 SHA를 검토하며 커밋이나 푸시를 승인할 수 없습니다.

##### 보류된 구간을 확인하고 커밋하기

보류되면 ACM이 구간마다 줄 위치, 바뀐 내용, 기록된 태스크와 사유를 표시합니다. 아래 경우에는 내용을 확인한 뒤 커밋할 수 있습니다.

| 보류된 구간 | 커밋 방법 |
| :--- | :--- |
| 이 태스크의 한 세션에만 기록됐지만 셸 수정처럼 간접 근거만 있음 | 표시된 `--approve=<코드>`로 이 태스크에 커밋 |
| 다른 태스크 하나에 추정으로만 기록됐고, 그 태스크의 Targets에 이 파일이 없음 | 표시된 `--approve=<코드>`로 이 태스크에 커밋 |
| 두 태스크의 변경이 겹침(같은 세션이 이어서 고쳤거나 서로 다른 세션이 고침) | 두 태스크가 모두 `ready`이면 `--with=TSK-Y`로 묶고, 표시된 코드로 승인해 한 커밋으로 처리. TSK-Y가 진행 중이면 아래의 함께 커밋 대기로 등록 |
| 셸로 다시 만든 번들처럼 구간 기록이 없지만, 파일 내용의 기록이 HEAD부터 현재까지 이어짐 | 파일 전체를 확인하고 표시된 코드로 승인. 여러 태스크가 만들었다면 `--with=TSK-Y`로 묶음 |
| 함께 커밋하지 않을 태스크의 변경과 겹침, 어느 태스크에도 기록이 없음, 기록 이후 내용이 바뀜 | 승인할 수 없음 |

```bash
npx agent-context-memory commit --commit=TSK-K7M2QX                          # 보류된 구간과 승인 코드 확인
npx agent-context-memory commit --commit=TSK-K7M2QX --approve=<코드>          # 확인한 구간을 커밋
npx agent-context-memory commit --commit=TSK-K7M2QX --with=TSK-P4R8ZN         # 묶을 구간과 승인 코드 확인
```

뷰어에서는 `ready` 태스크의 **커밋**을 누르면 보류된 구간의 위치, 사유, 추가·삭제된 줄을 볼 수 있습니다. 내용을 확인하고 **확인한 구간 승인**을 누른 뒤, 파일 목록과 커밋 메시지를 검토하고 **커밋**을 누르세요. 두 태스크의 변경이 겹친다면 **TSK-Y와 묶어서 확인**을 먼저 누릅니다. **Ready 전체 커밋**에서는 승인할 수 없으며, 보류된 태스크를 하나씩 열어 확인합니다.

##### 진행 중인 태스크와 함께 커밋하기

먼저 끝난 태스크의 변경이 아직 진행 중인 TSK-Y와 겹쳐 나눌 수 없다면, 그 태스크 전체를 TSK-Y의 커밋에 넣도록 등록할 수 있습니다. 등록할 때는 커밋하지 않으며 태스크는 `ready`로 남습니다.

```bash
npx agent-context-memory commit --commit=TSK-K7M2QX --with=TSK-P4R8ZN                    # 겹친 내용과 승인 코드 확인
npx agent-context-memory commit --commit=TSK-K7M2QX --with=TSK-P4R8ZN --approve=<코드>   # 함께 커밋 대기로 등록
npx agent-context-memory commit --commit=TSK-P4R8ZN                                      # TSK-P4R8ZN이 끝난 뒤 두 태스크의 변경 확인
npx agent-context-memory commit --commit=TSK-P4R8ZN --approve=<코드>                     # 한 커밋으로 처리하고 모두 완료
npx agent-context-memory commit --commit=TSK-K7M2QX --with=none                          # 등록 취소
```

- 대기 중인 태스크와 준비된 상대 태스크는 `--all`에서 제외되며 나머지 태스크는 그대로 커밋됩니다.
- 상대 태스크를 보류하거나 따로 완료하면 대기가 풀리고 안내가 표시됩니다. 대기 중인 태스크를 다시 시작해도 풀립니다.
- 따로 커밋할 수 있는 태스크, 상위·하위 태스크, 이미 다른 태스크의 커밋을 기다리는 태스크에는 등록할 수 없습니다.
- 이 정보는 현재 PC의 SQLite 저장소에만 있으며 동기화하지 않습니다. 뷰어에서는 커밋 창의 **TSK-Y와 함께 커밋 대기**와 **대기 풀기**로 같은 작업을 할 수 있습니다.

승인 코드는 표시한 내용과 HEAD에만 유효합니다. 파일이나 HEAD가 바뀌면 커밋하지 않고 새 내용을 표시합니다. 구간 기록이 없는 번들이나 대량 수정 파일은 셸 수정 기록이 현재 내용까지 끊김 없이 이어질 때만 파일 전체를 승인할 수 있습니다. 일괄 커밋(`--all`)에는 승인을 쓸 수 없습니다. 에이전트도 이 코드를 볼 수 있으므로 코드가 사람의 확인을 보장하지는 않습니다. 거버넌스 규칙은 에이전트가 구간을 사용자에게 보여 주고 동의를 받은 뒤에만 승인하도록 정합니다.

### 지식 축적과 재사용 (패턴 · ADR)

L2 지식은 기록되고 다시 찾아질 때만 쓸모가 있으므로, ACM은 태스크 기록에 작업 내용이 이미 담긴 시점에 두 가지를 모두 유도합니다.

- **연관 기록** — SQLite와 Markdown 모두 착수·재개 시 태스크 제목·목적·결과에 적힌 태스크 코드의 참조·역참조와 태스크에 연결된 패턴·ADR을 최대 5건 보여줍니다. 초과분은 건수만 표시합니다. 개별 태스크는 `acm task show <코드>` 또는 `acm_task_list`의 `idOrCode`로 확인합니다. 직접 연결을 우선하고 검색 추천을 합쳐 최대 5건 표시합니다. JSON·MCP의 `relatedRecords`는 코드·제목·관계만 포함하며 검색 추천인 `knowledgeHints`와 구분됩니다.
- **착수 시**: 태스크가 `in_progress`로 바뀌면(`acm task add/update`, MCP `acm_task_upsert`) 태스크 제목 키워드로 패턴과 ADR을 검색해 관련 기록을 최대 3건 보여줍니다. 일치하는 기록이 없으면 아무것도 출력하지 않습니다.
- **완료와 커밋 시**: 태스크가 `ready`로 바뀔 때와 `acm commit` 직후 목적(Purpose)·수행결과(Results)·대상영역(Targets)을 읽어 패턴이나 ADR 후보를 근거와 함께 표시합니다. 에이전트는 이를 판정해 기록 초안을 사용자에게 제안하고, 승인을 받은 뒤에만 태스크와 연결해 기록합니다(`acm pattern add --tag=TSK-X`, `acm adr add --task=TSK-X`).
- **축적 정체 경고**: 마지막 패턴·ADR 기록 이후 완료된 태스크가 20건 이상이면 `acm stats`(및 MCP `acm_status`)가 경고하고, 기록할 만해 보이는 최근 완료 태스크를 보여줍니다.
- **활용 확인**: `acm stats`와 뷰어의 상세 화면에서 패턴과 ADR이 검색 결과에 나온 횟수, 착수 시 추천된 횟수, 상세를 연 횟수를 확인할 수 있습니다. `acm stats`는 `retention.stalePatternDays`일(기본 180일, `-1`이면 끔) 이상 열거나 수정하지 않은 패턴도 표시합니다. 표시만 하며 자동으로 보관하거나 삭제하지 않습니다. 횟수는 이 PC의 SQLite 저장소에만 쌓이고 동기화하지 않습니다. 뷰어에서 본 것과 전역 패턴은 세지 않습니다.

| 기록 | 기록 대상 | 기록하지 않는 대상 |
| --- | --- | --- |
| 패턴 `P-*` | 근본 원인을 밝힌 디버깅, 재발하는 문제, 다른 곳에서도 쓸 수 있는 해법이나 우회책 | 오타 수정, 일회성 버그, 원인을 밝히지 못한 수정, 단순 기능 추가 |
| ADR `LOG-*` | 설정 체계, 아키텍처, 저장소·디렉터리 구조, 스키마, 의존성, 공용 인터페이스를 바꾸는 결정 | 통상 기능, 버그 수정, 리팩터링, 문서 수정 |

```text
[L2 후보] TSK-AB12CD ADR(LOG-) 후보 - 근거: 구조·설정 결정(의존성, 스키마), 설정·구조 파일(package.json)
  -> 거버넌스 3·4절 기준으로 판정해 기록 초안을 사용자에게 제안하고, 승인 후 기록하십시오(acm pattern add --tag=TSK-AB12CD / acm adr add --task=TSK-AB12CD).
```

후보 표시는 키워드와 변경 경로로 판정하는 힌트일 뿐 결정이 아니며, 최종 판단은 에이전트가 합니다. 변경 경로나 광범위 변경만으로는 ADR 후보가 되지 않고, 이미 패턴이나 ADR과 연결된 태스크와 릴리스·버전 상향 태스크는 표시되지 않습니다.

<br/>

### 태스크 그룹 &amp; 서브태스크

여러 단계로 나뉘는 큰 작업은 상위 태스크 아래 서브태스크(1단계 계층)로 나눠 진행률을 한 카드에서 볼 수 있습니다.

- **상위·서브태스크**: `--parent=<상위코드>`(MCP `acm_task_upsert`에서는 `parentCode`)로 서브태스크를 만듭니다. `acm task show <상위코드>`와 `acm task list`에 `[2/3]` 같은 진행률이 표시되며, 진행 중이거나 커밋 대기 중인 서브태스크가 있는 상위 태스크는 삭제할 수 없습니다. 서브태스크가 모두 끝나기 전에는 상위 태스크를 커밋하거나 완료할 수도 없습니다. 나중에 할 서브태스크는 `acm task update <코드> --parent=none`으로 분리하세요.
- **서브태스크 순서**: `acm task reorder`, MCP `acm_task_reorder`를 쓰거나 뷰어의 상위 태스크 상세에서 끌어서 바꿉니다.
- **그룹**: `--group=<이름>`으로 관련 태스크를 묶고, `acm task list --group=<이름>` 또는 `--parent=<코드>`로 걸러 볼 수 있습니다.
- **뷰어**: 그룹 보기와 목록 보기를 전환할 수 있고, 상위 카드는 진행률 바가 있는 접이식 트리로 표시됩니다. 서브태스크 상세에서는 제목 위 브레드크럼으로 상위 태스크로 이동합니다. 상세의 그룹명 옆 숫자는 해당 그룹의 전체 태스크 수입니다. 그룹명을 누르면 같은 그룹만 표시됩니다. 목록 필터에서 그룹과 상태를 함께 선택할 수도 있습니다.
- **태스크 참조**: 제목·목적·결과에 표시된 태스크 코드로 이동할 수 있습니다. 역참조는 ‘이 태스크를 참조한 작업’을 펼쳐 확인하세요. 태스크의 연관 기록에는 패턴과 ADR만 표시됩니다.

```bash
acm task add "결제 모듈" --group=payments
acm task add "Phase 1: API 클라이언트" --parent=K7M2 --group=payments --targets=src/pay/client.js,src/pay/types.js
acm task list --parent=K7M2
```

<br/>

### Task Hygiene &amp; 상태 기반 안전 삭제 정책

> [!IMPORTANT]
> **상태 보호 및 코드 미원복 보장**: 삭제는 `todo`(대기), `paused`(보류), `done`(완료) 상태에만 허용됩니다. `in_progress`(진행 중)와 `ready`(커밋 대기) 상태는 삭제가 엄격히 차단됩니다(필요 시 먼저 `paused` 또는 `todo`로 변경). 또한 태스크 삭제는 **ACM 추적 레코드만 제거**하며 실제 소스 코드나 Git 커밋을 절대 되돌리지 않습니다.

- **명시적 재확인 게이트**: CLI `task delete`는 `-y` / `--yes`가 없으면 대화형 확인을 거치고, MCP `acm_task_delete`는 `confirm: true`를 넘기지 않으면 `requiresConfirmation` 미리보기만 반환합니다. 뷰어에서는 전용 `삭제` 및 `완료 처리` 확인 모달을 제공합니다.

- **정리 제안 엔진**: `acm compact`, `acm task list`, `acm_status`, 뷰어 배너가 완료 태스크와 정규화한 제목이 같은 작업은 비교만 권합니다. 코드 참조나 제목 유사도만으로는 제안하지 않습니다. 결과와 대상이 모두 없는 `paused` 작업과 미갱신 작업(`in_progress` 14일, `todo`·`paused` 30일)도 표시합니다. `ready`와 `done`은 정리 대상에서 제외합니다. 뷰어 배너는 태스크를 바꾸지 않고 닫을 수 있습니다.

- **완료 태스크를 바로 아카이브로 이동**: SQLite 프로젝트에서는 보관 기간을 기다리지 않고 뷰어 태스크 상세의 메뉴에서 **아카이브로 이동**을 선택할 수 있습니다. 푸시 대기 중인 태스크와 끝나지 않은 서브태스크가 있는 상위 태스크는 옮기지 않습니다.

- **불일치 없는 SQLite 기본값**: `storage.markdownProjection: false` 기본값으로 DB와 Markdown의 이중 기록 불일치를 방지합니다. `acm export --format=md`로 언제든 Markdown을 생성하거나 `--markdown-projection` / `acm config set storage.markdownProjection true`, 레거시 `--storage=markdown`, `registerProvider()` 커스텀 어댑터를 선택할 수 있습니다.

### 외부 섀도 미러링, 전역 스토어 &amp; 무데몬 통합 검색

- **외부 섀도 미러 (`~/.acm/mirrors/<projectId>/`)**: SQLite 기록 변경 또는 Markdown 파일 mtime 변경 시 SHA-256 체크섬이 포함된 원자적 JSON 스냅샷(`snapshot.json`, `manifest.json`, 기본 `mirror.maxHistory: 3` 이력 로테이션)을 자동 저장합니다. 빈 스냅샷 덮어쓰기 보호, 손상 시 `history/` 자동 폴백을 제공하며 프로젝트 폴더 삭제 후 재설치(`acm init --restore-mirror`) 시 기억을 자동 복구합니다.
- **전역 공통 패턴 (`~/.acm/global/`)**: 프로젝트와 무관하게 재사용 가능한 해결 패턴(`scope: 'global'`)을 `memory.db`(또는 원자적 `patterns.json` 폴백)에 저장합니다. 조회 시 빈 DB/폴더를 생성하지 않는 지연 읽기 가드와 `acm pattern promote` / `acm pattern delete --global`을 지원하며, 프로젝트 `acm sync`(`acm-memory`) 팀 브랜치로 유출되지 않도록 차단됩니다.
- **무데몬 전 프로젝트 통합 검색 &amp; 외부 DB (`--external-db`)**: `acm search --all-projects`와 MCP `acm_search` (`searchScope: 'all'`)는 상주 데몬 없이 현재 프로젝트·`~/.acm/global/`·`~/.acm/mirrors/*`를 단일 패스로 스캔·통합 정렬·`uid` 중복 제거(`project > global > mirror`)합니다. `--external-db` 또는 `acm config set storage.dbPath <path|default|external>`로 SQLite DB를 프로젝트 외부(`~/.acm/projects/<projectId>/memory.db` 기본)에 배치하거나 비파괴 이관할 수 있습니다.
- **한글 검색**: 한글 두 글자 이상의 검색어는 조사가 붙은 단어도 찾습니다. `로그인`으로 검색하면 `로그인을`, `로그인이`도 나오며, 정확히 일치한 결과를 먼저 보여줍니다. 영문 단어는 바로 뒤에 한글이 붙은 기록도 찾습니다. `DB`로 검색하면 `DB를`, `DB가`도 나오지만 `dbx` 같은 다른 단어는 나오지 않습니다. 한글 한 글자나 숫자만 있는 검색어는 단어 전체가 일치할 때 찾습니다.
- **3축 Secret Scrubber 정책**: 로컬 외부 미러는 복구 완전성을 위해 원문 보존(`mirror.autoScrub: false`)을 기본으로 하고, 팀 Git 동기화(`sync.autoScrub: true`)와 온라인 클라우드 동기화(`online.autoScrub: true`)는 민감정보 자동 마스킹을 기본 적용하며 `--scrub` / `--no-scrub` 및 `acm config set`으로 개별 제어할 수 있습니다.

<details>
<summary><strong>3단계 저장소 및 외부 계층 매핑 (SQLite, 외부 DB, 섀도 미러, 전역 스토어)</strong></summary>

<br/>

| 단계 / 계층 | SQLite 저장소 (기본) | Markdown / 외부 경로 | 역할 |
| :--- | :--- | :--- | :--- |
| **L0 (기본 규칙)** | `.agents/acm/config.json` | 진입 포인터 (`AGENTS.md`, 또는 기존 `CLAUDE.md` / `GEMINI.md`; 그 외에는 `@AGENTS.md` 브리지)<br>`.agents/acm/ACM_GOVERNANCE.md` | 진입 파일에는 3줄 활성화 가드 포인터만 두고, 에이전트는 세션마다 `.agents/acm/ACM_GOVERNANCE.md`의 설정별 조합 마커 블록만 읽으며 패턴·ADR 상세 규격은 필요할 때만 열람합니다. |
| **L1 (작업 기억)** | `tasks` + `memory_fts` | `.agents/acm/task/task.md` (**5KB 이하**)<br>선택적 `--external-db` (`~/.acm/projects/<id>/memory.db`) | 진행 중·보류·커밋 대기 작업(`TSK-XXXXXX` / 기존 `TSK-{N}`), 멀티 에이전트 Lease 잠금, 커밋 전 3요소 검증을 담당합니다. |
| **L2 (프로젝트 지식)** | `patterns` + `adrs` + FTS5 BM25 | `.agents/acm/memory/patterns-index.md`<br>`.agents/acm/memory/patterns/P-XX-*.md`<br>`.agents/acm/memory/project-changelog.md` | 프로젝트 해결 패턴(`P-XXXXXX`)과 거시 ADR(`LOG-XXXXXX`). `acm search` 또는 MCP로 토큰 예산에 맞춰 검색하며 `supersedes` 버전 이력을 연결합니다. |
| **L3 (아카이브)** | `tasks (status='done')` + `sync_log` | `.agents/acm/task/task-completed.md`<br>`.agents/acm/memory/archive/` | 커밋 완료된 태스크와 검증된 커밋 SHA, orphan 브랜치 동기화 이력, 연도별 JSONL 콜드 아카이브(`tasks-YYYY.jsonl`)를 보관합니다. |
| **전역 스토어** | `~/.acm/global/memory.db` (`patterns.json` 폴백) | `~/.acm/global/` (`ACM_HOME` 지원) | 내 컴퓨터의 모든 프로젝트에서 공통으로 참조·승격하는 재사용 패턴(`scope: 'global'`)을 관리합니다. |
| **섀도 미러** | `~/.acm/mirrors/<projectId>/snapshot.json` | `manifest.json` + `history/snapshot-*.json` | 프로젝트 폴더 삭제 대비 SHA-256 복구 사본 및 무데몬 전 프로젝트 통합 검색 색인을 제공합니다. |

</details>

<br/>

---

<br/>

<h2 id="cloud-sync">6. 멀티 PC 온라인 동기화 (<code>acm cloud</code>)</h2>

ACM은 기본적으로 100% 로컬 퍼스트로 동작합니다. 회사 PC와 집 PC처럼 여러 작업 환경을 오갈 때만 선택적으로(Opt-in) `acm cloud`를 활성화하면, 유료 외부 서버나 프로젝트 Git 이력 오염 없이 SQLite/Markdown 메모리·`config.json`·선택적 커스텀 에이전트 규칙/스킬을 무료 온라인 공간에 안전하게 동기화할 수 있습니다.

<table>
  <tr>
    <td width="50%" valign="top">
      <strong>Private GitHub Vault (<code>github-vault</code>)</strong><br/>
      <code>acm cloud setup --provider=github-vault</code><br/><br/>
      GitHub 계정에 전용 <strong>비공개(Private)</strong> 저장소(기본: <code>&lt;user&gt;/acm-memory-vault</code>)를 자동 생성하거나 연결합니다.<br/><br/>
      &#8226; Public 저장소는 원천 차단 (<code>REPO_PUBLIC_FORBIDDEN</code>)<br/>
      &#8226; <code>ACM_GITHUB_TOKEN</code>, <code>gh auth login</code>, <code>--token</code> 지원<br/>
      &#8226; 토큰은 프로젝트 외부 <code>~/.acm/credentials.json</code>(<code>0600</code>)에만 격리 저장<br/>
      &#8226; 프로젝트 저장소의 Git 브랜치를 전혀 건드리지 않음
    </td>
    <td width="50%" valign="top">
      <strong>로컬 클라우드 동기화 폴더 (<code>local-folder</code>)</strong><br/>
      <code>acm cloud setup --provider=local-folder --folder=...</code><br/><br/>
      PC에 설치된 OneDrive, Google Drive, iCloud, Dropbox 동기화 폴더를 저장소로 사용합니다.<br/><br/>
      &#8226; 별도 API 토큰이나 GitHub 권한 불필요<br/>
      &#8226; PC별 다른 폴더 경로를 <code>~/.acm/machine.json</code>에 격리 저장<br/>
      &#8226; <code>projectId</code>별로 리비전 스냅샷과 매니페스트를 깔끔히 구분 저장<br/>
      &#8226; Git 저장소와 비-Git 폴더 모두 동일하게 지원
    </td>
  </tr>
  <tr>
    <td colspan="2" valign="top">
      <strong>Google Drive 앱 데이터 (<code>google-drive</code>)</strong><br/>
      <code>acm cloud setup --provider=google-drive</code><br/><br/>
      브라우저 로그인(OAuth PKCE, 루프백 리디렉션)으로 인증하고, Google Drive의 숨김 ACM 전용 <code>appDataFolder</code>에만 스냅샷을 저장합니다.<br/><br/>
      &#8226; <code>drive.appdata</code> 권한만 요청하므로 Drive의 다른 파일은 보거나 변경할 수 없음<br/>
      &#8226; npm 설치본에는 ACM 기본 OAuth Client가 포함되어 Google Cloud 설정 없이 사용 가능. 직접 발급한 데스크톱 Client를 <code>ACM_GDRIVE_CLIENT_ID</code> / <code>ACM_GDRIVE_CLIENT_SECRET</code> 또는 <code>--client-id</code> / <code>--client-secret</code>로 지정할 수도 있음 (<a href="#gdrive-setup">Google Drive 설정</a> 참고)<br/>
      &#8226; refresh token은 <code>~/.acm/credentials.json</code>(<code>0600</code>)에만 저장하고 <code>config.json</code>에는 계정 이메일만 기록<br/>
      &#8226; <code>--no-browser</code>는 브라우저를 여는 대신 로그인 URL을 출력 (5분 타임아웃)<br/>
      &#8226; ACM은 서버·텔레메트리가 없으며 Google 데이터는 사용자 PC와 본인 Drive 사이에서만 이동 (<a href="https://acm.rockbeider.dev/privacy/">개인정보처리방침</a> 참고)
    </td>
  </tr>
</table>

<br/>

```bash
# PC A에서 초기 연결 및 업로드
npx agent-context-memory cloud setup
npx agent-context-memory cloud push

# PC B에서 동일 프로젝트 슬롯 연결 및 내려받기
npx agent-context-memory cloud setup --provider=github-vault --project-id=my-app
npx agent-context-memory cloud pull

# 현재 동기화 리비전과 원격 프로젝트 슬롯 언제든 조회
npx agent-context-memory cloud status
npx agent-context-memory cloud list

# push/pull 전에 로컬과 원격의 차이(레코드·공유 설정·커스텀 파일) 확인
npx agent-context-memory cloud diff --direction=pull

# (github-vault) 금고 브랜치를 프로필처럼 사용
npx agent-context-memory cloud branch list
npx agent-context-memory cloud branch create --empty --switch   # 이름 자동 발급: <projectId>--<코드>
npx agent-context-memory cloud branch switch main

# (모든 Provider) 이 프로젝트 메모리를 프로필별로 따로 보관
npx agent-context-memory cloud profile list
npx agent-context-memory cloud profile create --name="실험용"
npx agent-context-memory cloud profile switch K7M29A
```

<br/>

<details id="gdrive-setup">
<summary><strong>Google Drive 설정 (OAuth Client)</strong></summary>

<br/>

npm으로 설치한 패키지에는 ACM 기본 OAuth Client가 포함되어 있으므로, Google Cloud 설정 없이 `npx agent-context-memory cloud setup --provider=google-drive`를 바로 실행할 수 있습니다. Client를 직접 발급해야 하는 경우는 번들 Client가 없는 Git `dist` 브랜치로 설치했을 때와, 본인의 Google Cloud 프로젝트를 쓰려는 경우뿐입니다. 직접 지정한 Client(`--client-id` 또는 `ACM_GDRIVE_CLIENT_ID`)는 항상 기본 Client보다 우선합니다. 사용할 Client가 없으면 `acm cloud setup --provider=google-drive`는 `--dry-run`을 포함해 `GDRIVE_CLIENT_MISSING` 오류로 중단됩니다.

Client를 직접 발급하는 방법:

1. [Google Cloud Console](https://console.cloud.google.com/)에서 프로젝트를 만들고 **Google Drive API**를 사용 설정합니다.
2. **OAuth 동의 화면**을 구성하고 범위 `https://www.googleapis.com/auth/drive.appdata`를 추가합니다.
3. **사용자 인증 정보**에서 애플리케이션 유형 **데스크톱 앱**으로 **OAuth 클라이언트 ID**를 만들고 Client ID와 Client Secret을 복사합니다. Google은 데스크톱 Client Secret을 기밀로 취급하지 않으며(ACM은 PKCE도 함께 사용), 실제로 보호해야 할 비밀은 refresh token입니다.
4. 각 PC에서 Client를 지정한 뒤 setup을 실행합니다.

```bash
# macOS / Linux
export ACM_GDRIVE_CLIENT_ID="1234567890-abc.apps.googleusercontent.com"
export ACM_GDRIVE_CLIENT_SECRET="GOCSPX-..."
# Windows PowerShell
$env:ACM_GDRIVE_CLIENT_ID = "1234567890-abc.apps.googleusercontent.com"
$env:ACM_GDRIVE_CLIENT_SECRET = "GOCSPX-..."

npx agent-context-memory cloud setup --provider=google-drive
# Client 직접 지정 / 브라우저 대신 URL 출력
npx agent-context-memory cloud setup --provider=google-drive --client-id=<id> --client-secret=<secret> --no-browser
```

- **직접 발급한 앱은 프로덕션으로 게시하십시오.** 동의 화면 게시 상태가 **테스트**이면 등록한 테스트 사용자만 로그인할 수 있고 Google이 refresh token을 **7일** 후 만료시키므로, 동기화가 `AUTH_REQUIRED`로 중단되어 setup을 다시 실행해야 합니다. 장기 로그인을 유지하려면 게시 상태를 **프로덕션**으로 전환하십시오.
- **PC마다 한 번씩 로그인합니다.** 토큰은 각 PC의 `~/.acm/credentials.json`에 저장되므로, 두 번째 PC에서는 같은 Client로 setup을 실행하고 기존 프로젝트 슬롯을 선택합니다.
- **데이터 위치.** `appDataFolder`는 Drive 화면에 보이지 않습니다. Google Drive **설정 > 앱 관리**에서 ACM 연결이나 숨김 앱 데이터를 삭제하면 동기화된 스냅샷이 영구 삭제되므로, 먼저 pull하거나 백업하십시오.
- **동시 푸시.** Drive API에는 조건부 쓰기가 없습니다. ACM은 새 리비전을 먼저 업로드하고 `head.json` version을 재확인한 뒤에만 `head.json`을 갱신하지만(변경이 감지되면 `CONFLICT` 후 재시도), 재확인과 갱신 사이에 짧은 경합 구간이 남아 있습니다. 같은 프로젝트를 두 PC에서 동시에 push하지 마십시오.
- **로그아웃.** `acm cloud logout --provider=google-drive`는 이 PC의 refresh token만 삭제하며, 다른 PC는 계속 동기화됩니다. `--revoke`를 붙이면 Google 계정의 ACM 접근 권한까지 철회합니다. Google은 승인 전체를 철회하므로 같은 Google 계정을 쓰는 모든 PC에서 setup을 다시 실행해야 합니다. 오프라인 등으로 철회 요청이 실패해도 로컬 토큰은 삭제되며, 이때는 [myaccount.google.com/permissions](https://myaccount.google.com/permissions)에서 직접 철회할 수 있습니다.

</details>

<br/>

### `acm mirror` vs. `acm sync` vs. `acm cloud`

| 비교 항목 | `acm mirror` (로컬 외부 미러) | `acm sync` (팀 지식 Git 동기화) | `acm cloud` (멀티 PC 온라인 동기화) |
| :--- | :--- | :--- | :--- |
| **주 용도** | 폴더 삭제 대비 로컬 자동 복구 &amp; 전 프로젝트 검색 색인 | 팀원 간 공용 패턴·ADR·완료 기록 공유 | 내 개인/멀티 PC 작업 환경 그대로 이어받기 |
| **저장 위치** | `~/.acm/mirrors/<projectId>/` (또는 `mirror.dir`) | 프로젝트 Git orphan 브랜치 (`acm-memory`) | 별도 Private GitHub Vault, Google Drive `appDataFolder` 또는 로컬 클라우드 동기화 폴더 |
| **프로젝트 Git 영향** | 영향 없음 (프로젝트 외부 저장·비-Git 폴더 동일 지원) | 프로젝트 `origin`에 격리된 orphan 브랜치 푸시 | 프로젝트 Git 이력 무오염 (비-Git 폴더에서도 동작) |
| **동기화 범위** | 프로젝트 전체 스냅샷 (`tasks`, `patterns`, `adrs`, `configSnapshot`) | 공유 프로젝트 패턴, ADR, `done` 태스크만 (`global` 제외) | 전체 메모리(`todo`/`in_progress`/`ready` 포함), `config.json`, 선택적 커스텀 규칙 |
| **안전장치 &amp; 마스킹** | SHA-256 + `history/` 로테이션 + 빈 덮어쓰기 차단; 기본 원문(`mirror.autoScrub: false`, `--scrub` 선택) | `GIT_INDEX_FILE` 격리 + 아웃바운드 Secret Scrubber (`sync.autoScrub: true`) | 레코드 단위 LWW 병합(양쪽이 고친 레코드는 필드별 병합), SHA-256 검증, Pull 전 `.zip` 백업, 루트 규칙 보호, Secret Scrubber (`online.autoScrub: true`) |

<details>
<summary><strong>보안, 자동 백업 및 충돌 방지 정책</strong></summary>

<br/>

- **Private 저장소 강제**: `github-vault`는 대상 저장소가 Public이면 업로드를 즉시 차단해 비공개 컨텍스트 유출을 방지합니다.
- **프로젝트 외부 자격증명·경로·미러 격리**: 인증 토큰(`~/.acm/credentials.json`, `0600`), 머신별 폴더 경로(`~/.acm/machine.json`), 전역 패턴(`~/.acm/global/`), 섀도 미러(`~/.acm/mirrors/`), 기본 외부 DB(`~/.acm/projects/`)는 프로젝트 디렉터리 밖에 분리 보관되며(`ACM_HOME` 오버라이드 지원), 실수로 프로젝트에 커밋 시도 시 `acm audit`이 탐지합니다.
- **아웃바운드 Secret Scrubber 정책**: `acm sync`와 `acm cloud` 업로드 시에는 레코드와 선택적 커스텀 설정 파일의 민감 토큰·키를 기본 마스킹하며(`--no-scrub`으로 해제), 로컬 외부 섀도 미러는 복구 완전성을 위해 기본적으로 원문을 유지합니다(`--scrub` 또는 `mirror.autoScrub: true`로 마스킹 가능). 개인키, JWT, 주요 서비스 토큰(AWS, GitHub, GitLab, npm, Stripe, Google, Slack, OpenAI, Anthropic), `NPM_TOKEN=...`이나 `"password": "..."` 형태의 값을 가리며, `${env:GITHUB_TOKEN}` 같은 참조는 그대로 둡니다. 일반 문장 속 비밀번호, 8자 미만인 값, 따옴표 안에 공백이나 한글 등 비ASCII 문자가 든 값은 찾지 못합니다.
- **Pull 전 자동 백업 & 루트 규칙 파일 보호**: `acm cloud pull` 실행 시 반영 전 `.acm-backup-cloud-*.zip`을 생성하며(`--no-backup`으로 생략 가능), Git이 추적 중인 루트 규칙 파일(`AGENTS.md`, `CLAUDE.md`, `GEMINI.md`, `.cursorrules`, `.windsurfrules`)은 `--apply-root-rules`를 명시하지 않으면 덮어쓰지 않고 보호합니다.
- **레코드 단위 LWW & SHA-256 무결성 검증**: 체크섬으로 스냅샷 무결성을 검증한 뒤 최신 수정 시각 기준(LWW, `--strategy=merge` 기본)으로 병합하며, 원격과 정확히 일치시킬 때는 `--strategy=replace`를 지원합니다.
- **두 PC에서 고친 레코드의 필드별 병합**: SQLite 저장소에서는 마지막으로 확인한 원격 내용을 `.agents/acm/local/cloud-sync/`에 보관합니다. 그 이후 두 PC가 같은 레코드를 고쳤으면 한쪽만 바꾼 필드는 모두 남깁니다. 양쪽이 다르게 바꾼 필드는 최근 수정 쪽을 쓰고 버려진 값을 충돌(`fieldConflicts`)로 보고합니다. 상태·커밋·완료 필드는 한 묶음으로 처리하며 부모 필드도 같습니다. 한쪽이 레코드를 삭제했으면 최근 수정 쪽을 쓰고 충돌로 보고합니다. 업그레이드 후 첫 동기화에는 비교할 내용이 없어 레코드 단위 LWW로 병합합니다. Markdown 저장소가 관련된 병합도 레코드 단위로 유지합니다.
- **Push/Pull 전 차이 비교와 선택**: 대화형 터미널에서 `acm cloud push`/`pull`(merge)은 먼저 로컬과 원격의 차이(레코드별 변경 필드·양쪽 수정 시각, 공유 설정 키, 커스텀 설정 파일의 줄 단위 변경)를 보여주고 `모두 로컬 / 모두 원격 / 항목별 선택 / 최근 수정 우선` 중에서 고르게 합니다. 권장 쪽은 push=로컬, pull=원격이며, 필드별로 합칠 수 있는 레코드가 있으면 자동 병합(`newer`)을 권장합니다. `local`과 `remote`는 레코드 전체를 바꿉니다. 한쪽에만 있는 레코드는 항상 자동으로 합칩니다. 더 오래된 쪽을 고르면 해당 레코드의 수정 시각을 갱신해 다른 PC와의 다음 병합에서도 선택이 유지됩니다. 비대화형(`--json`, `--non-interactive`, MCP)에서는 기존처럼 레코드는 최근 수정 우선, 설정·파일은 방향 기준으로 처리하며 `--prefer=local|remote|newer`로 바꿀 수 있습니다.
- **github-vault 브랜치 프로필**: `acm cloud branch`로 금고 저장소의 브랜치를 프로필처럼 관리합니다. 프로필 이름은 직접 입력하지 않고 `create` 시 고유한 `<projectId>--<6자 코드>`(예: `my-app-1a2b3c4d--K7M29A`)로 자동 발급되며, `list`는 기본·현재 브랜치와 이 프로젝트의 프로필만 보여주고(`--all`로 전체), `switch`/`delete`에서 이름을 생략하면 대화형 터미널에서 목록으로 고릅니다. 생성(`create`, 현재 브랜치 복제 또는 `--empty`)·전환(`switch`, 사전 백업 후 로컬 메모리를 해당 브랜치 슬롯으로 교체하고 슬롯이 없으면 로컬 유지)·리셋(`reset`, 현재 프로젝트 슬롯만 삭제하거나 `--all`로 브랜치 전체를 빈 초기 커밋으로 재설정)·삭제(`delete`, 현재 사용 중이거나 기본 브랜치는 불가)할 수 있습니다. 데이터를 바꾸는 작업은 확인을 거치며 비대화형에서는 `--yes`가 필요합니다.
- **모든 Provider 공통 클라우드 프로필**: `acm cloud profile`로 github-vault, google-drive, local-folder 어디서든 이 프로젝트의 메모리를 프로필별로 따로 보관합니다. ID는 6자 코드로 자동 발급되며 `default`는 원래 저장 위치입니다. 동작은 `list`, `create`(빈 프로필, `--from=<ID>`로 복제), `clone`, `rename --name=`, `switch`, `reset`(프로필의 원격 데이터 비우기), `delete`(기본·현재 프로필 불가)입니다. `push`/`pull`은 항상 현재 프로필을 대상으로 합니다. 전환은 병합 Pull이 **아닙니다**. 로컬 파일을 백업한 뒤 로컬 메모리를 대상 프로필 데이터로 교체하고(프로필이 비어 있으면 그대로 유지), 현재 프로필에 Push하지 않은 로컬 변경은 백업에만 남습니다. github-vault의 프로필은 `acm cloud branch`가 다루는 브랜치와 같으므로 두 명령이 서로의 전환 결과를 그대로 봅니다. 모든 뷰어(브라우저, VS Code 사이드바·에디터 탭, MCP App)의 Cloud Sync 화면은 현재 프로젝트의 프로필 카드를 다른 원격 프로젝트와 구분해 보여 주고, 전환·초기화·삭제 전에 예상 결과를 확인받습니다.

</details>

<br/>

---

<br/>

<h2 id="mcp-server">7. Stdio MCP 서버 (<code>acm mcp</code>)</h2>

외부 패키지나 백그라운드 서버 없이 표준 입출력(줄바꿈 구분 JSON-RPC 2.0)으로 18개의 구조화된 도구와 `ui://acm/viewer.html` MCP App 리소스를 제공합니다(진단 로그는 `stderr`로만 출력).

```bash
# 클라이언트에 바로 붙여넣을 MCP 설정 출력 (recommendedNpx, globalCli, globalMultiWorkspace, vscodeProject, localNodeScript)
npx agent-context-memory mcp --print-config
npx agent-context-memory mcp --print-config --json

# Antigravity 플러그인 또는 멀티 IDE MCP 설정 비파괴 자동 동기화
npx agent-context-memory mcp --sync-plugin --ide=antigravity --dedupe-global
npx agent-context-memory mcp --sync-plugin --ide=vscode,cursor,claude,windsurf

# stdio MCP 서버 직접 실행
npx agent-context-memory mcp --root=/path/to/project --lang=ko
```

```json
{
  "mcpServers": {
    "agent-context-memory": {
      "command": "npx",
      "args": ["-y", "agent-context-memory@latest", "mcp"],
      "env": {
        "ACM_ROOT_DIR": "/path/to/your/project"
      }
    }
  }
}
```

> [!TIP]
> **다중 워크스페이스 세션**: 전역 설정에서 `ACM_ROOT_DIR` / `--root`를 생략하면 도구 호출별 `rootDir` 전달 또는 MCP `roots/list` 지원 호스트의 활성 워크스페이스 자동 선택으로 여러 프로젝트를 안전하게 전환할 수 있습니다. VS Code(`.vscode/mcp.json`)는 `acm mcp --sync-plugin --ide=vscode`로 `servers`(`type: "stdio"`) 스키마에 자동 병합됩니다.

<details>
<summary><strong>다른 MCP 설정 방식 (전역 CLI, 전역 다중 워크스페이스 &amp; VS Code)</strong></summary>

<br/>

**전역 CLI (`globalCli`)** — `npm install -g agent-context-memory` 설치 후 `npx` 기동 지연 없이 즉시 실행:

```json
{
  "mcpServers": {
    "agent-context-memory": {
      "command": "acm",
      "args": ["mcp"]
    }
  }
}
```

**전역 다중 워크스페이스 (`globalMultiWorkspace`)** — 도구 호출별 `rootDir` 또는 MCP `roots/list` 자동 전환:

```json
{
  "mcpServers": {
    "agent-context-memory": {
      "command": "npx",
      "args": ["-y", "agent-context-memory@latest", "mcp"]
    }
  }
}
```

**VS Code 프로젝트 (`.vscode/mcp.json`)** — Copilot Chat 내 MCP Apps Webview (`acm_viewer`):

```json
{
  "servers": {
    "agent-context-memory": {
      "type": "stdio",
      "command": "npx",
      "args": ["-y", "agent-context-memory@latest", "mcp"]
    }
  }
}
```

</details>

<details>
<summary><strong>멀티 IDE 자동 동기화 옵션 및 설정 파일 경로 (<code>acm mcp --sync-plugin</code>)</strong></summary>

<br/>

기존 다른 MCP 서버 설정을 덮어쓰지 않고 `agent-context-memory` 항목만 비파괴 JSON 병합합니다. 손상된 JSON 파일은 덮어쓰지 않고 `parse_error`로 보호하며, `--dedupe-global` 적용 전에는 타임스탬프 `.acm-backup-*.json` 백업을 자동 생성합니다.

| 옵션 / 환경변수 | 지원 값 / 기본값 | 설명 |
| :--- | :--- | :--- |
| `--ide=<targets>` | `antigravity`, `vscode`, `cursor`, `claude`, `windsurf`, `all` (기본: `antigravity`) | 쉼표로 구분해 대상 IDE 다중 지정 가능 |
| `--scope=<scope>` | `project` \| `global` | 설정 범위 지정 (`vscode`·`claude` 기본 `project`, `cursor` 기본 `global`, `windsurf`는 `global` 전용) |
| `--dedupe-global` | 플래그 (`antigravity` 전용) | `~/.gemini/config/mcp_config.json`의 중복 `agent-context-memory` 항목을 백업 후 정리 |
| `--dry-run` / `--json` | 플래그 | 파일 수정 없이 대상 경로·병합 결과 미리보기 / JSON 형식 출력 |
| `ACM_SKIP_PLUGIN_SYNC=1` | 환경변수 | `acm update` 실행 시 기존 Antigravity 플러그인 자동 갱신 생략 (CI 환경은 자동 생략) |

| IDE | `project` 범위 경로 | `global` 범위 경로 | 비고 |
| :--- | :--- | :--- | :--- |
| **Antigravity IDE** | — | `~/.gemini/config/plugins/agent-context-memory/{plugin.json,mcp_config.json}` | 이미 설치된 경우 `acm update` 시 자동 갱신 |
| **VS Code** | `.vscode/mcp.json` | OS 사용자별 `Code/User/mcp.json` | `"type": "stdio"` 포함 `servers` 스키마 사용 |
| **Cursor** | `.cursor/mcp.json` | `~/.cursor/mcp.json` | 기본 범위: `global` |
| **Claude Code** | `.mcp.json` | `~/.claude.json` | 기본 범위: `project` |
| **Windsurf** | — | `~/.codeium/windsurf/mcp_config.json` | `global` 범위 전용 |

</details>

<br/>

### MCP 도구 레퍼런스 (18개 도구)

18개 도구 모두 다중 워크스페이스 지정을 위한 선택적 `rootDir`(절대 경로) 인자를 지원합니다.

| 도구명 | 주요 파라미터 | 기능 요약 |
| :--- | :--- | :--- |
| `acm_status` | `rootDir` | 저장소 백엔드·외부 DB 여부·`~/.acm/global/` 요약·구 런타임 감지, 레코드 수, 활성 태스크, 완료로 기록되지 않은 커밋, 정리 제안, Git 상태 및 동기화 이력 조회 |
| `acm_search` | `query` (필수), `kind`, `searchScope` (`project\|global\|all`), `includeGlobal`, `projectId`, `limit`, `tokenBudget`, `detail` (`summary\|full`), `rootDir` | 현재 프로젝트·`~/.acm/global/`·`~/.acm/mirrors/*` 대상 FTS5 BM25 통합 검색. 기본 응답은 요약이고 `detail: 'full'`이면 전체 기록을 반환. `tokenBudget`은 응답 전체에 적용되며(2.5자당 1토큰), 넘쳐서 빠진 결과는 `omittedByBudget`에 건수로 표시. 빈 응답도 약 50토큰이며 `global`/`all` 범위에서는 더 큼 |
| `acm_task_list` | `idOrCode`, `status`, `includeDone`, `parentCode`, `groupName`, `rootDir` | 작업 기억 태스크 목록 조회 (`todo\|in_progress\|ready\|done\|paused`). `idOrCode`를 지정하면 태스크 하나와 직접 연결된 기록을 최대 5건 반환 |
| `acm_session_archive` | `action`, `policy`, `idOrCode`, `agent`, `sessionId`, `kind`, `file`, `fields`, `confirm`, `review`, `rootDir` | 로컬 보관 관리 및 정제본 생성 |
| `acm_task_transcript` | `idOrCode`, `agent`, `sessionId`, `search`, `caseSensitive`, `limit`, `cursor`, `rootDir` | 연결된 로컬 대화 조회 및 검색 |
| `acm_task_checkpoint` | `idOrCode`, `patch`, `limit`, `handoff`, `rootDir` | SQLite 체크포인트 조회·갱신 또는 인수인계 자료 생성 |
| `acm_task_reorder` | `parentIdOrCode`, `orderedIds`, `moveId`, `beforeId`, `afterId`, `index`, `reset`, `rootDir` | 서브태스크 순서 변경 또는 초기화 |
| `acm_task_upsert` | `idOrCode`, `title`, `status`, `purpose`, `results[]`, `targets[]`, `groupName`, `parentCode`, `owner`, `scope`, `skipValidation`, `rootDir` | 태스크 생성·수정; `ready` 전환 시 `skipValidation: true`가 아니면 3요소 필수 검증. `done`은 지정할 수 없음 |
| `acm_task_complete` | `idOrCode` (필수), `completionType` (`commit\|manual\|parent`), `commitSha`, `reason`, `approved`, `rootDir` | `acm commit` 없이 태스크를 `done`으로 완료. `commit`은 `ready` 태스크와 실제로 있는 `commitSha`, `manual`은 `approved: true`와 `reason`, `parent`는 모든 서브태스크 완료와 `approved: true`가 필요. 유형을 생략하면 자동으로 판단 |
| `acm_task_delete` | `idOrCode` (필수), `confirm`, `rootDir` | `todo`/`paused`/`done` 추적 레코드만 삭제 (`confirm` 생략 시 `requiresConfirmation` 미리보기 반환) |
| `acm_pattern_save` | `title` (필수), `category`, `summary`, `symptom`, `solution`, `relatedFiles[]`, `tags[]`, `supersedesCode`, `supersedesUid`, `author`, `scope` (`shared\|local\|global`), `rootDir` | 프로젝트 또는 `~/.acm/global/`(`scope: 'global'`)에 재사용 패턴(`P-XXXXXX`) 저장 및 `supersedes` 버전 체인 연결 |
| `acm_pattern_get` | `idOrCode` (필수), `scope` (`auto\|project\|global`), `rootDir` | UID, 코드 또는 접두사로 패턴 상세 조회 (기본 `auto`: 프로젝트 우선 조회 후 `~/.acm/global/` 폴백) |
| `acm_adr_add` | `title` (필수), `date`, `summary`, `relatedArea`, `relatedTaskCode`, `branch`, `context`, `decision`, `impact`, `author`, `scope`, `rootDir` | 거시 아키텍처 결정 기록(`LOG-XXXXXX`) 추가 |
| `acm_sync` | `direction`, `dryRun`, `branch`, `remote`, `autoScrub`, `rootDir` | Git orphan 브랜치 `acm-memory`와 프로젝트 공유 메모리 동기화 (`global` 제외, 아웃바운드 Secret Scrubber 기본 활성) |
| `acm_compact` | `dryRun` (기본 `true`), `doneTaskFtsDays`, `syncLogMaxRows`, `vacuum`, `exportArchive`, `rootDir` | 오래된 완료 태스크 아카이브, `sync_log` 정리 및 FTS5 optimize + WAL truncate + `VACUUM` |
| `acm_viewer` | `tab`, `status`, `scope`, `query`, `readOnly`, `rootDir` | IDE 사이드 패널/사이드바에 MCP App UI(`ui://acm/viewer.html`) 표시 (비-UI 클라이언트 텍스트 폴백) |
| `acm_viewer_data` | `action` (필수), `tab`, `status`, `scope`, `query`, `kind`, `idOrCode`, `limit`, `payload`, `rootDir` | `acm_viewer` UI 내부의 실시간 조회·미러/전역 현황·통합 검색·태스크 조작·클라우드·정리를 처리하는 앱 전용 브리지 (`visibility: ['app']`) |
| `acm_cloud_sync` | `action`, `strategy`, `dryRun`, `includeCustomConfig`, `applyRootRules`, `force`, `direction`, `prefer`, `choices`, `branch`, `allBranches`, `fromBranch`, `emptyBranch`, `createIfMissing`, `switchAfterCreate`, `resetAll`, `profileId`, `displayName`, `fromProfile`, `confirm`, `noBackup`, `rootDir` | 온라인 동기화 상태·원격 프로젝트 목록 조회, 차이 비교(`diff`), 푸시, 풀 실행(`prefer`/항목별 `choices` 선택 반영), github-vault 브랜치 프로필 관리(`branch_list`/`branch_create`/`branch_switch`/`branch_reset`/`branch_delete`, 프로필 이름은 `<projectId>--<코드>`로 자동 발급되어 `branch_create`는 이름을 받지 않음), 모든 Provider 공통 프로필 관리(`profile_list`/`profile_create`/`profile_clone`/`profile_rename`/`profile_switch`/`profile_reset`/`profile_delete`, ID 자동 발급). 데이터를 바꾸는 브랜치·프로필 작업은 `confirm: true` 필요 (`github-vault` / `google-drive` / `local-folder`) |

<br/>

---

<br/>

<h2 id="cli-reference">8. CLI 전체 레퍼런스</h2>

모든 DB 명령어는 `--json` 출력과 셸 따옴표 오류를 피할 수 있는 `--stdin` JSON 입력을 지원합니다. 아래 명령어는 전역 CLI(`acm <cmd>`) 또는 `npx agent-context-memory <cmd>`로 동일하게 실행됩니다.

```bash
# 자주 쓰는 핵심 명령어
npx agent-context-memory status                               # 작업별 변경 파일 미리보기 (비-Git: 메모리 뷰어)
npx agent-context-memory commit                               # [Ready] 작업을 개별 커밋 후 자동 아카이브
npx agent-context-memory pull                                 # 안전한 원격 3-Way 하이브리드 병합
npx agent-context-memory audit                                # 푸시 전 임시 파일·DB 유출·충돌 마커 점검

npx agent-context-memory task list                            # 활성 태스크 및 Task Hygiene 정리 제안 조회
npx agent-context-memory task add "OAuth 인증 구현" --status=in_progress --owner=agent-1
npx agent-context-memory task delete K7M2 --yes               # 대기·보류·완료만 삭제 가능 (코드/Git 미원복)
npx agent-context-memory search "원자 커밋" --all-projects --budget=1500 --json
```

<br/>

<details>
<summary><strong>8.1 기본 및 Git 워크플로 명령어 (<code>init</code>, <code>update</code>, <code>uninstall</code>, <code>status</code>, <code>commit</code>, <code>pull</code>, <code>resolve</code>, <code>audit</code>)</strong></summary>

<br/>

```bash
# 템플릿 설치 및 초기화 (로컬 백업·외부 섀도 미러·Git 백업 자동 탐지)
npx agent-context-memory init [경로] [옵션]
npx agent-context-memory init --external-db --lang=ko
npx agent-context-memory init --restore-mirror

# 사용자 데이터·[보존] 파일·커스텀 규칙을 유지한 채 글로벌 엔진 모드로 비파괴 이관/업그레이드
# (v1 / scripts/acm/ / .agents/acm/runtime/ 정리, 미수정 package.json 스크립트 제거,
#  로컬 MCP 경로 전환, 초기 섀도 미러 시딩 및 기존 Antigravity 플러그인 갱신 포함)
npx agent-context-memory update [경로] [--external-db[=<경로>]] [--mirror|--no-mirror] [--non-interactive] [--force]

# 백업 생성 후 ACM 파일만 안전하게 제거 (별칭: remove; 기본으로 외부 섀도 미러 보존)
npx agent-context-memory uninstall [경로] [옵션]
npx -y agent-context-memory uninstall --non-interactive --backup-target=local
npx -y agent-context-memory uninstall --non-interactive --purge-mirror

# Git 설치 여부 및 저장소 상태 진단
npx agent-context-memory check-git

# 작업별 파일 묶음 및 1줄 요약 미리보기
npx agent-context-memory status
npx agent-context-memory status --compact

# [커밋 대기]/[Ready] 작업 개별 원자 커밋 (순번, 전체 ID, 앞 3~5글자 지원)
npx agent-context-memory commit
npx agent-context-memory commit --commit=K7M2
npx agent-context-memory commit --commit=K7M2 --approve=<코드>   # 보류된 구간을 확인한 뒤 승인
npx agent-context-memory commit --commit=K7M2 --type=fix         # 추정 대신 커밋 유형 지정 (범위는 --scope)
npx agent-context-memory commit --json                          # 커밋하고 결과를 JSON 하나로 출력 (미리보기는 --dry-run 추가)

# 원격 변경 사항 3-Way 하이브리드 병합 (Git 전용)
npx agent-context-memory pull
npx agent-context-memory pull --check
npx agent-context-memory pull --dry-run
npx agent-context-memory resolve

# 푸시 전 위생 감사
npx agent-context-memory audit
```

</details>

<details>
<summary><strong>8.2 로컬·전역·전 프로젝트 DB 명령어 (<code>id</code>, <code>task</code>, <code>pattern</code>, <code>adr</code>, <code>search</code>, <code>--stdin</code>)</strong></summary>

<br/>

```bash
# 충돌 없는 6자리 단축 ID 발급 (--count=1..20)
npx agent-context-memory id task
npx agent-context-memory id pattern --count=3
npx agent-context-memory id adr --json

# 태스크 라이프사이클, 멀티 에이전트 Lease 잠금, 완료 및 안전 삭제
npx agent-context-memory task list --status=ready --json
npx agent-context-memory task list --all
npx agent-context-memory task show K7M2
npx agent-context-memory task update K7M2 --status=ready \
  --purpose="OAuth2 PKCE 로그인 흐름 추가" \
  --result="PKCE verifier 및 콜백 검증 구현" \
  --target="src/auth/oauth.js"
npx agent-context-memory task complete K7M2 --sha=a1b2c3d             # 이미 커밋이 있는 [커밋 대기] 태스크
npx agent-context-memory task complete K7M2 --reason="조사 작업" --approved       # 커밋 없이 완료 (사용자 승인 후)
npx agent-context-memory task reorder K7M2 --move=R9A4 --before=T5B8  # 서브태스크 순서 변경 (--reset으로 초기화)
npx agent-context-memory task list --status=unpushed   # 커밋 완료(푸시 대기) 태스크
npx agent-context-memory task pushed K7M2              # 원격 반영을 직접 확인 처리
npx agent-context-memory task delete K7M2 --yes
npx agent-context-memory task lease K7M2 --owner=agent-1 --ttl=600
npx agent-context-memory task lease K7M2 --owner=agent-1 --release

# --stdin JSON 파이프 입력 (따옴표 충돌 방지)
echo '{"title":"Windows 경로 정규화","status":"in_progress","targets":["scripts/acm/"]}' | \
  npx agent-context-memory task add --stdin --json

# 프로젝트 및 전역 패턴 (~/.acm/global/) 관리
npx agent-context-memory pattern list --category="git" --include-superseded
npx agent-context-memory pattern list --global --json
npx agent-context-memory pattern list --include-global
npx agent-context-memory pattern list --all-projects
npx agent-context-memory pattern show M3N8                          # 기본: 프로젝트 우선 조회 후 전역 폴백
npx agent-context-memory pattern show M3N8 --global
npx agent-context-memory pattern add "Git Pager 프리징 해결" \
  --category="git" --summary="자식 프로세스에 GIT_PAGER=cat 강제" \
  --symptom="긴 git diff에서 하위 프로세스 정지" --solution="env에 GIT_PAGER=cat 전달" \
  --file="scripts/acm/group-status.cjs" --tag="git,pager" --supersedes=P-M3N8Q2
npx agent-context-memory pattern add "전역 재시도 패턴" --global --category="network" --solution="지수 백오프 적용"
npx agent-context-memory pattern promote M3N8                       # 프로젝트 패턴을 ~/.acm/global/로 승격
npx agent-context-memory pattern delete M3N8 --global --yes         # ~/.acm/global/ 전역 패턴 안전 삭제

# ADR 관리
npx agent-context-memory adr list --limit=20
npx agent-context-memory adr show R9A4
npx agent-context-memory adr add "로컬 SQLite 도입" \
  --date=2026-11-30 --summary="내장 node:sqlite + FTS5를 단일 정본으로 채택" \
  --task=TSK-K7M29A --area="scripts/acm/storage/" --branch=main

# 토큰 예산 기반 FTS5 BM25 및 무데몬 전 프로젝트 통합 검색
npx agent-context-memory search "원자 커밋" --kind=all --limit=10 --budget=1500 --json   # 전체 기록, 예산은 출력 전체에 적용
npx agent-context-memory search "원자 커밋" --json --detail=summary                      # 짧은 요약
npx agent-context-memory search "재시도 백오프" --global
npx agent-context-memory search "재시도 백오프" --include-global
npx agent-context-memory search "oauth" --all-projects --project=my-app
npx agent-context-memory search "oauth" --scope=all
```

</details>

<details>
<summary><strong>8.3 유지보수, 섀도 미러, 외부 DB, 마이그레이션 &amp; 팀 동기화 (<code>compact</code>, <code>config</code>, <code>mirror</code>, <code>stats</code>, <code>sync</code>)</strong></summary>

<br/>

```bash
# 오래된 기록 정리 (Task Hygiene 정리 제안 포함)
npx agent-context-memory compact --dry-run
npx agent-context-memory compact --days=90 --sync-log-max=100 --export-archive
npx agent-context-memory compact --no-vacuum

# 설정 조회·변경 (.agents/acm/config.json — 외부 DB 및 섀도 미러 설정 포함)
npx agent-context-memory config show
npx agent-context-memory config get retention.doneTaskFtsDays
npx agent-context-memory config set storage.markdownProjection true
npx agent-context-memory config set storage.dbPath external         # ~/.acm/projects/<id>/memory.db로 비파괴 이관
npx agent-context-memory config set storage.dbPath default          # .agents/acm/local/memory.db로 비파괴 복귀
npx agent-context-memory config get language                        # 유효 언어 + 출처(config/env/meta/default)
npx agent-context-memory config set language en --dry-run           # 변경/유지될 규칙 파일 미리 보기
npx agent-context-memory config set language en                     # 언어 전환: 미수정 ACM 규칙 블록, meta.json,
                                                                    # task.md 투영만 다시 생성
# config.json을 직접 수정해 meta.json이나 미수정 ACM 규칙 블록의 언어가 config와 다르면
# `config show`, `status`, MCP `acm_status`가 경고합니다. 같은 값으로
# `config set language <값>`(또는 `acm update`)을 다시 실행하면 맞춰집니다.
# 변경 가능 키: language, retention.doneTaskFtsDays, retention.doneTaskProjectionLimit,
# retention.syncLogMaxRows, retention.stalePatternDays, retention.tombstoneRetentionDays,
# storage.dbPath, storage.markdownProjection, sync.autoScrub,
# mirror.enabled, mirror.autoScrub, mirror.maxHistory, mirror.dir,
# viewer.autoRefreshIntervalSec, viewer.listInitialSize, viewer.listPageSize
npx agent-context-memory config set viewer.listInitialSize 50       # 뷰어 목록에 처음 표시할 건수 (10~1000, 기본 100)
npx agent-context-memory config set viewer.listPageSize 200         # 더보기 1회당 추가로 표시할 건수 (10~1000, 기본 100)

# 외부 섀도 미러 관리 (~/.acm/mirrors/)
npx agent-context-memory mirror status
npx agent-context-memory mirror list
npx agent-context-memory mirror sync [--scrub|--no-scrub]
npx agent-context-memory mirror restore [projectId] --strategy=merge --dry-run
npx agent-context-memory mirror purge [projectId] --yes

# 저장소 레코드 수, 외부 DB 경로, 전역 스토어 현황, 스키마 버전, 보존 정책 및 L2 지식 축적 상태 확인
npx agent-context-memory stats --json

# Claude Code 세션 기록으로 ACM 토큰 오버헤드 측정 (읽기 전용, ACM 설치 불필요)
npx agent-context-memory stats --tokens                          # 현재 프로젝트의 모든 세션
npx agent-context-memory stats --tokens --since=2026-12-15T22:22 # 변경 이후 시작한 세션만
npx agent-context-memory stats --tokens --until=2026-12-15 --last=10 --top=20 --json
npx agent-context-memory stats --tokens --session=<id|접두어|경로.jsonl> --weights=1,2,0.1,5

# 저장소 전환 및 스냅샷 내보내기/가져오기
npx agent-context-memory migrate --to=sqlite --dry-run
npx agent-context-memory migrate --to=markdown
npx agent-context-memory export --format=md --out=.agents/acm/exported-md
npx agent-context-memory export --format=json --out=.agents/acm/backup.json --include-deleted
npx agent-context-memory export --format=html --out=.agents/acm/viewer-snapshot.html
npx agent-context-memory import .agents/acm/backup.json --strategy=merge   # merge | skip | replace

# 격리된 Git orphan 브랜치('acm-memory') 기반 팀 동기화
# GIT_INDEX_FILE 격리 병합 + 아웃바운드 Secret Scrubber 적용 (전역 스코프 패턴 제외)
npx agent-context-memory sync --status
npx agent-context-memory sync --pull
npx agent-context-memory sync --push --dry-run
npx agent-context-memory sync --branch=acm-memory --remote=origin
npx agent-context-memory sync --push --no-scrub   # Secret Scrubber 비활성화 (비권장)
```

> [!NOTE]
> `acm sync`는 공용 저장소에 의도치 않게 `acm-memory` 브랜치가 생성되는 것을 막기 위해 `acm commit`·`acm pull`과 자동 연동되지 않는 **수동 실행** 기능입니다. 진행 중인 개인 태스크(`todo`/`in_progress`/`ready`), `local` 스코프 항목, `~/.acm/global/` 전역 패턴은 제외되며, 공유 프로젝트 패턴·ADR·완료 태스크만 동기화됩니다.
>
> **팀 협업 권장 실행 시점**:
> - 작업 시작 전 (`acm pull` 직후): `npx agent-context-memory sync --pull` (팀원의 최신 패턴·ADR 반영)
> - 작업 커밋/푸시 직후: `npx agent-context-memory sync --push` (완료 태스크 및 새 패턴·ADR 공유)

> [!TIP]
> **`stats --tokens` 측정 방식.** `~/.claude/projects/<cwd의 영숫자 외 문자를 -로 바꾼 이름>/*.jsonl`의 Claude Code 세션 기록을 읽습니다(`CLAUDE_CONFIG_DIR` 반영, `--sessions-dir`로 변경 가능, 서브에이전트 기록 제외). API 호출마다 컨텍스트 크기(입력 + 캐시 쓰기 + 캐시 읽기 토큰)를 구하고, 직전 호출 이후 늘어난 양을 그 사이에 추가된 내용(직전 응답, 도구 호출과 결과, 사용자 입력, 주입된 지시문)의 문자 비율로 나눈 뒤, 각 부분에 캐시 쓰기 1회와 다음 컴팩션 전까지 뒤따르는 호출마다 캐시 읽기 1회를 매깁니다. ACM 도구 호출을 생성한 출력 토큰에는 출력 가중치를 매깁니다. 결과는 세션의 실측 가중 비용(기본 가중치: 입력 1, 캐시 쓰기 2, 캐시 읽기 0.1, 출력 5) 대비 비율로, 범주(고정 지시문, 거버넌스 읽기, 태스크 CLI, `commit`, 기타 ACM CLI, MCP)·명령·세션 길이(호출 1~10, 11~50, 51~100, 101+)·세션별로 보여줍니다. 릴리스나 규칙 변경 전후는 `--since` / `--until`로 나눠 비교합니다.
>
> 한계: 진입 포인터와 ACM MCP 서버 지시문은 세션별 토큰/문자 비율로 환산한 추정치이고, 시스템 프롬프트에 직접 들어가는 내용(로드된 도구 스키마 등)은 측정하지 않으며, ACM 자체를 개발하는 저장소에서는 개발 목적으로 실행한 ACM 명령도 오버헤드로 집계됩니다.

</details>

<details>
<summary><strong>8.4 온라인 클라우드 동기화 명령어 (<code>cloud setup</code>, <code>status</code>, <code>list</code>, <code>diff</code>, <code>push</code>, <code>pull</code>, <code>branch</code>, <code>profile</code>, <code>unlink</code>, <code>logout</code>)</strong></summary>

<br/>

```bash
# 대화형 설정 (github-vault / google-drive / local-folder 선택, 프로젝트 슬롯, 커스텀 설정, 마스킹)
npx agent-context-memory cloud setup

# 비대화형 설정 예시
npx agent-context-memory cloud setup --provider=github-vault --repo=owner/acm-memory-vault --non-interactive
npx agent-context-memory cloud setup --provider=local-folder --folder="C:/Users/me/OneDrive/acm-vault" --project-id=my-app --non-interactive
npx agent-context-memory cloud setup --provider=google-drive --no-browser --non-interactive   # npm 설치본은 기본 Client 포함 (Google Drive 설정 참고)

# 동기화 리비전·연결 상태 확인 및 원격 프로젝트 슬롯 조회
npx agent-context-memory cloud status --json
npx agent-context-memory cloud list

# 푸시 (기본: 원격 변경을 먼저 병합 후 업로드, Secret Scrubber 자동 적용)
npx agent-context-memory cloud push --dry-run
npx agent-context-memory cloud push --include-custom-config

# 풀 (적용 전 .acm-backup-cloud-*.zip 자동 백업 생성)
npx agent-context-memory cloud pull --strategy=merge
npx agent-context-memory cloud pull --strategy=replace --apply-root-rules

# 차이 비교 (변경 없음) 및 프롬프트 없는 선택 방식 지정
npx agent-context-memory cloud diff --direction=push
npx agent-context-memory cloud push --prefer=local
npx agent-context-memory cloud pull --prefer=remote

# (github-vault) 브랜치 프로필: 목록·생성·전환·리셋·삭제
npx agent-context-memory cloud branch list
npx agent-context-memory cloud branch list --all      # 다른 프로젝트 브랜치까지 표시
npx agent-context-memory cloud branch create --from=main   # 예: my-app-1a2b3c4d--K7M29A 발급
npx agent-context-memory cloud branch switch --create --empty
npx agent-context-memory cloud branch switch           # 대화형: 목록에서 선택
npx agent-context-memory cloud branch reset            # 현재 브랜치에서 이 프로젝트 슬롯만 삭제
npx agent-context-memory cloud branch reset my-app-1a2b3c4d--K7M29A --all --yes
npx agent-context-memory cloud branch delete my-app-1a2b3c4d--K7M29A --yes

# (모든 Provider) 공통 프로필: 조회, 생성, 복제, 이름 변경, 전환, 초기화, 삭제
npx agent-context-memory cloud profile list
npx agent-context-memory cloud profile create --name="실험용"
npx agent-context-memory cloud profile clone default --name="백업 사본"
npx agent-context-memory cloud profile rename K7M29A --name="고객사 A"
npx agent-context-memory cloud profile switch K7M29A --yes   # 백업 후 로컬 메모리 교체
npx agent-context-memory cloud profile switch                # 대화형: 목록에서 선택
npx agent-context-memory cloud profile reset K7M29A --yes    # 해당 프로필의 원격 데이터 비우기
npx agent-context-memory cloud profile delete K7M29A --yes

# 현재 프로젝트 클라우드 연결 해제 또는 저장된 ~/.acm/credentials.json 토큰 삭제
npx agent-context-memory cloud unlink
npx agent-context-memory cloud logout --provider=github-vault
npx agent-context-memory cloud logout --provider=google-drive
npx agent-context-memory cloud logout --provider=google-drive --revoke   # Google 접근 권한까지 철회 (모든 PC 로그아웃)
```

| 옵션 | 하위 명령어 | 설명 |
| :--- | :--- | :--- |
| `--provider=<github-vault\|google-drive\|local-folder>` | `setup`, `list`, `logout` | 대상 온라인 동기화 제공자 |
| `--client-id=<id>`, `--client-secret=<secret>` | `setup` | `google-drive`용 Google OAuth 데스크톱 Client (기본값: `ACM_GDRIVE_CLIENT_ID` / `ACM_GDRIVE_CLIENT_SECRET`) |
| `--no-browser` | `setup` | `google-drive`: 브라우저를 여는 대신 로그인 URL 출력 |
| `--revoke` | `logout` | `google-drive`: Google 계정의 ACM 접근 권한까지 철회 (같은 계정의 모든 PC에서 setup 재실행 필요) |
| `--repo=<owner/repo>`, `--branch=<name>` | `setup`, `list` | Private GitHub 저장소(기본 `<user>/acm-memory-vault`) 및 브랜치(기본 `main`) |
| `--token=<pat>`, `--no-create-repo` | `setup`, `list` | GitHub PAT(`~/.acm/credentials.json`에만 저장) / 미존재 시 저장소 자동 생성 생략 |
| `--folder=<path>` | `setup`, `list` | 로컬 OneDrive / Google Drive / iCloud / Dropbox 폴더 경로 |
| `--project-id=<id>` | `setup` | 자동 도출된 프로젝트 식별자(`projectId`) 직접 지정 |
| `--include-custom-config` / `--no-custom-config` | `setup`, `push` | 기본 템플릿 외 커스텀 규칙·스킬·에이전트 포함 여부 (기본: 미포함) |
| `--scrub` / `--no-scrub` | `setup`, `push` | 업로드 전 Secret Scrubber 마스킹 활성(기본) 또는 비활성 |
| `--strategy=<merge\|replace>` | `pull` | 레코드 단위 LWW 병합(기본) 또는 로컬 기록을 원격으로 덮어쓰기 |
| `--apply-root-rules`, `--no-backup` | `pull` | Git 추적 루트 규칙 파일 덮어쓰기 허용 / Pull 전 `.acm-backup-cloud-*.zip` 생략 |
| `--force` | `push` | 원격 변경 선병합 없이 원격 스냅샷 강제 덮어쓰기 |
| `--prefer=<newer\|local\|remote>` | `push`, `pull` | 차이 항목을 프롬프트 없이 결정 (기본 `newer`: 양쪽이 고친 레코드는 필드별 병합, 그 외 레코드는 최근 수정 우선, 설정·파일은 push=로컬 / pull=원격) |
| `--direction=<push\|pull>` | `diff` | 권장 쪽을 정하는 비교 방향 (기본: `push`) |
| `--from=<branch>`, `--empty`, `--switch`, `--create` | `branch create`, `branch switch` | 복제 원본 브랜치 / 빈 브랜치로 생성 / 생성 후 전환 / 새 프로필 발급·생성 후 전환 |
| `--all`, `-y`/`--yes` | `branch list`, `branch reset`, `branch switch`, `branch delete` | 전체 브랜치 표시(list)·브랜치 전체 리셋(reset) / 확인 프롬프트 생략 (비대화형에서 필수) |
| `--name=<표시 이름>`, `--from=<프로필 ID>` | `profile create`, `profile clone`, `profile rename` | 표시 이름(1~100자) / 생성 시 다른 프로필 복제 |
| `-y`/`--yes`, `--skip-custom-config` | `profile switch`, `profile reset`, `profile delete` | 확인 프롬프트 생략 (비대화형에서 필수) / 전환 시 프로필의 커스텀 설정 파일 미적용 |
| `--dry-run`, `--non-interactive`, `--json` | 전체 | 실제 쓰기 없이 미리보기 / 프롬프트 생략 / JSON 형식 출력 |

</details>

<details>
<summary><strong>8.5 글로벌 CLI 실행 및 구버전 <code>package.json</code> 스크립트 정리</strong></summary>

<br/>

ACM은 호스트 프로젝트의 `package.json`에 `acm:*` 스크립트를 주입하지 않습니다. 전역 설치(`npm install -g agent-context-memory`) 후 `acm <명령>`으로 바로 호출하거나 `npx agent-context-memory <명령>`으로 실행하세요:

```bash
acm stats                   # 레코드 수, 외부 DB 경로, 전역 스토어, 보존 정책, L2 지식 경고 및 활용 확인
acm stats --tokens          # Claude Code 세션 기록 기반 ACM 토큰 오버헤드 비율
acm task list               # 현재 작업 기억 태스크 목록 확인
acm pattern list --all-projects  # 프로젝트·전역(~/.acm/global/)·미러 패턴 통합 조회
acm search "검색어" --all-projects  # 무데몬 전 프로젝트 통합 검색
acm mirror status           # 외부 섀도 미러 상태 및 이력 조회
acm mcp                     # stdio JSON-RPC 2.0 MCP 서버 실행 (18개 도구)
acm view                    # 터미널 뷰어 실행 (정적 출력 또는 -i 대화형 TUI)
acm ui                      # 일회성 로컬 루프백 브라우저 뷰어 실행
acm status                  # 작업별 파일 묶음과 커밋 메시지 미리보기
acm status --compact        # AI 에이전트가 토큰을 아끼기 위해 읽는 1줄 요약
acm commit                  # 커밋 대기 작업을 차례로 커밋하고 완료 목록으로 이동
acm commit --all --dry-run  # 아무것도 바꾸지 않고 커밋 결과 미리보기
acm pull                    # 원격 변경 사항 안전하게 가져오기 (3-Way 병합)
acm resolve                 # 충돌 해결 확인 및 병합 커밋 마무리
acm audit                   # 푸시 전 임시 파일, DB 유출, 충돌 마커 점검
acm cloud status            # 온라인 멀티 PC 동기화 CLI 실행 (setup, status, list, diff, push, pull, branch, profile, unlink, logout)
```

> [!NOTE]
> 구버전에서 `package.json`에 `acm:*` 스크립트가 주입된 프로젝트라면 `npx agent-context-memory update` 실행 시 수정되지 않은 레거시 스크립트와 `.agents/acm/runtime/`·`scripts/acm/` 폴더가 자동으로 정리됩니다.

</details>

<br/>

---

<br/>

<h2 id="why-acm">9. 왜 ACM을 쓰나요? &amp; 기존 방식과의 비교</h2>

- **세션을 잇고 토큰을 아낍니다**: 활성 작업은 L1에 간결하게 유지하고, `acm search` (FTS5 BM25)와 35줄 `ADR Index Map`으로 필요한 조각만 토큰 예산 안에서 불러옵니다.

- **컨텍스트 전환 없이 바로 확인·조작합니다**: IDE 사이드 패널(`acm_viewer`), 로컬 브라우저(`acm ui`), 터미널(`acm view`)에서 작업·프로젝트/전역/미러 패턴·ADR·섀도 미러 상태를 즉시 살펴보고 관리합니다.

- **`git add .` 대신 작업 단위로 깨끗하게 커밋합니다**: `acm commit`이 충돌 마커(`git diff --cached --check`)를 점검한 뒤 `[커밋 대기]`/`[Ready]` 작업만 개별 커밋하고 SHA와 함께 아카이브합니다.

- **폴더 삭제 복구와 전 프로젝트 지식 재사용을 제공합니다**: 외부 섀도 미러(`~/.acm/mirrors/`)가 예기치 못한 폴더 삭제를 방어하고, `--external-db`로 DB를 프로젝트 밖에 격리할 수 있으며, `~/.acm/global/` + `--all-projects`로 상주 데몬 없이 여러 프로젝트의 검증된 해결 패턴을 재사용합니다.

- **성급한 "완료"와 위험한 삭제를 방지합니다**: 테스트와 명시적 커밋 지시 전에는 `[Ready]`에 머물며, Task Hygiene가 `in_progress`/`ready` 삭제를 차단하고 코드·Git 미원복을 보장합니다.

<br/>

| 비교 항목 | 기존 방식 | Agent Context Memory (ACM) |
| :--- | :--- | :--- |
| **세션 연결** | 채팅을 새로 열면 맥락이 끊김 | 진행 작업·패턴·설계 이유를 로컬 SQLite/Markdown에 저장해 다음 세션으로 이어짐 |
| **가시성 &amp; UI** | 원시 Markdown이나 DB 파일을 직접 탐색 | 4채널 뷰어: IDE MCP App 사이드 패널, 로컬 브라우저 UI, 터미널 뷰어, HTML 스냅샷 (미러·범위 조회 연동) |
| **토큰 사용량** | 매번 긴 문서나 대화 전체를 다시 읽힘 | 짧은 핵심 규칙 + 토큰 예산 기반 FTS5 검색으로 꼭 필요한 레코드만 불러옴 |
| **폴더 삭제 복구** | 프로젝트 폴더를 지우면 로컬 AI 기억도 함께 소실 | `~/.acm/mirrors/` SHA-256 자동 섀도 미러 덕분에 `acm init`으로 즉시 복원 가능 |
| **전 프로젝트 재사용** | 저장소마다 같은 문제를 반복 해결 | `~/.acm/global/` 전역 패턴 및 무데몬 `--all-projects` 통합 검색으로 즉시 재사용 |
| **작업 정리** | 커밋 후 할 일 목록 정리를 자주 깜빡함 | `acm commit` 한 번으로 커밋 해시 기록과 완료 이동을 자동 처리 |
| **커밋 깔끔함** | `git add .`로 여러 작업 파일이 뒤섞임 | 충돌 마커 점검 후 `[커밋 대기]`/`[Ready]` 작업만 작업별로 분리 커밋 |
| **안전한 정리** | 수동 삭제 시 진행 중 작업이나 기존 규칙 손실 위험 | Task Hygiene 상태 보호 + 매니페스트 기반 `uninstall` 백업 및 ACM 파일만 선별 제거 |
| **Git 없는 폴더** | Git 전용 스크립트가 오류를 내며 멈춤 | 비-Git 환경을 자동 감지해 메모리 뷰어와 사용자 확인 기반 아카이브로 정상 동작 |
| **모노레포 &amp; 저장소 격리** | `scripts/`·`package.json`이 오염되거나 상위 `.git` 하위 패키지에서 실패 | 글로벌 단일 엔진으로 호스트 스크립트 무복사 유지, 상위 `.git` 모노레포 하위 디렉터리에서도 정상 커밋·감사 지원 |
| **멀티 PC 동기화** | 수동으로 파일을 복사하거나 개인 메모를 프로젝트 Git에 커밋 | 선택형 `acm cloud`로 프로젝트 Git 오염 없이 Private GitHub Vault 또는 클라우드 폴더로 PC 간 동기화 |

<br/>

---

<br/>

<h2 id="structure">10. 프로젝트 폴더 구조 &amp; 라이선스</h2>

```text
agent-context-memory/
├── acm-template/               # 다른 프로젝트에 설치되는 깨끗한 템플릿 (영어 기본)
│   ├── .agents/                # 격리된 acm/ 작업 공간 (ACM_GOVERNANCE.md, 예시 샘플 TSK-SAMPLE / P-00 / LOG-00)
│   └── locales/ko/             # --lang=ko 선택 시 덧씌워지는 한국어 템플릿 오버레이
├── .agents/                    # 이 저장소 자체 개발에 사용하는 로컬 ACM 작업 공간
├── bin/                        # 통합 글로벌 CLI 진입점 (agent-context-memory.js)
├── docs/                       # 아키텍처 분석 및 다크/라이트 SVG 시각 에셋 (docs/assets/)
├── scripts/acm/                # 글로벌 엔진 스크립트, 설치/제거기, 다국어, DB CLI, MCP, 뷰어, 클라우드, 스토리지 모듈
│   ├── i18n.cjs                # 외부 패키지 없는 영/한 메시지 처리기
│   ├── locales/                # en.cjs (기본) 및 ko.cjs 문구 파일
│   ├── acm-manifest.cjs        # 비파괴 설치/업데이트/제거용 Manifest v3 자산 및 레거시 이관 목록
│   ├── agent-profiles.cjs      # 에이전트 프로파일 자동 탐색 및 진입 규칙 파일 선택
│   ├── rule-composer.cjs       # 설치 설정 기반 모듈러 거버넌스 규칙·포인터 동적 조합기
│   ├── acm-db-cli.cjs          # DB CLI (id, task, pattern, adr, search, migrate, export, import, sync, mirror, compact, config, stats)
│   ├── token-stats.cjs         # 세션 기록 기반 토큰 오버헤드 분석기 (`acm stats --tokens`)
│   ├── knowledge-advisor.cjs   # 패턴·ADR 후보 판정, 착수 시 관련 지식 검색, L2 축적 상태 진단
│   ├── cloud-cli.cjs           # 온라인 멀티 PC 동기화 CLI (`acm cloud`)
│   ├── cloud/                  # 자격증명 격리, 프로젝트 식별, LWW 병합, 번들/체크섬 엔진, github-vault, google-drive & local-folder 제공자
│   ├── mcp-server.cjs          # stdio JSON-RPC 2.0 MCP 서버 (18개 도구 + ui://acm/viewer.html)
│   ├── ide-plugin-sync.cjs     # 멀티 IDE MCP 설정 & Antigravity 플러그인 비파괴 동기화 (`acm mcp --sync-plugin`)
│   ├── cli-viewer.cjs          # 터미널 정적 / 대화형 TUI 뷰어 (`acm view`)
│   ├── ui-viewer.cjs           # 일회성 로컬 루프백 HTTP 뷰어 서버 (`acm ui`)
│   ├── viewer/                 # 공용 Read-Model, HTML 템플릿 및 오프라인 Preact UI 번들
│   └── storage/                # MemoryStore, node:sqlite FTS5, shadow-mirror, global-store, Task Hygiene, workspace-registry, Markdown 브리지, Git 동기화, Secret Scrubber
├── viewer-src/                 # 오프라인 번들로 빌드되는 Preact + Lucide + Marked 뷰어 소스
├── extensions/vscode/          # VS Code 확장(VSIX) 소스, 별도 빌드하며 npm 패키지에서 제외
├── tests/                      # Git, 비-Git, SQLite, DB CLI, 뷰어, VS Code 확장, 섀도 미러, 전역 검색, 동기화, 클라우드, MCP 등을 검증하는 병렬 테스트 스위트
├── README.md                   # 영문 안내서 (기본)
├── README.ko.md                # 국문 안내서
└── LICENSE                     # MIT 라이선스
```

버전별 변경 내역은 [CHANGELOG.ko.md](CHANGELOG.ko.md)에서 볼 수 있습니다.

[MIT License](LICENSE)로 공개되어 있습니다. 개인 프로젝트나 팀 프로젝트 어디서든 자유롭게 사용하고 수정할 수 있습니다.

- **Author**: Rock Beider
- **Repository**: [https://github.com/rockbeider/agent-context-memory](https://github.com/rockbeider/agent-context-memory)
