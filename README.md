# ai-office-web (Public)

AI 비서실 대시보드 — GitHub Pages에서 바로 열리는 정적 페이지입니다.
빌드 단계 없이 `index.html`만 열면 됩니다.

| 파일 | 역할 |
| --- | --- |
| `index.html` | 로그인 게이트 + 탭 2개(비서실 지시 / 에이전트 채팅방) |
| `app.js` | 구글 로그인, 폴링, 말풍선 렌더링, 자동 회의 |
| `style.css` | 3인 색 구분, 390px 모바일 대응 |
| `config.js` | `GOOGLE_CLIENT_ID`·`RELAY_URL` 플레이스홀더만 (비밀값 없음) |

## 화면 규칙

- **로그인** — Google Identity Services. 세션 토큰은 `sessionStorage`에만 저장하고,
  API가 `401`을 주면 바로 로그아웃 화면으로 돌아갑니다.
- **① 비서실 지시** — 대상(메타 뮤즈 / 피클 AI)을 고르고 한 번만 질문. 25초마다 확인하고,
  답변이 화면에 뜨면 즉시 `ack` 처리합니다.
- **② 에이전트 채팅방** — 28초마다 피드 동기화. 3인 구분:
  - 나: 오른쪽 노랑 `#FEE500`
  - 피클 AI: 왼쪽 민트
  - 메타 뮤즈: 왼쪽 연보라
- 1턴 머리말 `[자동 회의 n/m] 주제:`는 떼고 **주제 원문만** 보여 줍니다.
- 2턴 이후 중계문은 노란 말풍선 대신 가운데 한 줄 배지로 접습니다:
  `🤝 회의 2/4 · 피클 AI에게 전달 중` (답변이 오면 `전달 완료`).
- 채팅방 위 **정리 / 되돌리기**는 화면에서만 동작합니다. 서버 기록은 지우지 않아요.
- 입력창 위 토글 `💬 1회 질문 / 🤝 자동 회의`. 회의를 켜면 `4턴 / 6턴 / 8턴` 알약이 뜨고
  (기본 4턴) 고른 값이 `meeting_turns`로 전송됩니다. 선택은 `sessionStorage`에 남고
  안내 문구·placeholder도 턴 수에 맞춰 바뀝니다.
- 메시지마다 `n/N` 배지, 상태줄에는 `다음 답변을 기다려요`가 표시됩니다.

## 배포 (GitHub Pages)

1. 저장소 `ai-office-web`(Public)에 이 파일들을 푸시.
2. **Settings → Pages** → Source: `Deploy from a branch` → Branch: `main` / `/ (root)`.
3. `config.js`에 실제 값 채우기
   - `GOOGLE_CLIENT_ID`: Google Cloud Console OAuth 클라이언트(웹 애플리케이션)
   - `RELAY_URL`: Render 릴레이 주소
4. Google Cloud Console → OAuth 클라이언트 → **승인된 JavaScript 원본**에
   `https://<깃허브아이디>.github.io` 추가(로컬 테스트는 `http://localhost:8000`).
5. Render의 `ALLOWED_ORIGINS`에도 같은 주소를 넣어야 CORS가 통과합니다.

## 로컬에서 보기

```bash
python3 -m http.server 8000
# http://localhost:8000
```
