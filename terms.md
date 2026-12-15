---
title: Terms of Service - Agent Context Memory (ACM)
permalink: /terms/
---

# Terms of Service

**Agent Context Memory (ACM)**

Effective date: 2026-12-15

[Home](https://rockbeider.github.io/agent-context-memory/) &bull; [Privacy Policy](https://rockbeider.github.io/agent-context-memory/privacy/) &bull; [Source code](https://github.com/rockbeider/agent-context-memory) &bull; [한국어 요약](#korean-summary)

These Terms of Service ("Terms") govern your use of Agent Context Memory ("ACM", "the app"), including the `agent-context-memory` command-line tool and MCP server, the ACM Memory Viewer editor extension, and ACM's optional cloud sync features. By installing or using ACM you agree to these Terms. If you do not agree, do not use ACM.

## 1. The software and its license

ACM is free, open-source software developed by Rock Beider and distributed under the [MIT License](https://github.com/rockbeider/agent-context-memory/blob/master/LICENSE). The MIT License governs your rights to use, copy, modify and distribute the source code. These Terms add conditions for using ACM as an application, in particular its connection to Google services. If these Terms and the MIT License conflict regarding the source code, the MIT License prevails.

## 2. No account, no hosted service

ACM runs entirely on your own computer. The developer does not operate a server for ACM, does not create user accounts, and does not receive your data. ACM is not a hosted service, and there is no paid plan.

## 3. Google Drive sync

Google Drive sync is optional and is enabled only when you run `acm cloud setup --provider=google-drive`. When you use it:

- ACM requests only the `https://www.googleapis.com/auth/drive.appdata` scope and uses it only to store and retrieve ACM's own sync files in the hidden application data folder of your Google Drive, as described in the [Privacy Policy](https://rockbeider.github.io/agent-context-memory/privacy/).
- Your use of Google Drive remains subject to [Google's Terms of Service](https://policies.google.com/terms) and your Google account settings, including your storage quota.
- You may revoke ACM's access at any time at [myaccount.google.com/permissions](https://myaccount.google.com/permissions).
- The OAuth client credentials included in ACM's published packages are provided only so that ACM itself can sign you in. You may not extract them for use in other software, or use them to impersonate ACM. If you supply your own OAuth client (`--client-id`), you are responsible for your own Google Cloud project and its compliance with Google's policies.

## 4. Your responsibilities

You agree that:

- You are responsible for the content you store in ACM and for choosing what to sync. Do not store passwords, API keys or other secrets in ACM memory records. ACM excludes credential files and redacts values that look like secrets before upload, but this is a safeguard, not a guarantee.
- You will keep your own backups of important data. Sync is a convenience for moving memory between your computers, not a backup service.
- You will use ACM in compliance with applicable laws and with the terms of the services you connect it to (for example Google, GitHub and your AI coding tools).
- You will not use ACM to interfere with, overload or gain unauthorized access to any service, account or data.

## 5. Third-party services

ACM can work with third-party tools and services, such as Google Drive, GitHub and AI coding agents. Those services are provided by their own operators under their own terms and privacy policies. The developer is not responsible for their availability, behavior or changes.

## 6. Changes and availability

ACM is developed and maintained on a best-effort basis. Features, including Google Drive sync, may change, be suspended or be discontinued at any time, for example if a third-party API changes or access is withdrawn. Data already stored on your computer or in your Google Drive is not deleted by such changes and stays under your control.

## 7. Disclaimer of warranties

ACM IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. The developer does not warrant that ACM will be error-free or uninterrupted, or that data will never be lost or corrupted.

## 8. Limitation of liability

TO THE MAXIMUM EXTENT PERMITTED BY LAW, IN NO EVENT SHALL THE DEVELOPER OR CONTRIBUTORS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, INCLUDING LOSS OF DATA, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH ACM OR THE USE OF OR OTHER DEALINGS IN ACM.

## 9. Termination

You may stop using ACM at any time by uninstalling it and, if you used Google Drive sync, following the deletion steps in the [Privacy Policy](https://rockbeider.github.io/agent-context-memory/privacy/) (Section 8). Your permission to use ACM's bundled OAuth client ends automatically if you breach Section 3 or 4.

## 10. Changes to these Terms

If these Terms change, the updated version will be published at this page with a new effective date. The change history is visible in the [source repository](https://github.com/rockbeider/agent-context-memory/commits/master/terms.md). Continuing to use ACM after a change means you accept the updated Terms.

## 11. Governing law

These Terms are governed by the laws of the Republic of Korea, without regard to its conflict-of-laws rules. Nothing in these Terms limits any rights you have under the mandatory consumer protection laws of your country of residence.

## 12. Contact

For questions about these Terms, please open an issue at [github.com/rockbeider/agent-context-memory/issues](https://github.com/rockbeider/agent-context-memory/issues).

---

<h2 id="korean-summary">한국어 요약</h2>

- **적용 범위**: 이 약관은 `agent-context-memory` CLI·MCP 서버, ACM Memory Viewer 에디터 확장, 선택적 클라우드 동기화를 포함한 ACM 사용에 적용됩니다. ACM을 설치하거나 사용하면 이 약관에 동의한 것으로 봅니다.
- **라이선스**: ACM은 Rock Beider가 개발한 MIT 라이선스 오픈소스 소프트웨어입니다. 소스 코드에 관한 권리는 MIT 라이선스를 따르며, 이 약관과 충돌하면 MIT 라이선스가 우선합니다.
- **계정·서버 없음**: ACM은 사용자의 PC에서만 동작하며, 개발자는 서버를 운영하지 않고 사용자 계정을 만들지 않으며 사용자 데이터를 받지 않습니다. 유료 요금제도 없습니다.
- **Google Drive 동기화**: `acm cloud setup --provider=google-drive`로 직접 켠 경우에만 동작하며 `drive.appdata` 권한 하나만 사용합니다. Google Drive 사용에는 Google 서비스 약관이 함께 적용되며, 언제든 [myaccount.google.com/permissions](https://myaccount.google.com/permissions)에서 접근 권한을 철회할 수 있습니다. 배포 패키지에 포함된 OAuth 클라이언트 정보는 ACM 로그인 용도로만 제공되므로, 이를 추출해 다른 소프트웨어에 쓰거나 ACM을 사칭하는 데 쓸 수 없습니다. 직접 발급한 OAuth 클라이언트(`--client-id`)를 쓰는 경우 해당 Google Cloud 프로젝트의 정책 준수 책임은 사용자에게 있습니다.
- **사용자 책임**: 저장·동기화할 내용은 사용자가 선택하고 책임집니다. 비밀번호·API 키 등 시크릿은 ACM 메모리에 저장하지 마세요(업로드 전 자동 가림 처리는 보조 장치일 뿐 보장이 아닙니다). 동기화는 백업 서비스가 아니므로 중요한 데이터는 별도로 백업하세요. 관련 법령과 연결한 서비스(Google, GitHub, AI 코딩 도구 등)의 약관을 준수해야 하며, ACM을 이용해 다른 서비스나 데이터에 무단 접근하거나 방해해서는 안 됩니다.
- **제3자 서비스**: Google Drive, GitHub, AI 코딩 에이전트 등은 각 운영자의 약관과 개인정보처리방침을 따르며, 개발자는 그 가용성이나 변경에 책임지지 않습니다.
- **변경·중단**: ACM은 최선의 노력 기준으로 유지되며, Google Drive 동기화를 포함한 기능은 외부 API 변경 등으로 변경·중단될 수 있습니다. 이 경우에도 사용자의 PC나 Google Drive에 이미 저장된 데이터는 삭제되지 않습니다.
- **보증 부인 및 책임 제한**: ACM은 "있는 그대로" 제공되며 어떠한 보증도 하지 않습니다. 법이 허용하는 최대 범위에서 개발자와 기여자는 데이터 손실을 포함해 ACM 사용으로 발생한 손해에 책임지지 않습니다.
- **이용 종료**: 언제든 ACM을 제거하여 이용을 끝낼 수 있으며, 동기화 데이터는 [개인정보처리방침](https://rockbeider.github.io/agent-context-memory/privacy/#korean-summary)의 삭제 방법으로 지울 수 있습니다.
- **약관 변경**: 변경 시 이 페이지에 새 시행일과 함께 게시하며, 변경 이력은 [소스 저장소](https://github.com/rockbeider/agent-context-memory/commits/master/terms.md)에서 확인할 수 있습니다.
- **준거법**: 이 약관은 국제사법 규정과 관계없이 대한민국 법률을 따릅니다. 다만 사용자 거주 국가의 강행적인 소비자 보호 법령에 따른 권리는 제한되지 않습니다.
- **문의**: [GitHub Issues](https://github.com/rockbeider/agent-context-memory/issues)
