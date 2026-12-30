# Google Drive 예약 ID 동시 생성 검증

2026년 12월 20일 17시 43분(KST)에 `gdrive-reserved-id.live.cjs run`으로 같은 계정의 독립 OAuth 세션 A와 B를 사용했다. 판정 항목 10개가 모두 통과했다.

| 검증 항목 | 관찰 결과 |
| --- | --- |
| appDataFolder용 ID 발급 | generateIds 성공 |
| 동일 ID 동시 생성 5회 | A와 B가 번갈아 ID를 발급했다. 매회 한 세션만 성공했고 다른 세션은 409 fileIdInUse를 받았다. 성공한 세션의 내용이 보존됐다. |
| 성공 후 재시도 | 409 응답을 받았고 작성자 표식으로 최초 생성자를 확인했다. |
| 미발급 ID 사용 | 400 fileIdNotUsable로 거부됐다. |
| 지연 검증 준비 | 미사용 ID 3개를 로컬에 보관했다. |
| 시험 파일 정리 | 5개 삭제, 실패 0건 |

삭제한 ID의 재사용은 400 invalid로 거부됐다. 이 관찰은 통과 항목 수에서 제외했다.

[44시간 후 검증 결과](gdrive-reserved-id-resume.md)
