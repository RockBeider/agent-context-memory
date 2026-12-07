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
    <img src="docs/assets/stats-light.svg" alt="ACM 핵심 지표: 14개 MCP 도구, 4개 뷰어 채널, 외부 DB 0개, 13/13 테스트 스위트" width="720" />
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
  <a href="#structure">폴더 구조</a>
</p>

<br/>

---

<br/>

**Agent Context Memory (ACM)** 는 외부 서버나 복잡한 설정 없이 바로 동작합니다. 새 세션을 열 때마다 긴 대화 로그나 문서를 통째로 다시 붙여넣지 않아도, 현재 진행 중인 작업과 재사용 패턴·주요 설계 결정(ADR)만 토큰 예산 안에서 정확히 이어줍니다.

- **로컬 SQLite + FTS5 + 6자리 단축 ID**: `.agents/acm/local/memory.db`(`node:sqlite`, 외부 DB 불필요)에 작업·패턴·ADR을 저장하고 충돌 없는 ID(`TSK-XXXXXX`, `P-XXXXXX`, `LOG-XXXXXX`)를 자동 발급합니다.

- **4채널 로컬 뷰어 & IDE MCP App**: IDE 사이드 패널(`acm_viewer`), 일회성 로컬 브라우저 UI(`acm ui`), 터미널 정적/대화형 TUI(`acm view`), 오프라인 HTML 스냅샷에서 메모리를 바로 조회·검색·편집·정리할 수 있습니다.

- **무설정 stdio MCP 서버 (14개 도구)**: 표준 입출력 JSON-RPC 2.0(`acm mcp`)으로 연결하며, 다중 워크스페이스 `rootDir` 격리와 `ui://acm/viewer.html` 앱 UI를 기본 지원합니다.

- **격리 런타임 & 모노레포·비-Git 지원**: 호스트 런타임을 `.agents/acm/runtime/`(`.gitignore` 자동 격리, 프로젝트 `scripts/` 무오염)에 설치하며, 상위 `.git` 모노레포 하위 패키지에서도 `[커밋 대기]`/`[Ready]` 작업별 분리 커밋, Task Hygiene 삭제 가드, 비-Git 폴더 무오류 동작을 지원합니다.

- **선택형 멀티 PC 클라우드 동기화 (`acm cloud`)**: 필요 시 무료 Private GitHub 저장소(`github-vault`) 또는 로컬 클라우드 폴더(`local-folder`)를 연결해, 프로젝트 Git 이력을 오염시키지 않고 SQLite/Markdown 메모리·`config.json`·선택적 커스텀 규칙을 여러 PC 간 동기화합니다.

<br/>

---

<br/>

<h2 id="quick-start">1. 빠른 시작 (설치 및 실행)</h2>

> [!TIP]
> 터미널이나 개발 용어가 낯설다면 바로 아래의 [비개발자를 위한 따라하기 가이드](#beginner-guide)를 순서대로 따라 해보세요.

명령어 한 줄로 어떤 폴더에든 ACM을 바로 설치할 수 있습니다. 대화형 설치에서는 **언어**(`en` 기본 또는 `ko`)와 **저장 방식**(`sqlite` 권장 또는 `markdown`)을 선택합니다.

```bash
# 1. 대화형 설치: 언어, 저장 방식(SQLite 권장), 에이전트 규칙 파일 선택
npx -y agent-context-memory

# 또는 비대화형 / AI 에이전트 / CI 설치 (프롬프트 및 백업 복원 프롬프트 건너뛰기)
npx -y agent-context-memory init --non-interactive --no-restore-backup
npx -y agent-context-memory init --lang=ko --storage=sqlite --non-interactive --no-restore-backup

# 특정 에이전트 프로파일 또는 규칙 파일 지정 적용 (쉼표 구분)
npx -y agent-context-memory ./my-project --agent=claude
npx -y agent-context-memory ./my-project --rule-file=CLAUDE.md,AGENTS.md

# 2. 설치 직후 바로 실행
npx agent-context-memory ui                     # 일회성 로컬 브라우저 뷰어 실행
npx agent-context-memory view                   # 터미널에서 메모리 조회
npx agent-context-memory status                 # 작업별 파일 묶음 미리보기 (비-Git: 메모리 뷰어)
npx agent-context-memory mcp --print-config     # IDE용 MCP 설정 JSON 출력
```

> [!NOTE]
> 내장 `node:sqlite` 사용을 위해 **Node.js `>=22.13.0`** 이 필요합니다. **v0.3.1**부터는 Node 22의 `node:sqlite` `ExperimentalWarning`을 내부적으로 선택 억제하여 다른 경고는 유지한 채 `--json` CLI 및 stdio MCP 출력 파싱이 깨지지 않습니다.
>
> `.agents/acm/`(또는 예전 `.agents/`)에 기존 Markdown 기록이 있으면 설치 시 `.agents/acm/local/memory.db`로 자동 임포트되며, 기존 로컬·Git 백업(`acm-backups`)도 자동 탐지해 복원(`--restore-backup`)할 수 있습니다.

<details>
<summary><strong>격리 런타임, 비파괴 업그레이드 (<code>acm update</code>) &amp; 자동 업데이트 (v0.5.0+)</strong></summary>

<br/>

- **격리 런타임 (`.agents/acm/runtime/`)**: 호스트 런타임 스크립트를 `.agents/acm/runtime/`(`.gitignore`의 `/.agents/acm/`로 자동 제외)에 격리 설치해 프로젝트 `scripts/` 디렉터리와 Git 이력을 오염시키지 않습니다. `uninstall`·`cloud pull` 백업 및 복원 시에도 런타임 폴더는 자동 제외·보호됩니다.
- **비파괴 업그레이드 및 기존 `scripts/acm/` 자동 이관 (`acm update`)**: `npx agent-context-memory update` 실행 시 작업·기억·`[보존]` 파일·커스텀 규칙을 보존한 채 `.agents/acm/runtime/`을 갱신하며, 기존 `v0.4.0` 이하(`scripts/acm/` 설치) 프로젝트의 `package.json` 스크립트·구 `scripts/acm/` 파일·미수정 규칙 블록을 자동 이관하고 기존 Antigravity 플러그인도 함께 갱신합니다.
- **자동 업데이트 (`postinstall`)·최신 번들 우선·MCP 핫 리로드**: `npm postinstall` 시 상위 버전이 감지되면 런타임을 자동 갱신합니다(`postinstall` 중 `package.json` 불변 계약을 지키기 위해 구 `scripts/acm/` 설치 프로젝트는 기존 경로를 무중단 유지하며, `package.json` 이관은 `acm update` 실행 시 수행). 또한 `acm` CLI는 호스트 런타임보다 패키지 번들이 최신일 때 패키지 번들을 우선 실행하며, 장수 `acm mcp` 서버는 `ui-bundle.cjs` 변경을 감지해 재시작 없이 핫 리로드합니다.

</details>

<details>
<summary><strong>다른 설치 방법 (<code>npm install</code>, 전역 CLI, 로컬 스크립트 &amp; 고급 옵션)</strong></summary>

<br/>

```bash
# 방법 B. 개발 의존성으로 설치 (postinstall 자동 초기화 실행; macOS / Linux / Git Bash)
npm install -D agent-context-memory
ACM_LANG=ko npm install -D agent-context-memory
ACM_SKIP_POSTINSTALL=1 npm install -D agent-context-memory

# 방법 C. 전역 명령어 ('acm')
npm install -g agent-context-memory
acm
acm --lang=ko
acm ui
acm view

# 방법 D. 로컬 설치 스크립트 직접 실행
node scripts/acm/install-template.cjs /path/to/my-project --lang=ko --rule-file=CLAUDE.md,GEMINI.md

# 고급 npx 옵션
ACM_NON_INTERACTIVE=1 npx -y agent-context-memory init --lang=ko   # macOS / Linux / Git Bash
npx -y agent-context-memory init --markdown-projection    # SQLite와 .agents/acm/task/*.md 동시 유지
npx -y agent-context-memory init --storage=markdown       # Markdown 파일 전용 모드
npx -y agent-context-memory init --restore-backup=latest  # 기존 로컬/Git 백업에서 복원
npx -y agent-context-memory --force                       # 기존 ACM 템플릿 파일 강제 덮어쓰기
```

**Windows 터미널 (PowerShell / CMD)** — `VAR=...` 대신 각 셸의 환경변수 문법을 사용하세요:

```powershell
# Windows PowerShell
$env:ACM_LANG="ko"; npm install -D agent-context-memory
$env:ACM_SKIP_POSTINSTALL="1"; npm install -D agent-context-memory
$env:ACM_NON_INTERACTIVE="1"; npx -y agent-context-memory init --lang=ko
```

```bat
:: Windows 명령 프롬프트 (CMD)
set ACM_LANG=ko && npm install -D agent-context-memory
set ACM_SKIP_POSTINSTALL=1 && npm install -D agent-context-memory
set ACM_NON_INTERACTIVE=1 && npx -y agent-context-memory init --lang=ko
```

</details>

<details>
<summary><strong>전체 <code>init</code> / <code>uninstall</code> 옵션 레퍼런스</strong></summary>

<br/>

| 플래그 | 적용 대상 | 설명 |
| :--- | :--- | :--- |
| `-f`, `--force` | `init` / `uninstall` | 프롬프트 생략; `init` 시 템플릿 덮어쓰기, `uninstall` 시 변조된 규칙 블록 강제 제거 |
| `-l`, `--lang <en\|ko>` | 전체 | 설치 및 런타임 언어 설정 (`en` 기본 또는 `ko`) |
| `--storage=<sqlite\|markdown>` | `init` | 저장소 백엔드 선택 (Node `>= 22.13` 기본값 `sqlite`) |
| `--markdown-projection` / `--no-markdown-projection` | `init` | SQLite 모드에서 `.agents/acm/task/*.md` 자동 투영 활성/비활성 (기본: 비활성) |
| `--non-interactive` | `init` / `uninstall` / Git | 프롬프트 안전 생략 (`ACM_NON_INTERACTIVE=1` 또는 `CI=true` 자동 감지) |
| `-a`, `--agent=<ids>` | `init` | 에이전트 프로파일 직접 지정: `standard`, `claude`, `gemini`, `cline` (쉼표 구분) |
| `-r`, `--rule-file=<files>` | `init` / `uninstall` | 대상 규칙 파일 지정 (쉼표 구분, 예: `CLAUDE.md,AGENTS.md`) |
| `--dry-run` | `uninstall` / DB / Git | 실제 파일이나 Git 변경 없이 결과만 미리보기 |
| `--no-backup` | `uninstall` | 제거 시 `.acm-backup-*` 백업 생성 건너뛰기 |
| `--backup-format=<zip\|tar.gz\|dir>` | `uninstall` | 백업 아카이브 형식 지정 (기본값: `zip`) |
| `--backup-target=<local\|git\|both>` | `uninstall` | 백업 저장 위치 선택: 로컬, Git orphan 브랜치, 또는 둘 다 (기본값: `local`) |
| `--backup-branch=<branch>` | `init` / `uninstall` | 백업용 Git orphan 브랜치명 변경 (기본값: `acm-backups`) |
| `--backup-remote=<remote>` | `init` / `uninstall` | 백업 브랜치용 Git 원격 저장소명 변경 (기본값: `origin`) |
| `--restore-backup[=<ref>]` | `init` | 기존 백업 복원 (`latest`, `local`, `git`, 파일명 또는 경로) |
| `--no-restore-backup` | `init` | 백업 탐색 및 복원 프롬프트 건너뛰기 |

</details>

<br/>

---

<br/>

<h2 id="beginner-guide">2. 비개발자를 위한 따라하기 가이드</h2>

개발 경험이 없어도 AI 코딩 도구(Antigravity IDE, Cursor, Claude Code, Windsurf 등)로 프로젝트를 만들고 있다면 아래 5단계를 순서대로 따라 하시면 됩니다. 어려운 개발 용어나 서버 설정을 외울 필요가 전혀 없습니다.

### 시작 전 준비 (1분)

- **회원가입·외부 서버·API 키 불필요**: 모든 기억은 내 컴퓨터의 프로젝트 폴더 안에만 안전하게 저장됩니다.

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

3. **사용 중인 AI 도구 자동 감지/선택**: ACM이 프로젝트 내 도구 환경(`CLAUDE.md`, `GEMINI.md`, `.clinerules`, 또는 Antigravity/Codex/Cursor/Windsurf/Copilot 등 `AGENTS.md` 지원 도구)을 자동 탐색합니다. 여러 도구가 섞여 있거나 감지되지 않은 경우에만 방향키와 `Space`로 선택 후 `Enter`를 누릅니다.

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

- **방금 해결한 방법을 기억시키고 싶을 때**: `"방금 해결한 오류 해결법을 다음에 또 안 헤매게 ACM 패턴으로 저장해 줘."`

<br/>

### Step 3. 저장된 기억을 웹 브라우저로 한눈에 보기

AI가 무엇을 기억하고 있는지 코드 파일 대신 일반 웹 앱처럼 눈으로 보고 싶을 때, 터미널에 아래 명령어를 입력하세요:

```bash
npx agent-context-memory ui
```

웹 브라우저가 자동으로 열립니다. **태스크**, **패턴**, **ADR**, **아카이브** 탭을 눌러 목록을 확인하거나 키워드로 검색하고 직접 수정·추가할 수 있습니다. 다 본 뒤에는 터미널로 돌아와 `Ctrl + C`를 누르면 바로 종료됩니다.

> [!NOTE]
> Antigravity IDE처럼 MCP 연결을 지원하는 환경에서는 터미널 없이 AI 채팅창에 `"ACM 뷰어 열어 줘"`라고 말하기만 해도 에디터 옆 패널에 바로 띄울 수 있습니다. [아래 뷰어 미리보기 화면 보기](#viewer).

<br/>

### Step 4. 작업 마무리 및 안전하게 저장하기

AI는 코딩이 끝났을 때 바로 Git에 올리지 않고 **`[커밋 대기]` (`Ready`)** 상태에서 잠시 멈춰 기다립니다. 결과물을 먼저 확인한 뒤 한마디만 지시하세요:

- **Git을 쓰는 프로젝트라면**: 결과가 마음에 들 때 AI에게 `"이 태스크 커밋해 줘"`라고 말하거나 터미널에 `npm run acm:commit`을 실행합니다. 해당 작업 파일만 깔끔하게 커밋되고 카드가 **완료**로 이동합니다.

- **Git을 안 쓰는 일반 폴더여도 괜찮습니다**: AI에게 `"이 태스크 완료 처리해 줘"`라고 말하면 Git 오류 없이 작업 기록만 안전하게 완료 보관함으로 옮겨 줍니다.

> [!TIP]
> **회사 PC와 집 PC를 오가며 작업하나요?** ACM은 기본적으로 100% 로컬에서 동작하지만, 필요할 때만 선택 기능인 [멀티 PC 온라인 동기화(`acm cloud`)](#cloud-sync)를 연결하면 프로젝트 Git 저장소를 건드리지 않고 작업과 메모리를 다른 PC로 이어갈 수 있습니다.

<br/>

### Step 5. 나중에 지우고 싶을 때

더 이상 필요 없다면 터미널에 아래 한 줄만 입력하면 깔끔하게 제거됩니다:

```bash
npx agent-context-memory uninstall
```

지우기 전에 기존 기록을 `.zip` 파일로 먼저 백업해 주며, 내가 짠 코드와 기존 AI 지침은 건드리지 않고 ACM 파일만 정확히 골라 지워 줍니다.

<br/>

### 자주 나오는 용어 4가지 쉬운 풀이

| 용어 | 비개발자를 위한 쉬운 뜻 |
| :--- | :--- |
| **Task (태스크)** | 지금 진행 중인 일을 적어 두는 **"할 일 카드"** (`대기` -> `진행 중` -> `커밋 대기` -> `완료`) |
| **Pattern (패턴)** | 다음에 같은 문제를 또 만나지 않도록 적어 두는 **"해결 노하우 메모"** |
| **ADR** | "왜 이 방식을 선택했는지" 큰 결정 이유를 남기는 **"설계 메모"** |
| **MCP** | AI가 터미널 명령어 대신 전용 도구 버튼을 직접 눌러 작업할 수 있게 이어 주는 **"플러그인 연결 통로"** |

<br/>

---

<br/>

<h2 id="viewer">3. 4채널 로컬 뷰어 &amp; IDE MCP App</h2>

숨겨진 `.agents/acm/` 파일이나 원시 SQLite 테이블을 직접 열어보지 않아도 프로젝트 전체 메모리를 한눈에 확인하고 관리할 수 있습니다. 4가지 채널 모두 공용 Read-Model(`scripts/acm/viewer/read-model.cjs`)과 외부 CDN 없는 오프라인 Preact 번들로 동작합니다.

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
      &#8226; Task Hygiene 인라인 카드(<code>보류</code> / <code>삭제</code>), 원클릭 상태 필, <code>삭제</code> 확인 모달 &amp; <code>readOnly</code> 가드<br/>
      &#8226; <code>ui/message</code> 작업 위임 (<code>진행</code> / <code>재개</code> / <code>새 대화로 진행</code>)<br/>
      &#8226; 상단 버전 배지, 영속 워크스페이스 레지스트리(<code>~/.acm/workspaces.json</code>)·<code>roots/list</code>·수동 경로 열기, 동적 언어 전환 &amp; <code>dataSignature</code> 자동 갱신<br/>
      &#8226; UI 미지원 MCP 클라이언트용 간결한 텍스트 요약 자동 폴백
    </td>
    <td width="50%" valign="top">
      <strong>일회성 로컬 브라우저 UI</strong><br/>
      <code>acm ui</code> &middot; <code>npm run acm:ui</code><br/><br/>
      상주 데몬 없이 Node 내장 <code>http</code> 루프백 서버를 실행하고 기본 브라우저를 자동으로 엽니다.<br/><br/>
      &#8226; <code>http://127.0.0.1:43821</code> 바인딩 (사용 중이면 <code>43840</code>까지 폴백)<br/>
      &#8226; <code>Ctrl+C</code>로 즉시 종료 (백그라운드 데몬 없음)<br/>
      &#8226; Host/Origin 검증 + 세션별 CSRF 토큰 적용<br/>
      &#8226; 키보드 단축키 지원 (<code>/</code>, <code>j</code>/<code>k</code>, <code>Esc</code>)<br/>
      &#8226; 상단 버전 배지, 포커스·가시 상태 <code>dataSignature</code> 자동 갱신(팝오버 토글·실시간 최종 갱신 시각) &amp; <code>readOnly</code> 가드<br/>
      &#8226; 태스크 생성/편집, Dry-Run Compact 모달 &amp; JSON/HTML 저장
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <strong>터미널 뷰어 (정적 / 대화형 TUI)</strong><br/>
      <code>acm view</code> &middot; <code>npm run acm:view</code><br/><br/>
      기본값으로 구조화된 텍스트 또는 <code>--json</code>을 출력하며, <code>-i</code> 옵션으로 대화형 TUI를 엽니다.<br/><br/>
      &#8226; 탭, 상태, 검색어, 단축 ID 기준 필터링<br/>
      &#8226; Non-TTY / CI 셸에서는 자동으로 정적 뷰로 전환<br/>
      &#8226; 호스트에 <code>@clack/prompts</code>가 없어도 안전하게 정적 뷰 폴백<br/>
      &#8226; <code>--read-only</code> 및 <code>--no-color</code> 옵션 지원
    </td>
    <td width="50%" valign="top">
      <strong>오프라인 HTML 스냅샷</strong><br/>
      <code>acm export --format=html --out=...</code><br/><br/>
      보관이나 팀 공유를 위한 독립 실행형 읽기 전용 단일 HTML 보고서를 생성합니다.<br/><br/>
      &#8226; 외부 네트워크 요청이 없는 자체 내장 Preact 번들<br/>
      &#8226; 내보내기 전 Secret Scrubber 민감정보 자동 마스킹<br/>
      &#8226; 필요 시에만 <code>--no-scrub</code>으로 마스킹 해제 가능
    </td>
  </tr>
</table>

<br/>

```bash
# 터미널 뷰어 (기본: 정적 텍스트, -i 추가 시 대화형 TUI)
npx agent-context-memory view --tab=tasks --status=ready
npx agent-context-memory view --tab=patterns --search="sqlite" --limit=20
npx agent-context-memory view --id=K7M2
npx agent-context-memory view -i --read-only

# 일회성 로컬 루프백 브라우저 UI (Ctrl+C로 즉시 종료)
npx agent-context-memory ui
npx agent-context-memory ui --tab=adrs --port=43825 --no-open

# 독립 실행형 읽기 전용 HTML 스냅샷 내보내기
npx agent-context-memory export --format=html --out=.agents/acm/viewer-snapshot.html
```

<details>
<summary><strong>뷰어 CLI 플래그 레퍼런스 (<code>acm view</code>, <code>acm ui</code>)</strong></summary>

<br/>

| 명령어 | 지원 플래그 |
| :--- | :--- |
| `acm view` | `--tab=<tasks\|patterns\|adrs\|archive>`, `--status=<all\|active\|todo\|in_progress\|ready\|paused\|done>`, `--search=<검색어>` / `-q <검색어>`, `--id=<코드\|UID>`, `--limit=<N>` (기본 `50`), `-i` / `--interactive`, `--read-only`, `--no-color`, `--json`, `-l` / `--lang <en\|ko>` |
| `acm ui` | `--port=<N>` (기본 `43821`, 최대 `43840` 자동 폴백), `--no-open`, `--read-only`, `--tab=<tasks\|patterns\|adrs\|archive>`, `-l` / `--lang <en\|ko>` |

</details>

<br/>

---

<br/>

<h2 id="agents">4. 지원하는 AI 코딩 도구</h2>

ACM은 모든 거버넌스 규범·메모리·런타임을 **`.agents/acm/`** 단일 폴더 내부에만 격리 배치합니다(`.gitignore`에 `/.agents/acm/`, `/.acm-backup-*`만 등록). 진입 규칙 파일에는 활성화 가드와 `.agents/acm/ACM_GOVERNANCE.md` 열람을 지시하는 3줄 포인터(`<!-- ACM_GOVERNANCE_START -->`)만 삽입하며, 실제 프로젝트 설정(저장소·Git·클라우드)별 동적 규칙 조합은 `.agents/acm/ACM_GOVERNANCE.md` 한 곳에서 관리됩니다:

- **전용 규칙 파일 에이전트** (`CLAUDE.md` / `CLAUDE.local.md`, `GEMINI.md`, `.clinerules`): Claude Code, Gemini CLI, Cline/Roo Code 감지 시 해당 파일에만 포인터를 적용하며 불필요한 `AGENTS.md`를 생성하지 않습니다.
- **`AGENTS.md` 표준 지원군** (`AGENTS.md`): Antigravity IDE, Codex CLI, Cursor, Windsurf, GitHub Copilot, OpenCode 및 비대화형 폴백에 공통 적용됩니다.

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
      <sub><code>CLAUDE.md</code> + 14개 MCP 도구 + 작업별 커밋</sub>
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
| **Claude Code** | `CLAUDE.md` (포인터) | 별도 `AGENTS.md` 생성 없이 포인터만 주입, `acm mcp` (14개 도구, `acm mcp --sync-plugin --ide=claude` 비파괴 설정 병합) 및 `.agents/acm/runtime/group-status.cjs` 기반 작업별 분리 커밋·자동 이관 |
| **Cursor** | `AGENTS.md` (포인터; 필요 시 `--rule-file`로 `.cursor/rules/*.mdc` 선택) | `.agents/acm/ACM_GOVERNANCE.md` 기반 3단계 메모리 규칙, 5KB 상한 작업 추적 및 stdio MCP 연동 (`acm mcp --sync-plugin --ide=cursor`) |
| **Windsurf** | `AGENTS.md` (포인터; 필요 시 `--rule-file`로 `.windsurf/rules/*.md` 선택) | Cascade 작업 가드레일, 작업 상태 기반 맥락 정렬 및 stdio MCP 연동 (`acm mcp --sync-plugin --ide=windsurf`) |
| **Codex / Copilot (VS Code)** | `AGENTS.md` (포인터; 필요 시 `--rule-file`로 `copilot-instructions.md` 선택) | 표준 메모리 규칙, `ADR Index Map` 빠른 이력 조회, 작업 단위 Git 워크플로 및 `.vscode/mcp.json` (`acm mcp --sync-plugin --ide=vscode`)·Copilot Chat MCP App Webview (`acm_viewer`) |
| **Gemini CLI / Cline** | `GEMINI.md` / `.clinerules` (포인터) | 별도 `AGENTS.md` 없이 전용 파일 포인터 적용, 경량 키워드 검색 및 `acm` CLI / MCP 워크플로 |
| **OpenCode** | `AGENTS.md` (포인터) | 마크다운 규칙 포인터, 경량 키워드 검색 및 `acm` CLI / MCP 워크플로 |

</details>

<br/>

---

<br/>

<h2 id="architecture">5. 아키텍처, 라이프사이클 &amp; Task Hygiene</h2>

ACM은 지금 하는 일(L1), 재사용 지식(L2), 끝난 일 기록(L3)을 명확히 분리합니다. 기본 설정에서는 **`.agents/acm/local/memory.db`**(`node:sqlite` + FTS5 BM25)가 유일한 단일 정본 저장소입니다(`storage.markdownProjection: false`).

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
  InProgress --> Ready["[커밋 대기] 목적 / 수행결과 / 대상영역 기록"]
  Ready --> GitCheck{"Git 사용 가능?"}
  GitCheck -- "예" --> Commit["npm run acm:commit (충돌 점검 + 작업별 분리 커밋 + SHA)"]
  GitCheck -- "아니오" --> NonGit["작업 결과 보고 & 사용자 승인 후 아카이브"]
  Commit --> Done["[x] 완료 (L3 아카이브 + 커밋 SHA)"]
  NonGit --> Done
```

<br/>

### Task Hygiene & 상태 기반 안전 삭제 정책

> [!IMPORTANT]
> **상태 보호 및 코드 미원복 보장**: 삭제는 `todo`(대기), `paused`(보류), `done`(완료) 상태에만 허용됩니다. `in_progress`(진행 중)와 `ready`(커밋 대기) 상태는 삭제가 엄격히 차단됩니다(필요 시 먼저 `paused` 또는 `todo`로 변경). 또한 태스크 삭제는 **ACM 추적 레코드만 제거**하며 실제 소스 코드나 Git 커밋을 절대 되돌리지 않습니다.

- **명시적 재확인 게이트**: CLI `task delete`는 `-y` / `--yes`가 없으면 대화형 확인을 거치고, MCP `acm_task_delete`는 `confirm: true`를 넘기지 않으면 `requiresConfirmation` 미리보기만 반환합니다. 뷰어에서는 전용 `삭제` 및 `완료 처리` 확인 모달을 제공합니다.

- **정리 제안 엔진**: `acm compact`, `acm task list`, `acm_status`, 뷰어 배너가 완료된 태스크와 중복/대체된 것으로 보이는 항목, 결과·대상 없는 빈 `paused` 태스크, 14일 이상 미갱신 미완료 태스크를 자동 탐지합니다.

- **불일치 없는 SQLite 기본값**: `storage.markdownProjection: false` 기본값으로 DB와 Markdown의 이중 기록 불일치를 방지합니다. `acm export --format=md`로 언제든 Markdown을 생성하거나 `--markdown-projection` / `acm config set storage.markdownProjection true`, 레거시 `--storage=markdown`, `registerProvider()` 커스텀 어댑터를 선택할 수 있습니다.

<details>
<summary><strong>3단계 저장소 매핑 (SQLite vs. Markdown)</strong></summary>

<br/>

| 단계 | SQLite 저장소 (기본) | Markdown 경로 (투영 / 레거시 모드) | 역할 |
| :--- | :--- | :--- | :--- |
| **L0 (기본 규칙)** | `.agents/acm/config.json` | 진입 포인터 (`AGENTS.md` / `CLAUDE.md` / `GEMINI.md` / `.clinerules`)<br>`.agents/acm/ACM_GOVERNANCE.md` | 진입 파일에는 3줄 활성화 가드 포인터만 두고, 설정별 동적 규칙 조합과 패턴·ADR 상세 규격은 `.agents/acm/ACM_GOVERNANCE.md` 내부로 통합합니다. |
| **L1 (작업 기억)** | `tasks` + `memory_fts` | `.agents/acm/task/task.md` (**5KB 이하**) | 진행 중·보류·커밋 대기 작업(`TSK-XXXXXX` / 기존 `TSK-{N}`), 멀티 에이전트 Lease 잠금, 커밋 전 3요소 검증을 담당합니다. |
| **L2 (장기 지식)** | `patterns` + `adrs` + FTS5 BM25 | `.agents/acm/memory/patterns-index.md`<br>`.agents/acm/memory/patterns/P-XX-*.md`<br>`.agents/acm/memory/project-changelog.md` | 재사용 해결 패턴(`P-XXXXXX`)과 거시 ADR(`LOG-XXXXXX`). `acm search` 또는 MCP로 토큰 예산에 맞춰 검색하며 `supersedes` 버전 이력을 연결합니다. |
| **L3 (아카이브)** | `tasks (status='done')` + `sync_log` | `.agents/acm/task/task-completed.md`<br>`.agents/acm/memory/archive/` | 커밋 완료된 태스크와 검증된 커밋 SHA, orphan 브랜치 동기화 이력, 연도별 JSONL 콜드 아카이브(`tasks-YYYY.jsonl`)를 보관합니다. |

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
```

<br/>

### `acm sync` vs. `acm cloud`

| 비교 항목 | `acm sync` (팀 지식 Git 동기화) | `acm cloud` (멀티 PC 온라인 동기화) |
| :--- | :--- | :--- |
| **주 용도** | 팀원 간 공용 패턴·ADR·완료 기록 공유 | 내 개인/멀티 PC 작업 환경 그대로 이어받기 |
| **저장 위치** | 프로젝트 Git orphan 브랜치 (`acm-memory`) | 별도 Private GitHub Vault 또는 로컬 클라우드 동기화 폴더 |
| **프로젝트 Git 영향** | 프로젝트 `origin`에 격리된 orphan 브랜치 푸시 | 프로젝트 Git 이력 무오염 (비-Git 폴더에서도 동작) |
| **동기화 범위** | 공유 패턴, ADR, `done` 태스크만 | 전체 메모리(`todo`/`in_progress`/`ready` 포함), `config.json`, 선택적 커스텀 규칙 |
| **병합 및 안전장치** | `GIT_INDEX_FILE` 격리 + 아웃바운드 Secret Scrubber | 레코드 단위 LWW 병합, SHA-256 검증, Pull 전 `.zip` 백업, 루트 규칙 보호, Secret Scrubber |

<details>
<summary><strong>보안, 자동 백업 및 충돌 방지 정책</strong></summary>

<br/>

- **Private 저장소 강제**: `github-vault`는 대상 저장소가 Public이면 업로드를 즉시 차단해 비공개 컨텍스트 유출을 방지합니다.
- **프로젝트 외부 자격증명·경로 격리**: 인증 토큰(`~/.acm/credentials.json`, `0600`)과 머신별 폴더 경로(`~/.acm/machine.json`)는 프로젝트 디렉터리 밖에 분리 보관되며(`ACM_HOME` 오버라이드 지원), 실수로 프로젝트에 커밋 시도 시 `acm audit`이 탐지합니다.
- **아웃바운드 Secret Scrubber 기본 적용**: 업로드 전 레코드와 선택적 커스텀 설정 파일의 민감 토큰·키를 자동 마스킹하며, `--no-scrub`을 명시한 경우에만 비활성화됩니다.
- **Pull 전 자동 백업 & 루트 규칙 파일 보호**: `acm cloud pull` 실행 시 반영 전 `.acm-backup-cloud-*.zip`을 생성하며(`--no-backup`으로 생략 가능), Git이 추적 중인 루트 규칙 파일(`AGENTS.md`, `CLAUDE.md`, `GEMINI.md`, `.cursorrules`, `.windsurfrules`)은 `--apply-root-rules`를 명시하지 않으면 덮어쓰지 않고 보호합니다.
- **레코드 단위 LWW & SHA-256 무결성 검증**: 체크섬으로 스냅샷 무결성을 검증한 뒤 최신 수정 시각 기준(LWW, `--strategy=merge` 기본)으로 병합하며, 원격과 정확히 일치시킬 때는 `--strategy=replace`를 지원합니다.

</details>

<br/>

---

<br/>

<h2 id="mcp-server">7. Stdio MCP 서버 (<code>acm mcp</code>)</h2>

외부 패키지나 백그라운드 서버 없이 표준 입출력(줄바꿈 구분 JSON-RPC 2.0)으로 14개의 구조화된 도구와 `ui://acm/viewer.html` MCP App 리소스를 제공합니다(진단 로그는 `stderr`로만 출력).

```bash
# 클라이언트에 바로 붙여넣을 MCP 설정 출력 (recommendedNpx, localNodeScript, globalMultiWorkspace, vscodeProject)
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
<summary><strong>다른 MCP 설정 방식 (로컬 스크립트 직접 실행, 전역 다중 워크스페이스 &amp; VS Code)</strong></summary>

<br/>

**로컬 스크립트 직접 실행 (`localNodeScript`)** — `npx` 기동 지연 없이 프로젝트에 설치된 스크립트를 Node로 바로 실행:

```json
{
  "mcpServers": {
    "agent-context-memory": {
      "command": "node",
      "args": ["/path/to/your/project/.agents/acm/runtime/mcp-server.cjs", "--root=/path/to/your/project"]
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
| `ACM_SKIP_PLUGIN_SYNC=1` | 환경변수 | `postinstall` 및 `acm update` 시 기존 Antigravity 플러그인 자동 갱신 생략 (CI 환경은 자동 생략) |

| IDE | `project` 범위 경로 | `global` 범위 경로 | 비고 |
| :--- | :--- | :--- | :--- |
| **Antigravity IDE** | — | `~/.gemini/config/plugins/agent-context-memory/{plugin.json,mcp_config.json}` | 이미 설치된 경우 `acm update` / `postinstall` 시 자동 갱신 |
| **VS Code** | `.vscode/mcp.json` | OS 사용자별 `Code/User/mcp.json` | `"type": "stdio"` 포함 `servers` 스키마 사용 |
| **Cursor** | `.cursor/mcp.json` | `~/.cursor/mcp.json` | 기본 범위: `global` |
| **Claude Code** | `.mcp.json` | `~/.claude.json` | 기본 범위: `project` |
| **Windsurf** | — | `~/.codeium/windsurf/mcp_config.json` | `global` 범위 전용 |

</details>

<br/>

### MCP 도구 레퍼런스 (14개 도구)

14개 도구 모두 다중 워크스페이스 지정을 위한 선택적 `rootDir`(절대 경로) 인자를 지원합니다.

| 도구명 | 주요 파라미터 | 기능 요약 |
| :--- | :--- | :--- |
| `acm_status` | `rootDir` | 저장소 백엔드, 레코드 수, 활성 태스크 요약, 정리 제안, Git 상태 및 동기화 이력 조회 |
| `acm_search` | `query` (필수), `kind`, `limit`, `tokenBudget`, `rootDir` | FTS5 BM25 검색 및 종류 필터(`all\|task\|pattern\|adr`), 토큰 예산 기반 패킹 |
| `acm_task_list` | `status`, `includeDone`, `rootDir` | 작업 기억 태스크 목록 조회 (`todo\|in_progress\|ready\|done\|paused`) |
| `acm_task_upsert` | `idOrCode`, `title`, `status`, `purpose`, `results[]`, `targets[]`, `groupName`, `owner`, `scope`, `skipValidation`, `rootDir` | 태스크 생성·수정; `ready` 전환 시 `skipValidation: true`가 아니면 3요소 필수 검증 |
| `acm_task_complete` | `idOrCode` (필수), `commitSha`, `rootDir` | 선택적 커밋 SHA와 함께 태스크를 `done`으로 완료 처리 및 아카이브 |
| `acm_task_delete` | `idOrCode` (필수), `confirm`, `rootDir` | `todo`/`paused`/`done` 추적 레코드만 삭제 (`confirm` 생략 시 `requiresConfirmation` 미리보기 반환) |
| `acm_pattern_save` | `title` (필수), `category`, `summary`, `symptom`, `solution`, `relatedFiles[]`, `tags[]`, `supersedesCode`, `supersedesUid`, `author`, `scope`, `rootDir` | 재사용 패턴(`P-XXXXXX`) 저장 및 `supersedes` 버전 체인 연결 |
| `acm_pattern_get` | `idOrCode` (필수), `rootDir` | UID, 코드 또는 앞 3~5글자 접두사로 패턴 상세 조회 |
| `acm_adr_add` | `title` (필수), `date`, `summary`, `relatedArea`, `relatedTaskCode`, `branch`, `context`, `decision`, `impact`, `author`, `scope`, `rootDir` | 거시 아키텍처 결정 기록(`LOG-XXXXXX`) 추가 |
| `acm_sync` | `direction`, `dryRun`, `branch`, `remote`, `autoScrub`, `rootDir` | Git orphan 브랜치 `acm-memory`와 공유 메모리 동기화 (아웃바운드 Secret Scrubber 포함) |
| `acm_compact` | `dryRun` (기본 `true`), `doneTaskFtsDays`, `syncLogMaxRows`, `vacuum`, `exportArchive`, `rootDir` | 오래된 완료 태스크 아카이브, `sync_log` 정리 및 FTS5 optimize + WAL truncate + `VACUUM` |
| `acm_viewer` | `tab`, `status`, `query`, `readOnly`, `rootDir` | IDE 사이드 패널/사이드바에 MCP App UI(`ui://acm/viewer.html`) 표시 (비-UI 클라이언트 텍스트 폴백) |
| `acm_viewer_data` | `action` (필수), `tab`, `status`, `query`, `kind`, `idOrCode`, `limit`, `payload`, `rootDir` | `acm_viewer` UI 내부의 실시간 조회·태스크 조작·정리를 처리하는 앱 전용 브리지 (`visibility: ['app']`) |
| `acm_cloud_sync` | `action`, `strategy`, `dryRun`, `includeCustomConfig`, `applyRootRules`, `force`, `rootDir` | 온라인 동기화 상태·원격 프로젝트 목록 조회, 푸시, 풀 실행 (`github-vault` / `local-folder`) |

<br/>

---

<br/>

<h2 id="cli-reference">8. CLI 전체 레퍼런스</h2>

모든 DB 명령어는 `--json` 출력과 셸 따옴표 오류를 피할 수 있는 `--stdin` JSON 입력을 지원합니다.

```bash
# 자주 쓰는 핵심 명령어
npx agent-context-memory status                               # 작업별 변경 파일 미리보기 (비-Git: 메모리 뷰어)
npx agent-context-memory commit                               # [Ready] 작업을 개별 커밋 후 자동 아카이브
npx agent-context-memory pull                                 # 안전한 원격 3-Way 하이브리드 병합
npx agent-context-memory audit                                # 푸시 전 임시 파일·DB 유출·충돌 마커 점검

npx agent-context-memory task list                            # 활성 태스크 및 Task Hygiene 정리 제안 조회
npx agent-context-memory task add "OAuth 인증 구현" --status=in_progress --owner=agent-1
npx agent-context-memory task delete K7M2 --yes               # 대기·보류·완료만 삭제 가능 (코드/Git 미원복)
npx agent-context-memory search "원자 커밋" --budget=1500 --json
```

<br/>

<details>
<summary><strong>8.1 기본 및 Git 워크플로 명령어 (<code>init</code>, <code>update</code>, <code>uninstall</code>, <code>status</code>, <code>commit</code>, <code>pull</code>, <code>resolve</code>, <code>audit</code>)</strong></summary>

<br/>

```bash
# 템플릿 설치 및 초기화
npx agent-context-memory init [경로] [옵션]

# 사용자 데이터 및 [보존] 파일을 유지한 채 호스트 런타임(.agents/acm/runtime/) 비파괴 업그레이드
# (구 scripts/acm/·package.json 스크립트·미수정 규칙 블록 자동 이관 및 기존 Antigravity 플러그인 갱신 포함;
#  npm postinstall 시에도 런타임을 자동 갱신하되, 구버전 package.json 이관은 명시적 `acm update` 시에만 수행)
npx agent-context-memory update [경로] [--force]

# 백업 생성 후 ACM 파일만 안전하게 제거 (별칭: remove)
npx agent-context-memory uninstall [경로] [옵션]
npx -y agent-context-memory uninstall --non-interactive --backup-target=local

# Git 설치 여부 및 저장소 상태 진단
npx agent-context-memory check-git

# 작업별 파일 묶음 및 1줄 요약 미리보기
npx agent-context-memory status
npx agent-context-memory status --compact

# [커밋 대기]/[Ready] 작업 개별 원자 커밋 (순번, 전체 ID, 앞 3~5글자 지원)
npx agent-context-memory commit
npx agent-context-memory commit --commit=K7M2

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
<summary><strong>8.2 로컬 DB 명령어 (<code>id</code>, <code>task</code>, <code>pattern</code>, <code>adr</code>, <code>search</code>, <code>--stdin</code>)</strong></summary>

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
npx agent-context-memory task complete K7M2 --sha=a1b2c3d
npx agent-context-memory task delete K7M2 --yes
npx agent-context-memory task lease K7M2 --owner=agent-1 --ttl=600
npx agent-context-memory task lease K7M2 --owner=agent-1 --release

# --stdin JSON 파이프 입력 (따옴표 충돌 방지)
echo '{"title":"Windows 경로 정규화","status":"in_progress","targets":["scripts/acm/"]}' | \
  npx agent-context-memory task add --stdin --json

# 패턴 및 ADR 관리
npx agent-context-memory pattern list --category="git" --include-superseded
npx agent-context-memory pattern show M3N8
npx agent-context-memory pattern add "Git Pager 프리징 해결" \
  --category="git" --summary="자식 프로세스에 GIT_PAGER=cat 강제" \
  --symptom="긴 git diff에서 하위 프로세스 정지" --solution="env에 GIT_PAGER=cat 전달" \
  --file="scripts/acm/group-status.cjs" --tag="git,pager" --supersedes=P-M3N8Q2

npx agent-context-memory adr list --limit=20
npx agent-context-memory adr show R9A4
npx agent-context-memory adr add "로컬 SQLite 도입" \
  --date=2026-11-30 --summary="내장 node:sqlite + FTS5를 단일 정본으로 채택" \
  --task=TSK-K7M29A --area="scripts/acm/storage/" --branch=main

# 토큰 예산 기반 FTS5 BM25 전문 검색
npx agent-context-memory search "원자 커밋" --kind=all --limit=10 --budget=1500 --json
```

</details>

<details>
<summary><strong>8.3 유지보수, 보존 정책, 마이그레이션, 내보내기 &amp; 팀 동기화 (<code>compact</code>, <code>config</code>, <code>stats</code>, <code>sync</code>)</strong></summary>

<br/>

```bash
# 오래된 기록 정리 (Task Hygiene 정리 제안 포함)
npx agent-context-memory compact --dry-run
npx agent-context-memory compact --days=90 --sync-log-max=100 --export-archive
npx agent-context-memory compact --no-vacuum

# 보존 정책 및 투영 설정 조회·변경 (.agents/acm/config.json)
npx agent-context-memory config show
npx agent-context-memory config get retention.doneTaskFtsDays
npx agent-context-memory config set storage.markdownProjection true
# 변경 가능 키: retention.doneTaskFtsDays, retention.doneTaskProjectionLimit,
# retention.syncLogMaxRows, retention.stalePatternDays, retention.tombstoneRetentionDays,
# storage.markdownProjection, viewer.autoRefreshIntervalSec, online.includeCustomConfig, online.autoScrub, online.projectId

# 저장소 레코드 수, 스키마 버전, DB 크기 및 보존 정책 확인
npx agent-context-memory stats --json

# 저장소 전환 및 스냅샷 내보내기/가져오기
npx agent-context-memory migrate --to=sqlite --dry-run
npx agent-context-memory migrate --to=markdown
npx agent-context-memory export --format=md --out=.agents/acm/exported-md
npx agent-context-memory export --format=json --out=.agents/acm/backup.json --include-deleted
npx agent-context-memory export --format=html --out=.agents/acm/viewer-snapshot.html
npx agent-context-memory import .agents/acm/backup.json --strategy=merge   # merge | skip | replace

# 격리된 Git orphan 브랜치('acm-memory') 기반 팀 동기화
# GIT_INDEX_FILE 격리 병합 + 아웃바운드 Secret Scrubber 자동 적용
npx agent-context-memory sync --status
npx agent-context-memory sync --pull
npx agent-context-memory sync --push --dry-run
npx agent-context-memory sync --branch=acm-memory --remote=origin
npx agent-context-memory sync --push --no-scrub   # Secret Scrubber 비활성화 (비권장)
```

> [!NOTE]
> `acm sync`는 공용 저장소에 의도치 않게 `acm-memory` 브랜치가 생성되는 것을 막기 위해 `acm:commit`·`acm:pull`과 자동 연동되지 않는 **수동 실행** 기능입니다. 진행 중인 개인 태스크(`todo`/`in_progress`/`ready`)와 `local` 스코프 항목은 제외되며, 공유 패턴·ADR·완료 태스크만 동기화됩니다.
>
> **팀 협업 권장 실행 시점**:
> - 작업 시작 전 (`acm:pull` 직후): `npx agent-context-memory sync --pull` (팀원의 최신 패턴·ADR 반영)
> - 작업 커밋/푸시 직후: `npx agent-context-memory sync --push` (완료 태스크 및 새 패턴·ADR 공유)

</details>

<details>
<summary><strong>8.4 온라인 클라우드 동기화 명령어 (<code>cloud setup</code>, <code>status</code>, <code>list</code>, <code>push</code>, <code>pull</code>, <code>unlink</code>, <code>logout</code>)</strong></summary>

<br/>

```bash
# 대화형 설정 (github-vault / local-folder 선택, 프로젝트 슬롯, 커스텀 설정, 마스킹)
npx agent-context-memory cloud setup

# 비대화형 설정 예시
npx agent-context-memory cloud setup --provider=github-vault --repo=owner/acm-memory-vault --non-interactive
npx agent-context-memory cloud setup --provider=local-folder --folder="C:/Users/me/OneDrive/acm-vault" --project-id=my-app --non-interactive

# 동기화 리비전·연결 상태 확인 및 원격 프로젝트 슬롯 조회
npx agent-context-memory cloud status --json
npx agent-context-memory cloud list

# 푸시 (기본: 원격 변경을 먼저 병합 후 업로드, Secret Scrubber 자동 적용)
npx agent-context-memory cloud push --dry-run
npx agent-context-memory cloud push --include-custom-config

# 풀 (적용 전 .acm-backup-cloud-*.zip 자동 백업 생성)
npx agent-context-memory cloud pull --strategy=merge
npx agent-context-memory cloud pull --strategy=replace --apply-root-rules

# 현재 프로젝트 클라우드 연결 해제 또는 저장된 ~/.acm/credentials.json 토큰 삭제
npx agent-context-memory cloud unlink
npx agent-context-memory cloud logout --provider=github-vault
```

| 옵션 | 하위 명령어 | 설명 |
| :--- | :--- | :--- |
| `--provider=<github-vault\|local-folder>` | `setup`, `list`, `logout` | 대상 온라인 동기화 제공자 |
| `--repo=<owner/repo>`, `--branch=<name>` | `setup`, `list` | Private GitHub 저장소(기본 `<user>/acm-memory-vault`) 및 브랜치(기본 `main`) |
| `--token=<pat>`, `--no-create-repo` | `setup`, `list` | GitHub PAT(`~/.acm/credentials.json`에만 저장) / 미존재 시 저장소 자동 생성 생략 |
| `--folder=<path>` | `setup`, `list` | 로컬 OneDrive / Google Drive / iCloud / Dropbox 폴더 경로 |
| `--project-id=<id>` | `setup` | 자동 도출된 프로젝트 식별자(`projectId`) 직접 지정 |
| `--include-custom-config` / `--no-custom-config` | `setup`, `push` | 기본 템플릿 외 커스텀 규칙·스킬·에이전트 포함 여부 (기본: 미포함) |
| `--no-scrub` | `setup`, `push` | 업로드 전 Secret Scrubber 마스킹 비활성화 (기본: 활성) |
| `--strategy=<merge\|replace>` | `pull` | 레코드 단위 LWW 병합(기본) 또는 로컬 기록을 원격으로 덮어쓰기 |
| `--apply-root-rules`, `--no-backup` | `pull` | Git 추적 루트 규칙 파일 덮어쓰기 허용 / Pull 전 `.acm-backup-cloud-*.zip` 생략 |
| `--force` | `push` | 원격 변경 선병합 없이 원격 스냅샷 강제 덮어쓰기 |
| `--dry-run`, `--non-interactive`, `--json` | 전체 | 실제 쓰기 없이 미리보기 / 프롬프트 생략 / JSON 형식 출력 |

</details>

<details>
<summary><strong>8.5 <code>package.json</code>에 추가되는 단축 스크립트 (11종)</strong></summary>

<br/>

```bash
npm run acm -- stats        # 로컬 DB/메모리 CLI 실행 (id, task, pattern, adr, search, compact, config, stats, sync)
npm run acm -- task list    # 현재 작업 기억 태스크 목록 확인
npm run acm:mcp             # stdio JSON-RPC 2.0 MCP 서버 실행
npm run acm:view            # 터미널 뷰어 실행 (정적 출력 또는 -i 대화형 TUI + 폴백)
npm run acm:ui              # 일회성 로컬 루프백 브라우저 뷰어 실행
npm run acm:status          # 작업별 파일 묶음과 커밋 메시지 미리보기 (--dry-run)
npm run acm:summary         # AI 에이전트가 토큰을 아끼기 위해 읽는 1줄 요약 (--compact)
npm run acm:commit          # 커밋 대기 작업을 차례로 커밋하고 완료 목록으로 이동 (--all)
npm run acm:pull            # 원격 변경 사항 안전하게 가져오기 (3-Way 병합)
npm run acm:resolve         # 충돌 해결 확인 및 병합 커밋 마무리
npm run acm:audit-push      # 푸시 전 임시 파일, DB 유출, 충돌 마커 점검
npm run acm:cloud           # 온라인 멀티 PC 동기화 CLI 실행 (setup, status, list, push, pull, unlink, logout)
```

</details>

<br/>

---

<br/>

<h2 id="why-acm">9. 왜 ACM을 쓰나요? &amp; 기존 방식과의 비교</h2>

- **세션을 잇고 토큰을 아낍니다**: 활성 작업은 5KB 이하로 유지하고, `acm search` (FTS5 BM25)와 35줄 `ADR Index Map`으로 필요한 조각만 토큰 예산 안에서 불러옵니다.

- **컨텍스트 전환 없이 바로 확인·조작합니다**: IDE 사이드 패널(`acm_viewer`), 로컬 브라우저(`acm ui`), 터미널(`acm view`)에서 작업·패턴·ADR을 즉시 살펴보고 관리합니다.

- **`git add .` 대신 작업 단위로 깨끗하게 커밋합니다**: `.agents/acm/runtime/group-status.cjs`가 충돌 마커(`git diff --cached --check`)를 점검한 뒤 `[커밋 대기]`/`[Ready]` 작업만 개별 커밋하고 SHA와 함께 아카이브합니다.

- **성급한 "완료"와 위험한 삭제를 방지합니다**: 테스트와 명시적 커밋 지시 전에는 `[Ready]`에 머물며, Task Hygiene가 `in_progress`/`ready` 삭제를 차단하고 코드·Git 미원복을 보장합니다.

- **충돌 없는 단축 ID와 비파괴 제거를 제공합니다**: 6자리 ID(`TSK-K7M29A`, `P-M3N8Q2`, `LOG-R9A4C1`)로 다중 환경 충돌을 없애고 예시 샘플(`TSK-SAMPLE`, `P-00`, `LOG-00`)을 분리하며, `.agents/acm/meta.json` (v2) 기반으로 백업 후 ACM 파일만 정확히 제거합니다.

<br/>

| 비교 항목 | 기존 방식 | Agent Context Memory (ACM) |
| :--- | :--- | :--- |
| **세션 연결** | 채팅을 새로 열면 맥락이 끊김 | 진행 작업·패턴·설계 이유를 로컬 SQLite/Markdown에 저장해 다음 세션으로 이어짐 |
| **가시성 & UI** | 원시 Markdown이나 DB 파일을 직접 탐색 | 4채널 뷰어: IDE MCP App 사이드 패널, 로컬 브라우저 UI, 터미널 뷰어, HTML 스냅샷 |
| **토큰 사용량** | 매번 긴 문서나 대화 전체를 다시 읽힘 | 짧은 핵심 규칙 + 토큰 예산 기반 FTS5 검색으로 꼭 필요한 레코드만 불러옴 |
| **작업 정리** | 커밋 후 할 일 목록 정리를 자주 깜빡함 | `npm run acm:commit` 한 번으로 커밋 해시 기록과 완료 이동을 자동 처리 |
| **커밋 깔끔함** | `git add .`로 여러 작업 파일이 뒤섞임 | 충돌 마커 점검 후 `[커밋 대기]`/`[Ready]` 작업만 작업별로 분리 커밋 |
| **안전한 정리** | 수동 삭제 시 진행 중 작업이나 기존 규칙 손실 위험 | Task Hygiene 상태 보호 + 매니페스트 기반 `uninstall` 백업 및 ACM 파일만 선별 제거 |
| **Git 없는 폴더** | Git 전용 스크립트가 오류를 내며 멈춤 | 비-Git 환경을 자동 감지해 메모리 뷰어와 사용자 확인 기반 아카이브로 정상 동작 |
| **모노레포 &amp; 저장소 격리** | 호스트 `scripts/`가 오염되거나 상위 `.git` 하위 패키지에서 실패 | `.agents/acm/runtime/`에 런타임을 격리하고 상위 `.git` 모노레포 하위 디렉터리에서도 정상 커밋·감사를 지원 |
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
├── bin/                        # 통합 CLI 진입점 (agent-context-memory.js)
├── docs/                       # 아키텍처 분석 및 다크/라이트 SVG 시각 에셋 (docs/assets/)
├── scripts/acm/                # 실행 스크립트, 설치/제거기, 다국어, DB CLI, MCP, 뷰어, 클라우드, 스토리지 모듈
│   ├── i18n.cjs                # 외부 패키지 없는 영/한 메시지 처리기
│   ├── locales/                # en.cjs (기본) 및 ko.cjs 문구 파일
│   ├── acm-manifest.cjs        # 비파괴 설치/제거용 Manifest v2 자산 목록
│   ├── agent-profiles.cjs      # 에이전트 프로파일 자동 탐색 및 진입 규칙 파일 선택
│   ├── rule-composer.cjs       # 설치 설정 기반 모듈러 거버넌스 규칙·포인터 동적 조합기
│   ├── acm-db-cli.cjs          # DB CLI (id, task, pattern, adr, search, migrate, export, import, sync, compact, config, stats)
│   ├── cloud-cli.cjs           # 온라인 멀티 PC 동기화 CLI (`acm cloud`)
│   ├── cloud/                  # 자격증명 격리, 프로젝트 식별, LWW 병합, 번들/체크섬 엔진, github-vault & local-folder 제공자
│   ├── mcp-server.cjs          # stdio JSON-RPC 2.0 MCP 서버 (14개 도구 + ui://acm/viewer.html)
│   ├── ide-plugin-sync.cjs     # 멀티 IDE MCP 설정 & Antigravity 플러그인 비파괴 동기화 (`acm mcp --sync-plugin`)
│   ├── cli-viewer.cjs          # 터미널 정적 / 대화형 TUI 뷰어 (`acm view`)
│   ├── ui-viewer.cjs           # 일회성 로컬 루프백 HTTP 뷰어 서버 (`acm ui`)
│   ├── viewer/                 # 공용 Read-Model, HTML 템플릿 및 오프라인 Preact UI 번들
│   └── storage/                # MemoryStore, node:sqlite FTS5, Task Hygiene, workspace-registry, Markdown 브리지, Git 동기화, Secret Scrubber
├── viewer-src/                 # 오프라인 번들로 빌드되는 Preact + Lucide + Marked 뷰어 소스
├── tests/                      # Git, 비-Git, SQLite, DB CLI, 뷰어, 동기화, 클라우드 동기화, MCP 자동 테스트
├── README.md                   # 영문 안내서 (기본)
├── README.ko.md                # 국문 안내서
└── LICENSE                     # MIT 라이선스
```

[MIT License](LICENSE)로 공개되어 있습니다. 개인 프로젝트나 팀 프로젝트 어디서든 자유롭게 사용하고 수정할 수 있습니다.

- **Author**: Rock Beider
- **Repository**: [https://github.com/rockbeider/agent-context-memory](https://github.com/rockbeider/agent-context-memory)
