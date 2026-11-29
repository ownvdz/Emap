# Emap

재난 상황에서 가까운 대피소를 안내하고 구조 요청을 보낼 수 있는 모바일 앱입니다.
인터넷이 끊긴 상황에서도 블루투스(BLE) 메시 네트워크로 주변 기기를 거쳐 구조 요청을 전달합니다.

- 발표자료: https://ownvdz.github.io/Emap/
- 운영 API: https://emap-ownvdz.duckdns.org/api/health

## 주요 기능

- 네이버 지도 위에 대피소(민방위, 지진 옥외대피장소 등) 표시, 현재 위치 기준 가까운 대피소 안내
- 긴급·위급 재난문자 조회 및 FCM 푸시 알림
- SOS·위험 신고: 온라인이면 서버로, 오프라인이면 BLE 메시로 전파
- 행동 요령 안내

## 폴더 구조

| 폴더 | 내용 |
| --- | --- |
| `app/` | React Native 앱 (Android/iOS, 패키지명 `com.emap.shelter`) |
| `server/` | Express 5 API 서버 + Oracle DB, 대피소 데이터 동기화 스크립트 |
| `mesh-core/` | 메시 네트워크 전파(flooding) 시뮬레이터 (TypeScript) |
| `index.html` | 발표자료 페이지 (GitHub Pages로 배포) |

## 서버 (`server/`)

### 준비물

- Node.js 22 이상
- Oracle DB (Autonomous DB 전자지갑 사용)
- 공공데이터 API 키 (재난안전데이터, 생활안전지도)

### 실행

```bash
cd server
npm install
cp .env.example .env   # 없으면 아래 표를 보고 .env를 직접 만드세요
npm run dev            # 개발 (nodemon)
npm start              # 운영
```

기본 포트는 `4000`이고 모든 API는 `/api` 아래에 있습니다. `GET /api/health`로 동작을 확인할 수 있습니다.

### 환경 변수 (`server/.env`)

`.env`, 전자지갑(`wallet/`), Firebase 키 파일은 git에 올리지 않습니다.

| 키 | 필수 | 설명 |
| --- | --- | --- |
| `DB_USER`, `DB_PASSWORD` | O | Oracle DB 계정 |
| `DB_CONNECT_STRING` | O | 접속 문자열 (예: 전자지갑의 `xxx_high`) |
| `WALLET_DIR`, `WALLET_PASSWORD` | O | 전자지갑 폴더 경로와 비밀번호 |
| `PORT` | | 서버 포트 (기본 4000) |
| `SAFETYDATA_SERVICE_KEY` | O | 재난안전데이터 공유플랫폼 키 (재난문자 조회·푸시) |
| `SAFEMAP_SERVICE_KEY` | | 생활안전지도 키 (`sync-shelters`, `sync-safemap`) |
| `NAVER_GEOCODE_CLIENT_ID`, `NAVER_GEOCODE_CLIENT_SECRET` | | 네이버 클라우드 Geocoding 키 (`geocode-shelters`) |
| `PUSH_ENABLED` | | `1`이면 재난문자 푸시 발송을 켭니다 |
| `GOOGLE_APPLICATION_CREDENTIALS` | 푸시 시 | Firebase 서비스 계정 키 파일 경로 (레포 밖에 보관) |
| `PUSH_DRY_RUN` | | `1`이면 실제 발송 없이 로그만 남깁니다 |
| `PUSH_POLL_MS` | | 재난문자 확인 주기 (기본 60000) |
| `PUSH_PRIME_WINDOW_MIN` | | 서버 시작 직후 최근 몇 분의 문자까지 보낼지 (기본 5) |
| `PUSH_TOKEN_FILE`, `REPORT_FILE` | | 푸시 토큰·신고 저장 파일 경로 (기본 `server/data/`) |

### DB와 대피소 데이터

```bash
# 새 DB를 처음 만들 때만: server/sql/schema.sql 실행
# 기존 DB는 server/sql/migrations/ 를 번호 순서대로 적용

npm run sync-shelters     # 민방위 대피소
npm run sync-safemap      # 생활안전지도 대피소
npm run sync-dssp         # 재난안전데이터 대피소
npm run geocode-shelters  # 좌표 없는 대피소 주소 → 좌표 변환
```

`node src/scripts/keepalive.js`는 무료 DB가 정지되지 않도록 주기적으로 실행하는 스크립트입니다 (cron 등록).

## 앱 (`app/`)

### 준비물

- [React Native 개발 환경](https://reactnative.dev/docs/set-up-your-environment) (Android Studio / Xcode)
- Firebase 설정 파일 `app/android/app/google-services.json` (git에 올리지 않음)

### 실행

```bash
cd app
npm install
cp .env.example .env    # DEV_API_URL 을 개발 서버 주소로 수정
npm start               # Metro
npm run android         # 또는 npm run ios
```

### 서버 주소

- 개발(디버그) 빌드: `app/.env`의 `DEV_API_URL` (예: `http://192.168.0.10:4000`). 비어 있으면 운영 주소를 씁니다.
- 릴리스 빌드: 항상 `https://emap-ownvdz.duckdns.org` (`app/src/config.ts`)

`.env`를 바꾼 뒤에는 `npx react-native start --reset-cache`로 Metro 캐시를 지우고 다시 시작하세요.

### 릴리스 빌드 (Android)

```bash
cd app/android
./gradlew assembleRelease   # 또는 bundleRelease (Play 스토어용 .aab)
```

릴리스 서명 키(`*.keystore`)는 git에 올리지 않습니다.

## 메시 시뮬레이터 (`mesh-core/`)

```bash
cd mesh-core
npm install
npm run sim         # 단일 시뮬레이션
npm run experiment  # 조건별 반복 실험
```

## 배포

운영 서버는 Caddy(HTTPS, 리버스 프록시)와 systemd 서비스 `emap-server`로 돌아갑니다.

### Caddy

```caddy
emap-ownvdz.duckdns.org {
    reverse_proxy 127.0.0.1:4000
}
```

Caddy가 인증서를 자동으로 발급·갱신합니다. Node 서버는 외부에 직접 노출하지 않고 `127.0.0.1:4000`으로만 받습니다.

### systemd (`/etc/systemd/system/emap-server.service`)

```ini
[Unit]
Description=Emap API server
After=network-online.target

[Service]
WorkingDirectory=/home/ubuntu/Emap/server
ExecStart=/usr/bin/node src/index.js
Restart=on-failure
User=ubuntu
Environment=NODE_ENV=production

[Install]
WantedBy=multi-user.target
```

### 업데이트

```bash
cd ~/Emap && git pull
cd server && npm ci --omit=dev
sudo systemctl restart emap-server
journalctl -u emap-server -f   # 로그 확인
```

### 발표자료

루트의 `index.html`은 GitHub Pages(`main` 브랜치 루트)로 배포됩니다.
