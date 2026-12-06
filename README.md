# Physical AI Roadmap 서버

Supabase로 로그인한 사용자의 퀴즈 출제·채점·응시 이력과 학습 진도를 처리하는 Express API입니다. `lessons/`의 58개 강의와 퀴즈 은행을 빌드에서 검증합니다. `site/src/`에는 API가 재사용하는 파서·그래프·퀴즈 모델이 들어 있습니다. [클라이언트 저장소](https://github.com/V2TAMIN/physical-ai-roadmap-client)

## 로컬 실행과 검증

Node.js 24와 npm이 필요합니다. 저장소 루트의 PowerShell에서 실행하세요.

```powershell
npm.cmd ci --prefix server
npm.cmd test --prefix server
npm.cmd run typecheck --prefix server
npm.cmd run build --prefix server
Copy-Item server/.env.example server/.env
```

`server/.env`에 Supabase 프로젝트 URL, 공개 키, 서버 비밀키를 채운 뒤 실행하세요. macOS와 Linux에서는 `npm.cmd` 대신 `npm`을 사용합니다.

```powershell
npm.cmd start --prefix server
Invoke-RestMethod http://localhost:3001/api/health
```

기존 테스트에 사용한 Supabase 프로젝트에는 `supabase/migrations/20261206000000_roadmap_quiz.sql`이 이미 적용되어 있습니다. 새 프로젝트로 연결할 때는 이 저장소의 마이그레이션을 먼저 적용합니다. [Supabase 마이그레이션 안내](https://supabase.com/docs/guides/deployment/database-migrations)

## Render 배포

Render에서 **New → Blueprint**를 선택해 이 저장소를 연결하세요. 루트의 `render.yaml`이 Node.js 버전, 빌드와 시작 명령, 상태 확인 경로를 지정합니다. Render의 **Root Directory**는 저장소 루트입니다. 빌드와 실행에 `lessons/` 및 공유 파서가 필요합니다.

| Render 환경변수 | 값 |
| --- | --- |
| `SUPABASE_URL` | 기존 Supabase 프로젝트 HTTPS 주소 |
| `SUPABASE_PUBLISHABLE_KEY` | Supabase 공개 키 |
| `SUPABASE_SECRET_KEY` | 서버 비밀키 |
| `CORS_ORIGINS` | 클라이언트 Vercel HTTPS origin. 처음에는 `http://localhost:5173` 입력 가능 |

Vercel 배포 주소를 발급받으면 Render의 `CORS_ORIGINS`를 정확한 origin으로 바꾸고 **Save and deploy**를 선택합니다. Render의 주소를 클라이언트의 `VITE_API_BASE_URL`에 입력하며, Render 환경변수 항목에서만 서버 비밀키를 설정합니다. [Render Blueprint 안내](https://render.com/docs/infrastructure-as-code)

배포 후 Render 주소의 `/api/health`가 `{"status":"ok"}`를 반환하는지 확인하세요.

## API

| 메서드 | 경로 | 기능 |
| --- | --- | --- |
| GET | `/api/health` | 상태 확인 |
| GET | `/api/me/progress` | 사용자 학습 진도 |
| GET | `/api/lessons/:id/attempts` | 해당 강의의 사용자 응시 이력 |
| POST | `/api/lessons/:id/quiz-sessions` | 퀴즈 문항 세트 출제 |
| POST | `/api/lessons/:id/attempts` | 답안 채점 및 저장 |

상태 확인 이외의 API에는 Supabase 사용자 인증 토큰을 `Authorization: Bearer …` 헤더로 보냅니다. 채점과 저장은 사용자 인증을 확인한 서버에서 처리합니다.

## 라이선스

원본 코드와 학습 자료의 저작권, 배포 조건 및 각색 범위는 [출처와 라이선스](NOTICE.md)를 참고하세요.
