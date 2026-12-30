# Google Drive 예약 ID 발급 44시간 후 검증

2026년 12월 22일 13시 44분(KST)에 `gdrive-reserved-id.live.cjs resume`으로 [동시 생성 시험](gdrive-reserved-id-run.md)에서 보관한 미사용 ID 3개를 새 OAuth 세션 C에서 검증했다.

| 예약 ID 순번 | 최초 생성 | 같은 ID로 재시도 |
| --- | --- | --- |
| 1 | 성공 | 409 fileIdInUse |
| 2 | 성공 | 409 fileIdInUse |
| 3 | 성공 | 409 fileIdInUse |

시험 파일 3개를 모두 삭제했다. 정리를 포함한 판정 항목 4개가 통과했다. 이 결과만으로 44시간을 넘는 유효 기간은 확인할 수 없다.

실행 환경에서 `NODE_TLS_REJECT_UNAUTHORIZED=0` 경고가 발생했다. 이 실행에서는 TLS 인증서 검증을 통한 서버 신원 확인이 보장되지 않았다.
