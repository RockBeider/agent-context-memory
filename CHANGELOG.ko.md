# 변경 내역

Agent Context Memory의 주요 변경 사항을 버전별로 정리한 문서입니다.
형식은 [Keep a Changelog](https://keepachangelog.com/ko/1.1.0/)를 따르며, 버전 번호는 [유의적 버전](https://semver.org/lang/ko/) 규칙을 따릅니다.

영문판: [CHANGELOG.md](CHANGELOG.md)

## [Unreleased]

## [0.9.1] - 2026-12-30

### 수정

- Git이 설치돼 있어도 Git 저장소가 아닌 폴더에서 `acm init`을 실행하면 "Git 미설치 환경"이라고 안내하던 문제를 고쳤습니다. 이제 저장소가 아니라고 알리고 `git init`을 안내합니다.
- 에이전트 샌드박스처럼 Git은 설치돼 있지만 실행이 막힌 환경에서 `acm init`과 `acm check-git`이 Git을 설치하라고 안내하던 문제를 고쳤습니다. 이제 Git 실행이 거부되었다고 알리고, 샌드박스 밖에서 `acm init`을 다시 실행하도록 안내합니다.

## [0.9.0] - 2026-12-30

기존 프로젝트에서는 `acm update`를 실행해야 새 거버넌스 규칙과 세션 hook이 적용됩니다.

### 호환성 변경

- **커밋 없이 완료하려면 승인이 필요합니다**: `acm task complete`와 MCP `acm_task_complete`에 `--approved`와 `--reason="..."`(MCP는 `approved: true`와 `reason`)을 지정해야 합니다. 서브태스크가 모두 완료된 상위 태스크는 `--approved`만 있으면 됩니다. `--sha`로 완료하려면 태스크가 목적·수행결과·대상영역을 갖춘 `ready` 상태이고, 커밋이 저장소에 실제로 있어야 합니다.
- **일반 수정으로는 `done`을 지정할 수 없습니다**: `acm task add`, `acm task update --status=done`, MCP `acm_task_upsert`가 거부합니다. `acm commit`이나 `acm task complete`를 사용하세요.
- **끝나지 않은 서브태스크가 있는 상위 태스크는 커밋하거나 완료할 수 없습니다**: 서브태스크를 먼저 끝내거나 `--parent=none`으로 분리하세요. `acm commit --all`은 함께 커밋할 서브태스크를 상위 태스크보다 먼저 커밋합니다.
- **`acm commit`은 `ready` 태스크에 속한 파일만 커밋합니다**: 태스크에 연결되지 않은 변경 파일은 더 이상 그룹 번호로 커밋할 수 없습니다. 태스크의 대상영역에 추가하거나 Git으로 직접 커밋하세요.
- **MCP `acm_search`가 기본으로 요약을 반환합니다**: 전체 기록이 필요하면 `detail: "full"`을 지정하세요. `tokenBudget`과 CLI `--budget`은 이제 응답 전체에 적용되며, 들어가지 못한 결과는 건수로 알려 줍니다. CLI `--json`은 `--detail=summary`를 붙이지 않으면 지금처럼 전체 기록을 출력합니다.
- **`acm commit --json`이 실제로 커밋합니다**: 대상을 지정하지 않으면 `acm commit`처럼 `ready` 태스크를 모두 커밋합니다. 이전에는 옵션을 무시하고 상태만 출력했습니다. 커밋, 미리보기, 오류 결과를 JSON 하나로 출력하며 모르는 인자는 거부합니다. 미리 보려면 `acm commit --dry-run --json`을 쓰세요.

### 추가

- **에이전트 세션과 태스크 연결** (SQLite): `acm init`과 `acm update`가 Claude Code, Codex, Gemini CLI, VS Code Chat 중 감지한 에이전트에 세션 hook을 추가합니다. 에이전트가 태스크를 `in_progress`로 바꾸면 세션이 그 태스크에 연결됩니다. 태스크 카드에는 최근 에이전트와 활동 시각이 표시되고, 상세의 **연결된 세션**에서 세션을 재개할 수 있습니다. VS Code에서는 **세션 열기**를 누르면 CLI가 PATH에 없어도 Claude Code나 Codex 확장에서 기존 대화를 엽니다. VS Code 뷰어에서 시작한 세션은 프롬프트에 든 일회용 토큰으로 연결됩니다. 세션 정보는 이 PC에만 저장하며 동기화하지 않습니다.
- **세션 파일 이력** (SQLite): 연결된 세션이 생성·수정·삭제한 파일을 태스크 상세에 확정과 추정으로 구분해 표시하고, 대상영역 후보를 제안합니다. 파일 내용은 저장하지 않습니다.
- **세션 hook만 설치·제거** (`acm hook install`, `acm hook uninstall`): 규칙 파일과 템플릿은 건드리지 않습니다. `--agent`, `--dry-run`, `--json`을 지원하며 직접 수정한 등록은 바꾸지 않습니다. Codex는 승인하지 않은 hook을 알림 없이 건너뛰므로, `acm init`, `acm update`, `acm hook install`이 승인 상태와 승인 방법을 알려 줍니다.
- **공유 파일을 태스크별로 나눠 커밋** (SQLite): 여러 태스크가 같은 파일을 고쳤으면 `acm commit`이 세션 파일 이력을 바탕으로 해당 태스크의 변경만 커밋하고 나머지는 작업 트리에 남깁니다. 끝나지 않은 태스크 여러 개가 같은 경로를 대상으로 하면 더 이상 파일 전체를 한 태스크로 커밋하지 않습니다. 안전하게 나눌 수 없으면 커밋을 보류하고 줄 위치, 바뀐 내용, 기록된 태스크, 사유를 표시합니다.
  - 보류된 변경은 확인한 뒤 표시된 `--approve=<코드>`로 커밋하거나, 겹치는 두 태스크를 `--with=TSK-Y`로 묶어 한 커밋으로 처리할 수 있습니다.
  - 상대 태스크가 아직 진행 중이면 `--with=TSK-Y`는 먼저 끝난 태스크를 상대의 커밋에 함께 넣도록 등록합니다. `--with=none`으로 해제합니다.
  - 뷰어의 커밋 창에서도 같은 작업을 할 수 있습니다.
- **인수인계 체크포인트와 다른 에이전트로 이어받기** (SQLite): 에이전트가 `acm task checkpoint`나 MCP `acm_task_checkpoint`로 요구 사항, 결정, 실패, 남은 일, 다음 할 일을 태스크별로 저장합니다. `acm task handoff`와 뷰어의 **다른 에이전트로 이어받기**는 최신 체크포인트로 프롬프트를 만들고, 그 뒤 브랜치·커밋·파일이 바뀌었으면 알려 줍니다.
- **연결된 대화 조회와 검색** (`acm task transcript`, MCP `acm_task_transcript`, 뷰어): 요청할 때만 에이전트의 로컬 대화 파일을 페이지 단위로 읽고, 알려진 인증 정보는 가립니다. 파일이 없으면 보관본이나 최신 체크포인트를 보여 줍니다.
- **세션 보관과 공유** (`acm archive`, MCP `acm_session_archive`, 뷰어): 용량과 기간 한도 안에서 압축 사본을 로컬에 보관합니다. `full` 모드를 고르거나 `custom`에서 대화를 선택하지 않으면 대화 원문은 수집하지 않습니다. 공유용 정제 요약도 만들 수 있으며, 외부로 전송하지는 않습니다.
- **연관 기록**: 서로 참조하는 태스크, 패턴, ADR을 양방향으로 연결합니다. 뷰어에서 연관 기록으로 이동했다가 출발한 기록으로 돌아올 수 있습니다. `acm task show`와 `in_progress` 전환 시에도 최대 5건을 안내합니다.
- **서브태스크 순서 변경**: `acm task reorder`, MCP `acm_task_reorder`, 뷰어의 끌어서 놓기로 순서를 바꿀 수 있습니다.
- **완료 태스크를 개별로 아카이브로 이동** (SQLite): 보관 기간을 기다리지 않고 뷰어에서 바로 옮길 수 있습니다. 푸시 대기 중인 태스크는 옮기지 않습니다.
- **VS Code 뷰어에서 실행할 수 있는 에이전트 추가**: Claude Code, VS Code Chat에 더해 Codex, Codex CLI, Gemini CLI로 태스크를 시작할 수 있습니다. 실행 버튼은 마지막에 쓴 에이전트를 열고, 옆의 화살표 메뉴에서 다른 에이전트를 고릅니다. 로컬 Windows에서는 Codex 사이드바를 열고 프롬프트를 채웁니다. CLI 터미널에서는 빈 입력창이 준비되면 프롬프트를 한 번 채우며, 30초 안에 확인하지 못하거나 VS Code 1.93 미만이면 **프롬프트 채우기** 버튼을 사용합니다. 전송은 항상 직접 합니다.
- **모든 뷰어에서 Cloud Sync 사용**: Provider 연결과 로그아웃, 상태와 원격 프로젝트 확인, Push와 병합 Pull 미리보기, 충돌 처리 방식 선택을 지원하며 확인한 뒤 실행합니다.
- **모든 Provider 공통 클라우드 프로필** (`acm cloud profile`): github-vault, google-drive, local-folder에서 이 프로젝트의 메모리를 프로필별로 따로 보관합니다. CLI, MCP(`profile_*` 액션), 뷰어에서 조회, 생성(빈 프로필 또는 `--from` 복제), 복제, 이름 변경, 전환, 초기화, 삭제할 수 있습니다. `push`와 `pull`은 항상 현재 프로필을 대상으로 합니다. 전환하면 로컬 파일을 백업한 뒤 로컬 메모리를 대상 프로필로 **교체**하므로, Push하지 않은 변경은 백업에만 남습니다. github-vault에서는 `acm cloud branch`와 상태를 공유합니다.
- **`acm cloud logout --provider=google-drive --revoke`**: Google 계정의 ACM 접근 권한까지 철회합니다. 같은 Google 계정을 쓰는 모든 PC에서 setup을 다시 실행해야 합니다. 요청이 실패해도 로컬 토큰은 삭제하고, 직접 철회하는 방법을 안내합니다.
- **커밋 유형과 범위 지정**: `acm commit --commit=TSK-X`에 `--type=fix`나 `--scope=scripts`를 붙이면 추정값 대신 사용합니다.
- **패턴·ADR 활용 확인**: `acm stats`와 뷰어에서 패턴과 ADR이 검색 결과에 나온 횟수, 추천된 횟수, 상세를 연 횟수를 확인할 수 있습니다. 항상 0이던 뷰어의 "조회수"를 대체합니다. `acm stats`는 `retention.stalePatternDays`일 동안 열거나 수정하지 않은 패턴도 표시합니다. 횟수는 PC별로 집계하며 동기화하지 않습니다.
- **뷰어 목록 더보기와 ACM 설정**: 목록에 처음에는 `viewer.listInitialSize`건을 표시하고, **더보기**를 누를 때마다 `viewer.listPageSize`건을 추가합니다(기본값은 모두 100건). **더보기 → ACM 설정**에서 자동 갱신, 보기 방식, 정렬, 테마, 표시 건수를 한곳에서 바꿀 수 있습니다.

### 변경

- **조사가 붙은 단어도 검색**: `로그인`으로 `로그인을`을, `DB`로 `DB를`을 찾습니다. 정확히 일치한 결과를 먼저 보여 주며, `dbx` 같은 다른 영문 단어는 나오지 않습니다.
- **클라우드 병합에서 서로 다른 필드의 수정을 모두 보존** (SQLite): 두 PC가 같은 기록을 고쳤으면 한쪽만 바꾼 필드는 모두 유지합니다. 양쪽이 같은 필드를 바꿨으면 최근 수정을 쓰고 버려진 값을 알려 줍니다.
- **Secret Scrubber가 가리는 형식 추가**: JWT, npm·Stripe·GitLab·Google OAuth 시크릿, AWS 시크릿 키, `NPM_TOKEN=...` 같은 대입, 따옴표로 묶은 JSON 키의 값을 가립니다. `${VAR}` 같은 참조는 그대로 둡니다.
- **완료 여부와 커밋 여부를 한 번에 질문**: 에이전트가 두 가지를 한 질문으로 묻도록 거버넌스 규칙을 바꿨습니다. 커밋에 동의하면 해당 태스크만 커밋하고, 답변이 불분명하면 커밋하지 않습니다. 계획은 더 구체적으로 쓰게 하고, 계획·보고 파일 이름은 더 이상 지정하지 않습니다.
- **정리 제안의 정확도 개선**: 제목이 똑같을 때만 완료된 작업과 비교하므로, 태스크 코드를 언급했거나 제목이 비슷하다는 이유로는 제안하지 않습니다. 갱신이 없는 태스크는 `in_progress`는 14일, `todo`와 `paused`는 30일 뒤에 제안합니다. 뷰어 배너는 태스크를 바꾸지 않고 닫을 수 있습니다.
- **뷰어 목록·검색 대상을 전체 기록으로 확대**: 이전에는 목록 200건, 뷰어 검색 50건, 아카이브 검색은 최근 보관 기록 1,000건, 오프라인 HTML 스냅샷은 탭별 1,000건까지만 다뤘습니다. `acm_search`와 `acm view`의 기본 상한은 그대로입니다.
- **뷰어 상세 화면**: 좁은 창에 맞춰 상단 배치가 바뀌고, 이전·다음은 목록 순서대로 이동합니다. 패턴과 ADR에도 생성 일시를 표시하며, VS Code 에디터 탭으로 열어도 보던 화면을 유지합니다.
- **일괄 커밋의 실패를 명확히 안내**: `acm commit --all`은 첫 커밋 전에 모든 태스크를 검사합니다. 중간에 실패하면 그 태스크의 스테이징을 되돌리고 커밋한 태스크, 실패한 태스크, 남은 태스크를 보여 줍니다. `ready`로 바꿀 때 대상영역과 일치하는 Git 변경이 없으면 경고합니다.
- **npm 패키지에 기본 Google OAuth Client 포함**: Google Cloud Client를 직접 만들지 않아도 `acm cloud setup --provider=google-drive`를 사용할 수 있습니다. 직접 지정한 Client(`--client-id` 또는 `ACM_GDRIVE_CLIENT_ID`)가 여전히 우선합니다. Git `dist` 브랜치 설치본은 계속 Client를 직접 지정해야 합니다.

### 수정

- `acm commit --commit=TSK-X`와 `acm commit --all`이 함께 쓴 `--dry-run`을 무시하고 실제로 커밋하던 문제를 고쳤습니다. 이제 대상 태스크, 파일, 커밋 메시지, 보류 사유만 보여 주고 아무것도 바꾸지 않습니다. 종료 코드는 실제 실행과 같습니다. 미리보기에서는 Git 커밋 훅을 실행하지 않습니다.
- `acm commit`이 커밋을 만든 뒤 태스크를 완료로 기록하지 못해도 성공으로 끝나던 문제를 고쳤습니다. 이제 종료 코드 1로 끝나고 복구 명령을 표시하며, `--all`은 그 자리에서 멈춥니다. `acm status`, MCP `acm_status`, 뷰어에서도 알려 줍니다.
- 여러 프로세스가 같은 SQLite 저장소를 동시에 열 때 `database is locked`나 `duplicate column name` 오류로 기록이 저장되지 않던 문제를 고쳤습니다.
- `TSK-CDFZ14`의 `CD`처럼 태스크 코드에 든 글자 때문에 `acm commit`이 커밋 유형을 잘못 정하던 문제를 고쳤습니다.
- 충돌 마커 검사가 공백 문제나 마커처럼 보이는 일반 문자열 때문에 커밋을 막던 문제를 고쳤습니다.
- `acm task complete --sha`, MCP, 뷰어로 완료한 태스크도 `acm commit`으로 커밋한 태스크처럼 푸시할 때까지 `커밋 완료`로 표시합니다.
- Codex `workspace-write` 같은 에이전트 샌드박스에서 `unable to open database file`만 표시하고 실패하던 `acm` 명령이 이제 원인과 해결 방법을 안내합니다. 샌드박스가 Git 실행을 막으면 `acm commit`, `status`, `pull`, `resolve`, `audit`이 Git 저장소가 아니라고 판단하지 않고, 실행이 거부되었다고 알린 뒤 종료 코드 1로 끝납니다.
- `acm status`가 SQLite 프로젝트에서도 `task.md`에 등록하라고 안내하던 문구를 고치고, 없을 수 있는 스크립트 대신 `acm commit`을 안내합니다.
- 비교할 원격 브랜치가 없는데도 `acm audit-push`가 이미 최신 상태라고 표시하던 문제를 고쳤습니다.
- Markdown 저장소를 다시 읽어도 `task.md`의 태스크 순서를 유지합니다. 목록과 일괄 커밋의 순서가 실행할 때마다 바뀌던 문제를 고쳤습니다.
- `acm help`의 클라우드 Provider 목록에 빠져 있던 `google-drive`를 추가했습니다.

## [0.8.0] - 2026-12-18

### 추가

- **Google Drive 클라우드 Provider**(`acm cloud setup --provider=google-drive`): Google Drive의 숨김 `appDataFolder`로 메모리와 설정을 동기화합니다. 브라우저 로그인(OAuth PKCE)으로 인증하고 `drive.appdata` 권한만 요청하므로 ACM은 Drive의 다른 파일을 볼 수 없습니다. OAuth 데스크톱 Client는 `ACM_GDRIVE_CLIENT_ID` / `ACM_GDRIVE_CLIENT_SECRET` 또는 `--client-id` / `--client-secret`으로 직접 지정하며, `--no-browser`를 쓰면 브라우저 대신 로그인 URL을 출력합니다. Client가 설정되지 않으면 setup은 `--dry-run`을 포함해 `GDRIVE_CLIENT_MISSING` 오류로 중단됩니다. refresh token은 `~/.acm/credentials.json`에만 저장합니다. Client 발급 방법은 README를 참고하고, OAuth 앱은 프로덕션으로 게시하십시오. 테스트 모드에서는 Google이 7일 후 로그인을 만료시킵니다.
- MCP `acm_cloud_sync` 설명과 에이전트 규칙 파일의 클라우드 동기화 규칙에 `github-vault`, `local-folder`와 함께 `google-drive`를 표시합니다.
- **커밋 완료(푸시 대기) 표시**: 원격이 있는 저장소에서 `acm commit`한 태스크를 `커밋 완료`로 표시하고, 커밋이 원격 추적 브랜치에 반영되면 다음 `acm status`, MCP `acm_status`, 뷰어 조회 때 `완료`로 바꿉니다. 뷰어의 커밋 SHA 링크는 푸시가 확인된 뒤에만 연결합니다. rebase·amend로 바뀐 SHA는 커밋 제목의 `[TSK-XXXXXX]` 태그로 찾아 갱신합니다. 뷰어에 `커밋 완료` 필터를, CLI에 `acm task list --status=unpushed`와 `acm task pushed <코드>`를 추가했습니다. 저장 상태값은 `done` 그대로이므로 이전 버전과 호환됩니다.
- **VS Code 확장: 뷰 제목줄 새 작업 아이콘**: 사이드바 뷰 제목줄 맨 앞에 `+` 아이콘(`ACM: New ACM Task`)을 추가했습니다. Claude Code가 열리는 위치에서 새 작업 창을 엽니다. `claudeCode.preferredLocation`이 `sidebar`면 사이드바, `panel`이면 에디터 탭(없으면 새로 엶)에서 열고, Claude Code가 없거나 설정을 알 수 없으면 에디터 탭이 열려 있을 때 그 탭, 아니면 사이드바에서 엽니다. 신뢰하지 않는 워크스페이스에서는 아이콘을 표시하지 않습니다. 사이드바 웹뷰 안의 새 작업 버튼은 제거했고, 다른 뷰어 화면에서는 좁은 폭일 때 아이콘 버튼으로 표시합니다.
- **VS Code 확장: 에이전트 새 세션으로 태스크 진행**: 태스크 상세 화면에 실행 프롬프트를 채운 새 세션을 여는 버튼을 추가했습니다. **Claude Code**는 `claudeCode.preferredLocation`이 `sidebar`면 Claude Code 사이드바에서, 아니면 `<uriScheme>://anthropic.claude-code/open` 링크로 에디터 탭에서 열고, **VS Code 기본 채팅**(GitHub Copilot Chat 에이전트 모드)은 VS Code에서만 엽니다. 프롬프트는 자동 전송되지 않으므로 검토한 뒤 직접 전송합니다. Claude Code가 설치되어 있지 않으면 버튼이 비활성화되고, VS Code 기본 채팅은 AI 기능이 켜진 VS Code에서만 표시되며, 신뢰하지 않는 워크스페이스에서는 둘 다 쓸 수 없습니다. 세션을 열지 못하면 프롬프트를 클립보드에 복사합니다. 선택한 경로, `claudeCode.preferredLocation` 값, 대체 경로를 쓴 이유는 **ACM Memory** 출력 채널에 기록합니다(프롬프트 본문은 기록하지 않음).
- **Cloud 차이 비교와 선택 병합**: `acm cloud diff`로 로컬과 원격의 메모리 레코드, 공유 설정 키, 커스텀 설정 파일 차이를 확인합니다. 대화형 터미널에서 `acm cloud push`와 `acm cloud pull`(merge)은 먼저 차이를 보여주고 모두 로컬, 모두 원격, 최근 수정 우선, 항목별 선택 중에서 고르게 하며, 권장 쪽은 push=로컬, pull=원격입니다. 한쪽에만 있는 레코드는 항상 합칩니다. 터미널이 없으면 `--prefer=<newer|local|remote>`로 정하고(기본 `newer`: 레코드는 최근 수정, 설정·파일은 push=로컬 / pull=원격), `--dry-run`은 차이를 출력합니다. MCP `acm_cloud_sync`에 `diff` 액션과 push/pull용 `prefer`, 항목별 `choices`를 추가했습니다.
- **github-vault 브랜치 프로필**(`acm cloud branch`): 금고 저장소의 브랜치로 여러 프로필을 둡니다. `create`는 현재 브랜치를 복제하거나 `--empty`로 시작하며, 이름은 직접 입력하지 않고 고유한 `<projectId>--<6자 코드>`로 자동 발급합니다. `switch`는 백업한 뒤 로컬 메모리를 해당 브랜치 슬롯으로 교체하고(슬롯이 아직 없으면 로컬 유지), `reset`은 이 프로젝트 슬롯만 지우거나 `--all`로 브랜치 전체를 빈 초기 커밋으로 되돌리며, `delete`는 현재·기본 브랜치를 제외한 브랜치를 삭제합니다. `list`는 기본·현재 브랜치와 이 프로젝트의 프로필을 보여주고(`--all`로 전체), `switch`/`delete`에서 이름을 생략하면 목록에서 고릅니다. 데이터를 바꾸는 작업은 확인을 거치며 비대화형에서는 `--yes`가 필요합니다. MCP `acm_cloud_sync`에 `branch_list`, `branch_create`, `branch_switch`, `branch_reset`, `branch_delete`를 추가했고, 데이터를 바꾸는 액션은 `confirm: true`가 필요합니다.
- **뷰어 정렬 기준**: 태스크·패턴 목록을 최종 변경 일시 또는 생성 일시로 정렬하고, 카드에 해당 일시를 표시합니다. 검색 결과는 관련도 순서를 유지합니다.
- **뷰어 커밋 링크**: 태스크 상세의 커밋 SHA를 누르면 GitHub, GitLab, Bitbucket의 커밋 페이지가 열립니다. 현재 브랜치의 upstream 원격, 없으면 `origin`을 기준으로 하며, 그 밖의 호스트는 SHA를 텍스트로 표시합니다. `acm commit`은 이제 전체 SHA를 저장합니다.
- **ACM 토큰 오버헤드 측정** (`acm stats --tokens`): Claude Code 세션 기록(`~/.claude/projects/<인코딩된 cwd>/*.jsonl`)을 읽어 세션별 가중 토큰 비용 중 ACM이 차지하는 비율을 범주(고정 지시문, 거버넌스 읽기, 태스크 CLI, `commit`, 기타 ACM CLI, MCP)·명령·세션 길이·세션별로 보여줍니다. API 호출 간 컨텍스트 증가분을 문자 비율로 나누고, 캐시 쓰기와 다음 컴팩션 전까지의 캐시 재읽기 비용을 매깁니다. 기본 가중치는 입력 1, 캐시 쓰기 2, 캐시 읽기 0.1, 출력 5이며 `--weights`로 바꿀 수 있습니다. `--since` / `--until` / `--last` / `--session`으로 세션을 골라 개선 전후를 비교하고, `--json`은 모든 세션을 출력합니다. 기록을 읽기만 하므로 ACM이 설치되지 않은 곳에서도 동작합니다.
- **패턴·ADR 기록과 재사용 유도**: 태스크가 `in_progress`로 바뀌면(`acm task add/update`, MCP `acm_task_upsert`) 태스크 제목 키워드로 패턴과 ADR을 검색해 관련 기록을 최대 3건 보여줍니다. 태스크가 `ready`로 바뀔 때와 `acm commit` 직후에는 목적(Purpose)·수행결과(Results)·대상영역(Targets)을 읽어 패턴 후보(근본 원인, 재발, 재사용 해법)와 ADR 후보(설정, 아키텍처, 저장소 구조, 스키마, 의존성, 공용 인터페이스 변경)를 근거와 함께 표시합니다. 변경 경로나 광범위 변경만으로는 ADR 후보가 되지 않으며, `acm pattern add --tag=TSK-X`나 `acm adr add --task=TSK-X`로 이미 연결된 태스크는 다시 표시하지 않습니다. JSON과 MCP 출력에는 같은 내용을 `knowledgeHints`로 담습니다. 마지막 패턴·ADR 기록 이후 완료된 태스크가 20건 이상이면 `acm stats`(및 MCP `acm_status`)가 경고하고 기록할 만해 보이는 최근 완료 태스크를 보여줍니다(JSON은 `knowledgeHealth`).

### 변경

- `acm commit`이 변경 파일 다수의 경로 구간을 기준으로 커밋 메시지 범위(scope)를 정해, `extensions/vscode/` 변경이 더 이상 `scripts`로 표기되지 않습니다.
- **세션마다 읽는 거버넌스 분량 축소**: 진입 포인터(`AGENTS.md`, `CLAUDE.md` 등)가 `.agents/acm/ACM_GOVERNANCE.md` 전체 대신 상단 마커 블록(최대 12줄)만 읽도록 안내하고, 블록 아래 상세 규격은 패턴 증류, ADR 기록, 비-Git 이관, 멀티 에이전트 작업 시에만 읽게 합니다. 마커 블록은 작업 규칙만 남기고 포인터와 중복되던 활성화 가드를 뺐으며, CLI 빠른 참조(`task list/show/add/update`, `search`, `commit`)를 추가했습니다. 기본 영문 블록은 약 2.5KB로, 전체 파일 18.4KB보다 작습니다. MCP `initialize` 안내도 같은 내용으로 바꿨습니다.
- `acm update`, `acm config set language`, 클라우드 pull은 이전 릴리스의 수정하지 않은 포인터와 마커 블록을 새 형식으로 교체하며, 직접 수정한 블록은 그대로 둡니다.
- **거버넌스 규칙에 패턴·ADR 판단 기준 추가**: 마커 블록에 6번 `[L2 지식]` 규칙을 추가했습니다(착수 시 관련 기록 확인, `ready`·커밋 시 후보를 판정해 기록 초안을 제안하고 사용자 승인 후에만 기록; 클라우드 동기화 규칙은 7번). 상세 규격 3·4절에는 패턴과 ADR로 기록할 대상과 기록하지 않을 대상, 후보 판정과 제안 절차를 정의했고, 조건부 ADR 조회와 함께 착수 시 자동 힌트를 허용했습니다. 이전 버전의 수정하지 않은 마커 블록과 상세 규격은 그대로 인식되어 `acm update`로 갱신됩니다.
- **설치 시 에이전트 감지**: `acm init`이 세 가지 신호를 함께 봅니다. (1) 설치를 실행 중인 에이전트의 환경 변수(`AI_AGENT`, `CLAUDECODE`, `GEMINI_CLI`, `CODEX_*`, `CURSOR_AGENT`, `COPILOT_*`; 이를 띄운 IDE보다 실행 주체 우선), (2) 프로젝트 루트 표식, (3) 홈 디렉터리의 설치 흔적(`~/.claude`, `~/.gemini`, `~/.codex` 등, 대화형 선택 프롬프트의 사전 선택에만 사용)입니다. 실행 에이전트와 프로젝트 신호가 다르면 둘 다 적용합니다. 프로젝트 표식만 쓰려면 `ACM_AGENT_DETECTION=project`를, 직접 고르려면 기존처럼 `--agent` / `--rule-file`을 사용합니다.
- **에이전트마다 포인터 한 번**: 포인터는 `AGENTS.md`에 두며, Antigravity IDE, Codex, Cursor, Windsurf, GitHub Copilot, Cline/Roo Code, Grok Build, Kiro, OpenCode 등 호환 도구가 이를 읽습니다. 기본적으로 `AGENTS.md`를 읽지 않는 Claude Code와 Gemini CLI용으로는 `CLAUDE.md` / `GEMINI.md`가 없을 때 `@AGENTS.md` 한 줄짜리 파일을 만듭니다(`meta.json`의 `bridgeFiles`에 기록하며, `acm uninstall`은 수정되지 않은 경우에만 삭제). 자체 내용이 있는 기존 진입 파일에는 포인터를 직접 넣고, 이미 `AGENTS.md`를 임포트하는 진입 파일에서는 수정되지 않은 포인터를 제거해 어떤 에이전트도 포인터를 두 번 읽지 않게 합니다. `AGENTS.md`를 읽지 않는 구버전 Cline은 `--rule-file=.clinerules`로 지정하십시오.
- **뷰어 헤더 2줄 구성**: 상단 컨트롤을 5줄에서 2줄로 줄였습니다. 1줄에는 프로젝트 선택상자와 동작 버튼을, 2줄에는 탭, 깔때기 버튼, 검색 버튼을 둡니다. 깔때기는 현재 탭의 조건(태스크: 상태·정렬·보기, 패턴: 범위·정렬, 검색 중: 검색 범위)을 열며, 결과를 좁히는 조건이 켜져 있으면 점으로 표시합니다. 좁은 화면에서는 검색 버튼을 누르면 2줄이 검색 입력칸으로 바뀌고(`/`로 열고 `Esc`로 닫음), 넓은 화면에서는 검색창을 항상 펼쳐 둡니다. 적용된 조건(상태, 범위, 검색어)은 있을 때만 3줄에 알약으로 나타나며, 알약의 `×`로 그 조건만 해제합니다.
- **프로젝트 선택상자 기준**: IDE가 연 폴더 다음에 최근 프로젝트(최근 순)를 보여주고, 둘 다 있으면 "열린 폴더"와 "최근 프로젝트"로 묶습니다. 현재 프로젝트는 위치를 옮기지 않고 선택 상태로만 표시합니다. ACM이 설치되지 않은 폴더는 IDE가 열었거나 현재 프로젝트일 때만 "(ACM 미설치)"를 붙여 보여줍니다. 후보가 2개 이상이면 선택상자, 1개면 프로젝트명, 없으면 경로 입력을 지원하는 호스트에서 워크스페이스 열기 버튼을 보여줍니다.
- 뷰어 알림은 4초 뒤 저절로 닫히며, 알림 위에 마우스를 올려 두면 닫히지 않습니다. 오류 알림은 직접 닫을 때까지 남습니다.

### 수정

- 호스트와 서버가 드라이브 문자를 다르게 표기할 때(`d:\`와 `D:\`) 뷰어 프로젝트 선택상자가 빈칸으로 보이던 문제를 고쳤습니다. 경로를 드라이브 문자 대소문자 구분 없이 비교하고, 서버는 드라이브 문자를 대문자로 통일하며, VS Code 확장은 워크스페이스 폴더의 실제 경로를 보냅니다.

## [0.7.0] - 2026-12-10

### 추가

- **VS Code 확장(ACM Memory Viewer)** 을 VS Code Marketplace와 Open VSX에 공개했습니다. Activity Bar 사이드바에서 뷰어를 열고 에디터 탭으로도 열 수 있으며, `.agents/acm/`이 바뀌면 자동으로 갱신되고, 신뢰하지 않는 워크스페이스에서는 읽기 전용으로 동작합니다. `node:sqlite`를 쓸 수 있으면 편집기 안에서 실행하고, 아니면 Node.js 22.13 이상 별도 프로세스로 실행합니다.
- **태스크 그룹과 서브태스크**: `acm task add`, `update`, `list`에 `--parent`와 `--group` 옵션을 추가하고 `[2/3]` 같은 서브태스크 진행률을 표시합니다. MCP `acm_task_upsert`, `acm_task_list`, `acm_status`도 같은 계층을 지원하며, 뷰어에 접이식 트리와 진행률 바가 있는 그룹 보기를 추가했습니다.
- **외부 섀도 미러**(`~/.acm/mirrors/`): 프로젝트 폴더를 지웠다가 다시 만들고 `acm init`을 실행하면 메모리가 자동으로 복원됩니다. `acm mirror` 명령(`status`, `list`, `sync`, `restore`, `purge`)과 `acm uninstall --purge-mirror`를 추가했습니다.
- **전역 패턴과 전 프로젝트 통합 검색**(`~/.acm/global/`)을 백그라운드 프로세스 없이 제공합니다. `acm pattern`과 `acm search`에 `--global`, `--include-global`, `--all-projects`를, `acm pattern promote`를 추가했습니다. MCP `acm_search`는 `searchScope`를, `acm_pattern_save`는 `scope: "global"`을 받습니다.
- **외부 데이터베이스 위치**: `acm init --external-db[=<경로>]`와 `acm config set storage.dbPath`로 SQLite 데이터베이스를 프로젝트 폴더 밖에 둘 수 있습니다.
- **언어 전환**: `acm config set language <en|ko>`(`--dry-run` 지원)로 사용 중인 워크스페이스의 언어를 바꾸면 규칙 파일, 메타데이터, Markdown 투영이 함께 바뀝니다.
- 규칙 파일 언어가 `config.language`와 다르면 `acm config show`, `acm status`, MCP `acm_status`가 경고합니다.
- 뷰어: `커밋 대기` 태스크를 뷰어에서 바로 커밋, 태스크 제목 아래 생성·완료 일시 표시, 제목 위 그룹명 브레드크럼, More 메뉴의 미러·전역 스토어·외부 데이터베이스 정보, 패턴·검색 범위 필터와 출처 배지, 채팅 메시지를 보낼 수 없는 IDE 패널에서 쓰는 "실행 프롬프트 복사" 버튼을 추가했습니다.

### 변경

- **글로벌 단일 엔진**: 더 이상 프로젝트에 런타임 스크립트를 복사하거나 `postinstall` 훅, `package.json` 스크립트를 추가하지 않습니다. 모든 기능은 `acm` CLI, `npx agent-context-memory`, MCP 서버로 실행합니다. 이전 버전 설치본은 `acm update`가 최대 세 번의 질문으로 이전합니다.
- 에이전트는 작업을 마쳐도 태스크를 `진행 중`으로 두고 결과를 보고한 뒤, 사용자 확인을 받고 나서 `커밋 대기`로 바꿉니다.
- 뷰어 태스크 상세의 "최종 변경 일시"에 시각까지 표시합니다.

### 수정

- 규칙을 다시 동기화할 때마다 빈 줄이 늘어나던 문제를 고쳤습니다.
- `acm cloud pull` 후에도 로컬 미러 설정이 유지되고, Markdown 투영이 설정한 언어로 만들어집니다.
- 뷰어 태스크 속성 2열 표의 테두리가 겹쳐 보이던 문제를 고쳤습니다.

## [0.6.0] - 2026-12-07

### 추가

- **Activation Guard**: 공용 진입 파일(`AGENTS.md`, `CLAUDE.md` 등)의 ACM 규칙은 `.agents/acm/config.json`이 있을 때만 적용되어, ACM을 쓰지 않는 팀원에게 영향을 주지 않습니다.
- **설정 기반 규칙 조합**: 사용 중인 저장소, 버전 관리, 클라우드 설정에 맞춰 거버넌스 규칙을 조합하며, 수정하지 않은 규칙 블록은 `acm update`, `acm config`, `acm migrate`, `acm cloud` 실행 시 갱신됩니다.
- 더 많은 에이전트에 규칙 전달: Cursor(`.mdc`), Windsurf(`.windsurf/rules/`), GitHub Copilot, Cline, 로컬 전용 `CLAUDE.local.md`. MCP 서버도 연결 시 간단한 사용 안내를 보냅니다.
- `acm init`이 프로젝트에서 쓰는 에이전트를 감지하며, `--agent` / `-a`로 직접 고를 수 있습니다.
- IDE 사이드 패널이 올바른 프로젝트를 다시 여는 영속 워크스페이스 목록(`~/.acm/workspaces.json`)과 프로젝트 경로 직접 연결 양식을 추가했습니다.
- 뷰어 자동 갱신: `viewer.autoRefreshIntervalSec`로 주기를 설정합니다(기본 15초, 5~300초).
- 뷰어: 원클릭 상태 버튼, 인라인 정리 제안 카드, 진행 중 태스크를 IDE 에이전트에 넘기는 기능을 추가했습니다.

### 변경

- 모든 ACM 파일을 `.agents/acm/` 아래에 두고, 진입 규칙 파일에는 `.agents/acm/ACM_GOVERNANCE.md`를 가리키는 짧은 안내만 남깁니다. `hooks.json`과 IDE 보조 파일은 더 이상 설치하지 않습니다.
- Git과 CLI 작업이 빨라졌습니다. 특히 Windows에서 효과가 큽니다.
- 뷰어 헤더를 단순하게 하고 검색창을 넓혔으며, 최종 갱신 시각과 자동 갱신 스위치를 More 메뉴로 옮겼습니다.

### 수정

- IDE 플러그인 폴더가 뷰어 워크스페이스 목록에 나타나지 않으며, ACM이 설치되지 않은 폴더에는 쓰지 않습니다.
- 자동 갱신할 때마다 최종 갱신 시각이 바뀝니다.

## [0.5.1] - 2026-12-01

### 변경

- 0.5.0 기능에 대한 문서를 보완하고 뷰어 미리보기를 갱신했습니다.

## [0.5.0] - 2026-12-01

### 추가

- `acm update` 명령. 패키지를 업데이트하면 설치된 런타임도 데이터를 유지한 채 함께 업그레이드되고, MCP 뷰어는 재시작 없이 새 번들을 불러옵니다.
- `.git`이 상위 디렉터리에 있는 모노레포를 지원합니다.
- MCP 서버가 IDE에 열린 워크스페이스(`roots/list`)를 따라 프로젝트를 자동으로 전환합니다. 뷰어에 워크스페이스 전환기, 버전 배지, 클라우드 동기화 상태·Push·Pull을 추가했습니다.
- `acm mcp --sync-plugin`이 Antigravity, VS Code, Cursor, Claude Code, Windsurf의 MCP 설정에 기존 항목을 덮어쓰지 않고 ACM을 추가합니다(`--ide`, `--scope`, `--dedupe-global`, `--dry-run`).

### 변경

- 프로젝트 런타임 위치를 `scripts/acm/`에서 `.agents/acm/runtime/`으로 옮겼습니다. 기존 프로젝트는 `acm update`가 이전합니다.
- CLI 시작 속도가 빨라졌습니다.

## [0.4.0] - 2026-11-30

### 추가

- **`acm cloud`**: 비공개 GitHub 저장소(`github-vault`)나 공유 폴더(`local-folder`)로 여러 컴퓨터의 메모리와 설정을 동기화하며, 비밀 값은 자동으로 가립니다. MCP 도구 `acm_cloud_sync`를 추가했습니다.

### 변경

- 빠른 시작, 비개발자용 단계별 안내, 뷰어 미리보기, Windows 설치 명령을 담아 README를 새로 썼습니다.

## [0.3.1] - 2026-11-30

### 수정

- Node.js 22에서 SQLite `ExperimentalWarning` 때문에 CLI의 JSON 오류 출력이 깨지던 문제를 고쳤습니다.

## [0.3.0] - 2026-11-30

### 추가

- **4채널 로컬 뷰어**: 터미널(`acm view`, `-i`로 대화형), 로컬 브라우저(`acm ui`), 정적 HTML 내보내기(`acm export --format=html`), MCP Apps 기반 IDE 사이드 패널(`acm_viewer`).
- 한 화면·두 화면 적응형 레이아웃과 단축키를 갖춘 오프라인 뷰어 UI.
- **안전한 태스크 삭제**(`acm task delete`, MCP `acm_task_delete`)와 삭제 확인. `진행 중`과 `커밋 대기` 태스크는 삭제할 수 없고, 삭제해도 코드나 커밋은 되돌려지지 않습니다. 중복·빈·오래된 태스크를 알려 주는 정리 제안도 추가했습니다.
- IDE 뷰어에서 현재 대화나 새 대화로 태스크를 시작하거나 재개합니다.
- **제거 시 백업**(`.zip` 기본, `.tar.gz`, 폴더)을 로컬이나 Git 브랜치에 저장하고, 다음 `acm init`에서 복원을 제안합니다.
- MCP 도구가 `rootDir`를 받아 하나의 전역 MCP 설정으로 여러 프로젝트를 다룹니다.

### 변경

- CI 등 비대화형 환경에서 `acm init`, `acm uninstall`, 커밋 명령이 입력을 기다리며 멈추지 않습니다. `uninstall --non-interactive`와 `ACM_NON_INTERACTIVE=1`을 추가했습니다.

### 수정

- Markdown 모드에서 완료 태스크 목록이 50건에서 잘리던 문제를 고쳤습니다.
- `@clack/prompts`가 설치되지 않은 프로젝트에서 터미널 뷰어가 오류로 종료되던 문제를 고쳤습니다.

## [0.2.0] - 2026-11-25

### 추가

- 내장 `node:sqlite`(Node.js 22.13 이상)를 쓰는 전문 검색 지원 **로컬 SQLite 저장소**. Markdown 저장소도 계속 쓸 수 있습니다.
- **CLI 명령**: `task`, `pattern`, `adr`, `search`, `id`, `migrate`, `export`, `import`, `compact`, `config`, `stats`(`--json`, `--stdin` 지원).
- 추가 의존성 없는 stdio **MCP 서버**(`acm mcp`).
- **`acm sync`**: 별도 Git 브랜치(`acm-memory`)로 클론 간 패턴, ADR, 완료 태스크를 공유하며 비밀 값은 자동으로 가립니다.
- 기본 언어는 영어이며 한국어를 선택할 수 있습니다(`--lang`, `ACM_LANG`).
- 방향키·체크박스로 고르는 대화형 설치 화면(저장소 선택 포함).
- 충돌 없는 짧은 ID(`TSK-XXXXXX`, `P-XXXXXX`, `LOG-XXXXXX`). 기존 숫자 ID도 그대로 동작합니다.
- 데이터베이스 크기를 관리하는 보존 설정과 `acm compact`.
- 비파괴 설치·제거: 프로젝트에 이미 있는 `.agents/`, `scripts/`, 훅 파일을 보존합니다.

### 변경

- SQLite 모드에서는 데이터베이스가 유일한 원본이며, Markdown 태스크 파일은 선택 사항입니다(`--markdown-projection`).
- 인자 없이 `npx agent-context-memory`를 실행하면 `init`이 시작됩니다.

### 보안

- Git 보조 명령을 셸 없이 실행합니다.

## [0.1.2] - 2026-10-26

### 추가

- 에이전트가 ACM 거버넌스 규칙과 템플릿을 수정하지 않도록 하는 안내 규칙.

## [0.1.1] - 2026-10-26

### 변경

- 패키지 메타데이터를 갱신했습니다.

## [0.1.0] - 2026-10-26

### 추가

- 첫 공개 버전. `npx agent-context-memory init`이 에이전트 규칙 파일(`AGENTS.md`, `CLAUDE.md`, `GEMINI.md`, `.cursorrules`, 또는 `--rule-file`로 지정한 파일)에 3계층 메모리 규칙(작업 중 태스크, 장기 패턴·결정 기록, 완료 보관)을 추가합니다.
- 완료된 태스크를 하나씩 따로 커밋하고 보관하는 태스크 단위 작업 흐름.
- Git 프로젝트의 `.gitignore` 항목 자동 추가.
- ACM 파일만 지우고 사용자가 수정한 파일은 남기는 제거 기능.

[0.9.1]: https://github.com/rockbeider/agent-context-memory/compare/v0.9.0...v0.9.1
[0.9.0]: https://github.com/rockbeider/agent-context-memory/compare/v0.8.0...v0.9.0
[0.8.0]: https://github.com/rockbeider/agent-context-memory/compare/v0.7.0...v0.8.0
[0.7.0]: https://github.com/rockbeider/agent-context-memory/compare/v0.6.0...v0.7.0
[0.6.0]: https://github.com/rockbeider/agent-context-memory/compare/v0.5.1...v0.6.0
[0.5.1]: https://github.com/rockbeider/agent-context-memory/compare/v0.5.0...v0.5.1
[0.5.0]: https://github.com/rockbeider/agent-context-memory/compare/v0.4.0...v0.5.0
[0.4.0]: https://github.com/rockbeider/agent-context-memory/compare/v0.3.1...v0.4.0
[0.3.1]: https://github.com/rockbeider/agent-context-memory/compare/v0.3.0...v0.3.1
[0.3.0]: https://github.com/rockbeider/agent-context-memory/compare/v0.2.0...v0.3.0
[0.2.0]: https://github.com/rockbeider/agent-context-memory/compare/v0.1.2...v0.2.0
[0.1.2]: https://github.com/rockbeider/agent-context-memory/compare/v0.1.1...v0.1.2
[0.1.1]: https://github.com/rockbeider/agent-context-memory/compare/v0.1.0...v0.1.1
[0.1.0]: https://github.com/rockbeider/agent-context-memory/releases/tag/v0.1.0
