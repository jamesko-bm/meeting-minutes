# 회의록 자동화 (클라우드판)

휴대폰이나 PC 브라우저에서 녹음하면, **그 기기 안에서** 받아쓰기와 회의록 정리를 하고, 결과를 Supabase에 저장한 뒤 참석자에게 메일로 보냅니다.
화면은 Vercel에 올리므로 https 주소로 어디서나 접속되고, 서버용 PC를 켜 둘 필요가 없습니다.

| 단계 | 어디서 | 무엇으로 | 비용 |
| --- | --- | --- | --- |
| 녹음·받아쓰기 | 녹음하는 기기의 브라우저 | Whisper (Transformers.js, WebGPU) | 무료 |
| 회의록 정리 | 처리하는 기기의 브라우저 | Qwen2.5 소형 모델 (WebLLM, WebGPU) | 무료 |
| 저장 | Supabase | DB·로그인·녹음 파일 | 무료 요금제 |
| 화면·메일·Word | Vercel | 정적 화면 + 서버 함수 | 무료 요금제 |
| 계정 관리 | Supabase Edge Function `admin` | 처음 관리자·담당자 로그인 계정 | 무료 요금제 |

## 동작 방식

- **녹음하면서 받아쓰기**: 녹음 중 약 25초마다 말이 끊긴 지점에서 잘라 받아씁니다. 회의가 끝나면 받아쓰기도 거의 끝나 있습니다.
- **녹음 파일 올리기**: 올린 기기에서 받아씁니다. 휴대폰은 30분 이하, 긴 파일은 PC를 권장합니다.
- **회의록 정리**: 소형 모델의 문맥 한도(약 4천 토큰)에 맞춰 원문을 구간별로 메모한 뒤 합쳐 양식에 맞춥니다.
  - 휴대폰 기본: 1.5B 모델 (그래픽 메모리 약 1.6GB) / PC 기본: 3B 모델 (약 2.5GB)
  - 소형 모델이라 결과를 사람이 확인·수정해야 합니다. 나중에 유료 API로 바꾸면 품질이 크게 좋아집니다.
- **WebGPU가 없는 기기**: 받아쓰기는 느리게라도 되지만, 회의록 정리는 원문만 넣습니다. 이때는 PC의 Chrome·Edge에서 "AI로 다시 정리"를 누르세요.
- 처음 한 번은 모델을 내려받습니다 (음성 인식 수십~수백 MB, 정리 모델 1~2.5GB). **설정 → 이 기기 → 미리 받기**로 Wi-Fi에서 받아 두세요.
- 처리 중에는 **화면을 켜 둔 채 그 화면에 머물러야** 합니다. 중간에 멈추면 회의 화면에서 "이어서 처리"를 누르면 됩니다.

지원 브라우저: PC Chrome·Edge(권장), 안드로이드 Chrome(Android 12 이상), 아이폰 Safari(iOS 26 이상).

---

## 배포 순서 (처음 한 번)

### 1. Supabase

1. https://supabase.com 에서 프로젝트를 만듭니다 (Region: Northeast Asia (Seoul) 권장).
2. 왼쪽 **SQL Editor** → `supabase/migrations/001_init.sql` 내용을 통째로 붙여 넣고 **Run**.
3. **Edge Functions** 에 `supabase/functions/admin` 을 `admin` 이름으로 배포합니다 (JWT 검증 끄기 — 함수가 직접 확인함).
4. **Authentication → Sign In / Providers** 에서 **Allow new users to sign up** 을 끕니다.
   (계정은 관리자 화면에서만 만들도록 하기 위함입니다.)
5. **Project Settings → API** 에서 Project URL(`SUPABASE_URL`)과 anon(public) 키(`SUPABASE_ANON_KEY`)를 복사해 둡니다.
   비밀 키(service_role)는 Supabase 안의 Edge Function 만 쓰므로 어디에도 복사할 필요가 없습니다.

### 2. GitHub

이 폴더를 GitHub 저장소(비공개 권장)에 올립니다.

### 3. Vercel

1. https://vercel.com → **Add New → Project** → 위 GitHub 저장소 선택.
2. Framework Preset: **Other** (빌드 명령 없음). 그대로 둡니다.
3. **Environment Variables** 에 입력:

| 이름 | 값 | 필수 |
| --- | --- | --- |
| `SUPABASE_URL` | Supabase Project URL | 필수 |
| `SUPABASE_ANON_KEY` | anon 키 | 필수 |
| `SMTP_HOST` | 예: `smtp.gmail.com` | 메일 발송 시 |
| `SMTP_PORT` | 예: `587` | 메일 발송 시 |
| `SMTP_SECURE` | `starttls`(587) / `ssl`(465) / `none` | 선택 |
| `SMTP_USER` | 메일 계정 | 메일 발송 시 |
| `SMTP_PASS` | 메일 비밀번호 (Gmail은 앱 비밀번호 16자리) | 메일 발송 시 |
| `SMTP_FROM` | 보내는 주소 (비우면 SMTP_USER) | 선택 |
| `SITE_URL` | 사용자 도메인을 붙였다면 그 주소 | 선택 |

4. **Deploy** → 나온 주소(예: `https://xxx.vercel.app`)로 접속 → **처음 설정**에서 관리자 계정을 만듭니다.

### 4. 첫 사용

1. **담당자**: 참석자 이름·이메일 등록 (엑셀 일괄 등록 가능). 녹음할 사람은 권한을 **회의 주관자**로 하고 비밀번호를 정해 줍니다.
2. **설정**: 조직 이름, 사내 용어, 메일 테스트.
3. 휴대폰으로 접속 → 홈 화면에 추가(앱처럼 사용) → **설정 → 이 기기 → 모델 미리 받기**.
4. **+ 새 회의 → 녹음 시작**.

---

## 데이터와 보안

- 녹음 원본은 Supabase Storage의 비공개 버킷 `recordings` 에 저장되고, 보관 기간(기본 90일)이 지나면 관리자가 회의록 목록을 열 때 자동 삭제됩니다. 회의록과 받아쓰기 원문은 남습니다.
- 무료 요금제의 파일 한도(50MB) 때문에 45MB가 넘는 녹음은 원본을 저장하지 않습니다 (받아쓰기 원문은 저장).
- 음성과 원문은 AI 처리를 위해 외부로 나가지 않습니다. 모델 파일만 Hugging Face·jsDelivr 에서 내려받습니다.
- 모든 표에 행 단위 보안(RLS)이 걸려 있습니다: 관리자는 전체, 회의 주관자는 자기 회의만 봅니다.
- 공유 링크(`/share.html?t=...`)는 링크를 아는 사람이면 로그인 없이 읽을 수 있습니다.
- Supabase 무료 프로젝트는 1주일 동안 사용이 없으면 일시 정지됩니다. 대시보드에서 다시 켤 수 있습니다.

## 폴더 구조

```
public/                 화면 (빌드 없이 그대로 배포)
  index.html, share.html
  js/app.js             화면 전체
  js/pipeline.js        녹음 → 받아쓰기 → 정리 → 저장 → 발송 흐름
  js/ai/stt.js          Whisper (whisper-worker.js 에서 별도 스레드로 실행)
  js/ai/live.js         녹음하면서 25초 단위로 자르기 (pcm-worklet.js)
  js/ai/llm.js          WebLLM 소형 모델로 구간 메모 → 회의록
  js/ai/format.js       결과 정리, 환각 문장 제거
api/                    Vercel 서버 함수 (로그인한 사람 권한으로 동작)
  config.js  send.js  docx.js
lib/                    서버 공용 (Supabase 연결, Word, 메일)
supabase/migrations/    DB 표·보안 규칙·저장소
supabase/functions/admin/  처음 관리자·담당자 계정 관리 (Edge Function)
```

## 나중에 바꿀 수 있는 것

- **회의록 정리를 유료 API로**: `public/js/pipeline.js` 의 `summarizeMeeting` 에서 브라우저 모델 대신 서버 함수(예: `/api/summarize`)를 부르도록 바꾸면 됩니다.
- **화자 구분**: 브라우저용 화자 분리 모델은 아직 제한적이어서 이 버전에는 없습니다.
