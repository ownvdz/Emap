import { DEV_API_URL } from '@env';

// 개발(디버그) 빌드는 HTTP 주소도 허용되지만, 릴리스 빌드는 HTTPS만 가능합니다.
// PROD: Caddy로 만든 HTTPS 주소.
const PROD_API = 'https://emap-ownvdz.duckdns.org';
// DEV: app/.env 의 DEV_API_URL (예: http://<개발 서버 IP>:4000). 비어 있으면 운영 주소를 씁니다.
const DEV_API = DEV_API_URL || PROD_API;

export const API_BASE_URL = __DEV__ ? DEV_API : PROD_API;
