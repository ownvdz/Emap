import 'dotenv/config';
import express from 'express';
import { initPool, query } from './db.js';
import { decodeEntities } from './utils/text.js';
import { fetchAlerts, REGIONS } from './alerts.js';
import { getRegionTree } from './regions.js';
import { startPushWorker } from './push.js';
import { isValidToken, saveToken } from './pushStore.js';
import { createReport, listReports, resolveReport } from './reportsStore.js';

const app = express();
const PORT = process.env.PORT || 4000;
// 운영 서버에서는 .env에 HOST=127.0.0.1 을 넣어 Caddy를 거쳐서만 접속되게 한다 (기본값은 개발용으로 모든 주소)
const HOST = process.env.HOST || '0.0.0.0';

// 앱(네이티브)만 쓰는 API라 CORS 헤더는 내보내지 않는다. 브라우저의 다른 사이트에서는 응답을 읽을 수 없음
app.disable('x-powered-by');
app.set('trust proxy', 'loopback'); // Caddy 뒤에서 실제 접속자 IP를 속도 제한에 쓰기 위함

// 기본 보안 헤더 (JSON API용)
app.use((req, res, next) => {
  res.set({
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'DENY',
    'Referrer-Policy': 'no-referrer',
    'Content-Security-Policy': "default-src 'none'; frame-ancestors 'none'",
    'Cache-Control': 'no-store',
  });
  next();
});

// 같은 IP의 요청 횟수 제한 (Caddy 뒤라 trust proxy 설정으로 실제 접속자 IP를 씀). 만료된 기록은 주기적으로 정리
const MAX_TRACKED_IPS = 50_000; // IP를 바꿔 가며 보내도 메모리가 무한히 늘지 않게
function makeLimiter(max, windowMs) {
  const hits = new Map(); // ip -> { count, resetAt }
  const sweep = (now) => {
    for (const [ip, h] of hits) if (now > h.resetAt) hits.delete(ip);
  };
  setInterval(() => sweep(Date.now()), 10 * 60_000).unref();
  return (req, res, next) => {
    const now = Date.now();
    const h = hits.get(req.ip);
    if (!h || now > h.resetAt) {
      if (!h && hits.size >= MAX_TRACKED_IPS) {
        sweep(now);
        // 그래도 가득 차 있으면 가장 먼저 기록된 것부터 지운다
        for (const ip of hits.keys()) {
          if (hits.size < MAX_TRACKED_IPS) break;
          hits.delete(ip);
        }
      }
      hits.set(req.ip, { count: 1, resetAt: now + windowMs });
      return next();
    }
    if (++h.count > max) {
      res.set('Retry-After', String(Math.ceil((h.resetAt - now) / 1000)));
      return res.status(429).json({ error: '요청이 너무 많습니다.' });
    }
    next();
  };
}

// 모든 API에 공통으로 적용하는 넉넉한 한도 (DB·외부 API를 쓰는 조회가 반복 호출로 막히지 않게). 1분에 600번
app.use('/api', makeLimiter(600, 60_000));
// 요청 본문은 작은 JSON만 받는다 (구조 요청·토큰 등록 모두 1KB 안팎)
app.use(express.json({ limit: '8kb' }));

// 푸시 받을 기기 등록 (앱이 켜질 때마다 호출). 같은 IP에서 10분에 20번까지만 허용
app.post('/api/push/register', makeLimiter(20, 10 * 60_000), async (req, res) => {
  const token = req.body?.token;
  if (!isValidToken(token)) return res.status(400).json({ error: '잘못된 토큰입니다.' });
  try {
    const saved = await saveToken(token);
    if (!saved) return res.status(507).json({ error: '등록 가능한 기기 수를 넘었습니다.' });
    res.json({ ok: true });
  } catch (e) {
    console.error('push register error:', e.message);
    res.status(500).json({ error: '등록하지 못했습니다.' });
  }
});

// 구조 요청·위험 제보 (인터넷이 되는 경우의 경로). 로직은 reportsStore.js, 여기서는 응답만 연결
const reply = (res, r) => res.status(r.status).json(r.body);
const reportError = (res, e) => {
  console.error('reports error:', e.message);
  res.status(500).json({ error: '처리하지 못했습니다.' });
};

app.post('/api/reports', makeLimiter(10, 10 * 60_000), async (req, res) => {
  try {
    reply(res, await createReport(req.body));
  } catch (e) {
    reportError(res, e);
  }
});

app.get('/api/reports', makeLimiter(120, 60_000), async (req, res) => {
  try {
    reply(res, await listReports(req.query, req.get('x-owner-key')));
  } catch (e) {
    reportError(res, e);
  }
});

app.post('/api/reports/:id/resolve', makeLimiter(20, 10 * 60_000), async (req, res) => {
  try {
    reply(res, await resolveReport(req.params.id, req.body));
  } catch (e) {
    reportError(res, e);
  }
});

app.get('/api/health', (req, res) => {
  res.json({ status: 'ok', time: new Date().toISOString() });
});

// DB 연결 확인. 오류 내용(DB 주소·계정 정보가 섞일 수 있음)은 로그에만 남기고 응답에는 넣지 않는다
app.get('/api/db-check', makeLimiter(10, 60_000), async (req, res) => {
  try {
    await query('SELECT 1 FROM DUAL');
    res.json({ db: 'ok' });
  } catch (e) {
    console.error('db-check error:', e.message);
    res.status(500).json({ db: 'error' });
  }
});

const CATEGORIES = [
  'CIVIL_DEFENSE', 'EARTHQUAKE_OUTDOOR', 'EARTHQUAKE_INDOOR',
  'TSUNAMI', 'HEAT_SHELTER', 'COLD_SHELTER',
];

app.get('/api/shelters', async (req, res) => {
  const swLat = Number(req.query.swLat);
  const swLng = Number(req.query.swLng);
  const neLat = Number(req.query.neLat);
  const neLng = Number(req.query.neLng);

  if ([swLat, swLng, neLat, neLng].some((v) => !Number.isFinite(v))) {
    return res.status(400).json({ error: 'swLat, swLng, neLat, neLng가 필요합니다.' });
  }

  // categories 파라미터가 없으면 전체, 있으면 허용된 값만 사용
  const categories =
    req.query.categories === undefined
      ? CATEGORIES
      : String(req.query.categories).split(',').filter((c) => CATEGORIES.includes(c));

  if (categories.length === 0) {
    return res.json({ items: [], truncated: false });
  }

  const limit = Math.min(Number(req.query.limit) || 500, 2000);

  // IN (:cat0, :cat1, ...) 형태로 바인드 변수 생성 (값은 직접 SQL에 넣지 않음)
  const catBinds = {};
  const catPlaceholders = categories
    .map((c, i) => {
      catBinds[`cat${i}`] = c;
      return `:cat${i}`;
    })
    .join(', ');

  try {
    const result = await query(
      `SELECT SHELTER_ID, CATEGORY, NAME, SHELTER_TYPE, ROAD_ADDRESS, DETAIL_ADDRESS,
              CAPACITY, AREA_SQM, LATITUDE, LONGITUDE
       FROM SHELTER
       WHERE GEOCODE_STATUS = 'DONE'
         AND CATEGORY IN (${catPlaceholders})
         AND LATITUDE BETWEEN :swLat AND :neLat
         AND LONGITUDE BETWEEN :swLng AND :neLng
       FETCH FIRST :maxRows ROWS ONLY`,
      { ...catBinds, swLat, neLat, swLng, neLng, maxRows: limit + 1 }
    );

    const truncated = result.rows.length > limit;
    const items = result.rows.slice(0, limit).map((r) => ({
      id: r.SHELTER_ID,
      category: r.CATEGORY,
      name: decodeEntities(r.NAME),
      type: decodeEntities(r.SHELTER_TYPE),
      address: decodeEntities(r.ROAD_ADDRESS || r.DETAIL_ADDRESS),
      capacity: r.CAPACITY,
      area: r.AREA_SQM,
      lat: r.LATITUDE,
      lng: r.LONGITUDE,
    }));

    res.json({ items, truncated });
  } catch (e) {
    console.error(e);
    res.status(500).json({ error: '대피소 조회 중 오류가 발생했습니다.' });
  }
});

app.get('/api/regions', async (req, res) => {
  try {
    res.json(await getRegionTree());
  } catch (e) {
    console.error('regions route error:', e.message);
    res.status(500).json({ error: '지역 목록을 불러오지 못했습니다.' });
  }
});

app.get('/api/alerts', async (req, res) => {
  const region = String(req.query.region ?? '').trim();
  const sub = String(req.query.sub ?? '').trim();

  if (!REGIONS.includes(region)) {
    return res.status(400).json({ error: '지원하지 않는 지역입니다.' });
  }
  if (sub && !/^[가-힣0-9 ]{1,20}$/.test(sub)) {
    return res.status(400).json({ error: '잘못된 시군구 값입니다.' });
  }

  try {
    res.json(await fetchAlerts(region, sub));
  } catch (e) {
    console.error('alerts error:', e.response?.status, e.response?.data ?? e.message);
    res.status(502).json({ error: '재난문자를 불러오지 못했습니다.' });
  }
});

app.get('/api/map-center', async (req, res) => {
  const region = String(req.query.region ?? '').trim();
  const sub = String(req.query.sub ?? '').trim();
  const category = String(req.query.category ?? '').trim();

  if (!REGIONS.includes(region) || !CATEGORIES.includes(category)) {
    return res.status(400).json({ error: '잘못된 요청입니다.' });
  }
  if (sub && !/^[가-힣0-9 ]{1,20}$/.test(sub)) {
    return res.status(400).json({ error: '잘못된 시군구 값입니다.' });
  }

  const prefix = `${region}${sub ? ` ${sub}` : ''}%`;

  try {
    const result = await query(
      `SELECT MEDIAN(LATITUDE) AS LAT, MEDIAN(LONGITUDE) AS LNG, COUNT(*) AS CNT
       FROM SHELTER
       WHERE GEOCODE_STATUS = 'DONE'
         AND CATEGORY = :category
         AND COALESCE(ROAD_ADDRESS, DETAIL_ADDRESS) LIKE :prefix`,
      { category, prefix }
    );
    const row = result.rows[0];
    res.json({ lat: row.LAT, lng: row.LNG, count: row.CNT });
  } catch (e) {
    console.error('map-center error:', e.message);
    res.status(500).json({ error: '중심 좌표를 구하지 못했습니다.' });
  }
});

// 가까운 대피소 탐색 반경(km). 마지막 값까지 못 채우면 그 반경의 결과를 그대로 돌려준다.
const NEARBY_RADII_KM = [3, 10, 30, 100, 400];

app.get('/api/shelters/nearby', async (req, res) => {
  const lat = Number(req.query.lat);
  const lng = Number(req.query.lng);
  const category = String(req.query.category ?? '').trim();
  const limit = Math.min(Math.max(Number(req.query.limit) || 30, 1), 100);

  const inKorea =
    Number.isFinite(lat) && Number.isFinite(lng) && lat >= 33 && lat <= 39 && lng >= 124 && lng <= 132;
  if (!inKorea || !CATEGORIES.includes(category)) {
    return res.status(400).json({ error: '잘못된 요청입니다.' });
  }

  try {
    // 전체 행의 거리를 계산하지 않도록, 내 위치 주변 사각형으로 먼저 거른다 (IDX_SHELTER_CAT_LAT_LNG 인덱스 사용).
    // 반경을 3km부터 늘려가며, 반경 안에서 limit개를 채우면 멈춘다.
    // 반경 r(km)의 원은 한 변 2r인 사각형 안에 완전히 들어가므로, 원 안의 결과만 세면 정확한 최근접 순서가 보장된다.
    const cosLat = Math.cos((lat * Math.PI) / 180);
    const sqlBase = `SELECT SHELTER_ID, CATEGORY, NAME, SHELTER_TYPE, ROAD_ADDRESS, DETAIL_ADDRESS,
              CAPACITY, AREA_SQM, LATITUDE, LONGITUDE,
              SQRT(POWER((LATITUDE - :lat) * 111.0, 2)
                 + POWER((LONGITUDE - :lng) * 111.0 * COS(:lat * 3.14159265358979 / 180), 2)) AS DIST_KM
       FROM SHELTER
       WHERE GEOCODE_STATUS = 'DONE' AND CATEGORY = :category`;

    let rows = [];
    for (const radiusKm of NEARBY_RADII_KM) {
      const dLat = radiusKm / 111.0;
      const dLng = radiusKm / (111.0 * cosLat);
      const result = await query(
        `${sqlBase}
           AND LATITUDE BETWEEN :minLat AND :maxLat
           AND LONGITUDE BETWEEN :minLng AND :maxLng
         ORDER BY DIST_KM
         FETCH FIRST :maxRows ROWS ONLY`,
        {
          lat, lng, category, maxRows: limit,
          minLat: lat - dLat, maxLat: lat + dLat,
          minLng: lng - dLng, maxLng: lng + dLng,
        }
      );
      rows = result.rows;
      const inside = rows.filter((r) => r.DIST_KM <= radiusKm).length;
      if (inside >= limit) {
        rows = rows.filter((r) => r.DIST_KM <= radiusKm);
        break;
      }
    }
    const result = { rows };

    res.json({
      items: result.rows.map((r) => ({
        id: r.SHELTER_ID,
        category: r.CATEGORY,
        name: decodeEntities(r.NAME),
        type: decodeEntities(r.SHELTER_TYPE),
        address: decodeEntities(r.ROAD_ADDRESS || r.DETAIL_ADDRESS),
        capacity: r.CAPACITY,
        area: r.AREA_SQM,
        lat: r.LATITUDE,
        lng: r.LONGITUDE,
        distKm: Math.round(r.DIST_KM * 100) / 100,
      })),
    });
  } catch (e) {
    console.error('nearby error:', e.message);
    res.status(500).json({ error: '가까운 대피소를 찾지 못했습니다.' });
  }
});

// 없는 주소와 처리 중 오류는 JSON으로만 답한다
// (Express 기본 오류 화면은 NODE_ENV가 production이 아니면 서버 파일 경로가 담긴 스택을 그대로 보여 준다)
app.use((req, res) => {
  res.status(404).json({ error: '없는 주소입니다.' });
});
// eslint-disable-next-line no-unused-vars
app.use((err, req, res, next) => {
  const status = Number.isInteger(err.status) && err.status >= 400 && err.status < 500 ? err.status : 500;
  if (status === 500) console.error('unhandled error:', err.message);
  res.status(status).json({ error: status === 500 ? '처리하지 못했습니다.' : '잘못된 요청입니다.' });
});

initPool()
  .then(() =>
    app.listen(PORT, HOST, () => {
      console.log(`Server on ${HOST}:${PORT}`);
      startPushWorker(); // PUSH_ENABLED=1 일 때만 동작
    })
  )
  .catch((e) => {
    console.error('DB init failed', e);
    process.exit(1);
  });