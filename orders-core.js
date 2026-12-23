(function (global) {
  'use strict';
  // Заказы: строки сметы, факт по строкам и «Моя ставка» без старой анкеты.
  // Ключ истории остаётся прежним: его читают таймер и сервисы токенов.
  var HISTORY_KEY = 'pricing-calculator-v3';
  var PROFILE_KEY = 'pricing-calculator-profile-v1';
  var TIMER_KEY = 'pricing-calculator-timer-v1';
  var REPORTS_KEY = 'pricing-calculator-reports-v1';
  var KINDS = ['work', 'travel', 'expense', 'token', 'revision', 'extra'];
  var STATUSES = ['agreed', 'in_work', 'waiting', 'paid'];

  function num(v) {
    if (typeof v === 'number') return isFinite(v) ? v : 0;
    if (v === null || v === undefined) return 0;
    var n = parseFloat(String(v).replace(/\s/g, '').replace(',', '.'));
    return isFinite(n) ? n : 0;
  }
  function clamp(v, lo, hi) { v = num(v); return Math.max(lo, Math.min(hi, v)); }
  function clean(v, max) { return String(v === null || v === undefined ? '' : v).trim().slice(0, max || 240); }
  function uid(prefix) { return (prefix || 'order') + '-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 8); }
  function copy(v) { return JSON.parse(JSON.stringify(v)); }
  function fmtNum(n) {
    n = Number(n);
    if (!isFinite(n)) return '0';
    return n.toLocaleString('ru-RU', { maximumFractionDigits: 2 });
  }
  function plural(n, forms) {
    n = Math.abs(Math.round(num(n)));
    var a = n % 100, b = n % 10;
    if (a > 10 && a < 20) return forms[2];
    if (b === 1) return forms[0];
    if (b >= 2 && b <= 4) return forms[1];
    return forms[2];
  }
  function rounds(n) { return plural(n, ['круг', 'круга', 'кругов']); }

  function defaultProfile() {
    return {
      goalMonthly: 40000, hoursWeek: 12, avgOrderHours: 5,
      tax: 6, nonWorkingWeeks: 6, markup: 20, minPrice: 10000,
      subsMonthly: 0, equipment: 0,
      internIncome: 18000, internHours: 12,
      performer: '', contacts: ''
    };
  }
  function normalizeProfile(raw) {
    raw = raw && typeof raw === 'object' ? raw : {};
    var d = defaultProfile();
    return {
      goalMonthly: Math.max(0, num(raw.goalMonthly === undefined ? d.goalMonthly : raw.goalMonthly)),
      hoursWeek: clamp(raw.hoursWeek === undefined ? d.hoursWeek : raw.hoursWeek, 0, 168),
      avgOrderHours: Math.max(0.1, num(raw.avgOrderHours === undefined ? d.avgOrderHours : raw.avgOrderHours) || d.avgOrderHours),
      tax: clamp(raw.tax === undefined ? d.tax : raw.tax, 0, 60),
      nonWorkingWeeks: clamp(raw.nonWorkingWeeks === undefined ? d.nonWorkingWeeks : raw.nonWorkingWeeks, 0, 51),
      markup: clamp(raw.markup === undefined ? d.markup : raw.markup, 0, 500),
      minPrice: Math.max(0, num(raw.minPrice === undefined ? d.minPrice : raw.minPrice)),
      subsMonthly: Math.max(0, num(raw.subsMonthly)),
      equipment: Math.max(0, num(raw.equipment)),
      internIncome: Math.max(0, num(raw.internIncome === undefined ? d.internIncome : raw.internIncome)),
      internHours: Math.max(0.1, num(raw.internHours === undefined ? d.internHours : raw.internHours) || d.internHours),
      performer: clean(raw.performer, 120),
      contacts: clean(raw.contacts, 400)
    };
  }
  function profileFromLegacy(data) {
    var f = data && data.form && typeof data.form === 'object' ? data.form : {};
    var subsSum = 0;
    if (Array.isArray(data && data.subs)) data.subs.forEach(function (s) { subsSum += Math.max(0, num(s && s.price)); });
    else subsSum = Math.max(0, num(f.subsMonthly));
    return normalizeProfile({
      goalMonthly: f.goalMonthly, hoursWeek: f.internHours || 12, avgOrderHours: 5,
      tax: f.tax, nonWorkingWeeks: f.nonWorkingWeeks, markup: f.markup, minPrice: f.minPrice,
      subsMonthly: subsSum, equipment: f.equipment,
      internIncome: f.internIncome, internHours: f.internHours,
      performer: f.performer, contacts: f.contacts
    });
  }
  function readProfile(storage) {
    try {
      var raw = storage.getItem(PROFILE_KEY);
      if (raw) return normalizeProfile(JSON.parse(raw));
    } catch (e) { /* читаем запасной вариант */ }
    try {
      var legacy = JSON.parse(storage.getItem(HISTORY_KEY) || '{}');
      if (legacy && (legacy.form || legacy.subs)) return profileFromLegacy(legacy);
    } catch (e2) { /* значения по умолчанию */ }
    return defaultProfile();
  }
  function writeProfile(storage, profile) { storage.setItem(PROFILE_KEY, JSON.stringify(normalizeProfile(profile))); }

  // Из цели, часов, налога, простоя и постоянных расходов получаем ставку,
  // при которой после наценки и налогов останется желаемая сумма на руки.
  function deriveProfile(raw) {
    var p = normalizeProfile(raw);
    var weeks = p.nonWorkingWeeks;
    var season = 52 / (52 - weeks);
    var hoursMonth = p.hoursWeek * (52 - weeks) / 12;
    var ordersPerMonth = (hoursMonth > 0 && p.avgOrderHours > 0) ? Math.max(1, Math.ceil(hoursMonth / p.avgOrderHours)) : 0;
    var fixedMonthly = p.subsMonthly + p.equipment;
    var fixedShare = ordersPerMonth > 0 ? fixedMonthly / ordersPerMonth : 0;
    var markupFactor = 1 + p.markup / 100;
    var baseRate = 0;
    if (ordersPerMonth > 0 && p.avgOrderHours > 0) {
      var target = p.goalMonthly / ordersPerMonth;
      var work = (target + fixedShare) / (markupFactor * season) - fixedShare;
      baseRate = Math.max(0, Math.ceil((Math.max(0, work) / p.avgOrderHours) / 10) * 10);
    }
    var internRate = p.internHours > 0 ? p.internIncome / (p.internHours * 52 / 12) : 0;
    return {
      profile: p, baseRate: baseRate, seasonFactor: season, hoursMonth: hoursMonth,
      ordersPerMonth: ordersPerMonth, fixedMonthly: fixedMonthly, fixedShare: fixedShare,
      markupFactor: markupFactor, internRate: internRate,
      internRatio: internRate > 0 ? baseRate / internRate : 0
    };
  }
  function snapshotFromProfile(raw) {
    var d = deriveProfile(raw), p = d.profile;
    return {
      baseRate: d.baseRate, markup: p.markup, tax: p.tax, nonWorkingWeeks: p.nonWorkingWeeks,
      minPrice: p.minPrice, fixedShare: d.fixedShare, ordersPerMonth: d.ordersPerMonth,
      fixedMonthly: d.fixedMonthly
    };
  }
  function normalizeSnapshot(raw) {
    raw = raw && typeof raw === 'object' ? raw : {};
    var d = snapshotFromProfile(defaultProfile());
    return {
      baseRate: Math.max(0, num(raw.baseRate === undefined ? d.baseRate : raw.baseRate)),
      markup: clamp(raw.markup === undefined ? d.markup : raw.markup, 0, 500),
      tax: clamp(raw.tax === undefined ? d.tax : raw.tax, 0, 60),
      nonWorkingWeeks: clamp(raw.nonWorkingWeeks === undefined ? d.nonWorkingWeeks : raw.nonWorkingWeeks, 0, 51),
      minPrice: Math.max(0, num(raw.minPrice === undefined ? d.minPrice : raw.minPrice)),
      fixedShare: Math.max(0, num(raw.fixedShare)),
      ordersPerMonth: Math.max(0, num(raw.ordersPerMonth)),
      fixedMonthly: Math.max(0, num(raw.fixedMonthly))
    };
  }

  function defaultUnit(kind) {
    if (kind === 'work' || kind === 'travel') return 'ч';
    if (kind === 'revision') return 'круг';
    if (kind === 'token') return 'токенов';
    if (kind === 'expense') return 'шт';
    return 'шт';
  }
  function normalizeLine(raw) {
    if (!raw || typeof raw !== 'object') return null;
    var kind = KINDS.indexOf(raw.kind) >= 0 ? raw.kind : 'work';
    return {
      id: raw.id ? String(raw.id) : uid('line'), kind: kind,
      name: clean(raw.name, 160),
      qty: Math.max(0, num(raw.qty)),
      unit: clean(raw.unit, 24) || defaultUnit(kind),
      rate: Math.max(0, num(raw.rate !== undefined ? raw.rate : raw.price)),
      serviceId: raw.serviceId ? String(raw.serviceId) : '',
      operationId: raw.operationId ? String(raw.operationId) : '',
      autoRate: raw.autoRate === true,
      groupId: raw.groupId ? String(raw.groupId) : ''
    };
  }
  function normalizeGroups(raw) {
    if (!Array.isArray(raw)) return [];
    var seen = {}, out = [];
    raw.forEach(function (g) {
      if (!g || typeof g !== 'object' || !g.id) return;
      var id = String(g.id); if (seen[id]) return; seen[id] = true;
      out.push({ id: id, name: clean(g.name, 120) || 'Задача' });
    });
    return out;
  }
  function normalizeTeam(raw) {
    if (!Array.isArray(raw)) return [];
    return raw.filter(function (p) { return p && typeof p === 'object' && (clean(p.name, 120) || num(p.percent)); }).map(function (p) {
      return { id: p.id ? String(p.id) : uid('team'), name: clean(p.name, 120), percent: clamp(p.percent, 0, 100) };
    });
  }
  function defaultOffer() { return { deadline: '5 рабочих дней', prepayment: 50, validity: 7, performer: '', contacts: '' }; }
  function normalizeOffer(raw) {
    raw = raw && typeof raw === 'object' ? raw : {};
    var d = defaultOffer();
    return {
      deadline: clean(raw.deadline === undefined ? d.deadline : raw.deadline, 120) || d.deadline,
      prepayment: clamp(raw.prepayment === undefined ? d.prepayment : raw.prepayment, 0, 100),
      validity: Math.max(1, Math.round(num(raw.validity === undefined ? d.validity : raw.validity) || d.validity)),
      performer: clean(raw.performer, 120), contacts: clean(raw.contacts, 400)
    };
  }
  function normalizeFacts(raw, lines) {
    raw = raw && typeof raw === 'object' ? raw : {};
    var out = { lines: {}, teams: {}, updatedAt: Math.max(0, num(raw.updatedAt)) };
    var allowed = {};
    (lines || []).forEach(function (l) { allowed[l.id] = l; });
    var src = raw.lines && typeof raw.lines === 'object' ? raw.lines : {};
    Object.keys(src).forEach(function (id) {
      if (!allowed[id]) return;
      var cell = src[id];
      if (cell === null || cell === undefined) return;
      var q = cell && typeof cell === 'object' ? cell.qty : cell;
      if (q === '' || q === null || q === undefined) return;
      var n = Number(String(q).replace(/\s/g, '').replace(',', '.'));
      if (!isFinite(n)) return;
      out.lines[id] = { qty: Math.max(0, n) };
    });
    var tsrc = raw.teams && typeof raw.teams === 'object' ? raw.teams : {};
    Object.keys(tsrc).forEach(function (id) {
      if (!allowed[id]) return;
      var list = normalizeTeam(tsrc[id]);
      if (list.length) out.teams[id] = list;
    });
    return out;
  }
  function normalizeOrder(raw) {
    if (!raw || typeof raw !== 'object') return null;
    if (!Array.isArray(raw.lines)) return migrateLegacy(raw);
    var lines = raw.lines.map(normalizeLine).filter(Boolean);
    var offer = normalizeOffer(raw.offer);
    var status = STATUSES.indexOf(raw.status) >= 0 ? raw.status : 'agreed';
    var paid = Math.max(0, num(raw.paidAmount));
    var out = {
      schemaVersion: 2,
      id: raw.id ? String(raw.id) : uid('order'),
      createdAt: Math.max(0, num(raw.createdAt)) || Date.now(),
      updatedAt: Math.max(0, num(raw.updatedAt)) || Math.max(0, num(raw.createdAt)) || Date.now(),
      title: clean(raw.title, 160) || 'Заказ',
      client: clean(raw.client, 120),
      status: status,
      note: String(raw.note === null || raw.note === undefined ? '' : raw.note).slice(0, 4000),
      lines: lines,
      groups: normalizeGroups(raw.groups),
      snapshot: normalizeSnapshot(raw.snapshot),
      offer: offer,
      facts: normalizeFacts(raw.facts, lines),
      paidAmount: paid,
      paidAt: raw.paidAt ? Number(raw.paidAt) || raw.paidAt : '',
      paymentStatus: raw.paymentStatus === 'paid' || raw.paymentStatus === 'partial' ? raw.paymentStatus : 'pending',
      legacy: !!raw.legacy
    };
    // Редизайн не показывал версии и старую анкету, но возвращаться к ним
    // всё равно должно быть можно. Храним исходную смету без изменений:
    // её поля понадобятся прежнему калькулятору после отката.
    if (raw.legacyData && typeof raw.legacyData === 'object') out.legacyData = copy(raw.legacyData);
    return out;
  }

  // Старую смету (задачи/подзадачи/строки расходов) разворачиваем в обычные строки.
  // Числа сохраняем максимально близко к тому, как их считал прежний калькулятор.
  function migrateLegacy(raw) {
    var f = raw.form && typeof raw.form === 'object' ? raw.form : {};
    var lines = [], groups = [], groupIds = {};
    function addLine(line) { line = normalizeLine(line); if (line) lines.push(line); return line; }
    var project = raw.mode === 'project' && Array.isArray(raw.tasks) && raw.tasks.length > 0;
    var workAmount = 0, workHours = 0;
    if (project) {
      (raw.tasks || []).forEach(function (t, ti) {
        if (!t || typeof t !== 'object') return;
        var tid = t.id ? String(t.id) : ('task-' + ti);
        var gid = 'group-' + tid;
        if (!groupIds[gid]) { groupIds[gid] = true; groups.push({ id: gid, name: clean(t.name, 120) || ('Задача ' + (ti + 1)) }); }
        var subs = Array.isArray(t.subs) ? t.subs : [];
        if (subs.length) {
          subs.forEach(function (s, si) {
            if (!s || typeof s !== 'object') return;
            var h = Math.max(0, num(s.hours)), r = Math.max(0, num(s.rate));
            workAmount += h * r; workHours += h;
            addLine({ id: 'work-' + tid + '-' + (s.id || si), kind: 'work', name: s.name || t.name || 'Работа', qty: h, rate: r, groupId: gid });
          });
        } else {
          var th = Math.max(0, num(t.hours)), tr = Math.max(0, num(t.rate));
          workAmount += th * tr; workHours += th;
          addLine({ id: 'work-' + tid, kind: 'work', name: t.name || 'Работа', qty: th, rate: tr, groupId: gid });
        }
        (Array.isArray(t.expenses) ? t.expenses : []).forEach(function (e, ei) {
          if (!e || typeof e !== 'object') return;
          var qty = Math.max(0, num(e.qty)), price = Math.max(0, num(e.price));
          if (qty === 0 && price === 0) return;
          addLine({ id: 'expense-' + tid + '-' + (e.id || ei), kind: 'expense', name: e.name || 'Расход', qty: qty, unit: e.unit || 'шт', rate: price, groupId: gid });
        });
      });
    } else {
      var h0 = Math.max(0, num(f.hours)), r0 = Math.max(0, num(f.rate));
      workAmount += h0 * r0; workHours += h0;
      addLine({ id: 'work-legacy', kind: 'work', name: raw.serviceLabel || raw.service || 'Работа', qty: h0, rate: r0 });
    }
    var baseRate = workHours > 0 ? workAmount / workHours : Math.max(0, num(f.rate));
    var travelHours = Math.max(0, num(f.travelHours));
    if (travelHours > 0) addLine({ id: 'travel-legacy', kind: 'travel', name: 'Дорога', qty: travelHours, rate: baseRate });
    var workWithTravel = workAmount + travelHours * baseRate;
    var urgency = clamp(num(f.urgency), 0, 200);
    if (urgency > 0) addLine({ id: 'urgency-legacy', kind: 'extra', name: 'Срочность', qty: 1, unit: 'шт', rate: workWithTravel * urgency / 100 });
    var rev = Math.max(0, num(f.revisions));
    var revRate = Math.max(0, num(f.revisionPrice));
    if (rev > 0) addLine({ id: 'revision-legacy', kind: 'revision', name: 'Правки', qty: rev, rate: revRate > 0 ? revRate : baseRate });
    var travelCost = Math.max(0, num(f.travelCost));
    if (travelCost > 0) addLine({ id: 'travel-cost-legacy', kind: 'expense', name: 'Транспорт и выезд', qty: 1, unit: 'шт', rate: travelCost });
    (Array.isArray(raw.items) ? raw.items : []).forEach(function (it, ii) {
      if (!it || typeof it !== 'object') return;
      var q = Math.max(0, num(it.qty)), p = Math.max(0, num(it.price));
      if (q === 0 && p === 0) return;
      addLine({ id: 'item-' + (it.id || ii), kind: 'expense', name: it.name || 'Расход', qty: q, unit: it.unit || it.templateUnit || 'шт', rate: p });
    });
    var subsCost = 0;
    if (Array.isArray(raw.subs)) raw.subs.forEach(function (s) { subsCost += Math.max(0, num(s && s.price)); });
    var orders = Math.max(1, num(f.ordersPerMonth) || 1);
    var equip = Math.max(0, num(f.equipment));
    var fixedMonthly = subsCost + equip;
    var snapshot = {
      baseRate: baseRate,
      markup: f.markup === undefined ? 20 : clamp(f.markup, 0, 500),
      tax: f.tax === undefined ? 6 : clamp(f.tax, 0, 60),
      nonWorkingWeeks: f.nonWorkingWeeks === undefined ? 6 : clamp(f.nonWorkingWeeks, 0, 51),
      minPrice: Math.max(0, num(f.minPrice === undefined ? 10000 : f.minPrice)),
      fixedShare: fixedMonthly / orders, ordersPerMonth: orders, fixedMonthly: fixedMonthly
    };
    var paid = Math.max(0, num(raw.paidAmount));
    var pstat = raw.paymentStatus === 'paid' || raw.paymentStatus === 'partial' ? raw.paymentStatus : 'pending';
    var status = STATUSES.indexOf(raw.status) >= 0 ? raw.status : (pstat === 'paid' ? 'paid' : (pstat === 'partial' || paid > 0 ? 'waiting' : (raw.reportFacts ? 'in_work' : 'agreed')));
    var title = clean(raw.serviceLabel, 160) || clean(raw.service, 160) || 'Заказ';
    if (!raw.serviceLabel) { for (var li = 0; li < lines.length; li++) if (lines[li].kind === 'work' && lines[li].name) { title = lines[li].name; break; } }
    return normalizeOrder({
      schemaVersion: 2, legacy: true, id: raw.id || uid('order'),
      legacyData: copy(raw),
      createdAt: raw.createdAt || Date.now(), updatedAt: raw.updatedAt || raw.updatedAt || raw.createdAt || Date.now(),
      title: title, client: raw.client || raw.clientName || '', status: status,
      note: raw.note || (f.orderNote || ''),
      lines: lines, groups: groups, snapshot: snapshot,
      offer: {
        deadline: f.offerDeadline || '5 рабочих дней', prepayment: f.prepayment === undefined ? 50 : f.prepayment,
        validity: f.offerValidity || 7, performer: f.performer || '', contacts: f.contacts || ''
      },
      facts: {}, paidAmount: paid, paidAt: raw.paidAt || '', paymentStatus: pstat
    });
  }

  function createOrder(rawProfile, seed) {
    seed = seed && typeof seed === 'object' ? seed : {};
    var profile = normalizeProfile(rawProfile);
    var snap = snapshotFromProfile(profile);
    var title = clean(seed.title, 160) || 'Новый заказ';
    var hours = Math.max(0, num(seed.hours));
    var travelHours = Math.max(0, num(seed.travelHours));
    var travelCost = Math.max(0, num(seed.travelCost));
    var lines = [];
    if (hours > 0) lines.push(normalizeLine({ id: uid('work'), kind: 'work', name: title, qty: hours, unit: 'ч', rate: snap.baseRate }));
    if (travelHours > 0) lines.push(normalizeLine({ id: uid('travel'), kind: 'travel', name: 'Дорога', qty: travelHours, unit: 'ч', rate: snap.baseRate }));
    if (travelCost > 0) lines.push(normalizeLine({ id: uid('expense'), kind: 'expense', name: 'Транспорт', qty: 1, unit: 'шт', rate: travelCost }));
    if (!lines.length) lines.push(normalizeLine({ id: uid('work'), kind: 'work', name: title, qty: 0, unit: 'ч', rate: snap.baseRate }));
    var now = Date.now();
    return normalizeOrder({
      schemaVersion: 2, id: uid('order'), createdAt: now, updatedAt: now,
      title: title, client: clean(seed.client, 120), status: 'agreed', note: '',
      lines: lines, groups: [], snapshot: snap,
      offer: { deadline: '5 рабочих дней', prepayment: 50, validity: 7, performer: profile.performer, contacts: profile.contacts },
      facts: {}, paidAmount: 0, paidAt: '', paymentStatus: 'pending'
    });
  }

  function readTimerMap(storage) {
    try {
      var raw = JSON.parse(storage.getItem(TIMER_KEY) || '{}');
      return raw && typeof raw === 'object' && Array.isArray(raw.sessions) ? raw : { sessions: [] };
    } catch (e) { return { sessions: [] }; }
  }
  function timerMsByLine(storage, orderId) {
    var out = {};
    readTimerMap(storage).sessions.forEach(function (s) {
      if (!s || String(s.recordId || '') !== String(orderId) || !s.taskId) return;
      var ms = Math.max(0, num(s.durationMs));
      if (ms > 0) out[String(s.taskId)] = (out[String(s.taskId)] || 0) + ms;
    });
    return out;
  }
  function timerMsWholeOrder(storage, orderId) {
    var sum = 0;
    readTimerMap(storage).sessions.forEach(function (s) { if (s && String(s.recordId || '') === String(orderId) && !s.taskId) sum += Math.max(0, num(s.durationMs)); });
    return sum;
  }
  function msToHours(ms) { return Math.round((Math.max(0, num(ms)) / 3600000) * 100) / 100; }

  function effectiveRows(order, mode, timerMs) {
    var isFact = mode === 'fact';
    var facts = order.facts && typeof order.facts === 'object' ? order.facts : { lines: {}, teams: {} };
    var rows = [];
    (order.lines || []).forEach(function (line) {
      var planQty = Math.max(0, num(line.qty));
      var qty = planQty, source = 'plan';
      if (isFact) {
        var cell = facts.lines ? facts.lines[line.id] : null;
        if (cell && cell.qty !== undefined && cell.qty !== null) { qty = Math.max(0, num(cell.qty)); source = 'manual'; }
        else if ((line.kind === 'work' || line.kind === 'travel') && timerMs && num(timerMs[line.id]) > 0) {
          qty = msToHours(timerMs[line.id]); source = 'timer';
        }
      }
      var rate = Math.max(0, num(line.rate));
      var amount = qty * rate;
      var team = isFact && facts.teams && Array.isArray(facts.teams[line.id]) ? facts.teams[line.id] : [];
      var teamPercent = 0;
      team.forEach(function (p) { teamPercent += Math.max(0, num(p.percent)); });
      rows.push({
        id: line.id, kind: line.kind, name: line.name || '', unit: line.unit || defaultUnit(line.kind),
        serviceId: line.serviceId || '', operationId: line.operationId || '', groupId: line.groupId || '',
        rate: rate, qty: qty, planQty: planQty, planAmount: planQty * rate, amount: amount,
        source: source, changed: Math.abs(qty - planQty) > 1e-9,
        teamPercent: teamPercent, teamAmount: isFact ? amount * teamPercent / 100 : 0
      });
    });
    return rows;
  }

  function calcOrder(order, mode, timerMs) {
    order = order || {};
    mode = mode === 'fact' ? 'fact' : 'plan';
    var rows = effectiveRows(order, mode, timerMs || {});
    var snap = normalizeSnapshot(order.snapshot);
    var workCost = 0, direct = 0, hours = 0, teamTotal = 0;
    rows.forEach(function (row) {
      if (row.kind === 'work' || row.kind === 'travel') hours += row.qty;
      if (row.kind === 'expense' || row.kind === 'token') direct += row.amount;
      else workCost += row.amount;
      teamTotal += row.teamAmount || 0;
    });
    var fixedShare = snap.fixedShare;
    var cost = workCost + direct + fixedShare;
    var markupAmount = cost * snap.markup / 100;
    var base = cost + markupAmount;
    var seasonFactor = 52 / (52 - snap.nonWorkingWeeks);
    var gross = base * seasonFactor;
    var taxRate = snap.tax;
    var raw = gross / (1 - taxRate / 100);
    var minApplied = raw > 0 && raw < snap.minPrice;
    var price = minApplied ? snap.minPrice : raw;
    var taxAmount = price * taxRate / 100;
    var income = price - taxAmount - direct - fixedShare - (mode === 'fact' ? teamTotal : 0);
    var eff = hours > 0 ? income / hours : 0;
    var downtime = gross - base;
    var parts = [
      { key: 'work', name: 'Работа', value: Math.max(0, workCost) },
      { key: 'expenses', name: 'Расходы', value: Math.max(0, direct + fixedShare) },
      { key: 'markup', name: 'Наценка', value: Math.max(0, markupAmount) },
      { key: 'tax', name: 'Налог', value: Math.max(0, taxAmount) },
      { key: 'downtime', name: 'Простои', value: Math.max(0, downtime) }
    ];
    if (minApplied) {
      var subtotal = 0; parts.forEach(function (p) { subtotal += p.value; });
      parts.push({ key: 'minimum', name: 'Минимум', value: Math.max(0, price - subtotal) });
    }
    return {
      mode: mode, rows: rows, hours: hours,
      workCost: workCost, direct: direct, fixedShare: fixedShare, cost: cost,
      markup: snap.markup, markupAmount: markupAmount, base: base, seasonFactor: seasonFactor,
      nonWorkingWeeks: snap.nonWorkingWeeks, gross: gross, downtime: downtime, tax: taxRate, taxAmount: taxAmount,
      raw: raw, minPrice: snap.minPrice, minApplied: minApplied, price: price,
      teamTotal: mode === 'fact' ? teamTotal : 0, income: income, eff: eff,
      segments: parts,
      baseRate: snap.baseRate, ordersPerMonth: snap.ordersPerMonth, fixedMonthly: snap.fixedMonthly
    };
  }

  function roundParts(values, total) {
    // Метод наибольших остатков: легенда в сумме даёт ту же цену, что и итог.
    var vals = values.map(function (v) { return Math.max(0, num(v)); });
    var shown = vals.map(function (v) { return Math.floor(v + 1e-7); });
    var sum = shown.reduce(function (a, b) { return a + b; }, 0);
    var target = Math.round(total === undefined || total === null ? vals.reduce(function (a, b) { return a + b; }, 0) : num(total));
    var rem = target - sum;
    var order = vals.map(function (v, i) { return { i: i, frac: v - shown[i] }; }).sort(function (a, b) { return b.frac - a.frac; });
    for (var i = 0; i < order.length && rem > 0; i++) { shown[order[i].i]++; rem--; }
    for (var j = order.length - 1, left = -rem; j >= 0 && left > 0; j--) { if (shown[order[j].i] > 0) { shown[order[j].i]--; left--; } }
    return shown;
  }

  function statusCode(order) {
    order = order || {};
    return STATUSES.indexOf(order.status) >= 0 ? order.status : 'agreed';
  }
  function statusLabel(code) {
    return code === 'paid' ? 'Оплачен' : code === 'waiting' ? 'Ждёт оплаты' : code === 'in_work' ? 'В работе' : 'Согласован';
  }
  function syncPayment(order, price) {
    var p = Math.max(0, num(price));
    var paid = Math.max(0, num(order.paidAmount));
    if (p > 0 && paid >= p - 0.01) {
      order.paidAmount = p; order.paymentStatus = 'paid'; order.status = 'paid';
      if (!order.paidAt) order.paidAt = Date.now();
    } else if (paid > 0) {
      order.paymentStatus = 'partial';
      if (order.status === 'paid') order.status = 'waiting';
    } else {
      order.paidAmount = 0; order.paymentStatus = 'pending';
      if (order.status === 'paid') order.status = 'waiting';
    }
    return order;
  }
  function hasFacts(order, timerMs) {
    if (timerMs) { for (var k in timerMs) if (Object.prototype.hasOwnProperty.call(timerMs, k) && num(timerMs[k]) > 0) return true; }
    var f = order && order.facts;
    if (!f) return false;
    if (f.lines && Object.keys(f.lines).length > 0) return true;
    if (f.teams) { for (var t in f.teams) if (Object.prototype.hasOwnProperty.call(f.teams, t) && f.teams[t] && f.teams[t].length) return true; }
    return false;
  }
  function hasTokenLines(order) { return (order && order.lines || []).some(function (l) { return l.kind === 'token'; }); }

  function lineDetail(line, row) {
    var unit = line.unit || defaultUnit(line.kind);
    if (line.kind === 'token') return fmtNum(row.qty) + ' ' + unit + ' · ' + fmtNum(row.amount) + ' ₽';
    if (line.kind === 'revision') return fmtNum(row.qty) + ' ' + (unit === 'круг' ? rounds(row.qty) : unit) + ' · ' + fmtNum(row.amount) + ' ₽';
    if (line.kind === 'expense') return fmtNum(row.qty) + ' ' + unit + ' × ' + fmtNum(row.rate) + ' ₽';
    if (line.kind === 'extra') return fmtNum(row.qty) + ' ' + unit + ' · ' + fmtNum(row.amount) + ' ₽';
    return fmtNum(row.qty) + ' ' + unit + ' × ' + fmtNum(row.rate) + ' ' + (unit === 'ч' ? '₽/ч' : '₽');
  }
  function defaultLineName(line) {
    if (line.name) return line.name;
    if (line.kind === 'work') return 'Работа';
    if (line.kind === 'travel') return 'Дорога';
    if (line.kind === 'revision') return 'Правка';
    if (line.kind === 'expense') return 'Расход';
    if (line.kind === 'token') return 'Токены';
    return 'Строка';
  }
  function buildOfferPayload(order, calc, profile) {
    profile = normalizeProfile(profile || {});
    calc = calc || calcOrder(order, 'fact');
    var offer = normalizeOffer(order.offer);
    var sc = [];
    (calc.rows || []).forEach(function (row) {
      var line = null;
      for (var i = 0; i < (order.lines || []).length; i++) if (order.lines[i].id === row.id) { line = order.lines[i]; break; }
      if (!line) line = row;
      if (row.qty <= 0 && row.amount <= 0) return;
      sc.push(defaultLineName(line) + ' — ' + lineDetail(line, row));
    });
    if (!sc.length) sc.push(order.title || 'Работа — по согласованию');
    var revCount = 0;
    (order.lines || []).forEach(function (l) { if (l.kind === 'revision') revCount += Math.max(0, num(l.qty)); });
    if (calc.mode === 'fact' && calc.rows) calc.rows.forEach(function (row) { if (row.kind === 'revision') revCount += Math.max(0, row.qty) - Math.max(0, row.planQty); });
    if (revCount < 0) revCount = 0;
    var includes = ['подготовка и согласование'];
    if ((order.lines || []).some(function (l) { return l.kind === 'expense' || l.kind === 'token'; })) includes.unshift('материалы, генерация и прочие расходы');
    if (revCount > 0) includes.push('правки в согласованном объёме');
    includes.push('работа по составу сметы');
    var terms = [
      ['Срок', offer.deadline || 'по согласованию'],
      ['Предоплата', fmtNum(offer.prepayment) + '%'],
      ['Правки', revCount > 0 ? fmtNum(revCount) + ' ' + rounds(revCount) : '1 круг'],
      ['Смета действует', Math.max(1, Math.round(offer.validity || 7)) + ' дн.']
    ];
    return {
      v: 1, c: order.client || '', s: order.title || 'Заказ',
      sc: sc, p: Math.round(Math.max(0, num(calc.price))), d: new Date().toISOString(),
      t: terms, i: includes,
      pf: offer.performer || profile.performer || '',
      ct: offer.contacts || profile.contacts || ''
    };
  }

  function readOrders(storage) {
    try {
      var raw = JSON.parse(storage.getItem(HISTORY_KEY) || '{}');
      var list = Array.isArray(raw) ? raw : (Array.isArray(raw.history) ? raw.history : []);
      return list.map(normalizeOrder).filter(Boolean);
    } catch (e) { return []; }
  }
  function compatRecord(order) {
    var c = calcOrder(order, 'plan', {});
    var legacy = order.legacyData && typeof order.legacyData === 'object' ? order.legacyData : null;
    // Для мигрировавшей сметы основой записи остаётся её прежний вид:
    // версии, форма, задачи, расходы и всё остальное, что не знает новый UI.
    var out = legacy ? copy(legacy) : copy(order);
    // Поля новой схемы пишем в обоих случаях, чтобы заказ можно было
    // открыть в редизайне и после возврата к прежнему калькулятору.
    out.id = order.id; out.createdAt = order.createdAt; out.schemaVersion = order.schemaVersion;
    out.title = order.title; out.client = order.client; out.status = order.status; out.note = order.note;
    out.lines = copy(order.lines); out.groups = copy(order.groups); out.snapshot = copy(order.snapshot);
    out.offer = copy(order.offer); out.facts = copy(order.facts); out.legacy = !!order.legacy;
    if (legacy) out.legacyData = copy(legacy);
    if (!legacy) {
      out.serviceLabel = order.title || 'Заказ';
      out.mode = 'order';
      out.tasks = (order.lines || []).filter(function (l) { return l.kind === 'work' || l.kind === 'travel'; }).map(function (l) {
        return { id: l.id, name: l.name || defaultLineName(l), hours: l.qty, rate: l.rate, subs: [], expenses: [] };
      });
      out.totalHours = c.hours;
      out.price = Math.round(c.price);
      out.income = Math.round(c.income);
      out.eff = Math.round(c.eff);
    }
    out.paymentStatus = order.paymentStatus || 'pending';
    out.paidAmount = order.paidAmount || 0;
    out.paidAt = order.paidAt || '';
    out.updatedAt = order.updatedAt || Date.now();
    return out;
  }
  function writeOrders(storage, orders) {
    var root = {};
    try { root = JSON.parse(storage.getItem(HISTORY_KEY) || '{}'); if (!root || typeof root !== 'object' || Array.isArray(root)) root = {}; } catch (e) { root = {}; }
    root.history = (orders || []).map(compatRecord);
    storage.setItem(HISTORY_KEY, JSON.stringify(root));
  }
  function readReports(storage) {
    try { var raw = JSON.parse(storage.getItem(REPORTS_KEY) || '{}'); return raw && raw.reports && typeof raw.reports === 'object' ? raw.reports : {}; }
    catch (e) { return {}; }
  }
  function writeReportMirror(storage, order, calcFact) {
    if (!order || order.legacy) return;
    calcFact = calcFact || calcOrder(order, 'fact', {});
    var root = {};
    try { root = JSON.parse(storage.getItem(REPORTS_KEY) || '{}'); if (!root || typeof root !== 'object') root = {}; } catch (e) { root = {}; }
    if (!root.reports || typeof root.reports !== 'object') root.reports = {};
    var items = [];
    (calcFact.rows || []).forEach(function (row) {
      if (row.kind !== 'token') return;
      if (row.qty <= 0) return;
      items.push({ id: 'tok-' + row.id, name: row.name || 'Токены', qty: row.qty, unit: 'токенов', price: row.rate, serviceId: row.serviceId || '', tariffId: '', autoPrice: false });
    });
    var lineFacts = {};
    (calcFact.rows || []).forEach(function (row) { if (row.changed || row.source !== 'plan') lineFacts[row.id] = { qty: row.qty, source: row.source }; });
    root.reports[order.id] = { version: 3, orderId: order.id, lineFacts: lineFacts, expenseItems: items, updatedAt: Date.now() };
    storage.setItem(REPORTS_KEY, JSON.stringify(root));
  }
  function removeReport(storage, orderId) {
    try {
      var root = JSON.parse(storage.getItem(REPORTS_KEY) || '{}');
      if (root && root.reports && Object.prototype.hasOwnProperty.call(root.reports, orderId)) {
        delete root.reports[orderId]; storage.setItem(REPORTS_KEY, JSON.stringify(root));
      }
    } catch (e) { /* нечего удалять */ }
  }

  var api = {
    HISTORY_KEY: HISTORY_KEY, PROFILE_KEY: PROFILE_KEY, TIMER_KEY: TIMER_KEY, REPORTS_KEY: REPORTS_KEY,
    KINDS: KINDS, STATUSES: STATUSES,
    num: num, clamp: clamp, uid: uid, fmtNum: fmtNum, plural: plural, rounds: rounds, defaultUnit: defaultUnit,
    defaultProfile: defaultProfile, normalizeProfile: normalizeProfile, readProfile: readProfile, writeProfile: writeProfile,
    deriveProfile: deriveProfile, snapshotFromProfile: snapshotFromProfile, normalizeSnapshot: normalizeSnapshot,
    normalizeLine: normalizeLine, normalizeOrder: normalizeOrder, migrateLegacy: migrateLegacy, createOrder: createOrder,
    timerMsByLine: timerMsByLine, timerMsWholeOrder: timerMsWholeOrder, msToHours: msToHours,
    effectiveRows: effectiveRows, calcOrder: calcOrder, roundParts: roundParts,
    statusCode: statusCode, statusLabel: statusLabel, syncPayment: syncPayment, hasFacts: hasFacts, hasTokenLines: hasTokenLines,
    buildOfferPayload: buildOfferPayload, readOrders: readOrders, writeOrders: writeOrders,
    readReports: readReports, writeReportMirror: writeReportMirror, removeReport: removeReport
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  global.PricingOrders = api;
})(typeof window !== 'undefined' ? window : globalThis);
