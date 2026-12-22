(function () {
  'use strict';
  var Core = window.PricingReportCore;
  var HISTORY_KEY = 'pricing-calculator-v3';
  var REPORTS_KEY = 'pricing-calculator-reports-v1';
  var SAVE_DELAY = 280;
  var els = {};
  var history = [];
  var reportsMap = {};
  var selectedId = '';
  var currentRecord = null;
  var currentReport = null;
  var saveTimer = null;
  var toastTimer = null;
  var emptyTeamText = 'Пока никого не добавили. Нажмите «+ Человек» в карточке проекта, задачи или подзадачи ниже — и укажите, какой процент работы выполнил коллега.';

  function byId(id) { return document.getElementById(id); }
  function all(sel, root) { return Array.prototype.slice.call((root || document).querySelectorAll(sel)); }
  function esc(v) { return String(v === null || v === undefined ? '' : v).replace(/[&<>"']/g, function (c) { return ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]; }); }
  function plainNum(v) {
    var n = Number(v); if (!isFinite(n)) n = 0;
    return String(Math.round(n * 1e6) / 1e6);
  }
  function fmtNum(v) {
    var n = Number(v); if (!isFinite(n)) n = 0;
    return n.toLocaleString('ru-RU', { maximumFractionDigits: 2 });
  }
  function fmtMoney(v) { return fmtNum(Math.round(Core.num(v))) + ' ₽'; }
  function fmtMoney2(v) {
    var n = Number(v); if (!isFinite(n)) n = 0;
    var rounded = Math.round(n * 100) / 100;
    if (Math.abs(rounded - Math.round(rounded)) < 0.005) return fmtNum(Math.round(rounded)) + ' ₽';
    return rounded.toLocaleString('ru-RU', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + ' ₽';
  }
  function fmtHours(v) { return fmtNum(v) + ' ч'; }
  function fmtDate(ts) {
    var d = new Date(Number(ts)); if (!isFinite(d.getTime())) return 'дата не указана';
    return d.toLocaleDateString('ru-RU', { day: '2-digit', month: '2-digit', year: 'numeric' });
  }
  function plural(n, one, few, many) {
    var a = Math.abs(n) % 100, b = a % 10;
    if (a > 10 && a < 20) return many; if (b > 1 && b < 5) return few; if (b === 1) return one; return many;
  }

  function readHistory() {
    try {
      var raw = JSON.parse(localStorage.getItem(HISTORY_KEY) || '{}');
      return Array.isArray(raw.history) ? raw.history.filter(function (r) { return r && typeof r === 'object' && r.id !== undefined && r.id !== null; }) : [];
    } catch (e) { return []; }
  }
  function readReports() {
    try {
      var raw = JSON.parse(localStorage.getItem(REPORTS_KEY) || '{}');
      return raw && raw.reports && typeof raw.reports === 'object' ? raw.reports : {};
    } catch (e) { return {}; }
  }
  function setStatus(text, isError) {
    if (!els.reportStatus) return;
    els.reportStatus.textContent = text;
    els.reportStatus.classList.toggle('is-error', !!isError);
  }
  function persistNow() {
    if (saveTimer) { clearTimeout(saveTimer); saveTimer = null; }
    if (!currentReport || !currentRecord) return;
    currentReport.updatedAt = Date.now();
    reportsMap[currentRecord.id] = currentReport;
    try {
      localStorage.setItem(REPORTS_KEY, JSON.stringify({ version: 1, reports: reportsMap }));
      setStatus('Сохранено в браузере');
    } catch (e) {
      setStatus('Не удалось сохранить — проверьте место в браузере', true);
      showToast('Не удалось сохранить отчёт в браузере');
    }
  }
  function scheduleSave() {
    setStatus('Сохраняю…');
    if (saveTimer) clearTimeout(saveTimer);
    saveTimer = setTimeout(persistNow, SAVE_DELAY);
  }
  function flushSave() { if (saveTimer) persistNow(); }
  function showToast(message) {
    if (!els.reportToast) return;
    els.reportToast.textContent = message;
    els.reportToast.classList.add('show');
    if (toastTimer) clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { els.reportToast.classList.remove('show'); }, 3200);
  }

  // Безопасная арифметика в полях: только числа и + - * / со скобками, без eval.
  function evalFormula(value) {
    var src = String(value == null ? '' : value).trim().replace(/\s+/g, '').replace(/,/g, '.').replace(/[×хх]/gi, '*').replace(/[÷:]/g, '/');
    if (!src) return 0;
    var pos = 0;
    function expr() {
      var v = term();
      while (src[pos] === '+' || src[pos] === '-') { var op = src[pos++]; var b = term(); v = op === '+' ? v + b : v - b; }
      return v;
    }
    function term() {
      var v = factor();
      while (src[pos] === '*' || src[pos] === '/') { var op = src[pos++]; var b = factor(); if (op === '/' && b === 0) throw new Error('Деление на ноль'); v = op === '*' ? v * b : v / b; }
      return v;
    }
    function factor() {
      if (src[pos] === '+' || src[pos] === '-') { var sign = src[pos++]; var v = factor(); return sign === '-' ? -v : v; }
      if (src[pos] === '(') { pos++; var inner = expr(); if (src[pos] !== ')') throw new Error('Не закрыта скобка'); pos++; return inner; }
      var m = /^(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?/i.exec(src.slice(pos));
      if (!m) throw new Error('Ожидается число');
      pos += m[0].length; var n = Number(m[0]); if (!Number.isFinite(n)) throw new Error('Слишком большое число'); return n;
    }
    var result = expr();
    if (pos < src.length) throw new Error('Непонятный знак');
    if (!Number.isFinite(result)) throw new Error('Результат не число');
    return Math.round((result + Number.EPSILON) * 1e6) / 1e6;
  }

  function teamContext(el) {
    var block = el.closest('[data-team-block]');
    if (!block) return null;
    return { block: block, scope: block.getAttribute('data-scope') || 'project', taskId: block.getAttribute('data-task-id') || null, subId: block.getAttribute('data-sub-id') || null };
  }
  function findPerson(input) {
    var ctx = teamContext(input); var row = input.closest('[data-person-id]');
    if (!ctx || !row || !currentReport) return null;
    var team = Core.getTeam(currentReport, ctx.scope, ctx.taskId, ctx.subId);
    var id = row.getAttribute('data-person-id');
    for (var i = 0; i < team.length; i++) if (String(team[i].id) === String(id)) return { ctx: ctx, row: row, team: team, person: team[i] };
    return null;
  }
  function setActualValue(scope, taskId, subId, field, value) {
    if (!currentReport) return;
    var node = null;
    if (scope === 'project') node = currentReport;
    else if (scope === 'task' && currentReport.tasks[taskId]) node = currentReport.tasks[taskId];
    else if (scope === 'sub' && currentReport.tasks[taskId] && currentReport.tasks[taskId].subs[subId]) node = currentReport.tasks[taskId].subs[subId];
    if (!node) return;
    if (field === 'hours') node.actualHours = value; else if (field === 'expenses') node.actualExpenses = value;
  }
  function applyCalcToState(input, result) {
    if (input.hasAttribute('data-actual-field')) {
      setActualValue(input.getAttribute('data-scope') || 'project', input.getAttribute('data-task-id') || null, input.getAttribute('data-sub-id') || null, input.getAttribute('data-actual-field'), result);
      return;
    }
    var found = findPerson(input);
    if (found && input.getAttribute('data-person-field') === 'percent') found.person.percent = Core.clamp(result, 0, 100);
  }
  function markCalcError(input, message) {
    input.classList.add('calc-invalid'); input.setAttribute('aria-invalid', 'true');
    if (message) showToast(message);
  }
  function clearCalcError(input) { input.classList.remove('calc-invalid'); input.removeAttribute('aria-invalid'); }

  function personRowHtml(p) {
    var percentValue = Core.num(p.percent) > 0 ? plainNum(p.percent) : '';
    return '<div class="person-row" data-person-id="' + esc(p.id) + '">' +
      '<div class="person-cell person-name-cell"><input class="input person-input" type="text" data-person-field="name" value="' + esc(p.name || '') + '" placeholder="Имя" maxlength="160" aria-label="Имя человека" autocomplete="off"></div>' +
      '<div class="person-cell person-what-cell"><input class="input person-input" type="text" data-person-field="what" value="' + esc(p.what || '') + '" placeholder="Что сделал(а)" maxlength="500" aria-label="Что выполнил этот человек" autocomplete="off"></div>' +
      '<div class="person-cell person-percent-cell"><span class="input-unit"><input class="input calc-input person-percent-input" type="text" inputmode="decimal" autocomplete="off" data-calc="1" data-kind="percent" data-person-field="percent" value="' + esc(percentValue) + '" placeholder="0" aria-label="Доля работы в процентах"><span class="unit" aria-hidden="true">%</span></span></div>' +
      '<output class="person-amount" data-person-amount aria-label="Сумма к оплате">0 ₽</output>' +
      '<button class="icon-btn remove-person" type="button" data-action="remove-person" aria-label="Убрать человека из расчёта" title="Убрать">×</button>' +
    '</div>';
  }
  function teamBlockHtml(team, scope, taskId, subId) {
    var attrs = ' data-team-block data-scope="' + esc(scope) + '"' + (taskId ? ' data-task-id="' + esc(taskId) + '"' : '') + (subId ? ' data-sub-id="' + esc(subId) + '"' : '');
    return '<div class="node-team"' + attrs + '>' +
      '<div class="team-block-head"><div class="team-block-copy"><h4>Кто ещё работал</h4><p class="team-base-hint">Доля считается от <strong data-team-base>…</strong></p></div>' +
      '<button class="btn btn-ghost btn-small add-person-btn" type="button" data-action="add-person">+ Человек</button></div>' +
      '<div class="team-list" data-team-list>' + (team || []).map(personRowHtml).join('') + '</div>' +
      '<p class="team-empty" data-team-empty' + ((team || []).length ? ' hidden' : '') + '>Никого здесь нет — работу выполнили сами.</p>' +
      '<p class="team-warning" data-team-warning hidden></p>' +
    '</div>';
  }
  function actualFieldsHtml(scope, taskId, subId, node, compact) {
    var attrs = ' data-scope="' + esc(scope) + '"' + (taskId ? ' data-task-id="' + esc(taskId) + '"' : '') + (subId ? ' data-sub-id="' + esc(subId) + '"' : '');
    var hours = node && node.actualHours !== null && node.actualHours !== undefined ? plainNum(node.actualHours) : '';
    var expenses = node && node.actualExpenses !== null && node.actualExpenses !== undefined ? plainNum(node.actualExpenses) : '';
    return '<div class="actual-grid' + (compact ? ' actual-grid-compact' : '') + '">' +
      '<label class="actual-field"><span class="actual-label">Сколько часов ушло</span><span class="input-unit"><input class="input calc-input actual-input" type="text" inputmode="decimal" autocomplete="off" data-calc="1" data-kind="hours" data-actual-field="hours"' + attrs + ' value="' + esc(hours) + '" placeholder="—"><span class="unit" aria-hidden="true">ч</span></span></label>' +
      '<label class="actual-field"><span class="actual-label">Сколько всего потратил</span><span class="input-unit"><input class="input calc-input actual-input" type="text" inputmode="decimal" autocomplete="off" data-calc="1" data-kind="expenses" data-actual-field="expenses"' + attrs + ' value="' + esc(expenses) + '" placeholder="—"><span class="unit" aria-hidden="true">₽</span></span></label>' +
    '</div>';
  }
  function rollupHtml(scope, taskId, canReset) {
    return '<div class="rollup-line" data-rollup="' + esc(scope) + '"' + (taskId ? ' data-task-id="' + esc(taskId) + '"' : '') + '>' +
      '<p class="actual-rollup">' + (canReset ? 'Можно не заполнять — итог соберётся из нижних строк.' : 'Заполните то, что известно.') + '</p>' +
      (canReset ? '<button class="link-btn rollup-reset" type="button" data-action="clear-overrides" data-scope="' + esc(scope) + '"' + (taskId ? ' data-task-id="' + esc(taskId) + '"' : '') + ' hidden>Считать по ' + (scope === 'project' ? 'задачам' : 'подзадачам') + '</button>' : '') +
    '</div>';
  }

  function taskPlanText(t, p) {
    var subs = Array.isArray(t.subs) ? t.subs : [];
    var text;
    if (subs.length) text = 'План по подзадачам: ' + fmtHours(p.hours) + ' · работа ' + fmtMoney(p.work);
    else text = 'План: ' + fmtHours(p.hours) + ' × ' + fmtMoney(Core.num(t.rate)) + ' = ' + fmtMoney(p.work);
    if (p.expenses > 0.0001) text += ' · расходы ' + fmtMoney(p.expenses);
    return text;
  }
  function subPlanText(s) {
    var h = Math.max(0, Core.num(s.hours)), rate = Math.max(0, Core.num(s.rate));
    return 'План: ' + fmtHours(h) + ' × ' + fmtMoney(rate) + ' = ' + fmtMoney(h * rate);
  }
  function subtaskHtml(t, s, rs, share) {
    return '<div class="fact-sub" data-node="sub" data-task-id="' + esc(t.id) + '" data-sub-id="' + esc(s.id) + '">' +
      '<header class="sub-head"><div class="sub-title"><h4>' + esc(s.name || 'Подзадача') + '</h4><p>' + esc(subPlanText(s)) + '</p></div><span class="plan-share">Доля цены: ' + fmtMoney2(share) + '</span></header>' +
      actualFieldsHtml('sub', t.id, s.id, rs, true) +
      teamBlockHtml(rs && rs.team, 'sub', t.id, s.id) +
    '</div>';
  }
  function taskHtml(t, index, rt, p, share, sharesObj, report) {
    var subs = Array.isArray(t.subs) ? t.subs : [];
    var subsHtml = subs.map(function (s) {
      var rs = rt.subs && rt.subs[s.id] ? rt.subs[s.id] : { team: [] };
      var subShare = sharesObj.subs[t.id] && sharesObj.subs[t.id][s.id] || 0;
      return subtaskHtml(t, s, rs, subShare);
    }).join('');
    return '<article class="fact-node fact-node-task" data-node="task" data-task-id="' + esc(t.id) + '">' +
      '<header class="node-head"><div class="node-title-wrap"><p class="node-kicker">Задача ' + String(index + 1).padStart(2, '0') + '</p><h3>' + esc(t.name || 'Задача без названия') + '</h3></div>' +
      '<div class="node-plan"><span>' + esc(taskPlanText(t, p)) + '</span><span class="plan-share">Доля цены: ' + fmtMoney2(share) + '</span></div></header>' +
      '<div class="node-body">' +
        actualFieldsHtml('task', t.id, null, rt, false) +
        rollupHtml('task', t.id, subs.length > 0) +
        teamBlockHtml(rt.team, 'task', t.id, null) +
        (subs.length ? '<div class="subtask-list">' + subsHtml + '</div>' : '') +
      '</div>' +
    '</article>';
  }
  function buildTree(record, report) {
    var tasks = Core.getProjectTasks(record);
    var planned = Core.plannedSummary(record);
    var sharesObj = Core.shares(record);
    var title = record.client || record.serviceLabel || 'Заказ без названия';
    var subtitle = record.client && record.serviceLabel ? '<p class="project-service">' + esc(record.serviceLabel) + '</p>' : '';
    var projectHtml = '<article class="fact-node fact-node-project" data-node="project">' +
      '<header class="node-head"><div class="node-title-wrap"><p class="node-kicker">Весь проект</p><h3>' + esc(title) + '</h3>' + subtitle + '</div>' +
      '<div class="node-plan"><span>План: ' + fmtHours(planned.hours) + ' · ' + fmtMoney(planned.price) + '</span><span class="plan-share">Цена заказа: ' + fmtMoney2(sharesObj.project) + '</span></div></header>' +
      '<div class="node-body">' +
        actualFieldsHtml('project', null, null, report, false) +
        rollupHtml('project', null, tasks.length > 0) +
        teamBlockHtml(report.team, 'project', null, null) +
      '</div>' +
    '</article>';
    var tasksHtml = tasks.map(function (t, i) {
      var rt = report.tasks[t.id] || { actualHours: null, actualExpenses: null, team: [], subs: {} };
      var p = planned.tasks[t.id] || Core.plannedTask(t);
      return taskHtml(t, i, rt, p, sharesObj.tasks[t.id] || 0, sharesObj, report);
    }).join('');
    return projectHtml + (tasks.length ? '<div class="report-tasks">' + tasksHtml + '</div>' : '');
  }

  function actualNodeFor(core, scope, taskId, subId) {
    if (scope === 'project') return core.project;
    if (scope === 'task') return core.tasks[taskId] || null;
    if (scope === 'sub') return core.subs[taskId] ? core.subs[taskId][subId] || null : null;
    return null;
  }
  function fieldTextForRollup(node, field) {
    var f = field === 'hours' ? node.hours : node.expenses;
    if (f.source === 'own') return field === 'hours' ? fmtHours(f.value) : fmtMoney2(f.value);
    if (f.autoKnown) return field === 'hours' ? fmtHours(f.auto) : fmtMoney2(f.auto);
    return 'не заполнено';
  }
  function updateRollups(core) {
    all('[data-rollup]').forEach(function (line) {
      var scope = line.getAttribute('data-rollup'), taskId = line.getAttribute('data-task-id') || null;
      var node = scope === 'project' ? core.project : core.tasks[taskId];
      if (!node) return;
      var childWord = scope === 'project' ? 'задачам' : 'подзадачам';
      var autoAny = node.hours.autoKnown || node.expenses.autoKnown;
      var ownHours = node.hours.source === 'own', ownExp = node.expenses.source === 'own';
      var hasOwn = ownHours || ownExp;
      var text = '';
      if (hasOwn) {
        var parts = [];
        if (ownHours) parts.push('часы — вручную, ' + fmtHours(node.hours.value));
        else if (node.hours.autoKnown) parts.push('часы — по ' + childWord + ', ' + fmtHours(node.hours.auto));
        else parts.push('часы не заполнены');
        if (ownExp) parts.push('расходы — вручную, ' + fmtMoney2(node.expenses.value));
        else if (node.expenses.autoKnown) parts.push('расходы — по ' + childWord + ', ' + fmtMoney2(node.expenses.auto));
        else parts.push('расходы не заполнены');
        text = 'В итогах: ' + parts.join('; ') + '.';
        if (autoAny) text += ' Вписанные вручную поля заменяют сумму по ' + childWord + ', но нижние строки сохраняются для справки.';
      } else if (autoAny) {
        var autoParts = [];
        autoParts.push('часы — ' + fieldTextForRollup(node, 'hours'));
        autoParts.push('расходы — ' + fieldTextForRollup(node, 'expenses'));
        text = 'Можно не заполнять: по ' + childWord + ' уже ' + autoParts.join(', ') + '.';
      } else if (scope === 'project' && !Core.getProjectTasks(currentRecord).length) {
        text = 'Заказ без задач: заполните общий итог по времени и тратам, если он известен.';
      } else {
        text = 'Можно не заполнять, пока нет данных: сумма соберётся из ' + childWord + ' ниже.';
      }
      var p = line.querySelector('.actual-rollup'); if (p) p.textContent = text;
      var btn = line.querySelector('.rollup-reset'); if (btn) btn.hidden = !(hasOwn && autoAny);
    });
  }
  function updateActualPlaceholders(core) {
    all('input[data-actual-field]').forEach(function (input) {
      var scope = input.getAttribute('data-scope') || 'project', taskId = input.getAttribute('data-task-id') || null, subId = input.getAttribute('data-sub-id') || null;
      var node = actualNodeFor(core, scope, taskId, subId); if (!node) return;
      var f = input.getAttribute('data-actual-field') === 'hours' ? node.hours : node.expenses;
      input.placeholder = f.autoKnown ? (input.getAttribute('data-actual-field') === 'hours' ? plainNum(f.auto) : plainNum(f.auto)) : '—';
      if (f.source === 'own') input.setAttribute('data-source', 'own'); else input.removeAttribute('data-source');
    });
  }
  function personSummaryHtml(person) {
    var entries = person.entries.map(function (a) {
      var what = a.what ? esc(a.what) : 'Работа';
      var where = a.scope === 'project' ? 'весь заказ' : '«' + esc(a.scopeLabel) + '»';
      return '<span class="team-person-entry">' + what + ' <em>· ' + where + ' · ' + fmtNum(a.percent) + '%</em></span>';
    }).join('');
    var initial = person.name && person.name !== 'Без имени' ? person.name.trim().charAt(0).toUpperCase() : '?';
    return '<div class="team-person"><span class="team-avatar" aria-hidden="true">' + esc(initial) + '</span>' +
      '<div class="team-person-main"><div class="team-person-line"><strong>' + esc(person.name) + '</strong><b>' + fmtMoney(person.amount) + '</b></div>' +
      '<div class="team-person-notes">' + entries + '</div></div></div>';
  }
  function updateTeamSummary(core) {
    els.teamSummaryTotal.textContent = fmtMoney(core.teamTotal);
    els.teamPeople.innerHTML = core.people.map(personSummaryHtml).join('');
    els.teamEmpty.hidden = core.people.length > 0;
    if (!core.people.length) els.teamEmpty.textContent = core.assignments.length ? 'Заполните имя и процент у добавленного человека — сумма появится здесь.' : emptyTeamText;
    els.teamOverWarning.hidden = core.teamOverPrice <= 0.005;
    if (core.teamOverPrice > 0.005) els.teamOverWarning.textContent = 'Команде причитается на ' + fmtMoney(core.teamOverPrice) + ' больше цены заказа. Проверьте проценты на разных уровнях.';
  }
  function updateTeamBlocks(core) {
    all('[data-team-block]').forEach(function (block) {
      var scope = block.getAttribute('data-scope') || 'project', taskId = block.getAttribute('data-task-id') || null, subId = block.getAttribute('data-sub-id') || null;
      var team = Core.getTeam(currentReport, scope, taskId, subId);
      var base = Core.baseFor(core.shares, scope, taskId, subId);
      var baseEl = block.querySelector('[data-team-base]'); if (baseEl) baseEl.textContent = fmtMoney2(base);
      var rows = all('[data-person-id]', block);
      var empty = block.querySelector('[data-team-empty]'); if (empty) empty.hidden = rows.length > 0;
      rows.forEach(function (row) {
        var id = row.getAttribute('data-person-id'); var person = null;
        for (var i = 0; i < team.length; i++) if (String(team[i].id) === String(id)) { person = team[i]; break; }
        var out = row.querySelector('[data-person-amount]');
        if (out) out.textContent = fmtMoney(person ? base * Core.clamp(Core.num(person.percent), 0, 100) / 100 : 0);
      });
      var warn = block.querySelector('[data-team-warning]');
      var over = Core.percentOver(team);
      if (warn) { warn.hidden = over <= 0.0001; warn.textContent = over > 0.0001 ? 'Сумма долей на этом уровне — ' + fmtNum(100 + over) + '%. Это больше 100%: уменьшите проценты.' : ''; }
    });
  }
  function updateComputedUI() {
    if (!currentRecord || !currentReport) return;
    var core = Core.computeReport(currentRecord, currentReport);
    els.totalExpensesValue.textContent = fmtMoney(core.totalExpenses);
    var hint = '';
    if (core.includeTeam) {
      hint = (core.hasDirectData ? 'Прямые расходы ' + fmtMoney(core.directExpenses) : 'Прямые расходы не заполнены') + ' + команде ' + fmtMoney(core.teamTotal);
      if (core.teamTotal <= 0.005) hint = core.hasDirectData ? 'Прямые расходы ' + fmtMoney(core.directExpenses) + ' · команде пока 0 ₽' : 'Заполните фактические траты в карточках ниже';
    } else {
      hint = (core.hasDirectData ? 'Только прямые: ' + fmtMoney(core.directExpenses) : 'Прямые расходы не заполнены') + (core.teamTotal > 0.005 ? ' · команде ' + fmtMoney(core.teamTotal) + ' — отдельно' : '');
    }
    els.totalExpensesHint.textContent = hint;
    els.includeTeamHint.textContent = core.includeTeam ? 'Сейчас: прямые траты + выплаты команде.' : 'Сейчас: только прямые траты, выплаты команде — отдельно.';
    els.remainingValue.textContent = fmtMoney(core.remaining);
    els.remainingValue.classList.toggle('is-negative', core.remaining < -0.005);
    els.remainingHint.textContent = core.hasDirectData ? 'Цена минус налог, фактические траты и команда' : (core.teamTotal > 0.005 ? 'Прямые траты пока по плану, команда учтена' : 'Прямые траты пока по плану');
    els.actualHoursValue.textContent = core.hasHoursData ? fmtHours(core.actualHours) : '—';
    if (core.hasHoursData) {
      var dh = core.deltaHours;
      els.actualHoursHint.textContent = Math.abs(dh) < 0.005 ? 'Как в плане' : 'План ' + fmtHours(core.planned.hours) + ' · ' + (dh > 0 ? '+' : '') + fmtNum(dh) + ' ч';
    } else els.actualHoursHint.textContent = 'План ' + fmtHours(core.planned.hours) + ' · факт не заполнен';
    els.teamDebtValue.textContent = fmtMoney(core.teamTotal);
    els.teamDebtHint.textContent = core.peopleCount ? core.peopleCount + ' ' + plural(core.peopleCount, 'человек', 'человека', 'человек') + ' в расчёте' : 'Пока никто не добавлен';
    updateRollups(core);
    updateActualPlaceholders(core);
    updateTeamBlocks(core);
    updateTeamSummary(core);
  }

  function renderRecordOptions() {
    var sel = els.recordSelect;
    if (!history.length) {
      sel.innerHTML = ''; sel.disabled = true; els.printBtn.disabled = true; els.recordMeta.textContent = 'Сохранённые заказы появятся здесь.'; selectedId = ''; return;
    }
    sel.innerHTML = history.map(function (r) {
      var label = fmtDate(r.createdAt) + ' · ' + (r.client || r.serviceLabel || 'Заказ') + ' · ' + fmtMoney(r.price);
      return '<option value="' + esc(r.id) + '">' + esc(label) + '</option>';
    }).join('');
    sel.disabled = false; els.printBtn.disabled = false;
    var exists = history.some(function (r) { return String(r.id) === String(selectedId); });
    if (!exists) selectedId = String(history[0].id);
    sel.value = selectedId;
  }
  function updateRecordMeta(record) {
    var p = Core.plannedSummary(record);
    els.recordMeta.textContent = 'Сохранён ' + fmtDate(record.createdAt) + ' · ' + (record.mode === 'project' ? 'проект из задач' : 'один заказ') + ' · план ' + fmtHours(p.hours) + ' · ' + fmtMoney(p.price);
  }
  function renderPage() {
    history = readHistory();
    // Если заказ удалили в другой вкладке, не храним его отчёт как осиротевшую запись.
    var liveIds = {};
    history.forEach(function (r) { liveIds[String(r.id)] = true; });
    Object.keys(reportsMap).forEach(function (id) { if (!liveIds[id]) delete reportsMap[id]; });
    renderRecordOptions();
    currentRecord = history.find(function (r) { return String(r.id) === String(selectedId); }) || null;
    if (!currentRecord) {
      currentReport = null; els.reportRoot.hidden = true; els.emptyState.hidden = false; setStatus('Хранится в браузере'); return;
    }
    els.emptyState.hidden = true; els.reportRoot.hidden = false;
    var saved = reportsMap[currentRecord.id];
    currentReport = saved && typeof saved === 'object' ? Core.normalizeReport(saved, currentRecord) : Core.createDefaultReport(currentRecord);
    els.includeTeamToggle.checked = currentReport.includeTeamInCost !== false;
    updateRecordMeta(currentRecord);
    els.reportTree.innerHTML = buildTree(currentRecord, currentReport);
    updateComputedUI();
    setStatus('Хранится в браузере');
  }
  function selectedFromQuery() {
    try { return new URLSearchParams(window.location.search).get('record') || ''; } catch (e) { return ''; }
  }
  function writeSelectedToQuery(id) {
    try {
      var url = new URL(window.location.href);
      if (id) url.searchParams.set('record', id); else url.searchParams.delete('record');
      window.history.replaceState(null, '', url.toString());
    } catch (e) { /* file:// может не разрешать replaceState — выбор всё равно работает */ }
  }

  function setNodeActualInputs(scope, taskId) {
    all('input[data-actual-field]').forEach(function (input) {
      if ((input.getAttribute('data-scope') || 'project') !== scope) return;
      if (scope !== 'project' && (input.getAttribute('data-task-id') || null) !== (taskId || null)) return;
      input.value = ''; input._calcLast = null; clearCalcError(input);
    });
  }
  function onReportClick(e) {
    var btn = e.target.closest ? e.target.closest('button[data-action]') : null;
    if (!btn || !currentReport) return;
    var action = btn.getAttribute('data-action');
    if (action === 'add-person') {
      var ctx = teamContext(btn); if (!ctx) return;
      var team = Core.getTeam(currentReport, ctx.scope, ctx.taskId, ctx.subId);
      var person = { id: Core.uid('person'), name: '', what: '', percent: 0 };
      team.push(person);
      var list = ctx.block.querySelector('[data-team-list]');
      if (list) list.insertAdjacentHTML('beforeend', personRowHtml(person));
      updateComputedUI(); scheduleSave();
      var newRow = list ? list.querySelector('[data-person-id="' + String(person.id).replace(/"/g, '\\"') + '"]') : null;
      var nameInput = newRow ? newRow.querySelector('[data-person-field="name"]') : null;
      if (nameInput) nameInput.focus({ preventScroll: true });
      return;
    }
    if (action === 'remove-person') {
      var found = findPerson(btn); if (!found) return;
      var idx = found.team.indexOf(found.person); if (idx >= 0) found.team.splice(idx, 1);
      found.row.remove(); updateComputedUI(); scheduleSave();
      var addBtn = found.ctx.block.querySelector('[data-action="add-person"]'); if (addBtn) addBtn.focus({ preventScroll: true });
      return;
    }
    if (action === 'clear-overrides') {
      var scope = btn.getAttribute('data-scope') || 'project', taskId = btn.getAttribute('data-task-id') || null;
      var node = scope === 'project' ? currentReport : currentReport.tasks[taskId];
      if (!node) return;
      node.actualHours = null; node.actualExpenses = null;
      setNodeActualInputs(scope, taskId);
      updateComputedUI(); scheduleSave();
      var inputs = all('input[data-actual-field]').filter(function (inp) {
        if ((inp.getAttribute('data-scope') || 'project') !== scope) return false;
        return scope === 'project' || (inp.getAttribute('data-task-id') || null) === taskId;
      });
      if (inputs.length) inputs[0].focus({ preventScroll: true });
    }
  }
  function onReportInput(e) {
    var t = e.target; if (!t || !t.matches || !currentReport) return;
    if (t.hasAttribute('data-actual-field')) {
      clearCalcError(t);
      var raw = t.value.trim(); var field = t.getAttribute('data-actual-field');
      var scope = t.getAttribute('data-scope') || 'project', taskId = t.getAttribute('data-task-id') || null, subId = t.getAttribute('data-sub-id') || null;
      if (raw === '') { setActualValue(scope, taskId, subId, field, null); t._calcLast = null; }
      else {
        var v = Core.num(raw); setActualValue(scope, taskId, subId, field, Math.max(0, v));
        if (/^[+-]?(?:\d|[.,]\d)/.test(raw) && v >= 0 && v <= 1e15) t._calcLast = v;
      }
      updateComputedUI(); scheduleSave(); return;
    }
    if (t.hasAttribute('data-person-field')) {
      var found = findPerson(t); if (!found) return;
      var f = t.getAttribute('data-person-field');
      if (f === 'percent') {
        clearCalcError(t); var r = t.value.trim();
        if (r === '') { found.person.percent = 0; t._calcLast = null; }
        else { var pv = Core.num(r); found.person.percent = Core.clamp(pv, 0, 100); if (/^[+-]?(?:\d|[.,]\d)/.test(r) && pv >= 0 && pv <= 100) t._calcLast = pv; }
      } else if (f === 'name' || f === 'what') found.person[f] = t.value;
      updateComputedUI(); scheduleSave();
    }
  }
  function onReportFocusIn(e) {
    var t = e.target; if (!t || !t.matches || !t.matches('input[data-calc]')) return;
    clearCalcError(t); t._calcLast = t.value.trim() === '' ? null : Core.num(t.value);
  }
  function onReportKeydown(e) {
    if (e.key !== 'Enter') return;
    var t = e.target; if (t && t.matches && t.matches('input[data-calc]')) { e.preventDefault(); commitCalc(t, true); }
  }
  function onReportFocusOut(e) {
    var t = e.target; if (t && t.matches && t.matches('input[data-calc]')) commitCalc(t, false);
  }
  function commitCalc(input, announce) {
    var kind = input.getAttribute('data-kind') || 'number';
    var raw = input.value.trim();
    if (raw === '') {
      clearCalcError(input); input._calcLast = null;
      if (kind === 'percent') { var pf = findPerson(input); if (pf) pf.person.percent = 0; }
      else if (input.hasAttribute('data-actual-field')) setActualValue(input.getAttribute('data-scope') || 'project', input.getAttribute('data-task-id') || null, input.getAttribute('data-sub-id') || null, input.getAttribute('data-actual-field'), null);
      updateComputedUI(); scheduleSave(); return;
    }
    try {
      var result = evalFormula(raw);
      if (kind === 'percent') { if (result < 0 || result > 100) throw new Error('Процент должен быть от 0 до 100'); }
      else { if (result < 0) throw new Error('Число не может быть отрицательным'); if (result > 1e15) throw new Error('Слишком большое число'); }
      input.classList.remove('calc-invalid'); input.removeAttribute('aria-invalid'); input._calcLast = result;
      input.value = plainNum(result); applyCalcToState(input, result);
      updateComputedUI(); scheduleSave();
      if (announce && raw !== plainNum(result)) showToast(raw + ' = ' + fmtNum(result));
    } catch (err) {
      var fallback = input._calcLast;
      if (fallback === undefined) fallback = null;
      if (kind === 'percent') { fallback = fallback === null ? 0 : Core.clamp(fallback, 0, 100); input.value = fallback ? plainNum(fallback) : ''; applyCalcToState(input, fallback); }
      else { input.value = fallback === null ? '' : plainNum(fallback); applyCalcToState(input, fallback); }
      markCalcError(input); updateComputedUI(); scheduleSave();
      showToast((err.message || 'Неверное выражение') + '. Вернул ' + (fallback === null ? (kind === 'percent' ? '0' : 'пустое значение') : plainNum(fallback)) + '.');
    }
  }

  function collect() {
    ['reportStatus', 'reportToast', 'recordSelect', 'recordMeta', 'printBtn', 'emptyState', 'reportRoot', 'includeTeamToggle', 'includeTeamHint', 'totalExpensesValue', 'totalExpensesHint', 'remainingValue', 'remainingHint', 'actualHoursValue', 'actualHoursHint', 'teamDebtValue', 'teamDebtHint', 'teamSummaryTotal', 'teamPeople', 'teamEmpty', 'teamOverWarning', 'reportTree'].forEach(function (id) { els[id] = byId(id); });
  }
  function bind() {
    els.recordSelect.addEventListener('change', function () {
      flushSave(); selectedId = els.recordSelect.value; writeSelectedToQuery(selectedId); renderPage();
    });
    els.includeTeamToggle.addEventListener('change', function () {
      if (!currentReport) return; currentReport.includeTeamInCost = !!els.includeTeamToggle.checked; updateComputedUI(); scheduleSave();
    });
    els.printBtn.addEventListener('click', function () { flushSave(); window.print(); });
    els.reportRoot.addEventListener('click', onReportClick);
    els.reportRoot.addEventListener('input', onReportInput);
    els.reportRoot.addEventListener('focusin', onReportFocusIn);
    els.reportRoot.addEventListener('focusout', onReportFocusOut);
    els.reportRoot.addEventListener('keydown', onReportKeydown);
    window.addEventListener('pagehide', flushSave);
    window.addEventListener('beforeunload', flushSave);
    document.addEventListener('visibilitychange', function () { if (document.visibilityState === 'hidden') flushSave(); });
    window.addEventListener('storage', function (e) {
      if (e.key === HISTORY_KEY) {
        history = readHistory();
        if (selectedId && !history.some(function (r) { return String(r.id) === String(selectedId); })) selectedId = '';
        renderPage();
      } else if (e.key === REPORTS_KEY && !saveTimer) {
        reportsMap = readReports(); renderPage();
      }
    });
    window.addEventListener('popstate', function () {
      var q = selectedFromQuery(); if (q && history.some(function (r) { return String(r.id) === String(q); })) { selectedId = q; renderPage(); }
    });
  }
  function init() {
    collect();
    reportsMap = readReports();
    selectedId = selectedFromQuery();
    bind();
    renderPage();
    document.documentElement.setAttribute('data-app-ready', '1');
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init); else init();
})();
