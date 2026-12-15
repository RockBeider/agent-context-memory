---
title: Agent Context Memory (ACM)
---

# Agent Context Memory (ACM)

**Local-first context memory for AI coding agents.**

[Source code](https://github.com/rockbeider/agent-context-memory) &bull; [npm](https://www.npmjs.com/package/agent-context-memory) &bull; [Privacy Policy](https://rockbeider.github.io/agent-context-memory/privacy/) &bull; [Terms of Service](https://rockbeider.github.io/agent-context-memory/terms/) &bull; [한국어](#korean)

Agent Context Memory (ACM) is a free, open-source developer tool (MIT License) that gives AI coding agents such as Claude Code, Cursor, Windsurf, Codex, Copilot and Antigravity IDE a durable, project-scoped memory. Instead of pasting long chat transcripts into every new session, ACM keeps your active tasks, learned patterns and architecture decision records (ADRs) in a small local SQLite database and surfaces only what is relevant.

ACM is distributed as a command-line tool and MCP server (`agent-context-memory` on npm) and as the **ACM Memory Viewer** editor extension. It runs entirely on your own computer. There is no ACM account and no ACM server.

## What ACM does

- **Task memory**: tracks work items (`TSK-XXXXXX`) through `todo`, `in_progress`, `ready` and `done`, and creates one Git commit per finished task.
- **Pattern and decision memory**: stores reusable solutions (`P-XXXXXX`) and architecture decisions (`LOG-XXXXXX`) with full-text search.
- **Agent rules**: installs compact governance rules so agents follow the same workflow in every session.
- **Viewer**: browse and edit memory in a terminal UI, a local web page, or the editor extension.
- **Optional cloud sync**: copy a project's memory between your own computers.

## Google Drive sync (optional)

Google Drive is one of the optional sync destinations. It is off by default and is enabled only when you run:

```bash
acm cloud setup --provider=google-drive
```

When enabled, ACM signs in with Google OAuth and requests a single scope, `https://www.googleapis.com/auth/drive.appdata`. This lets ACM read and write **only its own files** in the hidden application data folder of your Google Drive. ACM cannot see or change any of your other Drive files. Your data moves only between your computer and your own Google account; it is never sent to the developer or to third parties. See the [Privacy Policy](https://rockbeider.github.io/agent-context-memory/privacy/) for details.

You can stop at any time with `acm cloud logout --provider=google-drive`, or revoke access at [myaccount.google.com/permissions](https://myaccount.google.com/permissions).

## Getting started

Requires Node.js 22.13.0 or later.

```bash
npx -y agent-context-memory init
```

Full documentation is in the [README](https://github.com/rockbeider/agent-context-memory#readme).

## Contact

Questions, bug reports and data requests: [GitHub Issues](https://github.com/rockbeider/agent-context-memory/issues).

---

<h2 id="korean">한국어 안내</h2>

**Agent Context Memory(ACM)**는 Claude Code, Cursor, Windsurf, Codex, Copilot, Antigravity IDE 같은 AI 코딩 에이전트에 프로젝트 단위의 지속 메모리를 제공하는 무료 오픈소스 개발 도구입니다(MIT 라이선스). 진행 중인 태스크, 재사용 패턴, 아키텍처 결정 기록(ADR)을 로컬 SQLite 데이터베이스에 저장하고, 새 세션마다 필요한 정보만 골라서 보여 줍니다.

ACM은 npm 패키지(`agent-context-memory`)로 배포되는 CLI·MCP 서버와 에디터 확장 **ACM Memory Viewer**로 구성되며, 사용자의 PC에서만 동작합니다. 별도의 ACM 계정이나 ACM 서버는 없습니다.

- **태스크 메모리**: 작업 항목(`TSK-XXXXXX`)의 상태를 추적하고 완료된 태스크마다 Git 커밋을 생성합니다.
- **패턴·결정 메모리**: 재사용 패턴(`P-XXXXXX`)과 아키텍처 결정(`LOG-XXXXXX`)을 전문 검색할 수 있게 저장합니다.
- **에이전트 규칙**: 에이전트가 매 세션 같은 작업 절차를 따르도록 간결한 거버넌스 규칙을 설치합니다.
- **뷰어**: 터미널 UI, 로컬 웹 페이지, 에디터 확장에서 메모리를 조회·편집합니다.
- **선택적 클라우드 동기화**: 사용자의 여러 PC 사이에서 프로젝트 메모리를 옮깁니다.

**Google Drive 동기화(선택)**: 기본으로 꺼져 있으며 `acm cloud setup --provider=google-drive`를 실행한 경우에만 켜집니다. 켜면 `drive.appdata` 권한 하나만 요청하며, Drive의 숨김 앱 데이터 폴더 안에 있는 ACM 자체 파일만 읽고 씁니다. 사용자의 다른 Drive 파일은 보거나 변경할 수 없고, 데이터는 사용자의 PC와 사용자 본인의 Google 계정 사이에서만 오갑니다. 자세한 내용은 [개인정보처리방침](https://rockbeider.github.io/agent-context-memory/privacy/#korean-summary)과 [서비스 약관](https://rockbeider.github.io/agent-context-memory/terms/#korean-summary)을 참고하세요.

시작하기(Node.js 22.13.0 이상): `npx -y agent-context-memory init`

문의: [GitHub Issues](https://github.com/rockbeider/agent-context-memory/issues)
