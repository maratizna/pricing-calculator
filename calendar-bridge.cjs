'use strict';

// Local loopback-only helper for the pricing timer calendar.
// No dependencies; all requests go directly from this process to Yandex.

const http = require('node:http');
const https = require('node:https');

const HOST = '127.0.0.1';
const DEFAULT_PORT = 8765;
const GITHUB_ORIGIN = 'https://maratizna.github.io';
const ALLOWED_CALENDAR_HOSTS = new Set([
  'calendar.yandex.ru',
  'calendar.yandex.com',
  'calendar.yandex.by',
  'calendar.yandex.kz',
  'calendar.yandex.uz'
]);
const MAX_BODY_BYTES = 16 * 1024;
const MAX_ICS_BYTES = 5 * 1000 * 1000;
const UPSTREAM_TIMEOUT_MS = 20000;
const MAX_REDIRECTS = 0;

function isAllowedOrigin(origin) {
  if (typeof origin !== 'string' || !origin) return false;
  if (origin === GITHUB_ORIGIN) return true;
  const match = /^http:\/\/(localhost|127\.0\.0\.1)(?::(\d{1,5}))?$/.exec(origin);
  if (!match) return false;
  if (match[2] !== undefined) {
    const port = Number(match[2]);
    if (!Number.isInteger(port) || port < 1 || port > 65535) return false;
  }
  return true;
}

function validateCalendarUrl(value) {
  if (typeof value !== 'string' || !value.trim()) return false;
  let url;
  try { url = new URL(value); } catch (error) { return false; }
  if (url.protocol !== 'https:') return false;
  if (url.username || url.password) return false;
  if (url.port !== '' && url.port !== '443') return false;
  if (!ALLOWED_CALENDAR_HOSTS.has(url.hostname.toLowerCase())) return false;
  return true;
}

function safeErrorMessage(status) {
  if (status >= 300 && status < 400) {
    return 'Яндекс перенаправил запрос (HTTP ' + status + '). Ссылка экспорта могла устареть — скопируйте новую в настройках Яндекс Календаря.';
  }
  if (status === 401 || status === 403) {
    return 'Яндекс Календарь отклонил ссылку (HTTP ' + status + '). Проверьте, что она актуальна, или скопируйте новую ссылку экспорта iCal в настройках календаря.';
  }
  if (status === 404) {
    return 'Яндекс Календарь не нашёл календарь по этой ссылке (HTTP 404). Ссылка могла устареть — скопируйте новую в настройках Яндекс Календаря.';
  }
  return 'Яндекс Календарь ответил ошибкой HTTP ' + status + '. Попробуйте обновить календарь позже.';
}

function decodeIcs(bytes, contentType) {
  let encoding = 'utf-8';
  const match = /charset\s*=\s*"?([^;"\s]+)"?/i.exec(contentType || '');
  if (match) {
    try { new TextDecoder(match[1]); encoding = match[1]; } catch (error) { /* неизвестная кодировка — UTF-8 */ }
  }
  let text;
  try { text = new TextDecoder(encoding).decode(bytes); } catch (error) { text = bytes.toString('utf8'); }
  if (text.charCodeAt(0) === 0xFEFF) text = text.slice(1);
  return text;
}

// options.transport and options.target exist for local unit tests only.
function fetchCalendar(urlString, options) {
  options = options || {};
  return new Promise(function (resolve) {
    let settled = false;
    let timer = null;
    let request = null;
    function finish(result) {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      resolve(result);
    }
    let target;
    try { target = new URL(options.target || urlString); } catch (error) {
      finish({ ok: false, error: 'Некорректный адрес календаря.' });
      return;
    }
    const transport = options.transport || (target.protocol === 'https:' ? https : http);
    try {
      request = transport.request(target, {
        method: 'GET',
        headers: {
          'Accept': 'text/calendar, text/plain;q=0.9, */*;q=0.1',
          'User-Agent': 'PricingCalendarBridge/1.0',
          'Cache-Control': 'no-cache'
        }
      }, function (response) {
        const status = response.statusCode || 0;
        if (status < 200 || status >= 300) {
          response.resume();
          finish({ ok: false, error: safeErrorMessage(status) });
          return;
        }
        const chunks = [];
        let size = 0;
        let tooLarge = false;
        response.on('data', function (chunk) {
          size += chunk.length;
          if (size > MAX_ICS_BYTES) { tooLarge = true; chunks.length = 0; return; }
          if (!tooLarge) chunks.push(chunk);
        });
        response.on('error', function () {
          finish({ ok: false, error: 'Не удалось подключиться к Яндекс Календарю. Проверьте интернет и попробуйте обновить ещё раз.' });
        });
        response.on('end', function () {
          if (tooLarge) { finish({ ok: false, error: 'Календарь слишком большой: файл больше 5 МБ.' }); return; }
          const ics = decodeIcs(Buffer.concat(chunks), response.headers['content-type']);
          if (!/^\s*BEGIN:VCALENDAR\b/.test(ics)) {
            finish({ ok: false, error: 'Яндекс вернул не календарь iCal. Проверьте, что ссылка ведёт на экспорт iCal. Если открывается страница входа, получите новую ссылку в настройках календаря.' });
            return;
          }
          finish({ ok: true, ics: ics, fetchedAt: new Date().toISOString() });
        });
      });
    } catch (error) {
      finish({ ok: false, error: 'Не удалось подключиться к Яндекс Календарю. Проверьте интернет и попробуйте обновить ещё раз.' });
      return;
    }
    timer = setTimeout(function () {
      try { request.destroy(new Error('upstream timeout')); } catch (error) { /* уже закрыт */ }
      finish({ ok: false, error: 'Яндекс Календарь не ответил за 20 секунд. Проверьте интернет и попробуйте обновить ещё раз.' });
    }, options.timeoutMs || UPSTREAM_TIMEOUT_MS);
    request.on('error', function () {
      finish({ ok: false, error: 'Не удалось подключиться к Яндекс Календарю. Проверьте интернет и попробуйте обновить ещё раз.' });
    });
    request.end();
  });
}

function sendJson(res, status, payload, origin) {
  const body = Buffer.from(JSON.stringify(payload), 'utf8');
  const headers = {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': body.length,
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff'
  };
  if (origin) { headers['Access-Control-Allow-Origin'] = origin; headers['Vary'] = 'Origin'; }
  res.writeHead(status, headers);
  res.end(body);
}

function readBody(req) {
  return new Promise(function (resolve, reject) {
    const chunks = [];
    let size = 0;
    let tooLarge = false;
    req.on('data', function (chunk) {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) { tooLarge = true; chunks.length = 0; return; }
      if (!tooLarge) chunks.push(chunk);
    });
    req.on('end', function () {
      if (tooLarge) reject(new Error('too_large'));
      else resolve(Buffer.concat(chunks).toString('utf8'));
    });
    req.on('error', function () { reject(new Error('request_error')); });
  });
}

function createServer(options) {
  options = options || {};
  const fetchImpl = options.fetchCalendar || fetchCalendar;
  return http.createServer(function (req, res) {
    let pathname;
    try { pathname = new URL(req.url, 'http://127.0.0.1').pathname; } catch (error) { pathname = ''; }
    const origin = typeof req.headers.origin === 'string' ? req.headers.origin : '';
    const allowedOrigin = isAllowedOrigin(origin);

    if (pathname === '/health' && req.method === 'GET') {
      sendJson(res, 200, { ok: true, service: 'calendar-bridge' }, allowedOrigin ? origin : '');
      return;
    }
    if (pathname === '/' && req.method === 'GET') {
      const body = Buffer.from('Помощник календаря для таймера работает. Вернитесь на страницу таймера. Не закрывайте это окно, пока обновляете календарь.', 'utf8');
      res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8', 'Content-Length': body.length, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
      res.end(body);
      return;
    }
    if (pathname !== '/fetch') {
      sendJson(res, 404, { ok: false, error: 'Неизвестный адрес помощника.' }, '');
      return;
    }
    if (!allowedOrigin) {
      sendJson(res, 403, { ok: false, error: 'Этот источник не может обращаться к помощнику календаря.' }, '');
      return;
    }
    if (req.method === 'OPTIONS') {
      res.writeHead(204, {
        'Access-Control-Allow-Origin': origin,
        'Vary': 'Origin',
        'Access-Control-Allow-Methods': 'POST, OPTIONS',
        'Access-Control-Allow-Headers': 'Content-Type',
        'Access-Control-Max-Age': '600',
        'Access-Control-Allow-Private-Network': 'true',
        'Access-Control-Allow-Local-Network': 'true',
        'Cache-Control': 'no-store',
        'Content-Length': '0'
      });
      res.end();
      return;
    }
    if (req.method !== 'POST') {
      sendJson(res, 405, { ok: false, error: 'Используйте POST для запроса календаря.' }, origin);
      return;
    }
    readBody(req).then(function (bodyText) {
      let payload;
      try { payload = JSON.parse(bodyText); } catch (error) {
        sendJson(res, 400, { ok: false, error: 'Некорректный JSON в запросе.' }, origin);
        return;
      }
      if (!payload || typeof payload !== 'object' || !validateCalendarUrl(payload.url)) {
        sendJson(res, 400, { ok: false, error: 'Нужна https-ссылка экспорта iCal с calendar.yandex.ru (или .com, .by, .kz, .uz).' }, origin);
        return;
      }
      Promise.resolve(fetchImpl(payload.url)).then(function (result) {
        if (!result || typeof result !== 'object') result = { ok: false, error: 'Помощник календаря не прислал данные.' };
        sendJson(res, 200, result, origin);
      }).catch(function () {
        sendJson(res, 200, { ok: false, error: 'Не удалось получить календарь. Попробуйте обновить ещё раз.' }, origin);
      });
    }).catch(function (error) {
      const message = error && error.message === 'too_large' ? 'Слишком большое тело запроса.' : 'Некорректный локальный запрос.';
      sendJson(res, 400, { ok: false, error: message }, origin);
    });
  });
}

function probeExisting(port) {
  return new Promise(function (resolve) {
    let finished = false;
    function done(value) { if (!finished) { finished = true; resolve(value); } }
    const req = http.get({ host: HOST, port: port, path: '/health', timeout: 1500 }, function (res) {
      let text = '';
      res.setEncoding('utf8');
      res.on('data', function (chunk) { text += chunk; });
      res.on('end', function () {
        try { done(res.statusCode === 200 && JSON.parse(text).service === 'calendar-bridge'); } catch (error) { done(false); }
      });
    });
    req.on('timeout', function () { req.destroy(); done(false); });
    req.on('error', function () { done(false); });
  });
}

function main() {
  const server = createServer();
  server.on('error', function (error) {
    if (error && error.code === 'EADDRINUSE') {
      probeExisting(DEFAULT_PORT).then(function (isOurs) {
        if (isOurs) {
          console.log('Помощник календаря уже запущен — это окно можно закрыть.');
          process.exit(0);
        }
        console.error('Не удалось открыть порт ' + DEFAULT_PORT + '. Возможно, его занимает другая программа.');
        process.exit(1);
      });
      return;
    }
    console.error('Не удалось запустить помощника календаря: ' + (error && error.code ? error.code : 'ошибка'));
    process.exit(1);
  });
  server.listen(DEFAULT_PORT, HOST, function () {
    console.log('');
    console.log('  Помощник календаря для таймера');
    console.log('  Слушает http://' + HOST + ':' + DEFAULT_PORT);
    console.log('  Не закрывайте это окно, пока обновляете календарь.');
    console.log('  Остановить: Ctrl+C.');
    console.log('');
  });
  process.on('SIGINT', function () { server.close(function () { process.exit(0); }); });
}

if (require.main === module) main();

module.exports = { HOST, DEFAULT_PORT, GITHUB_ORIGIN, isAllowedOrigin, validateCalendarUrl, decodeIcs, fetchCalendar, createServer };
