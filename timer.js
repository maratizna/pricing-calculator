(function () {
  'use strict';

  var TIMER_KEY = 'pricing-calculator-timer-v1';
  var HISTORY_KEY = 'pricing-calculator-v3';
  var MAX_SESSIONS_SHOWN = 30;
  var BASE_TITLE = 'Таймер работы — Калькулятор цен';

  var el = {};
  var tickTimer = null;
  var toastTimer = null;
  var store = loadStore();

  function $(id) { return document.getElementById(id); }

  function pad2(value) { return value < 10 ? '0' + value : String(value); }

  function makeId() {
    return Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
  }

  function clear(node) {
    while (node && node.firstChild) node.removeChild(node.firstChild);
  }

  function fmtClock(ms) {
    var total = Math.max(0, Math.floor(Number(ms) / 1000));
    var hours = Math.floor(total / 3600);
    var minutes = Math.floor((total % 3600) / 60);
    var seconds = total % 60;
    return pad2(hours) + ':' + pad2(minutes) + ':' + pad2(seconds);
  }

  function fmtDuration(ms) {
    var value = Number(ms);
    if (!Number.isFinite(value) || value <= 0) return '0 мин';
    var sec = Math.max(0, Math.floor(value / 1000));
    if (sec === 0) return 'меньше секунды';
    if (sec < 60) return sec + ' с';
    var totalMin = Math.floor(sec / 60);
    var hours = Math.floor(totalMin / 60);
    var minutes = totalMin % 60;
    var rest = sec % 60;
    if (hours > 0) return hours + ' ч' + (minutes ? ' ' + minutes + ' мин' : '');
    return minutes + ' мин' + (rest ? ' ' + rest + ' с' : '');
  }

  function plural(n, one, few, many) {
    var a = Math.abs(n) % 100;
    var b = a % 10;
    if (a > 10 && a < 20) return many;
    if (b === 1) return one;
    if (b >= 2 && b <= 4) return few;
    return many;
  }

  function normalizeActive(raw) {
    if (!raw || typeof raw !== 'object') return null;
    var recordId = String(raw.recordId || '');
    if (!recordId) return null;
    var accumulatedMs = Number(raw.accumulatedMs);
    if (!Number.isFinite(accumulatedMs) || accumulatedMs < 0) accumulatedMs = 0;
    var status = raw.status === 'paused' ? 'paused' : 'running';
    var startedAt = Number(raw.startedAt);
    if (status === 'running' && (!Number.isFinite(startedAt) || startedAt <= 0)) {
      status = 'paused';
      startedAt = null;
    } else if (status === 'paused') {
      startedAt = null;
    }
    var beganAt = Number(raw.beganAt);
    if (!Number.isFinite(beganAt) || beganAt <= 0) beganAt = startedAt || Date.now();
    return {
      recordId: recordId,
      taskId: raw.taskId ? String(raw.taskId) : '',
      recordLabel: String(raw.recordLabel || 'Заказ'),
      taskLabel: raw.taskLabel ? String(raw.taskLabel) : '',
      startedAt: startedAt,
      accumulatedMs: accumulatedMs,
      status: status,
      beganAt: beganAt
    };
  }

  function normalizeSession(raw) {
    if (!raw || typeof raw !== 'object') return null;
    var durationMs = Math.round(Number(raw.durationMs));
    if (!Number.isFinite(durationMs) || durationMs <= 0) return null;
    var endedAt = Number(raw.endedAt);
    if (!Number.isFinite(endedAt) || endedAt <= 0) endedAt = Date.now();
    var startedAt = Number(raw.startedAt);
    if (!Number.isFinite(startedAt) || startedAt <= 0) startedAt = Math.max(0, endedAt - durationMs);
    return {
      id: raw.id ? String(raw.id) : makeId(),
      recordId: String(raw.recordId || ''),
      taskId: raw.taskId ? String(raw.taskId) : '',
      recordLabel: String(raw.recordLabel || 'Заказ'),
      taskLabel: raw.taskLabel ? String(raw.taskLabel) : '',
      startedAt: startedAt,
      endedAt: endedAt,
      durationMs: durationMs
    };
  }

  function normalizeStore(raw) {
    var out = { version: 1, active: null, sessions: [], selection: { recordId: '', taskId: '' } };
    if (!raw || typeof raw !== 'object') return out;
    out.active = normalizeActive(raw.active);
    out.sessions = (Array.isArray(raw.sessions) ? raw.sessions : []).map(normalizeSession).filter(Boolean);
    var selection = raw.selection && typeof raw.selection === 'object' ? raw.selection : {};
    out.selection.recordId = selection.recordId ? String(selection.recordId) : '';
    out.selection.taskId = selection.taskId ? String(selection.taskId) : '';
    return out;
  }

  function readStoreRaw() {
    try {
      var raw = localStorage.getItem(TIMER_KEY);
      if (!raw) return {};
      return JSON.parse(raw);
    } catch (error) {
      return {};
    }
  }

  function loadStore() {
    return normalizeStore(readStoreRaw());
  }

  function cloneStore() {
    return JSON.parse(JSON.stringify(store));
  }

  function setStatus(text, isError) {
    if (!el.timerStatus) return;
    el.timerStatus.textContent = text;
    el.timerStatus.classList.toggle('is-error', !!isError);
  }

  function toast(message) {
    if (!el.timerToast) return;
    el.timerToast.textContent = message;
    el.timerToast.classList.add('show');
    if (toastTimer) clearTimeout(toastTimer);
    toastTimer = setTimeout(function () {
      el.timerToast.classList.remove('show');
      toastTimer = null;
    }, 2800);
  }

  function saveStore() {
    try {
      localStorage.setItem(TIMER_KEY, JSON.stringify({
        version: 1,
        active: store.active,
        sessions: store.sessions,
        selection: store.selection
      }));
      setStatus('Сохранено в браузере', false);
      return true;
    } catch (error) {
      setStatus('Не удалось сохранить', true);
      toast('Браузер не дал сохранить таймер. Проверьте настройки хранилища.');
      return false;
    }
  }

  function historyRecords() {
    try {
      var raw = localStorage.getItem(HISTORY_KEY);
      if (!raw) return [];
      var data = JSON.parse(raw);
      var list = data && Array.isArray(data.history) ? data.history : [];
      return list.filter(function (record) { return record && typeof record === 'object' && record.id; });
    } catch (error) {
      return [];
    }
  }

  function findRecord(records, id) {
    if (!id) return null;
    for (var i = 0; i < records.length; i++) {
      if (String(records[i].id) === String(id)) return records[i];
    }
    return null;
  }

  function recordLabel(record) {
    if (!record) return 'Заказ';
    var label = String(record.client || record.serviceLabel || '').trim();
    return label || 'Без названия';
  }

  function tasksOf(record) {
    if (!record || !Array.isArray(record.tasks)) return [];
    return record.tasks.filter(function (task) { return task && typeof task === 'object' && task.id; });
  }

  function findTask(tasks, taskId) {
    if (!taskId) return null;
    for (var i = 0; i < tasks.length; i++) {
      if (String(tasks[i].id) === String(taskId)) return tasks[i];
    }
    return null;
  }

  function dateShort(timestamp) {
    var date = new Date(Number(timestamp));
    if (!Number.isFinite(date.getTime())) return '';
    return date.toLocaleDateString('ru-RU', { day: '2-digit', month: '2-digit' });
  }

  function recordOptionLabel(record) {
    var parts = [];
    var date = dateShort(record.createdAt);
    if (date) parts.push(date);
    parts.push(recordLabel(record));
    var service = String(record.serviceLabel || '').trim();
    if (service) parts.push(service);
    return parts.join(' · ');
  }

  function appendOption(select, value, label, disabled) {
    var option = document.createElement('option');
    option.value = value;
    option.textContent = label;
    if (disabled) option.disabled = true;
    select.appendChild(option);
    return option;
  }

  function ensureSelection() {
    if (store.active) {
      store.selection = { recordId: store.active.recordId, taskId: store.active.taskId || '' };
      return;
    }
    var records = historyRecords();
    var record = findRecord(records, store.selection.recordId);
    if (!record) record = records[0] || null;
    store.selection.recordId = record ? String(record.id) : '';
    if (!record) {
      store.selection.taskId = '';
      return;
    }
    var tasks = tasksOf(record);
    if (store.selection.taskId && !findTask(tasks, store.selection.taskId)) store.selection.taskId = '';
  }

  function availableRecords() {
    var records = historyRecords().slice();
    var active = store.active;
    if (active && !findRecord(records, active.recordId)) {
      records.push({
        id: active.recordId,
        client: active.recordLabel,
        serviceLabel: '',
        createdAt: active.beganAt,
        tasks: active.taskId ? [{ id: active.taskId, name: active.taskLabel || 'Задача' }] : [],
        _activeOnly: true
      });
    }
    return records;
  }

  function renderSelection() {
    var active = store.active;
    var records = availableRecords();
    var hasRecords = records.length > 0;

    clear(el.recordSelect);
    el.recordSelect.disabled = !!active || !hasRecords;
    if (!hasRecords) {
      appendOption(el.recordSelect, '', 'Нет сохранённых заказов', true);
    } else {
      records.forEach(function (record) {
        appendOption(el.recordSelect, String(record.id), recordOptionLabel(record), false);
      });
    }
    el.recordSelect.value = store.selection.recordId || '';

    var record = findRecord(records, store.selection.recordId);
    var tasks = tasksOf(record);
    if (active && record && String(record.id) === active.recordId && active.taskId && !findTask(tasks, active.taskId)) {
      tasks = tasks.concat([{ id: active.taskId, name: active.taskLabel || 'Задача' }]);
    }
    clear(el.taskSelect);
    appendOption(el.taskSelect, '', tasks.length ? 'Весь заказ — без задачи' : 'Весь заказ', false);
    tasks.forEach(function (task, index) {
      appendOption(el.taskSelect, String(task.id), task.name || ('Задача ' + (index + 1)), false);
    });
    if (store.selection.taskId && !findTask(tasks, store.selection.taskId)) store.selection.taskId = '';
    el.taskSelect.value = store.selection.taskId || '';
    el.taskSelect.disabled = !!active || !hasRecords || tasks.length === 0;
    el.setupFields.classList.toggle('is-locked', !!active);
    el.noRecords.hidden = hasRecords;
    el.setupHint.hidden = !hasRecords;

    var hint = '';
    if (active) {
      hint = 'На время замера заказ и задача зафиксированы. Завершите или отмените его, чтобы выбрать другие.';
    } else if (store.selection.taskId) {
      hint = 'Время пойдёт в выбранную задачу заказа. После завершения оно появится в сводке и в истории.';
    } else if (tasks.length) {
      hint = '«Весь заказ» — для работы, которую нельзя отнести к одной задаче. Можно выбрать конкретную задачу.';
    } else {
      hint = 'У этого заказа нет задач, поэтому время запишется на весь заказ.';
    }
    el.setupHint.textContent = hint;
  }

  function timerStats(data) {
    var byRecord = Object.create(null);
    var byTask = Object.create(null);
    data.sessions.forEach(function (session) {
      var recordId = session.recordId || '';
      byRecord[recordId] = (byRecord[recordId] || 0) + session.durationMs;
      var key = recordId + '::' + (session.taskId || '');
      byTask[key] = (byTask[key] || 0) + session.durationMs;
    });
    return { byRecord: byRecord, byTask: byTask };
  }

  function elapsedNow(now) {
    var active = store.active;
    if (!active) return 0;
    if (active.status === 'paused') return active.accumulatedMs;
    return Math.max(0, active.accumulatedMs + Math.max(0, now - active.startedAt));
  }

  function updateClock(now) {
    var current = typeof now === 'number' ? now : Date.now();
    var elapsed = elapsedNow(current);
    var text = fmtClock(elapsed);
    if (el.timerDisplay.textContent !== text) el.timerDisplay.textContent = text;
    if (store.active && store.active.status === 'running') {
      document.title = text + ' — ' + (store.active.taskLabel || store.active.recordLabel || 'замер');
    } else if (store.active) {
      document.title = 'Пауза — ' + (store.active.taskLabel || store.active.recordLabel || 'замер');
    } else {
      document.title = BASE_TITLE;
    }
  }

  function ensureTicker() {
    var running = !!(store.active && store.active.status === 'running');
    if (running && !tickTimer) {
      tickTimer = setInterval(function () { updateClock(Date.now()); }, 250);
    } else if (!running && tickTimer) {
      clearInterval(tickTimer);
      tickTimer = null;
    }
    updateClock(Date.now());
  }

  function renderStage() {
    var active = store.active;
    var state = active ? active.status : 'idle';
    el.timerBoard.setAttribute('data-state', state);
    el.timerState.textContent = active
      ? (active.status === 'running' ? 'Идёт замер' : 'Таймер на паузе')
      : 'Таймер не запущен';
    el.boardBadge.hidden = !active;
    el.boardBadge.textContent = active && active.status === 'paused' ? 'Пауза' : 'Идёт замер';

    var records = availableRecords();
    var record = findRecord(records, store.selection.recordId);
    if (active) {
      el.boardTitle.textContent = active.recordLabel || recordLabel(record);
      el.boardContext.textContent = active.taskId
        ? 'Задача: ' + (active.taskLabel || 'Задача')
        : 'Весь заказ — без привязки к задаче';
    } else if (record) {
      var tasks = tasksOf(record);
      var task = findTask(tasks, store.selection.taskId);
      el.boardTitle.textContent = recordLabel(record);
      if (task) {
        el.boardContext.textContent = 'Задача: ' + (task.name || 'Задача');
      } else {
        var service = String(record.serviceLabel || '').trim();
        el.boardContext.textContent = (service ? service + ' · ' : '') + 'Весь заказ';
      }
    } else {
      el.boardTitle.textContent = 'Выберите заказ';
      el.boardContext.textContent = 'Сохранённые заказы появятся здесь после сохранения расчёта.';
    }

    el.toggleBtn.textContent = !active ? 'Начать замер' : (active.status === 'running' ? 'Пауза' : 'Продолжить');
    el.toggleBtn.disabled = !active && !record;
    el.toggleBtn.setAttribute('data-mode', !active ? 'start' : (active.status === 'running' ? 'pause' : 'resume'));
    el.finishBtn.hidden = !active;
    el.cancelBtn.hidden = !active;

    var stats = timerStats(store);
    var recordId = store.selection.recordId || '';
    var taskId = store.selection.taskId || '';
    el.orderTotal.textContent = fmtDuration(stats.byRecord[recordId] || 0);
    el.taskTotal.textContent = fmtDuration(stats.byTask[recordId + '::' + taskId] || 0);
    el.stageTaskStat.hidden = !taskId;
  }

  function aggregate() {
    var records = historyRecords();
    var groups = Object.create(null);
    var order = [];
    var total = 0;
    store.sessions.forEach(function (session) {
      var recordId = session.recordId || '';
      var group = groups[recordId];
      if (!group) {
        group = {
          recordId: recordId,
          label: session.recordLabel || 'Заказ',
          service: '',
          totalMs: 0,
          count: 0,
          lastAt: 0,
          tasks: Object.create(null)
        };
        groups[recordId] = group;
        order.push(group);
      }
      group.totalMs += session.durationMs;
      group.count += 1;
      group.lastAt = Math.max(group.lastAt, session.endedAt || 0);
      if (session.recordLabel) group.label = session.recordLabel;
      var taskId = session.taskId || '';
      var task = group.tasks[taskId];
      if (!task) {
        task = { id: taskId, label: taskId ? (session.taskLabel || 'Задача') : 'Весь заказ', ms: 0 };
        group.tasks[taskId] = task;
      }
      if (taskId && session.taskLabel) task.label = session.taskLabel;
      task.ms += session.durationMs;
      total += session.durationMs;
    });
    order.forEach(function (group) {
      var record = findRecord(records, group.recordId);
      if (!record) return;
      group.label = recordLabel(record);
      group.service = String(record.serviceLabel || '').trim();
      tasksOf(record).forEach(function (task) {
        var entry = group.tasks[String(task.id)];
        if (entry && task.name) entry.label = String(task.name);
      });
    });
    order.sort(function (a, b) { return b.lastAt - a.lastAt; });
    return { groups: order, total: total };
  }

  function renderSummary() {
    var data = aggregate();
    el.totalTime.textContent = fmtDuration(data.total);
    el.summaryEmpty.hidden = data.groups.length > 0;
    el.timeGroups.hidden = data.groups.length === 0;
    clear(el.timeGroups);
    var fragment = document.createDocumentFragment();
    data.groups.forEach(function (group) {
      var card = document.createElement('article');
      card.className = 'time-order' + (store.selection.recordId === group.recordId ? ' is-selected' : '');

      var head = document.createElement('div');
      head.className = 'time-order-head';
      var copy = document.createElement('div');
      copy.className = 'time-order-copy';
      var title = document.createElement('h3');
      title.textContent = group.label;
      var meta = document.createElement('p');
      meta.className = 'time-order-meta';
      var metaParts = [];
      if (group.service) metaParts.push(group.service);
      metaParts.push(group.count + ' ' + plural(group.count, 'замер', 'замера', 'замеров'));
      meta.textContent = metaParts.join(' · ');
      copy.appendChild(title);
      copy.appendChild(meta);
      var value = document.createElement('strong');
      value.className = 'time-order-total';
      value.textContent = fmtDuration(group.totalMs);
      head.appendChild(copy);
      head.appendChild(value);
      card.appendChild(head);

      var keys = Object.keys(group.tasks).sort(function (a, b) {
        if ((a === '') !== (b === '')) return a === '' ? -1 : 1;
        return group.tasks[b].ms - group.tasks[a].ms;
      });
      if (!(keys.length === 1 && keys[0] === '')) {
        var list = document.createElement('ul');
        list.className = 'time-task-list';
        keys.forEach(function (key) {
          var entry = group.tasks[key];
          var item = document.createElement('li');
          var name = document.createElement('span');
          name.textContent = key ? entry.label : 'Весь заказ';
          var amount = document.createElement('b');
          amount.textContent = fmtDuration(entry.ms);
          item.appendChild(name);
          item.appendChild(amount);
          list.appendChild(item);
        });
        card.appendChild(list);
      }
      fragment.appendChild(card);
    });
    el.timeGroups.appendChild(fragment);
  }

  function renderSessions() {
    var sessions = store.sessions.slice().sort(function (a, b) { return (b.endedAt || 0) - (a.endedAt || 0); });
    var count = sessions.length;
    el.sessionsCount.textContent = count + ' ' + plural(count, 'замер', 'замера', 'замеров');
    el.sessionsEmpty.hidden = count > 0;
    el.sessionsList.hidden = count === 0;
    el.sessionsLimitNote.hidden = count <= MAX_SESSIONS_SHOWN;
    clear(el.sessionsList);
    var fragment = document.createDocumentFragment();
    sessions.slice(0, MAX_SESSIONS_SHOWN).forEach(function (session) {
      var row = document.createElement('div');
      row.className = 'session-row';
      row.setAttribute('data-session-id', session.id);

      var date = document.createElement('time');
      date.className = 'session-date';
      var ended = new Date(session.endedAt);
      var started = new Date(session.startedAt);
      date.dateTime = ended.toISOString();
      date.textContent = ended.toLocaleDateString('ru-RU', { day: 'numeric', month: 'short' }) +
        ' · ' + ended.toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' });
      date.title = 'Начат: ' + started.toLocaleString('ru-RU') + ' · Завершён: ' + ended.toLocaleString('ru-RU');

      var context = document.createElement('div');
      context.className = 'session-context';
      var order = document.createElement('strong');
      order.textContent = session.recordLabel || 'Заказ';
      var task = document.createElement('span');
      task.textContent = session.taskId ? ('Задача: ' + (session.taskLabel || 'Задача')) : 'Весь заказ';
      context.appendChild(order);
      context.appendChild(task);

      var duration = document.createElement('span');
      duration.className = 'session-duration';
      duration.textContent = fmtDuration(session.durationMs);

      var remove = document.createElement('button');
      remove.type = 'button';
      remove.className = 'icon-btn session-remove';
      remove.textContent = '×';
      remove.title = 'Удалить замер';
      remove.setAttribute('aria-label', 'Удалить замер: ' + (session.taskLabel || session.recordLabel || 'замер'));
      remove.setAttribute('data-action', 'remove-session');
      remove.setAttribute('data-session-id', session.id);

      row.appendChild(date);
      row.appendChild(context);
      row.appendChild(duration);
      row.appendChild(remove);
      fragment.appendChild(row);
    });
    el.sessionsList.appendChild(fragment);
  }

  function renderAll() {
    ensureSelection();
    renderSelection();
    renderStage();
    renderSummary();
    renderSessions();
    ensureTicker();
  }

  function onToggle() {
    var now = Date.now();
    var backup = cloneStore();
    if (!store.active) {
      var records = historyRecords();
      var record = findRecord(records, store.selection.recordId);
      if (!record) {
        toast('Сначала сохраните расчёт в историю — тогда заказ появится в таймере.');
        renderAll();
        return;
      }
      var tasks = tasksOf(record);
      var task = findTask(tasks, store.selection.taskId);
      if (store.selection.taskId && !task) {
        toast('Задача не найдена. Выберите её заново.');
        ensureSelection();
        renderAll();
        return;
      }
      store.active = {
        recordId: String(record.id),
        taskId: task ? String(task.id) : '',
        recordLabel: recordLabel(record),
        taskLabel: task ? String(task.name || 'Задача') : '',
        startedAt: now,
        accumulatedMs: 0,
        status: 'running',
        beganAt: now
      };
      store.selection = { recordId: store.active.recordId, taskId: store.active.taskId };
      if (!saveStore()) {
        store = backup;
        renderAll();
        return;
      }
      toast(task ? 'Замер запущен: ' + (task.name || 'задача') : 'Замер запущен по заказу');
      renderAll();
      return;
    }

    var active = store.active;
    if (active.status === 'running') {
      active.accumulatedMs += Math.max(0, now - (active.startedAt || now));
      active.startedAt = null;
      active.status = 'paused';
      if (!saveStore()) {
        store = backup;
        renderAll();
        return;
      }
      toast('Пауза — время не идёт');
      renderAll();
      return;
    }

    active.status = 'running';
    active.startedAt = now;
    if (!saveStore()) {
      store = backup;
      renderAll();
      return;
    }
    toast('Продолжаем замер');
    renderAll();
  }

  function onFinish() {
    var active = store.active;
    if (!active) return;
    var now = Date.now();
    var duration = elapsedNow(now);
    if (duration < 1000) {
      toast('Замер короче секунды. Продолжите его или нажмите «Отменить».');
      return;
    }
    var backup = cloneStore();
    store.sessions.push({
      id: makeId(),
      recordId: active.recordId,
      taskId: active.taskId || '',
      recordLabel: active.recordLabel || 'Заказ',
      taskLabel: active.taskLabel || '',
      startedAt: active.beganAt,
      endedAt: now,
      durationMs: Math.max(1, Math.round(duration))
    });
    store.selection = { recordId: active.recordId, taskId: active.taskId || '' };
    store.active = null;
    if (!saveStore()) {
      store = backup;
      renderAll();
      return;
    }
    toast('Записано: ' + fmtDuration(duration) + ' — ' + (active.taskLabel || 'весь заказ'));
    renderAll();
  }

  function onCancel() {
    var active = store.active;
    if (!active) return;
    if (!window.confirm('Отменить замер? Время не будет записано в историю.')) return;
    var backup = cloneStore();
    store.active = null;
    if (!saveStore()) {
      store = backup;
      renderAll();
      return;
    }
    toast('Замер отменён — время не записано');
    renderAll();
  }

  function onRemoveSession(sessionId) {
    var session = null;
    for (var i = 0; i < store.sessions.length; i++) {
      if (store.sessions[i].id === sessionId) { session = store.sessions[i]; break; }
    }
    if (!session) return;
    var message = 'Удалить замер на ' + fmtDuration(session.durationMs) + ' по заказу «' +
      (session.recordLabel || 'Заказ') + '»? Итоги пересчитаются.';
    if (!window.confirm(message)) return;
    var backup = cloneStore();
    store.sessions = store.sessions.filter(function (entry) { return entry.id !== session.id; });
    if (!saveStore()) {
      store = backup;
      renderAll();
      return;
    }
    toast('Замер удалён, итоги пересчитаны');
    renderAll();
  }

  function refreshFromStorage() {
    store = loadStore();
    renderAll();
  }

  function collectEls() {
    [
      'timerStatus', 'timerToast', 'timerBoard', 'timerState', 'boardTitle', 'boardContext', 'boardBadge',
      'timerDisplay', 'orderTotal', 'stageTaskStat', 'taskTotal', 'toggleBtn', 'finishBtn', 'cancelBtn',
      'setupFields', 'recordSelect', 'taskSelect', 'noRecords', 'setupHint', 'timeGroups', 'totalTime',
      'summaryEmpty', 'sessionsList', 'sessionsEmpty', 'sessionsCount', 'sessionsLimitNote'
    ].forEach(function (id) { el[id] = $(id); });
  }

  function bind() {
    el.toggleBtn.addEventListener('click', onToggle);
    el.finishBtn.addEventListener('click', onFinish);
    el.cancelBtn.addEventListener('click', onCancel);

    el.recordSelect.addEventListener('change', function () {
      if (store.active) { renderAll(); return; }
      var backup = cloneStore();
      store.selection = { recordId: el.recordSelect.value || '', taskId: '' };
      ensureSelection();
      if (!saveStore()) store = backup;
      renderAll();
    });

    el.taskSelect.addEventListener('change', function () {
      if (store.active) { renderAll(); return; }
      var backup = cloneStore();
      store.selection.taskId = el.taskSelect.value || '';
      ensureSelection();
      if (!saveStore()) store = backup;
      renderAll();
    });

    el.sessionsList.addEventListener('click', function (event) {
      var button = event.target.closest ? event.target.closest('[data-action="remove-session"]') : null;
      if (!button) return;
      onRemoveSession(button.getAttribute('data-session-id'));
    });

    window.addEventListener('storage', function (event) {
      if (event.key === TIMER_KEY || event.key === null) {
        refreshFromStorage();
      } else if (event.key === HISTORY_KEY && !store.active && document.visibilityState === 'hidden') {
        refreshFromStorage();
      }
    });

    document.addEventListener('visibilitychange', function () {
      if (!document.hidden) refreshFromStorage();
    });

    window.addEventListener('focus', function () {
      refreshFromStorage();
    });

    window.addEventListener('pageshow', function () {
      refreshFromStorage();
    });

    window.addEventListener('pricing:timer-refresh', function () {
      refreshFromStorage();
    });
  }

  function applyQuerySelection() {
    if (store.active) return;
    try {
      var params = new URLSearchParams(window.location.search);
      var queryRecord = params.get('record');
      var queryTask = params.get('task');
      if (!queryRecord) return;
      var records = historyRecords();
      var record = findRecord(records, queryRecord);
      if (!record) return;
      var taskId = queryTask && findTask(tasksOf(record), queryTask) ? queryTask : '';
      store.selection = { recordId: String(record.id), taskId: taskId };
    } catch (error) {
      console.warn('Не удалось прочитать параметры адреса таймера', error);
    }
  }

  function init() {
    collectEls();
    bind();
    applyQuerySelection();
    renderAll();
    document.documentElement.setAttribute('data-app-ready', '1');
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
