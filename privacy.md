---
title: Privacy Policy - Agent Context Memory (ACM)
permalink: /privacy/
---

# Privacy Policy

**Agent Context Memory (ACM)**

Effective date: 2026-12-14

[Home](https://rockbeider.github.io/agent-context-memory/) &bull; [Terms of Service](https://rockbeider.github.io/agent-context-memory/terms/) &bull; [Source code](https://github.com/rockbeider/agent-context-memory) &bull; [한국어 요약](#korean-summary)

This Privacy Policy explains what information Agent Context Memory ("ACM", "the app") accesses, how it is used and stored, and how you can control or delete it. ACM is an open-source command-line tool, MCP server and editor extension distributed under the MIT License. It runs entirely on your own computer.

## 1. Summary

- ACM has **no backend server**. The developer does not receive, collect or store any of your data.
- ACM contains **no analytics, telemetry, advertising or tracking** of any kind.
- ACM only contacts Google when you explicitly enable the optional Google Drive sync (`acm cloud setup --provider=google-drive`), and then only to read and write ACM's own files in your Google Drive's hidden app data folder.
- Your Google user data is **never sold, shared with third parties, or used for advertising**.

## 2. Information ACM accesses from Google

When you enable Google Drive sync, ACM asks for a single OAuth scope:

| Scope | Purpose |
|---|---|
| `https://www.googleapis.com/auth/drive.appdata` | Create, read, update and delete ACM's own sync files in the hidden **application data folder** (`appDataFolder`) of your Google Drive. |

With this scope ACM **cannot see, open, list or modify any of your other Google Drive files**. The application data folder is private to ACM and is not visible in the Google Drive interface.

Using the same scope, ACM reads the following from the Google Drive API:

- **Your Google account email address (or display name if no email is returned)**, via the Drive `about` endpoint. It is shown in `acm cloud status` and saved in the project's local `.agents/acm/config.json` so you can see which account a project is linked to.
- **Metadata of ACM's own files** in the app data folder (file name, ID, size, version, timestamps, and custom properties that ACM set), used to locate and version sync snapshots.

ACM does not request access to your contacts, Gmail, calendar, profile photo, or any other Google service.

## 3. What ACM stores in your Google Drive

Only the data you choose to sync is uploaded, and only to your own Drive's app data folder:

- Your ACM memory records for the linked project: tasks, patterns and architecture decision records (as a SQLite database snapshot or Markdown files).
- The project's ACM settings file (`config.json`) and, only if you opt in, your custom rule files.
- A small manifest describing the snapshot: project ID, revision number, timestamp, storage type, record counts, file checksums, and the **host name of the computer** that pushed it (so you can tell which machine made each revision).
- A `head.json` pointer file per project and a limited history of previous revisions (5 by default; older revisions are deleted automatically).

Before upload, ACM excludes credential files and `.env` files and, when automatic scrubbing is enabled (the default), redacts values that look like secrets or tokens. Snapshots are transmitted over HTTPS to Google and are protected by Google's own storage security, but ACM does not currently apply its own end-to-end encryption to them.

## 4. Information stored on your computer

- **OAuth tokens.** The Google refresh token is stored only in `~/.acm/credentials.json` on your computer, written with owner-only permissions (`0600`). Short-lived access tokens are kept in memory only and are never written to disk. Tokens are never placed in project files or uploaded anywhere other than Google's own OAuth endpoints.
- **Sign-in flow.** Authorization uses Google's OAuth 2.0 flow for installed apps with PKCE and a temporary local redirect on `127.0.0.1`. The local listener accepts only the matching `state` value and shuts down as soon as sign-in completes or after a 5-minute timeout.
- **Project data.** Your ACM memory database and settings stay in the project's `.agents/acm/` folder and in `~/.acm/` on your computer.

## 5. How ACM uses your information

Google user data is used **only** to provide the user-facing sync feature you enabled: pushing your ACM memory to your own app data folder, pulling it to another of your computers, listing your synced projects, and showing which account is linked. It is not used for any other purpose, is not used to develop, improve or train AI or machine learning models, and is not read by humans (including the developer) except by you on your own computer.

## 6. Sharing and disclosure

ACM does not transfer your Google user data to the developer or to any third party. Data moves only between your computer and your own Google account. Because ACM has no server, there is no database of users held by the developer.

## 7. Google API Services User Data Policy

ACM's use and transfer of information received from Google APIs to any other app will adhere to the [Google API Services User Data Policy](https://developers.google.com/terms/api-services-user-data-policy), including the Limited Use requirements.

## 8. Retention and deletion

You are in control of all data at all times:

- **Stop syncing a project:** `acm cloud unlink` removes the cloud link from the project's local settings.
- **Sign out on a computer:** `acm cloud logout --provider=google-drive` deletes the refresh token from that computer's `~/.acm/credentials.json`.
- **Revoke ACM's access to your Google account:** remove ACM at [myaccount.google.com/permissions](https://myaccount.google.com/permissions).
- **Delete the synced data in Google Drive:** in Google Drive, open **Settings > Manage apps**, find ACM and choose **Delete hidden app data**. This permanently deletes all snapshots stored by ACM.
- **Delete local data:** delete the project's `.agents/acm/` folder and the `~/.acm/` folder.

Synced data remains in your Google Drive until you delete it as described above; the developer has no ability to access or delete it on your behalf.

## 9. Other optional sync providers

ACM also offers non-Google sync options (`github-vault`, which stores data in a private GitHub repository you own, and `local-folder`, which uses a folder on your computer). These are used only if you choose them, and the same principle applies: data moves only between your computer and the storage you control.

## 10. Children's privacy

ACM is a developer tool and is not directed to children under 13. ACM does not knowingly collect information from children.

## 11. Changes to this policy

If this policy changes, the updated version will be published at this page with a new effective date, and the change history is visible in the [source repository](https://github.com/rockbeider/agent-context-memory/commits/master/privacy.md).

## 12. Contact

For questions or requests about this policy or your data, please open an issue at [github.com/rockbeider/agent-context-memory/issues](https://github.com/rockbeider/agent-context-memory/issues).

---

<h2 id="korean-summary">한국어 요약</h2>

- ACM은 사용자의 PC에서만 동작하는 오픈소스 도구로, 개발자가 운영하는 서버가 없으며 분석·텔레메트리·광고·추적 기능이 전혀 없습니다.
- Google Drive 동기화를 직접 켠 경우에만 `drive.appdata` 권한 하나를 요청하며, Drive의 숨김 앱 데이터 폴더에 있는 ACM 자체 파일만 읽고 쓸 수 있습니다. 사용자의 다른 Drive 파일은 보거나 변경할 수 없습니다.
- 연결된 계정을 표시하기 위해 Google 계정 이메일(없으면 표시 이름)을 조회하여 프로젝트 로컬 `config.json`에 기록합니다.
- 업로드 대상은 사용자가 선택한 ACM 메모리(태스크·패턴·ADR), `config.json`, (선택 시) 사용자 지정 규칙, 그리고 프로젝트 ID·리비전·시각·업로드한 PC 호스트명을 담은 매니페스트입니다. 업로드 전 인증 정보 파일과 `.env`를 제외하고 시크릿으로 보이는 값을 자동으로 가립니다.
- refresh token은 사용자 PC의 `~/.acm/credentials.json`(소유자 전용 권한 `0600`)에만 저장하며, access token은 메모리에만 보관합니다.
- Google 사용자 데이터는 사용자가 켠 동기화 기능 제공에만 사용하며, 개발자나 제3자에게 전송·판매·공유하지 않고 AI/ML 모델 학습에 사용하지 않습니다. Google API 서비스 사용자 데이터 정책(제한적 사용 요건 포함)을 준수합니다.
- 삭제 방법: `acm cloud unlink`(프로젝트 연결 해제), `acm cloud logout --provider=google-drive`(PC의 토큰 삭제), [myaccount.google.com/permissions](https://myaccount.google.com/permissions)(접근 권한 철회), Google Drive **설정 > 앱 관리 > 숨겨진 앱 데이터 삭제**(동기화 데이터 영구 삭제).
- 문의: [GitHub Issues](https://github.com/rockbeider/agent-context-memory/issues)
