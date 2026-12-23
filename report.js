(function () {
  'use strict';
  var Core = window.PricingReportCore;
  var People = window.PricingPeopleCore;
  var HISTORY_KEY = 'pricing-calculator-v3';
  var REPORTS_KEY = 'pricing-calculator-reports-v1';
  var PEOPLE_KEY = People ? People.STORAGE_KEY : 'pricing-calculator-people-v1';
  var SAVE_DELAY = 280;
  var SELF_NAME = 'Алиев Марат'; // ответственный по умолчанию — это вы
  var els = {};
  var history = [];
  var reportsMap = {};
  var selectedId = '';
var servicesStore = window.PricingServices ? window.PricingServices.read(localStorage) : { version: 2, mode: 'average', services: [] };
var currentRecord = null;
var currentReport = null;
var lastCore = null;
var saveTimer = null;
  var toastTimer = null;
  var peopleStore = People ? People.empty() : { version: 1, people: [] };
  var activeNameInput = null;
  var peopleMenuItems = [];
  var peopleMenuIndex = -1;
  var peopleMenuHasCreate = false;
  var peopleDbMessageTimer = null;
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
  function fmtDay(ts) {
    var d = new Date(Number(ts)); if (!isFinite(d.getTime())) return '';
    return d.toLocaleDateString('ru-RU', { day: 'numeric', month: 'short' });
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
    syncHistoryFacts();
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
  // Снимок факта для истории заказов: калькулятор и история показывают «обновлено из отчёта».
  function syncHistoryFacts() {
    if (!currentRecord || !currentReport) return;
    try {
      var raw = JSON.parse(localStorage.getItem(HISTORY_KEY) || '{}');
      var hist = Array.isArray(raw.history) ? raw.history : [];
      var idx = -1;
      for (var i = 0; i < hist.length; i++) {
        if (String(hist[i] && hist[i].id) === String(currentRecord.id)) { idx = i; break; }
      }
      if (idx === -1) return;
      var core = lastCore || Core.computeReport(currentRecord, currentReport);
      hist[idx].reportFacts = {
        updatedAt: currentReport.updatedAt || Date.now(),
        hours: core.hasHoursData ? core.actualHours : null,
        expenses: core.hasDirectData ? core.directExpenses : null,
        revisions: core.hasRevisionsData ? core.actualRevisions : null,
        revisionPrice: core.revisionRate,
        clientPrice: core.clientPrice,
        netIncome: core.hasNetData ? core.netIncome : null
      };
      raw.history = hist;
      localStorage.setItem(HISTORY_KEY, JSON.stringify(raw));
    } catch (e) { /* история недоступна — отчёт всё равно сохранён */ }
  }
  function flushSave() { if (saveTimer) persistNow(); }
  function showToast(message) {
    if (!els.reportToast) return;
    els.reportToast.textContent = message;
    els.reportToast.classList.add('show');
    if (toastTimer) clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { els.reportToast.classList.remove('show'); }, 3200);
  }

  function readPeopleStore() { return People ? People.read(localStorage) : { version: 1, people: [] }; }
  function writePeopleStore() { return People ? People.write(localStorage, peopleStore) : false; }
  function personMetaShort(p) {
    if (p.lastUsedAt > 0) return 'В работе: ' + fmtDay(p.lastUsedAt) + (p.lastContext ? ' · ' + p.lastContext : '');
    return 'Добавлен: ' + fmtDay(p.createdAt);
  }
  function personContext(found) {
    if (!found || !currentRecord) return '';
    var base = String(currentRecord.client || currentRecord.serviceLabel || 'Заказ').trim() || 'Заказ';
    var ctx = found.ctx;
    if (ctx.scope === 'project') return base + ' · проект';
    var task = null, tasks = Array.isArray(currentRecord.tasks) ? currentRecord.tasks : [];
    for (var i = 0; i < tasks.length; i++) if (String(tasks[i].id) === String(ctx.taskId)) task = tasks[i];
    var taskName = task ? String(task.name || 'задача').trim() : 'задача';
    if (ctx.scope === 'sub' && task) {
      var sub = null, subs = Array.isArray(task.subs) ? task.subs : [];
      for (var j = 0; j < subs.length; j++) if (String(subs[j].id) === String(ctx.subId)) sub = subs[j];
      return base + ' · ' + taskName + ' / ' + (sub ? String(sub.name || 'подзадача').trim() : 'подзадача');
    }
    return base + ' · ' + taskName;
  }
  function setPeopleDbMessage(text) {
    if (!els.peopleDbMessage) return;
    els.peopleDbMessage.textContent = text;
    if (peopleDbMessageTimer) clearTimeout(peopleDbMessageTimer);
    if (text) peopleDbMessageTimer = setTimeout(function () { if (els.peopleDbMessage) els.peopleDbMessage.textContent = ''; }, 3600);
  }
  function renderPeopleDirectory() {
    if (!els.peopleDbList || !els.peopleDbCount) return;
    var list = People ? People.sorted(peopleStore) : [];
    els.peopleDbCount.textContent = list.length + ' ' + plural(list.length, 'человек', 'человека', 'человек');
    els.peopleDbEmpty.hidden = list.length > 0;
    els.peopleDbList.innerHTML = list.map(function (p) {
      return '<div class="people-db-item" data-people-id="' + esc(p.id) + '">' +
        '<div class="people-db-item-copy"><strong>' + esc(p.name) + '</strong><span>' + esc(personMetaShort(p)) + '</span></div>' +
        '<button class="icon-btn" type="button" data-people-remove="' + esc(p.id) + '" aria-label="Убрать ' + esc(p.name) + ' из справочника" title="Убрать из справочника">×</button>' +
      '</div>';
    }).join('');
  }
  function onPeopleDirectoryClick(e) {
    var btn = e.target.closest ? e.target.closest('button[data-people-remove]') : null;
    if (!btn || !People) return;
    var person = People.findById(peopleStore, btn.getAttribute('data-people-remove'));
    if (!person) return;
    People.remove(peopleStore, person.id); writePeopleStore(); renderPeopleDirectory();
    setPeopleDbMessage('«' + person.name + '» убран из справочника.');
    if (activeNameInput) openPeopleMenu(activeNameInput);
  }
  function onPeopleAddSubmit(e) {
    e.preventDefault(); if (!People) return;
    var name = People.normalizeName(els.peopleAddInput.value);
    if (!name) { setPeopleDbMessage('Введите имя.'); els.peopleAddInput.focus(); return; }
    var result = People.add(peopleStore, name, { when: Date.now() });
    if (result) {
      writePeopleStore(); renderPeopleDirectory(); els.peopleAddInput.value = '';
      setPeopleDbMessage(result.created ? '«' + name + '» добавлен в справочник.' : '«' + name + '» уже был в справочнике.');
      if (activeNameInput) openPeopleMenu(activeNameInput);
    }
    els.peopleAddInput.focus();
  }

  // Подсказки имени: сохранённые люди, сначала недавние; можно сразу добавить новое имя.
  function openPeopleMenu(input) {
    if (!People || !els.peopleSuggest || !input) return;
    activeNameInput = input;
    var q = People.normalizeName(input.value);
    var exact = q ? People.findByName(peopleStore, q) : null;
    peopleMenuItems = People.sorted(peopleStore, q, 8);
    if (exact && peopleMenuItems.indexOf(exact) < 0) peopleMenuItems.unshift(exact);
    peopleMenuIndex = -1;
    peopleMenuHasCreate = !!(q && !exact);
    var html = '';
    if (peopleMenuItems.length) {
      html += '<p class="people-suggest-label">' + (q ? 'Из справочника' : 'Недавние и сохранённые') + '</p>';
      peopleMenuItems.forEach(function (p, i) {
        html += '<button class="people-suggest-option" type="button" role="option" tabindex="-1" id="people-option-' + i + '" data-people-option="' + i + '" aria-selected="false">' +
          '<span class="people-suggest-name">' + esc(p.name) + '</span><small>' + esc(personMetaShort(p)) + '</small></button>';
      });
    }
    if (peopleMenuHasCreate) {
      html += '<button class="people-suggest-create" type="button" role="option" tabindex="-1" id="people-option-create" data-people-create="1" aria-selected="false">+ Добавить «' + esc(q) + '» в справочник</button>';
    }
    if (!html) html = '<p class="people-suggest-empty">Справочник пока пуст. Введите имя — и оно сохранится.</p>';
    els.peopleSuggest.innerHTML = html;
    els.peopleSuggest.hidden = false;
    input.setAttribute('aria-expanded', 'true');
    input.setAttribute('aria-controls', 'peopleSuggest');
    input.removeAttribute('aria-activedescendant');
    positionPeopleMenu(input);
  }
  function positionPeopleMenu(input) {
    var menu = els.peopleSuggest; if (!menu || menu.hidden || !input) return;
    var rect = input.getBoundingClientRect();
    var vw = window.innerWidth || document.documentElement.clientWidth || 360;
    var vh = window.innerHeight || document.documentElement.clientHeight || 640;
    var width = Math.min(Math.max(rect.width, 280), vw - 16);
    menu.style.width = width + 'px';
    menu.style.left = Math.max(8, Math.min(rect.left, vw - width - 8)) + 'px';
    var height = menu.offsetHeight || 0;
    var top = rect.bottom + 6;
    if (top + height > vh - 8) top = Math.max(8, rect.top - height - 6);
    menu.style.top = top + 'px';
  }
  function closePeopleMenu() {
    if (els.peopleSuggest) els.peopleSuggest.hidden = true;
    if (activeNameInput) {
      activeNameInput.setAttribute('aria-expanded', 'false');
      activeNameInput.removeAttribute('aria-activedescendant');
    }
    activeNameInput = null; peopleMenuItems = []; peopleMenuIndex = -1; peopleMenuHasCreate = false;
  }
  function movePeopleMenuActive(delta) {
    if (!activeNameInput || !els.peopleSuggest || els.peopleSuggest.hidden) return;
    var nodes = all('[role="option"]', els.peopleSuggest); if (!nodes.length) return;
    if (peopleMenuIndex < 0) peopleMenuIndex = delta > 0 ? 0 : nodes.length - 1;
    else peopleMenuIndex = (peopleMenuIndex + delta + nodes.length) % nodes.length;
    nodes.forEach(function (node, i) {
      var active = i === peopleMenuIndex;
      node.classList.toggle('is-active', active);
      node.setAttribute('aria-selected', active ? 'true' : 'false');
    });
    var activeNode = nodes[peopleMenuIndex];
    activeNameInput.setAttribute('aria-activedescendant', activeNode.id);
    if (activeNode.scrollIntoView) activeNode.scrollIntoView({ block: 'nearest' });
  }
  function pickPersonOption(person) {
    if (!activeNameInput || !person || !People) return;
    var input = activeNameInput, found = findPerson(input); if (!found) return;
    found.person.name = person.name; input.value = person.name;
    People.remember(peopleStore, person.name, { when: Date.now(), context: personContext(found) });
    writePeopleStore(); renderPeopleDirectory(); updateComputedUI(); scheduleSave(); closePeopleMenu();
    input.focus({ preventScroll: true });
    try { input.setSelectionRange(input.value.length, input.value.length); } catch (e) {}
  }
  function choosePeopleMenuIndex(index) {
    if (!activeNameInput || !People) return;
    var node = all('[role="option"]', els.peopleSuggest)[index]; if (!node) return;
    if (node.hasAttribute('data-people-create')) {
      var name = People.normalizeName(activeNameInput.value); if (!name) return;
      var result = People.add(peopleStore, name, { when: Date.now() });
      if (result) { writePeopleStore(); renderPeopleDirectory(); pickPersonOption(result.person); }
      return;
    }
    var optionIndex = Number(node.getAttribute('data-people-option'));
    var person = peopleMenuItems[optionIndex]; if (person) pickPersonOption(person);
  }
  function commitPersonName(input) {
    if (!People) return;
    var found = findPerson(input); if (!found) return;
    var name = People.normalizeName(found.person.name);
    if (!name) { found.person.name = ''; input.value = ''; return; }
    found.person.name = name; input.value = name;
    People.remember(peopleStore, name, { when: Date.now(), context: personContext(found) });
    writePeopleStore(); renderPeopleDirectory(); scheduleSave();
  }
  function seedPeopleFromReports() {
    if (!People) return;
    var initialized = false;
    try { initialized = localStorage.getItem(PEOPLE_KEY) !== null; } catch (e) { return; }
    if (initialized) return;
    var changed = false;
    function take(team, when, context) {
      (Array.isArray(team) ? team : []).forEach(function (p) {
        var name = People.normalizeName(p && p.name); if (!name) return;
        People.remember(peopleStore, name, { when: when, context: context }); changed = true;
      });
    }
    history.forEach(function (record) {
      var raw = reportsMap[String(record.id)]; if (!raw || typeof raw !== 'object') return;
      var rep = Core.normalizeReport(raw, record);
      var when = Number(raw.updatedAt) || Number(record.createdAt) || Date.now();
      var base = String(record.client || record.serviceLabel || 'Заказ').trim() || 'Заказ';
      take(rep.team, when, base + ' · проект');
      (Array.isArray(record.tasks) ? record.tasks : []).forEach(function (t) {
        var rt = rep.tasks[t.id]; if (!rt) return;
        var tn = String(t.name || 'задача').trim();
        take(rt.team, when, base + ' · ' + tn);
        (Array.isArray(t.subs) ? t.subs : []).forEach(function (s) {
          var rs = rt.subs[s.id]; if (!rs) return;
          take(rs.team, when, base + ' · ' + tn + ' / ' + String(s.name || 'подзадача').trim());
        });
      });
    });
    if (!People.sorted(peopleStore).length) {
      People.remember(peopleStore, SELF_NAME, { when: Date.now(), context: 'Ответственный по умолчанию (это вы)' });
      changed = true;
    }
    if (changed) writePeopleStore();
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
  function expenseContext(el) {
    var block = el.closest('[data-expenses-block]');
    if (!block) return null;
    return { block: block, scope: block.getAttribute('data-expenses-scope') || 'project', taskId: block.getAttribute('data-task-id') || null, subId: block.getAttribute('data-sub-id') || null };
  }
  function expenseNodeFor(scope, taskId, subId) {
    if (!currentReport) return null;
    if (scope === 'project') return currentReport;
    if (scope === 'task') return currentReport.tasks[taskId] || null;
    if (scope === 'sub') return currentReport.tasks[taskId] ? currentReport.tasks[taskId].subs[subId] || null : null;
    return null;
  }
  function findExpense(input) {
    var ctx = expenseContext(input); var row = input.closest('[data-expense-id]');
    if (!ctx || !row || !currentReport) return null;
    var node = expenseNodeFor(ctx.scope, ctx.taskId, ctx.subId);
    if (!node || !Array.isArray(node.expenseItems)) return null;
    var id = row.getAttribute('data-expense-id');
    for (var i = 0; i < node.expenseItems.length; i++) if (String(node.expenseItems[i].id) === String(id)) return { ctx: ctx, row: row, items: node.expenseItems, item: node.expenseItems[i] };
    return null;
  }
  function setActualValue(scope, taskId, subId, field, value) {
    if (!currentReport) return;
    var node = null;
    if (scope === 'project') node = currentReport;
    else if (scope === 'task' && currentReport.tasks[taskId]) node = currentReport.tasks[taskId];
    else if (scope === 'sub' && currentReport.tasks[taskId] && currentReport.tasks[taskId].subs[subId]) node = currentReport.tasks[taskId].subs[subId];
    if (!node) return;
    if (field === 'hours') node.actualHours = value;
    else if (field === 'expenses') node.actualExpenses = value;
    else if (field === 'revisions') node.actualRevisions = value;
  }
  function setTaskCost(taskId, value) {
    if (!currentRecord || !currentReport) return false;
    var task = Core.getProjectTasks(currentRecord).find(function (item) { return String(item.id) === String(taskId); });
    if (!task) return false;
    if (value === null || value === undefined) delete task.reportCost;
    else task.reportCost = Math.max(0, Core.num(value));
    persistRecordTasks(currentRecord.id, currentRecord.tasks);
    return true;
  }
  function applyCalcToState(input, result) {
    if (input.hasAttribute('data-task-cost')) {
      setTaskCost(input.getAttribute('data-task-id'), Math.max(0, Core.num(result)));
      return;
    }
    if (input.hasAttribute('data-tariff-field')) {
      var row = input.closest('[data-tariff-id]'); if (!row) return;
      var tariff = findTariff(row.getAttribute('data-tariff-id')); if (!tariff) return;
      var tf = input.getAttribute('data-tariff-field');
      if (tf === 'tokens' || tf === 'price') tariff[tf] = Math.max(0, Core.num(result));
      return;
    }
    if (input.hasAttribute('data-actual-field')) {
      setActualValue(input.getAttribute('data-scope') || 'project', input.getAttribute('data-task-id') || null, input.getAttribute('data-sub-id') || null, input.getAttribute('data-actual-field'), result);
      return;
    }
    if (input.hasAttribute('data-expense-field')) {
      var expense = findExpense(input);
      if (!expense) return;
      var ef = input.getAttribute('data-expense-field');
      if (ef === 'qty' || ef === 'price') expense.item[ef] = Math.max(0, Core.num(result));
      return;
    }
    var found = findPerson(input);
    if (found && input.getAttribute('data-person-field') === 'percent') found.person.percent = Core.clamp(result, 0, 100);
    if (input.hasAttribute('data-sub-field')) {
      var sub = findSubNode(input); if (!sub) return;
      if (input.getAttribute('data-sub-field') === 'responsiblePercent') sub.responsiblePercent = Core.clamp(result, 0, 100);
    }
  }
  function markCalcError(input, message) {
    input.classList.add('calc-invalid'); input.setAttribute('aria-invalid', 'true');
    if (message) showToast(message);
  }
  function clearCalcError(input) { input.classList.remove('calc-invalid'); input.removeAttribute('aria-invalid'); }

  function personRowHtml(p) {
    var percentValue = Core.num(p.percent) > 0 ? plainNum(p.percent) : '';
    return '<div class="person-row" data-person-id="' + esc(p.id) + '">' +
      '<div class="person-cell person-name-cell"><input class="input person-input" type="text" data-person-field="name" value="' + esc(p.name || '') + '" placeholder="Имя" maxlength="160" aria-label="Имя человека" autocomplete="off" role="combobox" aria-autocomplete="list" aria-expanded="false" aria-controls="peopleSuggest" aria-haspopup="listbox"></div>' +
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
  function findTariff(id) {
    var list = currentReport && Array.isArray(currentReport.tariffs) ? currentReport.tariffs : [];
    for (var i = 0; i < list.length; i++) if (String(list[i].id) === String(id)) return list[i];
    return null;
  }
  function tariffRateText(tariff) {
    if (!tariff || !(Core.num(tariff.tokens) > 0)) return '';
    var rate = Core.num(tariff.price) / Core.num(tariff.tokens);
    return fmtNum(Math.round(rate * 1000) / 1000) + ' ₽/токен';
  }
  function round2(n) { return Math.round(n * 100) / 100; }
  function applyTariffPrice(item) {
    var tariff = findTariff(item.tariffId);
    if (!tariff || !(Core.num(item.qty) > 0)) return false;
    var rate = Core.num(tariff.price) / Core.num(tariff.tokens);
    item.price = Math.max(0, rate);
    item.autoPrice = true;
    return true;
  }
  function refreshServicesStore() {
    servicesStore = window.PricingServices ? window.PricingServices.read(localStorage) : { version: 2, mode: 'average', services: [] };
  }
  function findService(id) {
    var list = servicesStore && Array.isArray(servicesStore.services) ? servicesStore.services : [];
    for (var i = 0; i < list.length; i++) if (String(list[i].id) === String(id)) return list[i];
    return null;
  }
  function serviceRateFor(svc) { return window.PricingServices ? window.PricingServices.priceFor(svc, servicesStore) : null; }
  function serviceInfoText(svc) {
    if (!svc) return '';
    var rate = serviceRateFor(svc);
    if (rate === null || rate === undefined) return 'Нет покупок — добавьте пакет в разделе «Сервисы и токены»';
    var mode = window.PricingServices.modeFor(svc, servicesStore);
    var consumed = consumedForService(svc.id);
    var rem = window.PricingServices.remaining(svc, consumed);
    return (mode === 'latest' ? 'последняя' : 'средняя') + ': ' + fmtNum(Math.round(rate * 10000) / 10000) + ' ₽/токен · остаток ' + fmtNum(rem) + ' ток.';
  }
  function consumedForService(serviceId) {
    if (!window.PricingServices) return 0;
    var merged = {};
    Object.keys(reportsMap || {}).forEach(function (key) { merged[key] = reportsMap[key]; });
    if (currentRecord && currentReport) merged[String(currentRecord.id)] = currentReport;
    return window.PricingServices.consumedByService(merged, serviceId);
  }
  function applyServicePrice(item) {
    if (!item || !item.serviceId) return false;
    var svc = findService(item.serviceId);
    if (!svc) return false;
    var rate = serviceRateFor(svc);
    if (rate === null || rate === undefined) return false;
    item.price = Math.max(0, rate);
    item.unit = 'токенов';
    item.autoPrice = true;
    return true;
  }
  function commentButtonHtml(item) {
    var has = !!(item && item.comment && String(item.comment).trim());
    return '<button class="icon-btn node-comment-btn' + (has ? ' has-comment' : '') + '" type="button" data-action="toggle-comment" aria-expanded="' + (has ? 'true' : 'false') + '" title="Комментарий" aria-label="Комментарий">✎</button>';
  }
  function commentFieldHtml(item, scope) {
    var text = item && item.comment ? String(item.comment) : '';
    return '<div class="node-comment-wrap"><textarea class="input node-comment" data-comment data-comment-scope="' + esc(scope) + '" rows="2" maxlength="4000" placeholder="Комментарий: что сделано, детали, замечания…" aria-label="Комментарий"' + (text ? '' : ' hidden') + '>' + esc(text) + '</textarea></div>';
  }
  function teamDetailsHtml(team, scope, taskId, subId) {
    var count = Array.isArray(team) ? team.length : 0;
    return '<details class="team-details"><summary>Кто ещё работал' + (count ? ' · ' + count : '') + '</summary>' + teamBlockHtml(team, scope, taskId, subId) + '</details>';
  }

  function expenseRowHtml(item) {
    var tariffs = currentReport && Array.isArray(currentReport.tariffs) ? currentReport.tariffs : [];
    var svc = item.serviceId ? findService(item.serviceId) : null;
    var isToken = Core.isTokenUnit(item.unit) || !!item.serviceId;
    var sum = Core.itemMoney(item, tariffs);
    var tariffLine = '';
    if (isToken && !item.serviceId && (tariffs.length || item.tariffId)) {
      var tariff = findTariff(item.tariffId);
      var rateText = tariff ? tariffRateText(tariff) : 'Выберите пакет — цена подставится сама';
      var options = '<option value="">— без пакета —</option>' + tariffs.map(function (t) {
        return '<option value="' + esc(t.id) + '"' + (String(t.id) === String(item.tariffId) ? ' selected' : '') + '>' + esc(t.name || 'Пакет') + ' · ' + fmtNum(t.tokens) + ' ток · ' + fmtMoney(t.price) + '</option>';
      }).join('');
      tariffLine = '<div class="expense-tariff-line"><label class="expense-tariff-label">Старый пакет<select class="select expense-tariff" data-expense-field="tariffId" aria-label="Пакет токенов для этой строки">' + options + '</select></label><span class="expense-tariff-rate">' + esc(rateText) + '</span></div>';
    }
    var services = servicesStore && Array.isArray(servicesStore.services) ? servicesStore.services : [];
    var serviceOpts = '<option value="">— без сервиса —</option>' + services.map(function (s) {
      var rate = serviceRateFor(s);
      return '<option value="' + esc(s.id) + '"' + (String(s.id) === String(item.serviceId) ? ' selected' : '') + '>' + esc(s.name || 'Сервис') + (rate === null ? ' · нет покупок' : '') + '</option>';
    }).join('');
    var svcInfo = svc ? serviceInfoText(svc) : (services.length ? 'Выберите сервис — токены посчитаются по покупкам' : 'Сервисов пока нет — добавьте покупки в разделе «Сервисы»');
    var serviceLine = '<div class="expense-service-line"><label class="expense-service-label"><span>Сервис / тариф</span><select class="select expense-service" data-expense-field="serviceId" aria-label="Сервис для расчёта расхода">' + serviceOpts + '</select></label><span class="expense-service-rate">' + esc(svcInfo) + '</span><a class="expense-service-link" href="services.html">Сервисы →</a></div>';
    return '<div class="expense-row' + (isToken ? ' is-token has-tariff' : '') + '" data-expense-id="' + esc(item.id) + '">' +
      '<input class="input expense-name" type="text" data-expense-field="name" value="' + esc(item.name || '') + '" placeholder="Например, токены или реквизит" maxlength="200" aria-label="Название расхода" autocomplete="off">' +
      '<input class="input expense-qty" type="text" inputmode="decimal" autocomplete="off" data-calc="1" data-kind="expense" data-expense-field="qty" value="' + esc(plainNum(item.qty)) + '" placeholder="Кол-во" aria-label="Количество" title="Количество">' +
      '<input class="input expense-unit" type="text" data-expense-field="unit" value="' + esc(item.unit || '') + '" placeholder="ед." maxlength="24" aria-label="Единица измерения" title="Единица: шт, токенов, символов, минут…">' +
      '<span class="input-unit expense-price-wrap"><input class="input calc-input expense-price' + (item.autoPrice ? ' is-auto' : '') + '" type="text" inputmode="decimal" autocomplete="off" data-calc="1" data-kind="expense" data-expense-field="price" value="' + esc(plainNum(item.price)) + '" placeholder="Цена" aria-label="Цена за единицу" title="' + (item.autoPrice ? 'Цена по сервису или тарифу — можно изменить вручную' : 'Цена за единицу') + '"><span class="unit" aria-hidden="true">₽</span></span>' +
      '<output class="expense-sum" data-expense-sum aria-label="Сумма строки">' + fmtMoney2(sum) + '</output>' +
      '<button class="icon-btn expense-remove" type="button" data-action="remove-expense" aria-label="Убрать расход" title="Убрать расход">×</button>' +
      serviceLine +
      tariffLine +
    '</div>';
  }
  function expenseBlockHtml(scope, taskId, subId, node) {
    var items = node && Array.isArray(node.expenseItems) ? node.expenseItems : [];
    var attrs = ' data-expenses-block data-expenses-scope="' + esc(scope) + '"' + (taskId ? ' data-task-id="' + esc(taskId) + '"' : '') + (subId ? ' data-sub-id="' + esc(subId) + '"' : '');
    var title = scope === 'project' ? 'Общие расходы проекта' : 'Расходы';
    var empty = 'Пока пусто — добавьте трату.';
    var addLabel = scope === 'project' ? '+ Общий расход' : '+ Расход';
    return '<div class="fact-expenses' + (scope === 'project' ? ' fact-expenses-general' : '') + '"' + attrs + '>' +
      '<div class="expenses-head"><h4 class="expenses-title">' + title + '</h4>' +
      '<div class="expenses-lines-total"><span>По строкам</span><strong data-expenses-lines-total>' + fmtMoney2(Core.expenseItemsSum(items, currentReport ? currentReport.tariffs : [])) + '</strong></div></div>' +
      '<div class="expense-lines" data-expense-lines>' + items.map(expenseRowHtml).join('') + '</div>' +
      '<p class="expense-empty" data-expense-empty' + (items.length ? ' hidden' : '') + '>' + empty + '</p>' +
      '<div class="expenses-foot"><button class="btn btn-ghost btn-small expense-add-btn" type="button" data-action="add-expense">' + addLabel + '</button></div>' +
    '</div>';
  }
  function actualFieldsHtml(scope, taskId, subId, node, compact) {
    var attrs = ' data-scope="' + esc(scope) + '"' + (taskId ? ' data-task-id="' + esc(taskId) + '"' : '') + (subId ? ' data-sub-id="' + esc(subId) + '"' : '');
    var hours = node && node.actualHours !== null && node.actualHours !== undefined ? plainNum(node.actualHours) : '';
    var expenses = node && node.actualExpenses !== null && node.actualExpenses !== undefined ? plainNum(node.actualExpenses) : '';
    var revisions = scope === 'project' && node && node.actualRevisions !== null && node.actualRevisions !== undefined ? plainNum(node.actualRevisions) : '';
    return '<div class="actual-grid' + (compact ? ' actual-grid-compact' : '') + (scope === 'project' ? ' actual-grid-project' : '') + '">' +
      '<label class="actual-field"><span class="actual-label">Часов ушло</span><span class="input-unit"><input class="input calc-input actual-input" type="text" inputmode="decimal" autocomplete="off" data-calc="1" data-kind="hours" data-actual-field="hours"' + attrs + ' value="' + esc(hours) + '" placeholder="—"><span class="unit" aria-hidden="true">ч</span></span></label>' +
      '<label class="actual-field" title="Заменит расходы нижних строк; добавленные строки расходов останутся сверху."><span class="actual-label">Сумма без строк</span><span class="input-unit"><input class="input calc-input actual-input" type="text" inputmode="decimal" autocomplete="off" data-calc="1" data-kind="expenses" data-actual-field="expenses"' + attrs + ' value="' + esc(expenses) + '" placeholder="—"><span class="unit" aria-hidden="true">₽</span></span></label>' +
      '<div class="actual-field actual-field-total"><span class="actual-label">Всего потрачено</span><output class="actual-total" data-actual-total' + attrs + ' aria-live="polite">—</output></div>' +
      (scope === 'project' ? '<label class="actual-field actual-field-revisions"><span class="actual-label">Правки, кругов</span><span class="input-unit"><input class="input calc-input actual-input" type="text" inputmode="decimal" autocomplete="off" data-calc="1" data-kind="revisions" data-actual-field="revisions"' + attrs + ' value="' + esc(revisions) + '" placeholder="—"><span class="unit" aria-hidden="true">круг</span></span></label>' : '') +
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
  function subKindLabel(kind) {
    if (kind === 'fix') return '<span class="sub-kind sub-kind-fix">Правка</span>';
    if (kind === 'add') return '<span class="sub-kind sub-kind-add">Дополнение</span>';
    return '';
  }
  function subExtraHtml(t, s, rs) {
    var state = rs || { kind: 'work', done: '', responsible: '', responsiblePercent: null, team: [] };
    var teamPercent = 0;
    (Array.isArray(state.team) ? state.team : []).forEach(function (p) { teamPercent += Core.clamp(Core.num(p.percent), 0, 100); });
    var autoPercent = Core.clamp(100 - teamPercent, 0, 100);
    var percent = state.responsiblePercent === null || state.responsiblePercent === undefined ? autoPercent : state.responsiblePercent;
    var kindOpts = [
      ['work', 'Основная работа'],
      ['fix', 'Правка / перегенерация'],
      ['add', 'Дополнение']
    ].map(function (o) { return '<option value="' + o[0] + '"' + ((state.kind || 'work') === o[0] ? ' selected' : '') + '>' + o[1] + '</option>'; }).join('');
    return '<div class="sub-extra">' +
      '<label class="sub-extra-field sub-extra-done"><span class="actual-label">Что было сделано</span><input class="input" type="text" data-sub-field="done" value="' + esc(state.done || '') + '" placeholder="Например: перегенерация сцены, финальный монтаж" maxlength="500" aria-label="Что было сделано в подзадаче" autocomplete="off"></label>' +
      '<div class="sub-extra-row">' +
        '<label class="sub-extra-field"><span class="actual-label">Тип</span><select class="select" data-sub-field="kind" aria-label="Тип подзадачи">' + kindOpts + '</select></label>' +
        '<label class="sub-extra-field"><span class="actual-label">Ответственный</span><input class="input" type="text" data-sub-field="responsible" value="' + esc(state.responsible || '') + '" placeholder="' + esc(SELF_NAME) + ' (вы)" maxlength="160" aria-label="Ответственный за подзадачу" autocomplete="off" role="combobox" aria-autocomplete="list" aria-expanded="false" aria-controls="peopleSuggest" aria-haspopup="listbox"></label>' +
        '<label class="sub-extra-field sub-extra-percent"><span class="actual-label">Доля ответственного, %</span><span class="input-unit"><input class="input calc-input" type="text" inputmode="decimal" data-calc="1" data-kind="percent" data-sub-field="responsiblePercent" value="' + esc(percent > 0 ? plainNum(percent) : '0') + '" placeholder="' + plainNum(autoPercent) + '" aria-label="Доля ответственного в процентах"><span class="unit" aria-hidden="true">%</span></span></label>' +
      '</div>' +
    '</div>';
  }
  function subtaskHtml(t, s, rs, share) {
    rs = rs || { team: [], expenseItems: [] };
    return '<div class="fact-sub" data-node="sub" data-task-id="' + esc(t.id) + '" data-sub-id="' + esc(s.id) + '">' +
      '<header class="sub-head"><div class="sub-title"><div class="node-title-line"><h4>' + esc(s.name || 'Подзадача') + '</h4>' + commentButtonHtml(rs) + '</div><p>' + esc(subPlanText(s)) + '</p></div><div class="sub-head-side">' + subKindLabel(rs.kind) + '<span class="plan-share" data-sub-share data-task-id="' + esc(t.id) + '" data-sub-id="' + esc(s.id) + '">Доля: ' + fmtMoney2(share) + '</span></div></header>' +
      commentFieldHtml(rs, 'sub') +
      '<details class="report-name-details"><summary>Переименовать</summary><label class="report-name-field">Название подзадачи<input class="input" data-record-name="sub" value="' + esc(s.name || '') + '" maxlength="200" autocomplete="off"></label></details>' +
      '<details class="sub-extra-details"><summary>Что сделано · тип · ответственный</summary>' + subExtraHtml(t, s, rs) + '</details>' +
      actualFieldsHtml('sub', t.id, s.id, rs, true) +
      expenseBlockHtml('sub', t.id, s.id, rs) +
      teamDetailsHtml(rs.team, 'sub', t.id, s.id) +
    '</div>';
  }
  function taskCostFieldHtml(t, share) {
    var manual = Core.taskCostOverride(t) !== null;
    return '<label class="task-cost-field" title="Стоимость задачи для клиента. По умолчанию — доля из сметы. Очистите поле, чтобы вернуть долю.">' +
      '<span class="task-cost-label">Стоимость задачи</span>' +
      '<span class="input-unit"><input class="input calc-input task-cost-input' + (manual ? ' is-overridden' : '') + '" type="text" inputmode="decimal" autocomplete="off" data-calc="1" data-kind="taskCost" data-task-cost data-task-id="' + esc(t.id) + '" value="' + esc(plainNum(Math.max(0, Core.num(share)))) + '" placeholder="0" aria-label="Стоимость задачи для клиента"><span class="unit" aria-hidden="true">₽</span></span>' +
    '</label>';
  }
  function taskHtml(t, index, rt, p, share, sharesObj, report) {
    var subs = Array.isArray(t.subs) ? t.subs : [];
    var subsHtml = subs.map(function (s) {
      var rs = rt.subs && rt.subs[s.id] ? rt.subs[s.id] : { team: [], expenseItems: [] };
      var subShare = sharesObj.subs[t.id] && sharesObj.subs[t.id][s.id] || 0;
      return subtaskHtml(t, s, rs, subShare);
    }).join('');
    var collapsed = rt.collapsed;
    return '<article class="fact-node fact-node-task' + (collapsed ? ' is-collapsed' : '') + '" data-node="task" data-task-id="' + esc(t.id) + '">' +
      '<header class="node-head"><div class="node-title-wrap"><p class="node-kicker">Задача ' + String(index + 1).padStart(2, '0') + '</p><div class="node-title-line"><h3>' + esc(t.name || 'Задача без названия') + '</h3>' + commentButtonHtml(rt) + '</div></div>' +
      '<div class="node-plan"><span>' + esc(taskPlanText(t, p)) + '</span>' + taskCostFieldHtml(t, share) + '</div>' +
      '<button class="icon-btn node-collapse" type="button" data-action="toggle-task" data-task-id="' + esc(t.id) + '" aria-expanded="' + (collapsed ? 'false' : 'true') + '" aria-label="' + (collapsed ? 'Развернуть задачу' : 'Свернуть задачу') + '"><span class="node-chevron" aria-hidden="true"></span></button>' +
      '</header>' +
      '<div class="node-body">' +
        commentFieldHtml(rt, 'task') +
        '<details class="report-name-details"><summary>Переименовать</summary><label class="report-name-field">Название задачи<input class="input" data-record-name="task" value="' + esc(t.name || '') + '" maxlength="200" autocomplete="off"></label></details>' +
        actualFieldsHtml('task', t.id, null, rt, false) +
        rollupHtml('task', t.id, subs.length > 0) +
        expenseBlockHtml('task', t.id, null, rt) +
        teamDetailsHtml(rt.team, 'task', t.id, null) +
        (subs.length ? '<div class="subtask-list">' + subsHtml + '</div>' : '') +
        '<button class="btn btn-ghost btn-small report-add-sub" type="button" data-action="add-subtask" data-task-id="' + esc(t.id) + '">+ Подзадача</button>' +
      '</div>' +
    '</article>';
  }
  function buildTree(record, report) {
    var tasks = Core.getProjectTasks(record);
    var planned = Core.plannedSummary(record);
    var sharesObj = Core.shares(record);
    var title = record.client || record.serviceLabel || 'Заказ без названия';
    var subtitle = record.client && record.serviceLabel ? '<p class="project-service">' + esc(record.serviceLabel) + '</p>' : '';
    var plannedPeople = ['Алиев Марат'].concat(Array.isArray(record.executors) ? record.executors : []);
    var projectHtml = '<article class="fact-node fact-node-project" data-node="project">' +
      '<header class="node-head"><div class="node-title-wrap"><p class="node-kicker">Весь проект</p><h3>' + esc(title) + '</h3>' + subtitle + '</div>' +
      '<div class="node-plan"><span>План: ' + fmtHours(planned.hours) + ' · ' + fmtMoney(planned.price) + '</span><span class="plan-share" data-project-share>Цена заказа: ' + fmtMoney2(sharesObj.project) + '</span></div></header>' +
      '<div class="node-body">' +
        '<p class="report-planned-executors">Исполнители по плану: ' + plannedPeople.map(esc).join(' · ') + '. Имена не влияют на выплаты.</p>' +
        actualFieldsHtml('project', null, null, report, false) +
        rollupHtml('project', null, tasks.length > 0) +
        teamDetailsHtml(report.team, 'project', null, null) +
      '</div>' +
    '</article>';
    var tasksHtml = tasks.map(function (t, i) {
      var rt = report.tasks[t.id] || { actualHours: null, actualExpenses: null, expenseItems: [], team: [], subs: {} };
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
  function rollupExpenseText(node, childWord) {
    var f = node.expenses;
    if (f.hasItems) {
      var rowsText = 'по строкам ' + fmtMoney2(f.itemsSum);
      if (f.source === 'own') return 'вручную ' + fmtMoney2(f.baseValue) + ' + ' + rowsText + ' = ' + fmtMoney2(f.value);
      if (f.autoKnown) return 'по ' + childWord + ' ' + fmtMoney2(f.auto) + ' + ' + rowsText + ' = ' + fmtMoney2(f.value);
      return rowsText + ' = ' + fmtMoney2(f.value);
    }
    if (f.source === 'own') return 'вручную, ' + fmtMoney2(f.value);
    if (f.autoKnown) return 'по ' + childWord + ', ' + fmtMoney2(f.auto);
    return 'не заполнено';
  }
  function updateRollups(core) {
    all('[data-rollup]').forEach(function (line) {
      var scope = line.getAttribute('data-rollup'), taskId = line.getAttribute('data-task-id') || null;
      var node = scope === 'project' ? core.project : core.tasks[taskId];
      if (!node) return;
      var childWord = scope === 'project' ? 'задачам' : 'подзадачам';
      var hasItems = !!node.expenses.hasItems;
      var autoAny = node.hours.autoKnown || node.expenses.autoKnown || hasItems;
      var ownHours = node.hours.source === 'own', ownExp = node.expenses.source === 'own';
      var hasOwn = ownHours || ownExp;
      var text = '';
      if (hasOwn) {
        text = 'Итог: ' + (node.hours.value !== null && node.hours.value !== undefined ? fmtHours(node.hours.value) : 'часы не заполнены') + ' · расходы ' + fmtMoney2(node.expenses.value === null || node.expenses.value === undefined ? 0 : node.expenses.value);
      } else if (autoAny) {
        text = 'Собрано по ' + childWord + ': ' + (node.hours.autoKnown ? fmtHours(node.hours.auto) : 'часы —') + ' · ' + rollupExpenseText(node, childWord);
      } else if (scope === 'project' && !Core.getProjectTasks(currentRecord).length) {
        text = 'Заказ без задач: заполните общие часы и траты, если они известны.';
      } else {
        text = 'Заполните факт ниже — можно не всё.';
      }
      var p = line.querySelector('.actual-rollup'); if (p) p.textContent = text;
      var btn = line.querySelector('.rollup-reset'); if (btn) btn.hidden = !(hasOwn && (node.hours.autoKnown || node.expenses.autoKnown));
    });
  }
  function updateActualPlaceholders(core) {
    all('input[data-actual-field]').forEach(function (input) {
      var scope = input.getAttribute('data-scope') || 'project', taskId = input.getAttribute('data-task-id') || null, subId = input.getAttribute('data-sub-id') || null;
      var node = actualNodeFor(core, scope, taskId, subId); if (!node) return;
      var field = input.getAttribute('data-actual-field');
      if (field === 'revisions') { input.placeholder = '—'; input.removeAttribute('data-source'); return; }
      var f = field === 'hours' ? node.hours : node.expenses;
      input.placeholder = f.autoKnown ? plainNum(f.auto) : '—';
      if (f.source === 'own') input.setAttribute('data-source', 'own'); else input.removeAttribute('data-source');
    });
  }
  function updateActualTotals(core) {
    all('[data-actual-total]').forEach(function (out) {
      var scope = out.getAttribute('data-scope') || 'project', taskId = out.getAttribute('data-task-id') || null, subId = out.getAttribute('data-sub-id') || null;
      var node = actualNodeFor(core, scope, taskId, subId); if (!node) return;
      var f = node.expenses;
      var has = f.value !== null && f.value !== undefined;
      out.textContent = has ? fmtMoney2(f.value) : '—';
      out.classList.toggle('is-empty', !has);
    });
  }
  function updateExpenseBlocks(core) {
    all('[data-expenses-block]').forEach(function (block) {
      var scope = block.getAttribute('data-expenses-scope') || 'project', taskId = block.getAttribute('data-task-id') || null, subId = block.getAttribute('data-sub-id') || null;
      var node = actualNodeFor(core, scope, taskId, subId); if (!node) return;
      var exp = node.expenses;
      var total = block.querySelector('[data-expenses-lines-total]');
      if (total) total.textContent = fmtMoney2(exp.hasItems ? exp.itemsSum : 0);
      var rows = all('[data-expense-id]', block);
      var empty = block.querySelector('[data-expense-empty]'); if (empty) empty.hidden = rows.length > 0;
      block.classList.toggle('is-empty', rows.length === 0);
      var reportNode = null;
      if (currentReport) {
        if (scope === 'project') reportNode = currentReport;
        else if (scope === 'task') reportNode = currentReport.tasks ? currentReport.tasks[taskId] || null : null;
        else if (scope === 'sub') reportNode = currentReport.tasks && currentReport.tasks[taskId] && currentReport.tasks[taskId].subs ? currentReport.tasks[taskId].subs[subId] || null : null;
      }
      var items = reportNode && Array.isArray(reportNode.expenseItems) ? reportNode.expenseItems : [];
      rows.forEach(function (row) {
        var id = row.getAttribute('data-expense-id'); var item = null;
        for (var i = 0; i < items.length; i++) if (String(items[i].id) === String(id)) { item = items[i]; break; }
        var out = row.querySelector('[data-expense-sum]');
        if (out) out.textContent = fmtMoney2(item ? Core.itemMoney(item, currentReport && Array.isArray(currentReport.tariffs) ? currentReport.tariffs : []) : 0);
        if (item) {
          var rateHint = row.querySelector('.expense-service-rate');
          if (rateHint && item.serviceId) {
            var svcForHint = findService(item.serviceId);
            if (svcForHint) rateHint.textContent = item.autoPrice ? serviceInfoText(svcForHint) : 'Цена изменена вручную';
          }
          var priceInput = row.querySelector('[data-expense-field="price"]');
          if (priceInput && item.autoPrice && document.activeElement !== priceInput) {
            priceInput.value = plainNum(item.price);
            priceInput.classList.add('is-auto');
          }
        }
      });
    });
  }
  function updateTaskSummary(core) {
    if (!els.taskSummary || !els.taskSummaryBody || !els.taskSummaryFoot) return;
    var tasks = Core.getProjectTasks(currentRecord);
    if (!tasks.length) { els.taskSummary.hidden = true; els.taskSummaryBody.innerHTML = ''; els.taskSummaryFoot.innerHTML = ''; return; }
    els.taskSummary.hidden = false;
    var rows = '', totalHours = 0, totalExpenses = 0, hasHours = false, hasExpenses = false;
    tasks.forEach(function (t, index) {
      var rt = core.tasks[t.id]; if (!rt) return;
      var h = rt.hours.value, e = rt.expenses.value;
      if (h !== null && h !== undefined) { totalHours += h; hasHours = true; }
      if (e !== null && e !== undefined) { totalExpenses += e; hasExpenses = true; }
      rows += '<tr data-summary-task-id="' + esc(t.id) + '"><td class="summary-num">' + String(index + 1).padStart(2, '0') + '</td><td class="summary-name">' + esc(t.name || 'Задача без названия') + '</td><td class="num">' + (h !== null && h !== undefined ? fmtHours(h) : '—') + '</td><td class="num">' + (e !== null && e !== undefined ? fmtMoney2(e) : '—') + '</td></tr>';
    });
    els.taskSummaryBody.innerHTML = rows;
    els.taskSummaryFoot.innerHTML = '<tr><td class="summary-num"></td><td class="summary-name">Итого по задачам</td><td class="num">' + (hasHours ? fmtHours(totalHours) : '—') + '</td><td class="num">' + (hasExpenses ? fmtMoney2(totalExpenses) : '—') + '</td></tr>';
  }
  function updateRevisionsUI(core) {
    if (!els.actualRevisionsValue || !els.actualRevisionsHint) return;
    var planned = core.planned.revisions;
    var planText = 'План ' + fmtNum(planned) + ' ' + plural(planned, 'круг', 'круга', 'кругов');
    var billText = core.revisionExtra > 0.005 && core.revisionRate > 0 ? ' · доплата ' + fmtMoney(core.revisionBill) : '';
    if (core.hasRevisionsData) {
      var d = core.deltaRevisions;
      els.actualRevisionsValue.textContent = fmtNum(core.actualRevisions);
      els.actualRevisionsHint.textContent = (Math.abs(d) < 0.005 ? planText + ' · как в плане' : planText + ' · ' + (d > 0 ? '+' : '') + fmtNum(d)) + billText;
    } else if (core.revisionSource === 'fix-subs' && core.fixSubs > 0) {
      els.actualRevisionsValue.textContent = fmtNum(core.fixSubs);
      els.actualRevisionsHint.textContent = planText + ' · по типу «правка»' + billText;
    } else {
      els.actualRevisionsValue.textContent = '—';
      els.actualRevisionsHint.textContent = planText + ' · факт не заполнен';
    }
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
function updateShareControls(core) {
  all('[data-project-share]').forEach(function (el) { el.textContent = 'Цена заказа: ' + fmtMoney2(core.shares.project); });
  all('[data-sub-share]').forEach(function (el) {
    var tid = el.getAttribute('data-task-id'), sid = el.getAttribute('data-sub-id');
    var amount = core.shares.subs && core.shares.subs[tid] ? core.shares.subs[tid][sid] || 0 : 0;
    el.textContent = 'Доля: ' + fmtMoney2(amount);
  });
  var tasks = Core.getProjectTasks(currentRecord);
  all('input[data-task-cost]').forEach(function (input) {
    var tid = input.getAttribute('data-task-id');
    var task = null;
    for (var i = 0; i < tasks.length; i++) if (String(tasks[i].id) === String(tid)) { task = tasks[i]; break; }
    var manual = Core.taskCostOverride(task) !== null;
    if (document.activeElement !== input) input.value = plainNum(Core.num(core.shares.tasks[tid] || 0));
    input.classList.toggle('is-overridden', manual);
    input.title = manual ? 'Стоимость задачи задана вручную. Очистите поле, чтобы вернуть долю из сметы.' : 'Стоимость задачи для клиента. По умолчанию — доля из сметы. Можно изменить.';
  });
}
function updateComputedUI() {
  if (!currentRecord || !currentReport) return;
  var core = Core.computeReport(currentRecord, currentReport);
  lastCore = core;
    els.totalExpensesValue.textContent = fmtMoney(core.totalExpenses);
    var hint = (core.hasDirectData ? 'Прямые расходы ' + fmtMoney(core.directExpenses) : 'Прямые расходы по плану ' + fmtMoney(core.planned.direct)) + ' · команде ' + fmtMoney(core.teamTotal);
    els.totalExpensesHint.textContent = hint;
    els.includeTeamHint.textContent = core.includeTeam ? 'К цене добавлено ' + fmtMoney(core.teamCharge) + ' с учётом налога; ваш доход сохраняется.' : 'Выплаты команде вычитаются из вашего дохода.';
    els.remainingValue.textContent = fmtMoney(core.remaining);
    els.remainingValue.classList.toggle('is-negative', core.remaining < -0.005);
    els.remainingHint.textContent = core.hasDirectData ? 'Цена минус налог, фактические траты и команда' : (core.teamTotal > 0.005 ? 'Прямые траты пока по плану, команда учтена' : 'Прямые траты пока по плану');
    els.actualHoursValue.textContent = core.hasHoursData ? fmtHours(core.actualHours) : '—';
    if (core.hasHoursData) {
      var dh = core.deltaHours;
      els.actualHoursHint.textContent = Math.abs(dh) < 0.005 ? 'Как в плане' : 'План ' + fmtHours(core.planned.hours) + ' · ' + (dh > 0 ? '+' : '') + fmtNum(dh) + ' ч';
    } else els.actualHoursHint.textContent = 'План ' + fmtHours(core.planned.hours) + ' · факт не заполнен';
    els.clientPriceValue.textContent = fmtMoney(core.clientPrice);
    var priceHint = 'Смета ' + fmtMoney(core.planned.price);
    if (Math.abs(core.taskCostDelta) > 0.005) priceHint += (core.taskCostDelta > 0 ? ' + задачи ' : ' − задачи ') + fmtMoney(Math.abs(core.taskCostDelta));
    if (core.revisionBill > 0.005) priceHint += ' + правки ' + fmtMoney(core.revisionBill);
    if (core.teamCharge > 0.005) priceHint += ' + команда с налогом ' + fmtMoney(core.teamCharge);
    els.clientPriceHint.textContent = priceHint;
    els.netIncomeValue.textContent = fmtMoney2(core.netIncome);
    els.netIncomeValue.classList.toggle('is-negative', core.hasNetData && core.netIncome < -0.005);
    els.netIncomeHint.textContent = core.hasNetData
      ? (Math.abs(core.netDelta) < 0.005 ? 'Как в плане дохода' : (core.netDelta > 0 ? 'На ' + fmtMoney(core.netDelta) + ' больше плана' : 'На ' + fmtMoney(-core.netDelta) + ' меньше плана'))
      : 'План дохода: ' + fmtMoney(core.planned.income) + ' · заполните фактические траты';
    els.teamDebtValue.textContent = fmtMoney(core.teamTotal);
    els.teamDebtHint.textContent = core.peopleCount ? core.peopleCount + ' ' + plural(core.peopleCount, 'человек', 'человека', 'человек') + ' в расчёте' : 'Пока никто не добавлен';
    updateRollups(core);
    updateActualPlaceholders(core);
    updateActualTotals(core);
    updateExpenseBlocks(core);
    updateTaskSummary(core);
    updateRevisionsUI(core);
    updateTeamBlocks(core);
    updateTeamSummary(core);
    updateRevisionPriceUI(core);
    updateShareControls(core);
  }
  function findSubNode(el) {
    var wrap = el.closest('[data-node="sub"]'); if (!wrap || !currentReport) return null;
    var taskId = wrap.getAttribute('data-task-id'), subId = wrap.getAttribute('data-sub-id');
    return currentReport.tasks && currentReport.tasks[taskId] && currentReport.tasks[taskId].subs ? currentReport.tasks[taskId].subs[subId] || null : null;
  }
  function updateRevisionPriceUI(core) {
    if (!els.revisionPriceInput || !els.revisionPriceHint) return;
    var rate = core.revisionRate || 0;
    if (document.activeElement !== els.revisionPriceInput) els.revisionPriceInput.value = core.revisionRateSource === 'report' || rate > 0 ? plainNum(rate) : '';
    els.revisionPriceHint.textContent = core.revisionRateSource === 'report' ? 'Задано для этого отчёта'
      : (core.revisionRateSource === 'calc' ? 'Из сметы: ' + fmtMoney(rate) + ' ₽ — можно переопределить' : 'Не задано — доплаты за правки не считаются');
  }
  function renderTariffs() {
    if (!els.tariffList) return;
    var list = currentReport && Array.isArray(currentReport.tariffs) ? currentReport.tariffs : [];
    if (els.tariffsSection) els.tariffsSection.hidden = !currentReport;
    els.tariffList.innerHTML = list.map(function (t) {
      var rate = Core.num(t.tokens) > 0 ? Core.num(t.price) / Core.num(t.tokens) : null;
      return '<div class="tariff-row" data-tariff-id="' + esc(t.id) + '">' +
        '<label class="tariff-field tariff-name-field"><span class="actual-label">Название</span><input class="input tariff-name" type="text" data-tariff-field="name" value="' + esc(t.name || '') + '" placeholder="Креатор" maxlength="60" aria-label="Название пакета"></label>' +
        '<label class="tariff-field tariff-tokens-field"><span class="actual-label">Токенов</span><span class="input-unit"><input class="input calc-input tariff-tokens-input" type="text" inputmode="decimal" autocomplete="off" data-calc="1" data-kind="tariffTokens" data-tariff-field="tokens" value="' + esc(plainNum(t.tokens)) + '" placeholder="14000" aria-label="Сколько токенов в пакете"><span class="unit" aria-hidden="true">шт</span></span></label>' +
        '<label class="tariff-field tariff-price-field"><span class="actual-label">Пакет стоит</span><span class="input-unit"><input class="input calc-input tariff-price-input" type="text" inputmode="decimal" autocomplete="off" data-calc="1" data-kind="tariffPrice" data-tariff-field="price" value="' + esc(plainNum(t.price)) + '" placeholder="2849" aria-label="Сколько стоит пакет"><span class="unit" aria-hidden="true">₽</span></span></label>' +
        '<output class="tariff-rate" data-tariff-rate aria-label="Цена одного токена">' + (rate ? fmtNum(Math.round(rate * 1000) / 1000) + ' ₽/токен' : '—') + '</output>' +
        '<button class="icon-btn tariff-remove" type="button" data-action="remove-tariff" aria-label="Удалить пакет" title="Удалить пакет">×</button>' +
      '</div>';
    }).join('');
    if (els.tariffsHint) {
      els.tariffsHint.hidden = list.length > 0;
      if (!list.length) els.tariffsHint.textContent = 'Добавьте пакеты токенов — тогда в строках расходов токены считаются по тарифу пакета, и цена подставится сама.';
    }
  }
  function updateAutoPrices(tariffId) {
    if (!currentReport) return;
    var changed = false;
    var nodes = [currentReport].concat(Object.keys(currentReport.tasks || {}).map(function (id) { return currentReport.tasks[id]; }))
      .concat(Object.keys(currentReport.tasks || {}).map(function (id) { var t = currentReport.tasks[id]; return Object.keys(t.subs || {}).map(function (sid) { return t.subs[sid]; }); }).reduce(function (a, b) { return a.concat(b); }, []));
    nodes.forEach(function (node) {
      if (!node || !Array.isArray(node.expenseItems)) return;
      node.expenseItems.forEach(function (item) {
        if (!item.autoPrice || (tariffId !== undefined && String(item.tariffId || '') !== String(tariffId || ''))) return;
        if (applyTariffPrice(item)) {
          changed = true;
          var row = document.querySelector('.expense-row[data-expense-id="' + String(item.id).replace(/"/g, '\\"') + '"]');
          if (row) {
            var price = row.querySelector('[data-expense-field="price"]');
            if (price) { price.value = plainNum(item.price); price.classList.add('is-auto'); price.title = 'Цена по тарифу пакета — можно изменить вручную'; }
          }
        }
      });
    });
    return changed;
 }

  function onTariffInput(e) {
    var t = e.target; if (!t || !t.matches || !currentReport) return;
    if (!t.hasAttribute('data-tariff-field')) return;
    var row = t.closest('[data-tariff-id]'); if (!row) return;
    var tariff = findTariff(row.getAttribute('data-tariff-id')); if (!tariff) return;
    var tf = t.getAttribute('data-tariff-field');
    if (tf === 'name') tariff.name = t.value.slice(0, 60);
    else {
      clearCalcError(t); var tv = t.value.trim();
      if (tv === '') { tariff[tf] = 0; t._calcLast = null; }
      else { var tval = Core.num(tv); tariff[tf] = Math.max(0, tval); if (/^[+-]?(?:\d|[.,]\d)/.test(tv) && tval >= 0 && tval <= 1e15) t._calcLast = tval; }
      var rateOut = row.querySelector('[data-tariff-rate]');
      if (rateOut) rateOut.textContent = Core.num(tariff.tokens) > 0 ? fmtNum(Math.round(Core.num(tariff.price) / Core.num(tariff.tokens) * 1000) / 1000) + ' ₽/токен' : '—';
      updateAutoPrices(tariff.id);
      updateComputedUI();
    }
    scheduleSave();
  }
  function addTariff() {
    if (!currentReport) return;
    if (!Array.isArray(currentReport.tariffs)) currentReport.tariffs = [];
    var tariff = { id: Core.uid('tariff'), name: '', tokens: 0, price: 0 };
    currentReport.tariffs.push(tariff);
    renderTariffs(); scheduleSave();
    var row = els.tariffList.querySelector('[data-tariff-id="' + String(tariff.id).replace(/"/g, '\\"') + '"]');
    var nameInput = row ? row.querySelector('[data-tariff-field="name"]') : null;
    if (nameInput) nameInput.focus({ preventScroll: true });
  }
  function onTariffsClick(e) {
    var btn = e.target.closest ? e.target.closest('[data-action="remove-tariff"]') : null;
    if (!btn || !currentReport) return;
    var row = btn.closest('[data-tariff-id]'); if (!row) return;
    var id = row.getAttribute('data-tariff-id');
    var list = Array.isArray(currentReport.tariffs) ? currentReport.tariffs : [];
    var idx = -1;
    for (var i = 0; i < list.length; i++) if (String(list[i].id) === String(id)) { idx = i; break; }
    if (idx < 0) return;
    list.splice(idx, 1);
    renderTariffs(); updateAutoPrices(); updateComputedUI(); scheduleSave();
    if (els.tariffsAddBtn) els.tariffsAddBtn.focus({ preventScroll: true });
  }
  function commitRevisionPrice(announce) {
    var input = els.revisionPriceInput;
    if (!input || !currentReport) return;
    var raw = input.value.trim();
    if (raw === '') { currentReport.revisionPrice = null; updateComputedUI(); scheduleSave(); return; }
    try {
      var v = evalFormula(raw);
      if (v < 0) throw new Error('Число не может быть отрицательным');
      if (v > 1e15) throw new Error('Слишком большое число');
      currentReport.revisionPrice = v;
      input.value = plainNum(v); input.classList.remove('calc-invalid'); input.removeAttribute('aria-invalid');
      updateComputedUI(); scheduleSave();
      if (announce && raw !== plainNum(v)) showToast(raw + ' = ' + fmtNum(v));
    } catch (err) {
      markCalcError(input, (err.message || 'Неверное выражение') + '. Оставляю прежнее значение.');
    }
  }
  function persistRecordTasks(recordId, tasks) {
    if (!currentReport || !currentRecord || String(currentRecord.id) !== String(recordId)) return false;
    currentReport.taskStructure = JSON.parse(JSON.stringify(tasks));
    currentRecord.mode = 'project';
    currentRecord.tasks = tasks;
    return true;
  }
  function onAddTask() {
    if (!currentRecord || !currentReport) return;
    var tasks = Core.getProjectTasks(currentRecord);
    if (currentRecord.mode !== 'project') {
      tasks = [{ id: 'report-base-' + currentRecord.id, name: currentRecord.serviceLabel || 'Основная работа', hours: Math.max(0, Core.num(currentRecord.form && currentRecord.form.hours)), rate: Math.max(0, Core.num(currentRecord.form && currentRecord.form.rate)), subs: [], expenses: [] }];
    }
    var totalHours = 0, totalWork = 0;
    tasks.forEach(function (t) { var p = Core.plannedTask(t); totalHours += Math.max(0, Core.num(p.hours)); totalWork += Math.max(0, Core.num(p.work)); });
    var avgRate = totalHours > 0 ? totalWork / totalHours : Math.max(0, Core.num(currentRecord.form ? currentRecord.form.rate : 0));
    var task = { id: Core.uid('task'), name: 'Задача ' + (tasks.length + 1), hours: 0, rate: Math.round(avgRate * 100) / 100, subs: [] };
    tasks.push(task);
    currentRecord.tasks = tasks;
    persistRecordTasks(currentRecord.id, tasks);
    currentReport = Core.normalizeReport(currentReport, currentRecord);
    updateComputedUI(); persistNow();
    renderPage();
    showToast('Задача добавлена в отчёт. Первоначальная смета не изменена.');
    var target = els.reportTree.querySelector('.fact-node-task[data-task-id="' + String(task.id).replace(/"/g, '\\"') + '"]');
    if (target && target.scrollIntoView) target.scrollIntoView({ behavior: 'smooth', block: 'start' });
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
  function renderBottom() {
    if (els.generalExpenses) els.generalExpenses.innerHTML = currentReport ? expenseBlockHtml('project', null, null, currentReport) : '';
    if (!currentReport && els.taskSummary) els.taskSummary.hidden = true;
  }
  function renderPage() {
    history = readHistory();
    refreshServicesStore();
    renderPeopleDirectory();
    closePeopleMenu();
    // Если заказ удалили в другой вкладке, не храним его отчёт как осиротевшую запись.
    var liveIds = {};
    history.forEach(function (r) { liveIds[String(r.id)] = true; });
    Object.keys(reportsMap).forEach(function (id) { if (!liveIds[id]) delete reportsMap[id]; });
    renderRecordOptions();
    currentRecord = history.find(function (r) { return String(r.id) === String(selectedId); }) || null;
    if (!currentRecord) {
      currentReport = null; els.reportRoot.hidden = true; els.emptyState.hidden = false;
      if (els.addTaskBtn) els.addTaskBtn.hidden = true;
      renderTariffs();
      renderBottom(); setStatus('Хранится в браузере'); return;
    }
    els.emptyState.hidden = true; els.reportRoot.hidden = false;
    var saved = reportsMap[currentRecord.id];
    currentRecord = window.PricingVersions.withReportTasks(currentRecord, saved);
    currentReport = saved && typeof saved === 'object' ? Core.normalizeReport(saved, currentRecord) : Core.createDefaultReport(currentRecord);
    var pricesChanged = Core.applyServicePrices ? Core.applyServicePrices(currentReport, servicesStore) : false;
    els.includeTeamToggle.checked = currentReport.teamPricingMode === 'client';
    updateRecordMeta(currentRecord);
    els.reportTree.innerHTML = buildTree(currentRecord, currentReport);
    renderTariffs();
    renderBottom();
    if (els.addTaskBtn) els.addTaskBtn.hidden = false;
    updateComputedUI();
    if (pricesChanged) scheduleSave(); else setStatus('Хранится в браузере');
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
    if (!btn && e.target.closest) {
      var taskHead = e.target.closest('.fact-node-task > .node-head');
      if (taskHead) btn = taskHead.querySelector('button[data-action="toggle-task"]');
    }
    if (!btn || !currentReport) return;
    var action = btn.getAttribute('data-action');
    if (action === 'add-subtask') {
      var targetId = btn.getAttribute('data-task-id');
      var tasks = Core.getProjectTasks(currentRecord);
      var task = tasks.find(function (item) { return String(item.id) === String(targetId); });
      if (!task) return;
      if (!Array.isArray(task.subs)) task.subs = [];
      // Сохраняем исходные плановые часы и стоимость, если разбивки раньше не было.
      if (!task.subs.length && Core.num(task.hours) > 0) {
        task.subs.push({ id: Core.uid('sub'), name: 'Основная работа', hours: task.hours, rate: task.rate });
      }
      var added = { id: Core.uid('sub'), name: 'Новая подзадача', hours: 0, rate: task.rate || 0 };
      task.subs.push(added);
      persistRecordTasks(currentRecord.id, tasks);
      currentReport = Core.normalizeReport(currentReport, currentRecord);
      updateComputedUI(); persistNow(); renderPage();
      var input = els.reportTree.querySelector('[data-node="sub"][data-sub-id="' + added.id + '"] [data-record-name="sub"]');
      if (input) { input.focus(); input.select(); }
      return;
    }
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
      if (nameInput) { nameInput.focus({ preventScroll: true }); openPeopleMenu(nameInput); }
      return;
    }
    if (action === 'remove-person') {
      var found = findPerson(btn); if (!found) return;
      var idx = found.team.indexOf(found.person); if (idx >= 0) found.team.splice(idx, 1);
      found.row.remove(); updateComputedUI(); scheduleSave();
      var addBtn = found.ctx.block.querySelector('[data-action="add-person"]'); if (addBtn) addBtn.focus({ preventScroll: true });
      return;
    }
    if (action === 'add-expense') {
      var ectx = expenseContext(btn); if (!ectx) return;
      var enode = expenseNodeFor(ectx.scope, ectx.taskId, ectx.subId); if (!enode) return;
      if (!Array.isArray(enode.expenseItems)) enode.expenseItems = [];
      var item = { id: Core.uid('expense'), name: '', qty: 1, unit: 'шт', price: 0, tariffId: null, autoPrice: false, serviceId: '' };
      enode.expenseItems.push(item);
      var lines = ectx.block.querySelector('[data-expense-lines]');
      if (lines) lines.insertAdjacentHTML('beforeend', expenseRowHtml(item));
      updateComputedUI(); scheduleSave();
      var newRow = lines ? lines.querySelector('[data-expense-id="' + String(item.id).replace(/"/g, '\\"') + '"]') : null;
      var expenseName = newRow ? newRow.querySelector('[data-expense-field="name"]') : null;
      if (expenseName) expenseName.focus({ preventScroll: true });
      return;
    }
    if (action === 'remove-expense') {
      var expense = findExpense(btn); if (!expense) return;
      var eidx = expense.items.indexOf(expense.item); if (eidx >= 0) expense.items.splice(eidx, 1);
      expense.row.remove(); updateComputedUI(); scheduleSave();
      var addExpense = expense.ctx.block.querySelector('[data-action="add-expense"]'); if (addExpense) addExpense.focus({ preventScroll: true });
      return;
    }
    if (action === 'toggle-task') {
      var taskId = btn.getAttribute('data-task-id');
      var node = currentReport && currentReport.tasks ? currentReport.tasks[taskId] : null;
      if (!node) return;
      node.collapsed = !node.collapsed;
      var article = btn.closest('.fact-node');
      if (article) {
        article.classList.toggle('is-collapsed', node.collapsed);
        btn.setAttribute('aria-expanded', node.collapsed ? 'false' : 'true');
        btn.setAttribute('aria-label', node.collapsed ? 'Развернуть задачу' : 'Свернуть задачу');
      }
      scheduleSave();
      return;
    }
    if (action === 'toggle-comment') {
      var cwrap = btn.closest('[data-node]');
      var cfield = cwrap ? cwrap.querySelector('.node-comment') : null;
      if (!cfield) return;
      cfield.hidden = !cfield.hidden;
      btn.setAttribute('aria-expanded', cfield.hidden ? 'false' : 'true');
      if (!cfield.hidden) cfield.focus({ preventScroll: true });
      return;
    }
    if (action === 'clear-overrides') {
      var scope = btn.getAttribute('data-scope') || 'project', taskId = btn.getAttribute('data-task-id') || null;

      var node = scope === 'project' ? currentReport : currentReport.tasks[taskId];
      if (!node) return;
      node.actualHours = null; node.actualExpenses = null;
      if (scope === 'project') node.actualRevisions = null;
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
    if (t.hasAttribute('data-comment')) {
      var cscope = t.getAttribute('data-comment-scope') || 'task';
      var cwrap = t.closest('[data-node]');
      var ctaskId = cwrap ? cwrap.getAttribute('data-task-id') : '';
      var csubId = cwrap ? cwrap.getAttribute('data-sub-id') : '';
      var cnode = cscope === 'sub' && currentReport.tasks[ctaskId] ? currentReport.tasks[ctaskId].subs[csubId] : currentReport.tasks[ctaskId];
      if (!cnode) return;
      cnode.comment = t.value.slice(0, 4000);
      var cbtn = cwrap.querySelector('.node-comment-btn');
      if (cbtn) cbtn.classList.toggle('has-comment', !!t.value.trim());
      scheduleSave();
      return;
    }
    if (t.hasAttribute('data-record-name')) {
      var wrap = t.closest('[data-node]'), nodeType = t.getAttribute('data-record-name');
      var taskId = wrap && wrap.getAttribute('data-task-id');
      var task = Core.getProjectTasks(currentRecord).find(function (item) { return String(item.id) === String(taskId); });
      if (!task) return;
      var item = nodeType === 'sub' ? (task.subs || []).find(function (sub) { return String(sub.id) === String(wrap.getAttribute('data-sub-id')); }) : task;
      if (!item) return;
      item.name = t.value.slice(0, 200);
      var title = wrap.querySelector(nodeType === 'sub' ? '.sub-title h4' : '.node-title-wrap h3');
      if (title) title.textContent = item.name || (nodeType === 'sub' ? 'Подзадача' : 'Задача без названия');
      persistRecordTasks(currentRecord.id, currentRecord.tasks);
      updateComputedUI(); scheduleSave(); return;
    }
    if (t.hasAttribute('data-task-cost')) {
      clearCalcError(t);
      var costRaw = t.value.trim();
      if (costRaw === '') { setTaskCost(t.getAttribute('data-task-id'), null); t._calcLast = null; }
      else {
        var costVal = Core.num(costRaw);
        if (!/^[+-]?(?:\d|[.,]\d)/.test(costRaw) || costVal < 0 || costVal > 1e15) return;
        setTaskCost(t.getAttribute('data-task-id'), costVal); t._calcLast = costVal;
      }
      updateComputedUI(); scheduleSave(); return;
    }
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
    if (t.hasAttribute('data-expense-field')) {
      var expense = findExpense(t); if (!expense) return;
      var ef = t.getAttribute('data-expense-field');
      if (ef === 'name') expense.item.name = t.value.slice(0, 200);
      else if (ef === 'unit') {
        expense.item.unit = t.value.slice(0, 24);
        var wasToken = expense.row.classList.contains('is-token');
        var nowToken = Core.isTokenUnit(expense.item.unit);
        if (wasToken !== nowToken) {
          if (!nowToken && expense.item.serviceId) { expense.item.serviceId = ''; expense.item.autoPrice = false; }
          var wasActive = document.activeElement === t;
          expense.row.outerHTML = expenseRowHtml(expense.item);
          var rerendered = document.querySelector('.expense-row[data-expense-id="' + String(expense.item.id).replace(/"/g, '\\"') + '"]');
          if (wasActive && rerendered) {
            var unitInput = rerendered.querySelector('[data-expense-field="unit"]');
            if (unitInput) { unitInput.focus(); try { unitInput.setSelectionRange(unitInput.value.length, unitInput.value.length); } catch (unitErr) {} }
          }
        }
      }
      else if (ef === 'serviceId') {
        expense.item.serviceId = t.value || '';
        if (expense.item.serviceId) {
          var chosenService = findService(expense.item.serviceId);
          if (chosenService) {
            expense.item.tariffId = null;
            if (!expense.item.name) expense.item.name = chosenService.name || '';
            applyServicePrice(expense.item);
          }
          expense.row.outerHTML = expenseRowHtml(expense.item);
          var rerenderedRow = document.querySelector('.expense-row[data-expense-id="' + String(expense.item.id).replace(/"/g, '\\"') + '"]');
          if (rerenderedRow) { var svcSel = rerenderedRow.querySelector('[data-expense-field="serviceId"]'); if (svcSel) svcSel.focus(); }
        } else {
          expense.item.autoPrice = false;
        }
      }
      else if (ef === 'tariffId') {
        expense.item.tariffId = t.value || null;

        var rateNote = expense.row.querySelector('.expense-tariff-rate');
        if (t.value && applyTariffPrice(expense.item)) {
          var autoPriceInput = expense.row.querySelector('[data-expense-field="price"]');
          if (autoPriceInput) { autoPriceInput.value = plainNum(expense.item.price); autoPriceInput.classList.add('is-auto'); autoPriceInput.title = 'Цена по тарифу пакета — можно изменить вручную'; }
          if (rateNote) rateNote.textContent = tariffRateText(findTariff(t.value)) || '';
        } else if (rateNote) rateNote.textContent = 'Выберите пакет — цена подставится сама';
      }
      else if (ef === 'qty' || ef === 'price') {
        clearCalcError(t); var er = t.value.trim();
        if (er === '') { expense.item[ef] = 0; t._calcLast = null; }
        else { var ev = Core.num(er); expense.item[ef] = Math.max(0, ev); if (/^[+-]?(?:\d|[.,]\d)/.test(er) && ev >= 0 && ev <= 1e15) t._calcLast = ev; }
        if (ef === 'price') {
          expense.item.autoPrice = false;
          t.classList.remove('is-auto');
          t.removeAttribute('title');
          var serviceRateNote = expense.row.querySelector('.expense-service-rate');
          if (expense.item.serviceId && serviceRateNote) serviceRateNote.textContent = 'Цена изменена вручную';
        }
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
      if (f === 'name') openPeopleMenu(t);
      return;
    }
    if (t.hasAttribute('data-sub-field')) {
      var sub = findSubNode(t); if (!sub) return;
      var sf = t.getAttribute('data-sub-field');
      if (sf === 'kind') sub.kind = t.value || 'work';
      else if (sf === 'done') sub.done = t.value.slice(0, 500);
      else if (sf === 'responsible') sub.responsible = t.value.slice(0, 160);
      else if (sf === 'responsiblePercent') {
        clearCalcError(t); var sv = t.value.trim();
        if (sv === '') { sub.responsiblePercent = null; t._calcLast = null; }
        else { var spv = Core.num(sv); sub.responsiblePercent = Core.clamp(spv, 0, 100); if (/^[+-]?(?:\d|[.,]\d)/.test(sv) && spv >= 0 && spv <= 100) t._calcLast = spv; }
      }
      updateComputedUI(); scheduleSave();
      if (sf === 'responsible') openPeopleMenu(t);
      return;
    }
    if (t.hasAttribute('data-tariff-field')) onTariffInput(e);
  }
  function onReportFocusIn(e) {
    var t = e.target; if (!t || !t.matches) return;
    if (t.matches('input[data-person-field="name"]')) { openPeopleMenu(t); return; }
    if (!t.matches('input[data-calc]')) return;
    clearCalcError(t); t._calcLast = t.value.trim() === '' ? null : Core.num(t.value);
  }
  function onReportKeydown(e) {
    var t = e.target;
    if (t && t.matches && t.matches('input[data-person-field="name"]') && activeNameInput === t) {
      if (e.key === 'ArrowDown') { e.preventDefault(); movePeopleMenuActive(1); return; }
      if (e.key === 'ArrowUp') { e.preventDefault(); movePeopleMenuActive(-1); return; }
      if (e.key === 'Escape') { e.preventDefault(); closePeopleMenu(); return; }
      if (e.key === 'Enter') {
        e.preventDefault();
        if (peopleMenuIndex >= 0) { choosePeopleMenuIndex(peopleMenuIndex); return; }
        var exact = People ? People.findByName(peopleStore, t.value) : null;
        if (exact) { pickPersonOption(exact); return; }
        commitPersonName(t); closePeopleMenu(); return;
      }
    }
    if (e.key !== 'Enter') return;
    if (t && t.matches && t.matches('input[data-calc]')) { e.preventDefault(); commitCalc(t, true); }
  }
  function onReportFocusOut(e) {
    var t = e.target; if (!t || !t.matches) return;
    if (t.matches('input[data-person-field="name"]')) {
      commitPersonName(t);
      setTimeout(function () { if (activeNameInput === t && document.activeElement !== t) closePeopleMenu(); }, 120);
    }
    if (t.matches('input[data-calc]')) commitCalc(t, false);
  }
  function commitCalc(input, announce) {
    var kind = input.getAttribute('data-kind') || 'number';
    var raw = input.value.trim();
    if (raw === '') {
      clearCalcError(input); input._calcLast = null;
      if (kind === 'taskCost' || input.hasAttribute('data-task-cost')) {
        setTaskCost(input.getAttribute('data-task-id'), null);
        var resetCore = Core.computeReport(currentRecord, currentReport);
        input.value = plainNum(resetCore.shares.tasks[input.getAttribute('data-task-id')] || 0);
        input.classList.remove('is-overridden');
      }
      else if (kind === 'percent') { var pf = findPerson(input); if (pf) pf.person.percent = 0; }
      else if (input.hasAttribute('data-sub-field') && input.getAttribute('data-sub-field') === 'responsiblePercent') { var sn = findSubNode(input); if (sn) sn.responsiblePercent = null; }
      else if (input.hasAttribute('data-tariff-field')) { var trow = input.closest('[data-tariff-id]'); var tariff = trow ? findTariff(trow.getAttribute('data-tariff-id')) : null; if (tariff) tariff[input.getAttribute('data-tariff-field')] = 0; }
      else if (input.hasAttribute('data-actual-field')) setActualValue(input.getAttribute('data-scope') || 'project', input.getAttribute('data-task-id') || null, input.getAttribute('data-sub-id') || null, input.getAttribute('data-actual-field'), null);
      else if (input.hasAttribute('data-expense-field')) applyCalcToState(input, 0);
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
      else if (input.hasAttribute('data-expense-field')) { fallback = fallback === null ? 0 : Math.max(0, fallback); input.value = plainNum(fallback); applyCalcToState(input, fallback); }
      else { input.value = fallback === null ? '' : plainNum(fallback); applyCalcToState(input, fallback); }
      markCalcError(input); updateComputedUI(); scheduleSave();
      showToast((err.message || 'Неверное выражение') + '. Вернул ' + (fallback === null ? (kind === 'percent' ? '0' : 'пустое значение') : plainNum(fallback)) + '.');
    }
  }

  function collect() {
    ['reportStatus', 'reportToast', 'recordSelect', 'recordMeta', 'printBtn', 'emptyState', 'reportRoot', 'includeTeamToggle', 'includeTeamHint', 'totalExpensesValue', 'totalExpensesHint', 'remainingValue', 'remainingHint', 'actualHoursValue', 'actualHoursHint', 'actualRevisionsValue', 'actualRevisionsHint', 'clientPriceValue', 'clientPriceHint', 'netIncomeValue', 'netIncomeHint', 'revisionPriceInput', 'revisionPriceHint', 'tariffsSection', 'tariffList', 'tariffsAddBtn', 'tariffsHint', 'addTaskBtn', 'createActualVersionBtn', 'teamDebtValue', 'teamDebtHint', 'teamSummaryTotal', 'teamPeople', 'teamEmpty', 'teamOverWarning', 'reportTree', 'taskSummary', 'taskSummaryBody', 'taskSummaryFoot', 'generalExpenses', 'peopleDb', 'peopleDbCount', 'peopleDbList', 'peopleDbEmpty', 'peopleDbMessage', 'peopleAddForm', 'peopleAddInput', 'peopleAddBtn', 'peopleSuggest'].forEach(function (id) { els[id] = byId(id); });
  }
  function createActualVersion() {
    if (!currentRecord || !currentReport) return;
    flushSave();
    try {
      var stored = JSON.parse(localStorage.getItem(HISTORY_KEY) || '{}');
      var record = (stored.history || []).find(function (r) { return String(r.id) === String(selectedId); });
      if (!record) { showToast('Заказ не найден в истории'); return; }
      var result = window.PricingVersions.reportDraft(record, currentReport, Core);
      var version = { id: window.PricingVersions.id(), name: 'По факту', kind: 'actual', createdAt: Date.now(), snapshot: result.snapshot, warnings: result.warnings };
      if (!Array.isArray(record.versions)) record.versions = [];
      record.versions.push(version);
      localStorage.setItem(HISTORY_KEY, JSON.stringify(stored));
      window.location.href = 'index.html?record=' + encodeURIComponent(record.id) + '&version=' + encodeURIComponent(version.id);
    } catch (e) { showToast('Не удалось сохранить версию: ' + (e.message || e)); }
  }
  function bind() {
    els.recordSelect.addEventListener('change', function () {
      flushSave(); selectedId = els.recordSelect.value; writeSelectedToQuery(selectedId); renderPage();
    });
    els.includeTeamToggle.addEventListener('change', function () {
      if (!currentReport) return; currentReport.teamPricingMode = els.includeTeamToggle.checked ? 'client' : 'deduct'; updateComputedUI(); scheduleSave();
    });
    els.printBtn.addEventListener('click', function () { flushSave(); window.print(); });
    var eventRoots = [els.reportRoot];
    if (els.generalExpenses && !els.reportRoot.contains(els.generalExpenses)) eventRoots.push(els.generalExpenses);
    var printOpenedDetails = [];
    window.addEventListener('beforeprint', function () {
      printOpenedDetails = [];
      eventRoots.forEach(function (root) {
        if (!root) return;
        all('details:not([open])', root).forEach(function (d) { d.open = true; printOpenedDetails.push(d); });
      });
    });
    window.addEventListener('afterprint', function () {
      printOpenedDetails.forEach(function (d) { d.open = false; });
      printOpenedDetails = [];
    });
    eventRoots.forEach(function (root) {
      if (!root) return;
      root.addEventListener('click', onReportClick);
      root.addEventListener('input', onReportInput);
      root.addEventListener('focusin', onReportFocusIn);
      root.addEventListener('focusout', onReportFocusOut);
      root.addEventListener('keydown', onReportKeydown);
    });
    els.peopleAddForm.addEventListener('submit', onPeopleAddSubmit);
    els.peopleDbList.addEventListener('click', onPeopleDirectoryClick);
    if (els.tariffsAddBtn) els.tariffsAddBtn.addEventListener('click', addTariff);
    if (els.tariffsSection) {
      els.tariffsSection.addEventListener('click', onTariffsClick);
      els.tariffsSection.addEventListener('input', onTariffInput);
      els.tariffsSection.addEventListener('focusout', function (e) { var t = e.target; if (t && t.matches && t.matches('input[data-calc]')) commitCalc(t, false); });
      els.tariffsSection.addEventListener('keydown', function (e) { var t = e.target; if (e.key === 'Enter' && t && t.matches && t.matches('input[data-calc]')) { e.preventDefault(); commitCalc(t, true); } });
    }
    if (els.revisionPriceInput) {
      els.revisionPriceInput.addEventListener('input', function () { clearCalcError(els.revisionPriceInput); });
      els.revisionPriceInput.addEventListener('blur', function () { commitRevisionPrice(false); });
      els.revisionPriceInput.addEventListener('keydown', function (e) { if (e.key === 'Enter') { e.preventDefault(); commitRevisionPrice(true); } });
    }
    if (els.addTaskBtn) els.addTaskBtn.addEventListener('click', onAddTask);
    if (els.createActualVersionBtn) els.createActualVersionBtn.addEventListener('click', createActualVersion);
    els.peopleSuggest.addEventListener('mousedown', function (e) {
      if (e.target.closest && e.target.closest('[role="option"]')) e.preventDefault();
    });
    els.peopleSuggest.addEventListener('click', function (e) {
      var option = e.target.closest ? e.target.closest('[role="option"]') : null; if (!option) return;
      choosePeopleMenuIndex(all('[role="option"]', els.peopleSuggest).indexOf(option));
    });
    document.addEventListener('mousedown', function (e) {
      if (!activeNameInput || e.target === activeNameInput || els.peopleSuggest.contains(e.target)) return;
      commitPersonName(activeNameInput); closePeopleMenu();
    });
    window.addEventListener('scroll', function () { if (activeNameInput) positionPeopleMenu(activeNameInput); }, true);
    window.addEventListener('resize', function () { if (activeNameInput) positionPeopleMenu(activeNameInput); });
    window.addEventListener('pagehide', function () { if (activeNameInput) commitPersonName(activeNameInput); flushSave(); });
    window.addEventListener('beforeunload', function () { if (activeNameInput) commitPersonName(activeNameInput); flushSave(); });
    document.addEventListener('visibilitychange', function () { if (document.visibilityState === 'hidden') flushSave(); });
    window.addEventListener('storage', function (e) {
      if (e.key === HISTORY_KEY) {
        history = readHistory();
        var updatedRecord = history.find(function (r) { return String(r.id) === String(selectedId); });
        if (updatedRecord) updatedRecord = window.PricingVersions.withReportTasks(updatedRecord, currentReport);
        if (saveTimer && updatedRecord) { currentRecord = updatedRecord; updateComputedUI(); flushSave(); }
        if (selectedId && !history.some(function (r) { return String(r.id) === String(selectedId); })) selectedId = '';
        renderPage();
      } else if (e.key === REPORTS_KEY && !saveTimer) {
        reportsMap = readReports(); renderPage();
      } else if (window.PricingServices && e.key === window.PricingServices.KEY) {
        flushSave(); refreshServicesStore(); renderPage();
      } else if (e.key === PEOPLE_KEY) {
        peopleStore = readPeopleStore(); renderPeopleDirectory();
        if (activeNameInput) openPeopleMenu(activeNameInput);
      }
    });
    window.addEventListener('popstate', function () {
      var q = selectedFromQuery(); if (q && history.some(function (r) { return String(r.id) === String(q); })) { selectedId = q; renderPage(); }
    });
  }
  function init() {
    collect();
    reportsMap = readReports();
    history = readHistory();
    peopleStore = readPeopleStore();
    seedPeopleFromReports();
    selectedId = selectedFromQuery();
    bind();
    renderPage();
    document.documentElement.setAttribute('data-app-ready', '1');
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init); else init();
})();
