/* Интерфейс календаря рядом с таймером: iCal-ссылка через локальный помощник,
   импорт .ics, кэш событий и подстановка заказа из истории калькулятора. */
(function () {
  'use strict';

  var CORE = window.PricingCalendarCore;
  var STORAGE_KEY = 'pricing-calculator-calendar-v1';
  var TIMER_KEY = 'pricing-calculator-timer-v1';
  var HISTORY_KEY = 'pricing-calculator-v3';
  var HELPER_ORIGIN = 'http://127.0.0.1:8765';
  var ALLOWED_HOSTS = ['calendar.yandex.ru', 'calendar.yandex.com', 'calendar.yandex.by', 'calendar.yandex.kz', 'calendar.yandex.uz'];
  var DAY = 86400000;
  var HORIZON_DAYS = 7;
  var CACHE_DAYS = 90;
  var AUTO_GAP = 60000;
  var REFRESH_EVERY = 5 * 60 * 1000;
  var STALE_ON_LOAD = 30000;

  var els = {};
  var store = null;
  var settingsOpen = false;
  var refreshing = false;
  var activeController = null;
  var pickedId = '';
  var toastTimer = 0;
  var storageError = '';
  var intervalId = 0;

  var STOP_WORDS = ['для', 'под', 'над', 'при', 'без', 'или', 'как', 'что', 'это', 'эта', 'этот', 'эти',
    'на', 'по', 'до', 'из', 'от', 'у', 'в', 'во', 'к', 'ко', 'с', 'со', 'за', 'о', 'об', 'и', 'а', 'но',
    'не', 'да', 'же', 'бы', 'ли', 'то', 'все', 'весь', 'вся', 'после', 'перед', 'около', 'про', 'через',
    'там', 'тут', 'уже', 'еще', 'его', 'ее', 'их', 'мой', 'моя', 'мои', 'наши', 'наш', 'вы', 'мы', 'они',
    'он', 'она', 'оно', 'ты', 'я', 'этом', 'того', 'который', 'которая', 'которые'];

  function $(id) { return document.getElementById(id); }

  function emptyStore() {
    return { version: 1, url: '', source: 'none', fileName: '', events: [], fetchedAt: 0, lastAttemptAt: 0, lastError: '' };
  }

  function normalizeStore(raw) {
    var out = emptyStore();
    if (!raw || typeof raw !== 'object') return out;
    out.url = typeof raw.url === 'string' ? raw.url : '';
    out.source = raw.source === 'url' || raw.source === 'file' ? raw.source : 'none';
    if (out.source === 'none') { out.url = ''; return out; }
    out.fileName = typeof raw.fileName === 'string' ? raw.fileName : '';
    out.events = (Array.isArray(raw.events) ? raw.events : []).filter(function (event) {
      return event && typeof event.id === 'string' && Number.isFinite(event.start) && Number.isFinite(event.end) && event.end >= event.start;
    }).map(function (event) {
      return {
        id: event.id,
        uid: String(event.uid || ''),
        summary: String(event.summary || 'Событие без названия'),
        location: String(event.location || ''),
        start: Number(event.start),
        end: Number(event.end),
        allDay: !!event.allDay
      };
    });
    out.fetchedAt = Number.isFinite(raw.fetchedAt) ? raw.fetchedAt : 0;
    out.lastAttemptAt = Number.isFinite(raw.lastAttemptAt) ? raw.lastAttemptAt : 0;
    out.lastError = typeof raw.lastError === 'string' ? raw.lastError : '';
    if (out.source === 'url' && !out.url) { out.source = 'none'; out.events = []; out.fetchedAt = 0; }
    return out;
  }

  function loadStore() {
    try {
      var raw = localStorage.getItem(STORAGE_KEY);
      return normalizeStore(raw ? JSON.parse(raw) : null);
    } catch (error) {
      return emptyStore();
    }
  }

  function saveStore() {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify({
        version: 1,
        url: store.url,
        source: store.source,
        fileName: store.fileName,
        events: store.events,
        fetchedAt: store.fetchedAt,
        lastAttemptAt: store.lastAttemptAt,
        lastError: store.lastError
      }));
      storageError = '';
      return true;
    } catch (error) {
      storageError = 'Не удалось сохранить данные календаря в браузере: возможно, закончилось место.';
      return false;
    }
  }

  function readTimerStore() {
    try {
      var raw = localStorage.getItem(TIMER_KEY);
      var data = raw ? JSON.parse(raw) : null;
      if (data && typeof data === 'object') return data;
    } catch (error) { /* ниже вернём пустое состояние */ }
    return { version: 1, active: null, sessions: [], selection: { recordId: '', taskId: '' } };
  }

  function historyRecords() {
    try {
      var raw = localStorage.getItem(HISTORY_KEY);
      var data = raw ? JSON.parse(raw) : null;
      var list = data && Array.isArray(data.history) ? data.history : [];
      return list.filter(function (record) { return record && typeof record === 'object' && record.id; });
    } catch (error) {
      return [];
    }
  }

  function plural(n, one, few, many) {
    var mod10 = n % 10, mod100 = n % 100;
    if (mod10 === 1 && mod100 !== 11) return one;
    if (mod10 >= 2 && mod10 <= 4 && (mod100 < 10 || mod100 >= 20)) return few;
    return many;
  }

  function pad2(n) { return n < 10 ? '0' + n : String(n); }
  function startOfDay(ms) {
    var d = new Date(ms);
    return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  }
  function fmtTime(ms) {
    var d = new Date(ms);
    return pad2(d.getHours()) + ':' + pad2(d.getMinutes());
  }
  function fmtDayMonth(ms) {
    var d = new Date(ms);
    var month = d.toLocaleDateString('ru-RU', { month: 'short' }).replace('.', '');
    return d.getDate() + ' ' + month;
  }
  function fmtDateTime(ms) {
    var sameDay = startOfDay(ms) === startOfDay(Date.now());
    return (sameDay ? 'сегодня' : fmtDayMonth(ms)) + ', ' + fmtTime(ms);
  }
  function capitalize(value) { return value ? value.charAt(0).toUpperCase() + value.slice(1) : value; }

  function toLocalEvents(occurrences) {
    var out = [];
    for (var i = 0; i < occurrences.length && out.length < 800; i++) {
      var occ = occurrences[i];
      var start = occ.start;
      var end = Math.max(occ.start, occ.end);
      if (occ.allDay) {
        var date = new Date(occ.start);
        var localStart = new Date(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()).getTime();
        var duration = Math.max(DAY, occ.end - occ.start);
        start = localStart;
        end = localStart + duration;
      }
      out.push({
        id: String(occ.id || (occ.uid + '@' + occ.start)),
        uid: String(occ.uid || ''),
        summary: String(occ.summary || '').trim() || 'Событие без названия',
        location: String(occ.location || '').trim(),
        start: start,
        end: end,
        allDay: !!occ.allDay
      });
    }
    return out;
  }

  function parseCalendar(text, now) {
    return toLocalEvents(CORE.occurrencesFromICS(text, now - DAY, now + CACHE_DAYS * DAY));
  }

  function upcomingEvents(now) {
    return store.events.filter(function (event) {
      var alive = event.end > now || (event.end === event.start && event.start >= now);
      return alive && event.start < now + HORIZON_DAYS * DAY;
    }).sort(function (a, b) {
      return a.start - b.start || a.end - b.end || (a.summary < b.summary ? -1 : a.summary > b.summary ? 1 : 0);
    });
  }

  function normalizeText(value) {
    return String(value || '').toLowerCase().replace(/ё/g, 'е');
  }

  function stem(token) {
    if (token.length <= 3) return token;
    return token.replace(/(иями|ями|ами|ого|ему|ому|ыми|ими|иях|ах|ях|ов|ев|ей|ой|ый|ий|ая|яя|ое|ее|ые|ие|ую|юю|ам|ям|ом|ем|у|ю|а|я|о|е|ы|и|ь)$/, '') || token;
  }

  function tokensFor(value) {
    var raw = normalizeText(value).split(/[^a-zа-я0-9]+/i);
    var seen = Object.create(null);
    var out = [];
    raw.forEach(function (token) {
      if (!token || token.length < 2 || /^\d+$/.test(token) || STOP_WORDS.indexOf(token) >= 0) return;
      var stemmed = stem(token);
      if (!stemmed || seen[stemmed]) return;
      seen[stemmed] = true;
      out.push(stemmed);
    });
    return out;
  }

  function scoreTokens(candidateTokens, eventSet) {
    var score = 0;
    candidateTokens.forEach(function (token) { if (eventSet[token]) score += token.length; });
    return score;
  }

  function matchEvent(event, records) {
    var eventTokens = tokensFor([event.summary, event.location].join(' '));
    if (!eventTokens.length) return null;
    var eventSet = Object.create(null);
    eventTokens.forEach(function (token) { eventSet[token] = true; });
    var best = null;
    records.forEach(function (record) {
      var recordId = String(record.id || '');
      if (!recordId) return;
      var recordLabel = String(record.client || record.serviceLabel || '').trim() || 'Без названия';
      var recordScore = scoreTokens(tokensFor(recordLabel), eventSet);
      function consider(taskId, taskLabel, score, extra) {
        if (!(score > 0)) return;
        var total = score + extra;
        if (!best || total > best.total + 0.0001) {
          best = { recordId: recordId, taskId: taskId, recordLabel: recordLabel, taskLabel: taskLabel, score: score, total: total };
        }
      }
      if (recordScore > 0) consider('', '', recordScore, 0);
      (Array.isArray(record.tasks) ? record.tasks : []).forEach(function (task) {
        if (!task || !task.id) return;
        var taskName = String(task.name || '').trim();
        if (!taskName) return;
        var taskScore = scoreTokens(tokensFor(taskName), eventSet);
        // Совпадение с названием задачи важнее частичного совпадения с клиентом:
        // иначе событие «Клиент — Задача» проигрывало бы записи без задачи.
        if (taskScore > 0) consider(String(task.id), taskName, taskScore, recordScore * 0.5 + 0.1);
      });
    });
    return best;
  }

  function notify(message) {
    if (!els.timerToast) return;
    els.timerToast.textContent = message;
    els.timerToast.classList.add('show');
    if (toastTimer) clearTimeout(toastTimer);
    toastTimer = setTimeout(function () {
      els.timerToast.classList.remove('show');
      toastTimer = 0;
    }, 4200);
  }

  function setUrlError(message) {
    if (!els.calUrlError) return;
    els.calUrlError.textContent = message || '';
    els.calUrlError.hidden = !message;
  }
  function setFileError(message) {
    if (!els.calFileError) return;
    els.calFileError.textContent = message || '';
    els.calFileError.hidden = !message;
  }

  function setReveal(reveal) {
    if (!els.calUrl) return;
    els.calUrl.type = reveal ? 'text' : 'password';
    els.calUrlShow.textContent = reveal ? 'Скрыть' : 'Показать';
    els.calUrlShow.setAttribute('aria-pressed', reveal ? 'true' : 'false');
  }

  function fillUrlInput() {
    if (els.calUrl) els.calUrl.value = store.url || '';
  }

  function validateIcalUrl(raw) {
    var url;
    try { url = new URL(raw); } catch (error) { return null; }
    if (url.protocol !== 'https:') return null;
    if (url.username || url.password) return null;
    if (url.port && url.port !== '443') return null;
    if (ALLOWED_HOSTS.indexOf(url.hostname.toLowerCase()) < 0) return null;
    url.hash = '';
    return url.toString();
  }

  function renderSettings() {
    if (!els.calSettings) return;
    els.calSettings.hidden = !settingsOpen;
    els.calSettingsToggle.setAttribute('aria-expanded', settingsOpen ? 'true' : 'false');
    els.calSettingsToggle.textContent = store.source === 'none' && !store.url ? 'Подключить' : 'Настроить';
    els.calForgetBtn.hidden = !(store.source !== 'none' || store.url);
    els.calForgetBtn.disabled = refreshing;
  }

  function renderStatus() {
    if (!els.calStatus) return;
    var now = Date.now();
    var upcoming = upcomingEvents(now);
    var badge = '';
    var text = '';
    var tone = '';
    if (store.source === 'none') {
      badge = 'Не подключён';
      text = 'Календарь пока не подключён.';
      els.calRefreshBtn.hidden = true;
      els.calRefreshBtn.disabled = false;
    } else {
      badge = upcoming.length ? upcoming.length + ' ' + plural(upcoming.length, 'событие', 'события', 'событий') : 'Нет событий';
      if (store.source === 'file') {
        text = 'Загружен файл «' + (store.fileName || 'календарь.ics') + '» · ' + fmtDateTime(store.fetchedAt) +
          '. Чтобы обновить события, загрузите свежий файл.';
        tone = 'ok';
        els.calRefreshBtn.hidden = true;
        els.calRefreshBtn.disabled = false;
      } else {
        els.calRefreshBtn.hidden = false;
        els.calRefreshBtn.disabled = refreshing;
        els.calRefreshBtn.textContent = refreshing ? 'Обновляю…' : 'Обновить';
        if (refreshing) {
          text = 'Обновляю календарь…';
        } else if (store.lastError) {
          text = 'Не удалось обновить: ' + store.lastError;
          if (store.fetchedAt) text += ' Показаны сохранённые события от ' + fmtDateTime(store.fetchedAt) + '.';
          tone = 'error';
        } else if (store.fetchedAt) {
          text = 'Обновлено ' + fmtDateTime(store.fetchedAt) + ' · проверка каждые 5 минут, пока вкладка открыта.';
          tone = 'ok';
        } else {
          text = 'Календарь подключён, но события ещё не загружены.';
        }
      }
    }
    if (storageError) { text += ' ' + storageError; tone = 'error'; }
    els.calBadge.textContent = badge;
    els.calStatus.textContent = text;
    els.calStatus.dataset.tone = tone;
  }

  function timeLabel(event, now) {
    if (event.allDay) {
      var days = Math.max(1, Math.round((event.end - event.start) / DAY));
      return days > 1 ? 'Весь день · ' + days + ' ' + plural(days, 'день', 'дня', 'дней') : 'Весь день';
    }
    var text = fmtTime(event.start);
    if (event.end > event.start) {
      text += '–' + fmtTime(event.end);
      if (startOfDay(event.start) !== startOfDay(event.end)) text += ' · до ' + fmtDayMonth(event.end);
    }
    return text;
  }

  function appendMatchText(container, match) {
    container.appendChild(document.createTextNode('Заказ: '));
    var strong = document.createElement('strong');
    strong.textContent = match.recordLabel;
    container.appendChild(strong);
    if (match.taskLabel) {
      container.appendChild(document.createTextNode(' · Задача: '));
      var strongTask = document.createElement('strong');
      strongTask.textContent = match.taskLabel;
      container.appendChild(strongTask);
    }
  }

  function renderEvents() {
    if (!els.calEvents || !els.calEmpty) return;
    var now = Date.now();
    var upcoming = upcomingEvents(now);
    var records = historyRecords();
    var timer = readTimerStore();
    var activeTimer = !!(timer && timer.active);
    els.calEvents.textContent = '';
    els.calEvents.hidden = upcoming.length === 0;
    els.calUpcomingHead.hidden = !(store.source !== 'none' || upcoming.length > 0);
    els.calEmpty.hidden = !(store.source !== 'none' && upcoming.length === 0);
    if (!upcoming.length) {
      if (refreshing) els.calEmpty.textContent = 'Загружаю события…';
      else if (store.source === 'url' && store.lastError && !store.fetchedAt) els.calEmpty.textContent = 'События пока не загружены. Проверьте подключение и попробуйте обновить.';
      else els.calEmpty.textContent = 'На ближайшие 7 дней событий нет.';
      return;
    }
    var frag = document.createDocumentFragment();
    upcoming.forEach(function (event) {
      var article = document.createElement('article');
      article.className = 'cal-event';
      article.dataset.calEvent = event.id;
      if (startOfDay(event.start) === startOfDay(now)) article.classList.add('is-today');
      var live = event.start <= now && event.end > now;
      if (live) article.classList.add('is-live');

      var dateBox = document.createElement('div');
      dateBox.className = 'cal-event-date';
      var day = document.createElement('span');
      day.className = 'cal-event-day';
      var diff = Math.round((startOfDay(event.start) - startOfDay(now)) / DAY);
      day.textContent = diff === 0 ? 'Сегодня' : diff === 1 ? 'Завтра' : capitalize(new Date(event.start).toLocaleDateString('ru-RU', { weekday: 'short' }).replace('.', ''));
      var dateNum = document.createElement('time');
      dateNum.className = 'cal-event-date-num';
      dateNum.dateTime = new Date(event.start).toISOString();
      dateNum.textContent = fmtDayMonth(event.start);
      dateBox.appendChild(day);
      dateBox.appendChild(dateNum);

      var body = document.createElement('div');
      body.className = 'cal-event-body';
      var top = document.createElement('div');
      top.className = 'cal-event-top';
      var title = document.createElement('h3');
      title.className = 'cal-event-title';
      title.textContent = event.summary || 'Событие без названия';
      var time = document.createElement('span');
      time.className = 'cal-event-time';
      time.textContent = timeLabel(event, now);
      top.appendChild(title);
      top.appendChild(time);
      body.appendChild(top);

      var meta = document.createElement('div');
      meta.className = 'cal-event-meta';
      if (live) {
        var liveSpan = document.createElement('span');
        liveSpan.className = 'cal-event-live';
        liveSpan.textContent = 'Идёт сейчас';
        meta.appendChild(liveSpan);
      }
      if (event.location) {
        var place = document.createElement('span');
        place.className = 'cal-event-place';
        place.textContent = event.location;
        meta.appendChild(place);
      }
      if (meta.childNodes.length) body.appendChild(meta);

      var actions = document.createElement('div');
      actions.className = 'cal-event-actions';
      var match = matchEvent(event, records);
      if (match) {
        var matchInfo = document.createElement('span');
        matchInfo.className = 'cal-event-match';
        appendMatchText(matchInfo, match);
        actions.appendChild(matchInfo);
        var button = document.createElement('button');
        button.type = 'button';
        button.className = 'btn btn-small cal-pick-btn';
        button.dataset.calPick = event.id;
        button.textContent = activeTimer ? 'Идёт замер' : pickedId === event.id ? 'Выбрано в таймере' : 'Выбрать в таймере';
        if (pickedId === event.id) button.classList.add('is-picked');
        if (activeTimer) button.title = 'Сначала завершите текущий замер в таймере';
        actions.appendChild(button);
      } else {
        var noMatch = document.createElement('span');
        noMatch.className = 'cal-event-match cal-event-nomatch';
        noMatch.textContent = records.length ? 'Подходящий заказ не найден' : 'В истории пока нет заказов';
        actions.appendChild(noMatch);
        var link = document.createElement('a');
        link.className = 'cal-event-link';
        link.href = 'index.html';
        link.textContent = 'Открыть калькулятор';
        actions.appendChild(link);
      }
      body.appendChild(actions);

      article.appendChild(dateBox);
      article.appendChild(body);
      frag.appendChild(article);
    });
    els.calEvents.appendChild(frag);
  }

  function renderAll() {
    renderSettings();
    renderStatus();
    renderEvents();
  }

  function cancelActiveRequest() {
    if (activeController) {
      try { activeController.abort(); } catch (error) { /* уже завершился */ }
      activeController = null;
    }
    refreshing = false;
  }

  function refresh(force) {
    if (store.source !== 'url' || !store.url) return;
    if (refreshing && !force) return;
    if (activeController) {
      try { activeController.abort(); } catch (error) { /* уже завершился */ }
      activeController = null;
    }
    var controller = new AbortController();
    activeController = controller;
    refreshing = true;
    var url = store.url;
    var started = Date.now();
    var timedOut = false;
    store.lastAttemptAt = started;
    store.lastError = '';
    saveStore();
    renderAll();
    var timeoutId = setTimeout(function () {
      timedOut = true;
      try { controller.abort(); } catch (error) { /* уже завершился */ }
    }, 25000);
    (async function () {
      try {
        var response = await window.fetch(HELPER_ORIGIN + '/fetch', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ url: url }),
          signal: controller.signal,
          cache: 'no-store'
        });
        var data = null;
        try { data = await response.json(); } catch (error) { /* ответ без JSON */ }
        if (!response.ok || !data || !data.ok) {
          throw new Error((data && data.error) || ('Помощник календаря ответил ошибкой ' + response.status + '.'));
        }
        if (!data.ics) throw new Error('Помощник календаря не прислал данные.');
        if (activeController !== controller) return;
        var parsed;
        try {
          parsed = parseCalendar(data.ics, Date.now());
        } catch (parseError) {
          throw new Error('Не удалось разобрать календарь: ' + (parseError && parseError.message ? parseError.message : 'неизвестная ошибка'));
        }
        if (activeController !== controller) return;
        if (store.source !== 'url' || store.url !== url) return;
        var fetchedAt = data.fetchedAt ? Date.parse(data.fetchedAt) : NaN;
        store.events = parsed;
        store.fetchedAt = Number.isFinite(fetchedAt) ? fetchedAt : Date.now();
        store.lastError = '';
        store.lastAttemptAt = started;
        pickedId = '';
        saveStore();
      } catch (error) {
        if (activeController !== controller) return;
        if (controller.signal.aborted && !timedOut) return;
        var message;
        if (timedOut) {
          message = 'Помощник календаря не ответил за 25 секунд. Проверьте интернет и то, что calendar-bridge.cmd запущен.';
        } else if (error instanceof TypeError) {
          message = 'Помощник календаря не отвечает. Запустите calendar-bridge.cmd из папки калькулятора; таймер должен быть открыт по адресу GitHub Pages или localhost.';
        } else {
          message = (error && error.message) || 'Не удалось обновить календарь.';
        }
        store.lastError = message;
        store.lastAttemptAt = started;
        saveStore();
      } finally {
        clearTimeout(timeoutId);
        if (activeController === controller) {
          activeController = null;
          refreshing = false;
          renderAll();
        }
      }
    })();
  }

  function maybeAutoRefresh() {
    if (store.source !== 'url' || !store.url || refreshing) return;
    if (Date.now() - (store.lastAttemptAt || 0) > AUTO_GAP) refresh(false);
  }

  function onSubmitUrl(event) {
    event.preventDefault();
    setUrlError('');
    var raw = els.calUrl.value.trim();
    if (!raw) {
      setUrlError('Вставьте ссылку iCal из настроек Яндекс Календаря.');
      els.calUrl.focus();
      return;
    }
    var url = validateIcalUrl(raw);
    if (!url) {
      setUrlError('Это не похоже на ссылку iCal. Откройте Яндекс Календарь → Настройки → Экспорт и скопируйте ссылку вида https://calendar.yandex.ru/export/ics.xml?...');
      els.calUrl.focus();
      return;
    }
    var changed = url !== store.url || store.source !== 'url';
    store.url = url;
    if (changed) {
      store.source = 'url';
      store.fileName = '';
      store.events = [];
      store.fetchedAt = 0;
      store.lastError = '';
      store.lastAttemptAt = 0;
    }
    saveStore();
    fillUrlInput();
    setReveal(false);
    settingsOpen = false;
    renderAll();
    refresh(true);
  }

  function readFileText(file) {
    if (file && typeof file.text === 'function') return file.text();
    return new Promise(function (resolve, reject) {
      try {
        var reader = new FileReader();
        reader.onload = function () { resolve(String(reader.result || '')); };
        reader.onerror = function () { reject(new Error('Не удалось прочитать файл.')); };
        reader.readAsText(file);
      } catch (error) { reject(error); }
    });
  }

  function importICS(text, fileName) {
    var parsed;
    try {
      parsed = parseCalendar(text, Date.now());
    } catch (error) {
      setFileError((error && error.message) || 'Не удалось разобрать файл календаря.');
      return false;
    }
    cancelActiveRequest();
    store.source = 'file';
    store.fileName = fileName || 'календарь.ics';
    store.events = parsed;
    store.fetchedAt = Date.now();
    store.lastError = '';
    store.lastAttemptAt = 0;
    pickedId = '';
    setFileError('');
    setUrlError('');
    saveStore();
    settingsOpen = false;
    renderAll();
    notify(parsed.length ? 'Календарь загружен из файла. События обновятся только после новой загрузки.' : 'Файл загружен, но событий в ближайшие месяцы не найдено.');
    return true;
  }

  async function onFileChosen() {
    setFileError('');
    var file = els.calFileInput.files && els.calFileInput.files[0];
    if (!file) return;
    if (file.size > 5 * 1024 * 1024) {
      setFileError('Файл больше 5 МБ — такой календарь не поддерживается.');
      els.calFileInput.value = '';
      return;
    }
    try {
      var text = await readFileText(file);
      importICS(text, file.name);
    } catch (error) {
      setFileError('Не удалось прочитать файл. Попробуйте ещё раз.');
    }
    els.calFileInput.value = '';
  }

  function onForget() {
    var confirmed = true;
    try {
      confirmed = window.confirm('Отключить календарь? Ссылка iCal и сохранённые события будут удалены из этого браузера.');
    } catch (error) { /* confirm недоступен — считаем согласием */ }
    if (!confirmed) return;
    cancelActiveRequest();
    store = emptyStore();
    pickedId = '';
    storageError = '';
    settingsOpen = true;
    setReveal(false);
    setUrlError('');
    setFileError('');
    fillUrlInput();
    try { localStorage.removeItem(STORAGE_KEY); } catch (error) { /* не критично */ }
    renderAll();
    notify('Календарь отключён. Ссылка и сохранённые события удалены.');
  }

  function applyMatch(eventId) {
    var upcoming = upcomingEvents(Date.now());
    var event = null;
    for (var i = 0; i < upcoming.length; i++) if (upcoming[i].id === eventId) { event = upcoming[i]; break; }
    if (!event) return;
    var timer = readTimerStore();
    if (timer.active) {
      notify('Сейчас идёт замер. Сначала завершите или отмените его в таймере.');
      return;
    }
    var records = historyRecords();
    if (!records.length) {
      notify('В истории пока нет сохранённых заказов. Рассчитайте заказ в калькуляторе и сохраните его.');
      return;
    }
    var match = matchEvent(event, records);
    if (!match) return;
    var exists = records.some(function (record) { return String(record.id) === match.recordId; });
    if (!exists) return;
    var next = Object.assign({}, timer, {
      version: 1,
      active: null,
      sessions: Array.isArray(timer.sessions) ? timer.sessions : [],
      selection: { recordId: match.recordId, taskId: match.taskId }
    });
    try {
      localStorage.setItem(TIMER_KEY, JSON.stringify(next));
    } catch (error) {
      notify('Не удалось выбрать заказ: браузер не разрешил сохранить данные таймера.');
      return;
    }
    pickedId = eventId;
    window.dispatchEvent(new CustomEvent('pricing:timer-refresh'));
    renderAll();
    notify('В таймере выбран заказ «' + match.recordLabel + '»' + (match.taskLabel ? ' · задача «' + match.taskLabel + '»' : '') + '.');
    if (els.timerBoard && typeof els.timerBoard.scrollIntoView === 'function') {
      try { els.timerBoard.scrollIntoView({ behavior: 'smooth', block: 'center' }); } catch (error) { /* старые браузеры */ }
    }
  }

  function bind() {
    els.calRefreshBtn.addEventListener('click', function () { if (!refreshing) refresh(true); });
    els.calSettingsToggle.addEventListener('click', function () {
      settingsOpen = !settingsOpen;
      if (settingsOpen) { fillUrlInput(); setUrlError(''); setFileError(''); }
      renderSettings();
    });
    els.calUrlShow.addEventListener('click', function () {
      setReveal(els.calUrl.type === 'password');
    });
    els.calUrl.addEventListener('input', function () { setUrlError(''); });
    els.calSettingsForm.addEventListener('submit', onSubmitUrl);
    els.calFileInput.addEventListener('change', onFileChosen);
    els.calForgetBtn.addEventListener('click', onForget);
    els.calEvents.addEventListener('click', function (event) {
      var button = event.target && event.target.closest ? event.target.closest('[data-cal-pick]') : null;
      if (!button) return;
      applyMatch(button.getAttribute('data-cal-pick'));
    });
    document.addEventListener('change', function (event) {
      if (event.target === els.recordSelect || event.target === els.taskSelect) {
        pickedId = '';
        renderEvents();
      }
    });
    window.addEventListener('storage', function (event) {
      if (event.key === HISTORY_KEY || event.key === TIMER_KEY || event.key === STORAGE_KEY || event.key === null) {
        store = loadStore();
        renderAll();
      }
    });
    window.addEventListener('focus', function () {
      pickedId = '';
      renderEvents();
      maybeAutoRefresh();
    });
    document.addEventListener('visibilitychange', function () {
      if (!document.hidden) maybeAutoRefresh();
    });
    window.addEventListener('pageshow', maybeAutoRefresh);
    window.addEventListener('online', maybeAutoRefresh);
  }

  function collectEls() {
    ['calPanel', 'calBadge', 'calStatus', 'calRefreshBtn', 'calSettingsToggle', 'calSettings', 'calSettingsForm',
      'calUrl', 'calUrlShow', 'calUrlError', 'calFileInput', 'calFileError', 'calForgetBtn', 'calEvents', 'calEmpty',
      'calUpcomingHead', 'timerBoard', 'timerToast', 'recordSelect', 'taskSelect'].forEach(function (id) { els[id] = $(id); });
  }

  function init() {
    collectEls();
    if (!els.calPanel) return;
    if (!CORE) {
      els.calBadge.textContent = 'Недоступен';
      els.calStatus.textContent = 'Не удалось загрузить модуль календаря. Обновите страницу.';
      els.calStatus.dataset.tone = 'error';
      return;
    }
    store = loadStore();
    settingsOpen = store.source === 'none' && !store.url;
    bind();
    setReveal(false);
    fillUrlInput();
    renderAll();
    if (store.source === 'url' && Date.now() - (store.lastAttemptAt || 0) > STALE_ON_LOAD) refresh(false);
    intervalId = setInterval(function () {
      if (store.source === 'url' && store.url && !refreshing) refresh(false);
    }, REFRESH_EVERY);
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
