(function () {
  'use strict';
  var O = window.PricingOrders, UI = window.OrdersUI, S = window.PricingServices;
  if (!O || !UI || !S) return;
  var storage = window.localStorage;
  var root = document.getElementById('orderRoot');
  if (!root) return;

  var state = {
    order: null, tab: 'plan', newMode: false, bound: false,
    saveTimer: 0, dirty: false, saveText: 'Сохранено в браузере',
    focusSelector: '', deleted: false
  };

  function byId(id) { return document.getElementById(id); }
  function itemByData(selector, attr, value) {
    var nodes = root.querySelectorAll(selector);
    for (var i = 0; i < nodes.length; i++) if (nodes[i].getAttribute(attr) === String(value)) return nodes[i];
    return null;
  }
  function lineById(id) { return itemByData('.ord-line', 'data-line-id', id); }
  function factItemById(id) { return itemByData('.ord-fact-item', 'data-fact-line', id); }

  function findLine(id) {
    if (!state.order) return null;
    var lines = state.order.lines || [];
    for (var i = 0; i < lines.length; i++) if (String(lines[i].id) === String(id)) return lines[i];
    return null;
  }
  function ensureFacts() {
    if (!state.order.facts || typeof state.order.facts !== 'object') state.order.facts = { lines: {}, teams: {}, updatedAt: 0 };
    if (!state.order.facts.lines || typeof state.order.facts.lines !== 'object') state.order.facts.lines = {};
    if (!state.order.facts.teams || typeof state.order.facts.teams !== 'object') state.order.facts.teams = {};
    return state.order.facts;
  }
  function fmtRate(n) { return UI.plain(n) || '0'; }
  function fmtQty(n) { return UI.plain(n) || '0'; }
  function fmtInt(n) { return Math.round(Number(n) || 0).toLocaleString('ru-RU'); }

  // ----- services: price, consumption and balances -----
  function consumedBefore(order, store) {
    var base = S.consumedAll(O.readReports(storage));
    var own = O.readReports(storage)[order.id];
    if (own) {
      (store.services || []).forEach(function (svc) {
        var id = String(svc.id);
        base[id] = Math.max(0, (base[id] || 0) - S.consumedInReport(own, id));
      });
    }
    return base;
  }
  function usageByService(rows) {
    var out = {};
    (rows || []).forEach(function (r) {
      if (r.kind === 'token' && r.serviceId) out[String(r.serviceId)] = (out[String(r.serviceId)] || 0) + Math.max(0, Number(r.qty) || 0);
    });
    return out;
  }
  function buildCtx() {
    var store = S.read(storage);
    var order = state.order;
    var timerMs = O.timerMsByLine(storage, order.id);
    return {
      store: store, timerMs: timerMs,
      plan: O.calcOrder(order, 'plan', timerMs),
      fact: O.calcOrder(order, 'fact', timerMs),
      baseline: consumedBefore(order, store),
      profile: O.readProfile(storage)
    };
  }
  function applyServicePricesToOrder(order, store) {
    var changed = false;
    (order.lines || []).forEach(function (line) {
      if (line.kind !== 'token' || !line.serviceId) return;
      var svc = S.find(store, line.serviceId);
      if (!svc) return;
      if (line.operationId && !S.findOperation(svc, line.operationId)) line.operationId = '';
      if (line.autoRate === false) return;
      var rate = S.priceFor(svc, store);
      if (rate === null) return;
      if (Math.abs((Number(line.rate) || 0) - rate) > 1e-9) { line.rate = rate; changed = true; }
      line.autoRate = true;
    });
    return changed;
  }
  function lineRateLabel(line, unit) {
    if (line.kind === 'work' || line.kind === 'travel') return '₽/' + unit;
    return '₽';
  }
  function tokenHintText(line, ctx, mode) {
    var svc = line.serviceId ? S.find(ctx.store, line.serviceId) : null;
    if (!svc) return 'Выберите сервис — цена токена и остаток посчитаются по покупкам. Можно указать цену вручную.';
    var rate = S.priceFor(svc, ctx.store);
    if (rate === null) return 'У сервиса пока нет покупок токенов — укажите цену токена вручную или внесите покупку в «Сервисах и токенах».';
    var modeName = S.modeFor(svc, ctx.store) === 'latest' ? 'последняя покупка' : 'средняя';
    var usedByService = usageByService(ctx[mode].rows);
    var used = (ctx.baseline[String(svc.id)] || 0) + (usedByService[String(svc.id)] || 0);
    var remaining = S.remaining(svc, used);
    var text = (line.autoRate === false ? 'цена вручную' : modeName) + ': ' + fmtRate(line.rate) + ' ₽/токен';
    text += ' · остаток после заказа: ' + fmtInt(remaining) + ' ток.';
    if (remaining < 0) text += ' — не хватает ' + fmtInt(Math.abs(remaining)) + ' ток.';
    return text;
  }

  // ----- top: header, status, tabs -----
  function updateDocumentTitle() {
    document.title = (state.order && state.order.title ? state.order.title : 'Заказ') + ' — Калькулятор цен';
  }
  function updateSaveLabel() {
    var node = byId('saveState');
    if (node) node.textContent = state.saveText;
  }
  function scheduleSave() {
    if (!state.order || state.newMode || state.deleted) return;
    state.dirty = true;
    state.saveText = 'Сохраняю…';
    updateSaveLabel();
    window.clearTimeout(state.saveTimer);
    state.saveTimer = window.setTimeout(function () { state.saveTimer = 0; saveNow(); }, 450);
  }
  function saveNow(opts) {
    opts = opts || {};
    if (!state.order || state.newMode || state.deleted) return;
    window.clearTimeout(state.saveTimer); state.saveTimer = 0;
    if (opts.bump !== false) state.order.updatedAt = Date.now();
    var orders = O.readOrders(storage).filter(function (o) { return String(o.id) !== String(state.order.id); });
    orders.unshift(state.order);
    O.writeOrders(storage, orders);
    try { O.writeReportMirror(storage, state.order, buildCtx().fact); } catch (e) { /* расчёт ещё не готов */ }
    state.dirty = false;
    state.saveText = 'Сохранено';
    updateSaveLabel();
  }
  function flushSave() {
    if (state.saveTimer || state.dirty) saveNow({ bump: true });
  }
  function offerLink(ctx) {
    try { return UI.offerUrl(state.order, ctx.plan, ctx.profile); } catch (e) { return '#'; }
  }
  function updateOfferLink(ctx) {
    var node = root.querySelector('[data-offer-link]');
    if (node) node.setAttribute('href', offerLink(ctx));
  }
  function updateSummary(ctx) {
    var slot = byId('summarySlot');
    if (!slot) return;
    var oldDetails = slot.querySelector('details.ord-calc');
    var wasOpen = !!(oldDetails && oldDetails.open);
    var isFact = state.tab === 'fact' || state.tab === 'pay';
    slot.innerHTML = UI.summaryHtml(isFact ? ctx.fact : ctx.plan, { isFact: isFact, planPrice: ctx.plan.price });
    var newDetails = slot.querySelector('details.ord-calc');
    if (newDetails && wasOpen) newDetails.open = true;
  }
  function refreshPlanDerived(ctx) {
    updateSummary(ctx);
    updateOfferLink(ctx);
  }

  function topHtml(ctx, offer) {
    var o = state.order, status = o.status || 'agreed';
    return '<div class="ord-crumb-row"><a class="ord-back" href="index.html">← Все заказы</a>' +
      '<span class="ord-save-state" id="saveState" role="status" aria-live="polite">' + UI.esc(state.saveText) + '</span></div>' +
      '<div class="ord-order-head"><div class="ord-order-title-wrap">' +
        '<label class="ord-order-label" for="orderTitle">Заказ</label>' +
        '<input class="ord-title-input" id="orderTitle" data-order-field="title" maxlength="160" value="' + UI.esc(o.title || 'Заказ') + '" autocomplete="off" aria-label="Название заказа">' +
        '<div class="ord-order-meta"><span class="ord-client-line">Клиент <input class="ord-client-input" id="orderClient" data-order-field="client" maxlength="120" placeholder="не указан" value="' + UI.esc(o.client || '') + '" autocomplete="off" aria-label="Клиент"></span>' +
        '<span class="ord-order-date">создан ' + UI.esc(UI.dateText(o.createdAt)) + '</span></div></div>' +
      '<div class="ord-order-actions">' +
        '<select class="ord-status-select is-' + UI.esc(status) + '" id="orderStatus" data-order-field="status" aria-label="Статус заказа">' + UI.statusOptions(status) + '</select>' +
        '<a class="ord-btn ord-btn--primary" data-offer-link href="' + UI.esc(offer) + '" target="_blank" rel="noopener">Смета клиенту</a>' +
      '</div></div>';
  }
  function tabHref(tab) { return '?id=' + encodeURIComponent(state.order.id) + '&tab=' + tab; }
  function tabsHtml(ctx) {
    var changed = ctx.fact.rows.filter(function (r) { return r.changed; }).length;
    function tab(id, label, note) {
      return '<a class="ord-tab" role="tab" href="' + tabHref(id) + '" data-tab-link="' + id + '"' + (state.tab === id ? ' aria-current="page" aria-selected="true"' : ' aria-selected="false"') + '>' + label + (note ? '<span class="ord-tab-note">' + note + '</span>' : '') + '</a>';
    }
    return '<nav class="ord-tabs" role="tablist" aria-label="Этапы заказа">' + tab('plan', 'План') + tab('fact', 'Факт по заказу', changed ? String(changed) : '') + tab('pay', 'Оплата') + '</nav>';
  }

  // ----- plan tab -----
  function lineHtml(line, ctx) {
    var id = String(line.id);
    var unit = line.unit || O.defaultUnit(line.kind);
    var name = line.name || '';
    var isToken = line.kind === 'token';
    var hourKind = line.kind === 'work' || line.kind === 'travel';
    var amount = (Number(line.qty) || 0) * (Number(line.rate) || 0);
    var html = '<div class="ord-line" data-line-id="' + UI.esc(id) + '" data-kind="' + UI.esc(line.kind) + '">' +
      '<div class="ord-line-head"><input class="ord-line-name" data-line-field="name" value="' + UI.esc(name) + '" maxlength="160" placeholder="Название строки" aria-label="Название строки" autocomplete="off">' +
      '<button class="ord-icon-btn ord-line-remove" type="button" data-action="remove-line" aria-label="Удалить строку: ' + UI.esc(name || UI.kindLabel(line.kind)) + '" title="Удалить строку">×</button></div>' +
      '<div class="ord-line-fields"><span class="ord-kind-label">' + UI.esc(UI.kindLabel(line.kind)) + '</span>' +
        '<span class="ord-fld ord-fld--qty"><input class="ord-input" data-line-field="qty" inputmode="decimal" autocomplete="off" value="' + UI.esc(UI.plain(line.qty)) + '" placeholder="0" aria-label="Количество: ' + UI.esc(name || UI.kindLabel(line.kind)) + '"><span class="ord-unit">' + UI.esc(unit) + '</span></span>' +
        '<span class="ord-fld ord-fld--rate"><input class="ord-input" data-line-field="rate" inputmode="decimal" autocomplete="off" value="' + UI.esc(UI.plain(line.rate)) + '" placeholder="0" aria-label="Цена за единицу: ' + UI.esc(name || UI.kindLabel(line.kind)) + '"><span class="ord-unit">' + UI.esc(lineRateLabel(line, unit)) + '</span></span>' +
        '<span class="ord-line-amount" data-line-amount>' + UI.money(amount) + '</span></div>';
    if (isToken) html += tokenConfigHtml(line, ctx);
    html += '</div>';
    return html;
  }
  function tokenConfigHtml(line, ctx) {
    var serviceId = line.serviceId || '', opId = line.operationId || '';
    var store = ctx.store;
    var svc = serviceId ? S.find(store, serviceId) : null;
    var selSvc = '<option value="">— без сервиса —</option>';
    (store.services || []).forEach(function (s) {
      selSvc += '<option value="' + UI.esc(s.id) + '"' + (String(s.id) === String(serviceId) ? ' selected' : '') + '>' + UI.esc(s.name) + '</option>';
    });
    var html = '<div class="ord-token-config"><label class="ord-mini-field"><span class="ord-mini-label">Сервис</span><select class="ord-select" data-line-field="serviceId" aria-label="Сервис для строки токенов">' + selSvc + '</select></label>';
    if (svc && Array.isArray(svc.operations) && svc.operations.length) {
      var selOp = '<option value="">— без операции —</option>';
      svc.operations.forEach(function (op) {
        selOp += '<option value="' + UI.esc(op.id) + '"' + (String(op.id) === String(opId) ? ' selected' : '') + '>' + UI.esc(op.name) + ' · ' + fmtInt(op.tokens) + ' ток.</option>';
      });
      html += '<label class="ord-mini-field"><span class="ord-mini-label">Операция</span><select class="ord-select" data-line-field="operationId" aria-label="Операция сервиса">' + selOp + '</select></label>';
    } else if (svc) {
      html += '<span class="ord-token-hint">Операции не заданы — впишите количество токенов вручную или добавьте операции в «Сервисах и токенах».</span>';
    }
    html += '<span class="ord-token-hint" data-token-hint>' + UI.esc(tokenHintText(line, ctx, 'plan')) + '</span>' +
      '<a class="ord-token-link" href="services.html">Сервисы и токены →</a></div>';
    return html;
  }
  function orderDetailsHtml() {
    var o = state.order, offer = o.offer || {};
    return '<details class="ord-details"><summary>Заметка и условия для клиента</summary><div class="ord-details-body">' +
      '<div class="ord-field"><label for="orderNote">Заметка к заказу — видит только вы</label><textarea class="ord-textarea" id="orderNote" data-order-field="note" maxlength="4000" placeholder="Например: клиент просит тёмный вариант, макет нужен к пятнице.">' + UI.esc(o.note || '') + '</textarea></div>' +
      '<div class="ord-fields-grid" style="margin-top:14px">' +
        '<div class="ord-field"><label for="offerDeadline">Срок</label><input class="ord-input" id="offerDeadline" data-offer-field="deadline" maxlength="120" value="' + UI.esc(offer.deadline || '') + '"></div>' +
        '<div class="ord-field"><label for="offerPrepayment">Предоплата, %</label><div class="ord-fld ord-fld--wide"><input class="ord-input" id="offerPrepayment" data-offer-field="prepayment" inputmode="decimal" value="' + UI.esc(UI.plain(offer.prepayment) || '0') + '"><span class="ord-unit">%</span></div></div>' +
        '<div class="ord-field"><label for="offerValidity">Смета действует, дней</label><div class="ord-fld ord-fld--wide"><input class="ord-input" id="offerValidity" data-offer-field="validity" inputmode="numeric" value="' + UI.esc(String(offer.validity || 7)) + '"><span class="ord-unit">дн.</span></div></div>' +
        '<div class="ord-field"><label for="offerPerformer">Исполнитель в смете</label><input class="ord-input" id="offerPerformer" data-offer-field="performer" maxlength="120" value="' + UI.esc(offer.performer || '') + '" placeholder="Например, Алиев Марат"></div>' +
        '<div class="ord-field ord-span-2"><label for="offerContacts">Контакты в смете</label><input class="ord-input" id="offerContacts" data-offer-field="contacts" maxlength="400" value="' + UI.esc(offer.contacts || '') + '" placeholder="Телефон, Telegram или e-mail"></div>' +
      '</div></div></details>';
  }
  function renderPlan(ctx) {
    var lines = (state.order.lines || []).map(function (line) { return lineHtml(line, ctx); }).join('');
    var addBtns = [['work', '+ Работа'], ['travel', '+ Дорога'], ['revision', '+ Правка'], ['expense', '+ Расход'], ['token', '+ Токены'], ['extra', '+ Доплата']].map(function (k) {
      return '<button class="ord-btn ord-btn--small ord-btn--ghost" type="button" data-action="add-line" data-add-kind="' + k[0] + '">' + k[1] + '</button>';
    }).join('');
    return '<div class="ord-work-grid"><div class="ord-lines-wrap"><section class="ord-card">' +
      '<div class="ord-sec-head"><h2>Состав сметы</h2><p class="ord-sec-lead">Часы, правки и расходы. Ставка и надбавки — из «Моей ставки», их можно изменить в строке.</p></div>' +
      '<div class="ord-lines" data-lines>' + (lines || '<p class="ord-lines-empty">В смете пока нет строк — добавьте первую.</p>') + '</div>' +
      '<div class="ord-add-row" aria-label="Добавить строку">' + addBtns + '</div>' +
      orderDetailsHtml() +
      '<div class="ord-danger-row"><button class="ord-linkbtn ord-linkbtn--danger" type="button" data-action="delete-order">Удалить заказ</button></div>' +
      '</section></div>' +
      '<aside class="ord-side"><div id="summarySlot">' + UI.summaryHtml(ctx.plan, { isFact: false }) + '</div></aside></div>';
  }

  // ----- fact tab -----
  function teamList(lineId) {
    var teams = state.order && state.order.facts && state.order.facts.teams ? state.order.facts.teams : {};
    return Array.isArray(teams[lineId]) ? teams[lineId] : [];
  }
  function teamSummaryText(row) {
    var list = teamList(row.id);
    if (!list.length) return 'Команда';
    return 'Команда · ' + O.fmtNum(row.teamPercent || 0) + '% · ' + UI.money(row.teamAmount || 0) + ' от строки';
  }
  function factMetaHtml(row) {
    var bits = [];
    if (row.source === 'timer') bits.push('по таймеру');
    else if (row.source === 'manual') bits.push('вручную');
    if (row.kind === 'work' || row.kind === 'travel') bits.push('<a class="ord-linkbtn" href="timer.html?record=' + encodeURIComponent(state.order.id) + '&task=' + encodeURIComponent(row.id) + '">Таймер →</a>');
    return bits.length ? '<div class="ord-fact-meta" data-fact-meta>' + bits.join(' · ') + '</div>' : '<div class="ord-fact-meta" data-fact-meta></div>';
  }
  function factDiffText(row) {
    if (row.changed) {
      var dq = row.qty - row.planQty;
      var da = row.amount - row.planAmount;
      var signQ = dq >= 0 ? '+' : '−';
      var signA = da >= 0 ? '+' : '−';
      return signQ + fmtQty(Math.abs(dq)) + ' ' + (row.unit || O.defaultUnit(row.kind)) + ' · ' + signA + UI.money(Math.abs(da));
    }
    if (row.source === 'manual') return 'вручную';
    if (row.source === 'timer') return 'по таймеру';
    return '';
  }
  function teamDetailsHtml(row) {
    var list = teamList(row.id);
    var body = list.map(function (p) {
      return '<div class="ord-team-row" data-team-id="' + UI.esc(p.id) + '">' +
        '<input class="ord-input" data-team-field="name" maxlength="120" placeholder="Имя исполнителя" autocomplete="off" value="' + UI.esc(p.name || '') + '" aria-label="Имя исполнителя">' +
        '<span class="ord-fld ord-team-percent"><input class="ord-input" data-team-field="percent" inputmode="decimal" autocomplete="off" placeholder="0" value="' + UI.esc(UI.plain(p.percent)) + '" aria-label="Доля исполнителя, %"><span class="ord-unit">%</span></span>' +
        '<button class="ord-icon-btn" type="button" data-team-action="remove" aria-label="Убрать исполнителя">×</button></div>';
    }).join('');
    return '<details class="ord-team" data-team-line="' + UI.esc(String(row.id)) + '"' + (list.length ? ' open' : '') + '><summary>' + UI.esc(teamSummaryText(row)) + '</summary>' +
      '<div class="ord-team-body">' + body + '<p class="ord-help">Доля считается от суммы этой строки и вычитается из «Вам на руки».</p>' +
      '<div><button class="ord-linkbtn" type="button" data-team-action="add">+ Добавить исполнителя</button></div></div></details>';
  }
  function factRowHtml(row) {
    var unit = row.unit || O.defaultUnit(row.kind);
    var rateText = (Number(row.rate) || 0) > 0 ? fmtRate(row.rate) + ' ₽/' + unit : 'ставка не задана';
    return '<div class="ord-fact-item' + (row.changed ? ' is-changed' : '') + '" data-fact-line="' + UI.esc(String(row.id)) + '">' +
      '<div class="ord-fact-row">' +
        '<div class="ord-fact-name"><span class="ord-fact-title">' + UI.esc(row.name || O.defaultUnit(row.kind)) + '</span>' +
          '<span class="ord-fact-sub">' + UI.esc(UI.kindLabel(row.kind)) + ' · ' + UI.esc(rateText) + '</span>' + factMetaHtml(row) + '</div>' +
        '<div class="ord-fact-plan">' + fmtQty(row.planQty) + ' ' + UI.esc(unit) + '</div>' +
        '<div class="ord-fact-value"><label class="ord-fld"><span class="ord-mobile-label">Факт</span><input class="ord-input" data-fact-qty inputmode="decimal" autocomplete="off" value="' + UI.esc(UI.plain(row.qty)) + '" placeholder="0" aria-label="Факт: ' + UI.esc(row.name || UI.kindLabel(row.kind)) + '"><span class="ord-unit">' + UI.esc(unit) + '</span></label></div>' +
        '<div class="ord-fact-amount"><strong data-fact-amount>' + UI.money(row.amount) + '</strong><span class="ord-fact-diff" data-fact-diff>' + UI.esc(factDiffText(row)) + '</span></div>' +
      '</div>' + teamDetailsHtml(row) + '</div>';
  }
  function renderFact(ctx) {
    var rows = ctx.fact.rows || [];
    var changed = rows.filter(function (r) { return r.changed; }).length;
    var manual = state.order.facts ? state.order.facts.lines : {};
    var hasManual = Object.keys(manual || {}).length > 0 || Object.keys(state.order.facts.teams || {}).some(function (k) { return (state.order.facts.teams[k] || []).length > 0; });
    var notice = '<p class="ord-notice">Меняйте только то, что отличается от плана. Пустое поле — вернётся план, а для работы и дороги — время из <a href="timer.html?record=' + encodeURIComponent(state.order.id) + '">таймера</a>.</p>';
    var rowsHtml = rows.length ? rows.map(factRowHtml).join('') : '<p class="ord-lines-empty">В смете пока нет строк — вернитесь к вкладке «План».</p>';
    return '<div class="ord-work-grid"><div class="ord-lines-wrap"><section class="ord-card ord-fact-card">' +
      '<div class="ord-sec-head"><h2>Факт по заказу</h2><p class="ord-sec-lead">План и факт рядом. Отличающиеся строки подсвечены; итог пересчитывается сразу.</p></div>' +
      notice +
      '<div class="ord-fact-head" aria-hidden="true"><span>Строка сметы</span><span>План</span><span>Факт</span><span>Сумма</span></div>' +
      '<div data-fact-list>' + rowsHtml + '</div>' +
      (hasManual ? '<div class="ord-fact-actions"><button class="ord-linkbtn" type="button" data-action="clear-fact">Сбросить ручные правки</button></div>' : '') +
      (changed ? '<p class="ord-help" style="margin-top:12px">Отличается от плана: ' + changed + ' ' + O.plural(changed, ['строка', 'строки', 'строк']) + '.</p>' : '') +
      '</section></div><aside class="ord-side"><div id="summarySlot">' + UI.summaryHtml(ctx.fact, { isFact: true, planPrice: ctx.plan.price }) + '</div></aside></div>';
  }

  // ----- payment tab -----
  function payStateLabel(ctx) {
    var total = ctx.fact.price, paid = Math.max(0, Number(state.order.paidAmount) || 0);
    var fully = total > 0 && paid >= total - 0.01;
    if (fully) return { cls: 'paid', label: 'Оплачено', text: 'Оплата получена полностью' };
    var left = Math.max(0, total - paid);
    if (paid > 0) return { cls: 'waiting', label: 'Частично', text: 'Осталось получить ' + UI.money(left) };
    return { cls: 'waiting', label: 'Ждёт оплаты', text: 'Осталось получить ' + UI.money(left) };
  }
  function payStateHtml(ctx) {
    var ps = payStateLabel(ctx);
    return '<span class="ord-badge is-' + ps.cls + '">' + ps.label + '</span><span>' + ps.text + '</span>';
  }
  function renderPay(ctx) {
    var total = ctx.fact.price, paid = Math.max(0, Number(state.order.paidAmount) || 0);
    var paidDate = state.order.paidAt ? ' Оплата отмечена ' + UI.dateText(state.order.paidAt) + '.' : '';
    return '<div class="ord-work-grid"><div class="ord-pay-wrap"><section class="ord-card ord-pay-card">' +
      '<div class="ord-sec-head"><h2>Оплата</h2><p class="ord-sec-lead">Сумма к оплате — по факту. Внесите, сколько получено на самом деле.</p></div>' +
      '<div class="ord-pay-amount"><span>К оплате</span><strong>' + UI.money(total) + '</strong></div>' +
      '<div class="ord-pay-line ord-pay-line--field"><label class="ord-pay-line-label" for="paidAmount">Оплачено</label><span class="ord-fld"><input class="ord-input" id="paidAmount" data-pay-field="paidAmount" inputmode="decimal" autocomplete="off" value="' + UI.esc(UI.plain(paid)) + '" placeholder="0"><span class="ord-unit">₽</span></span></div>' +
      '<p class="ord-pay-status" data-pay-state>' + payStateHtml(ctx) + '</p>' +
      '<div class="ord-pay-actions"><button class="ord-btn ord-btn--primary" type="button" data-pay-action="full">Оплачено полностью</button><button class="ord-btn" type="button" data-pay-action="clear">Сбросить оплату</button></div>' +
      '<p class="ord-pay-note">Оплата не меняет цену заказа. Она меняет статус и остаток к получению.' + paidDate + '</p>' +
      '</section></div><aside class="ord-side"><div id="summarySlot">' + UI.summaryHtml(ctx.fact, { isFact: true, planPrice: ctx.plan.price }) + '</div></aside></div>';
  }

  // ----- render / tabs -----
  function renderAll() {
    if (!state.order) return;
    if (state.newMode) return;
    var ctx = buildCtx();
    var html = topHtml(ctx, offerLink(ctx)) + tabsHtml(ctx);
    if (state.tab === 'fact') html += renderFact(ctx);
    else if (state.tab === 'pay') html += renderPay(ctx);
    else html += renderPlan(ctx);
    root.innerHTML = html;
    updateDocumentTitle();
    if (state.focusSelector) {
      var focusEl = root.querySelector(state.focusSelector);
      state.focusSelector = '';
      if (focusEl && focusEl.focus) { try { focusEl.focus(); if (focusEl.select) focusEl.select(); } catch (e) { /* ignore */ } }
    }
  }
  function setTab(tab) {
    if (tab !== 'plan' && tab !== 'fact' && tab !== 'pay') tab = 'plan';
    flushSave();
    if (tab === 'pay' && state.order.paidAmount > 0 && state.order.paymentStatus !== 'pending') {
      O.syncPayment(state.order, buildCtx().fact.price);
    }
    state.tab = tab;
    try { history.replaceState(null, '', '?id=' + encodeURIComponent(state.order.id) + '&tab=' + tab); } catch (e) { /* file */ }
    renderAll();
  }

  // ----- plan line edits -----
  function lineDerived(ctx) {
    var updated = buildCtx();
    updateSummary(updated);
    updateOfferLink(updated);
    return updated;
  }
  function refreshAfterPlanInput(lineId) {
    var ctx = buildCtx();
    updateSummary(ctx);
    updateOfferLink(ctx);
    var item = lineById(lineId);
    if (!item) return;
    var row = null;
    (ctx.plan.rows || []).forEach(function (r) { if (String(r.id) === String(lineId)) row = r; });
    if (!row) return;
    var a = item.querySelector('[data-line-amount]'); if (a) a.textContent = UI.money(row.amount);
    var line = findLine(lineId);
    var hint = item.querySelector('[data-token-hint]');
    if (hint && line) hint.textContent = tokenHintText(line, ctx, 'plan');
  }
  function addLine(kind) {
    if (['work', 'travel', 'revision', 'expense', 'token', 'extra'].indexOf(kind) < 0) return;
    var snap = O.normalizeSnapshot(state.order.snapshot);
    var names = { work: 'Работа', travel: 'Дорога', revision: 'Правка', expense: 'Расход', token: 'Токены', extra: 'Доплата' };
    var line = { id: O.uid('line'), kind: kind, name: names[kind], qty: 1, unit: O.defaultUnit(kind), rate: 0, serviceId: '', operationId: '', autoRate: false, groupId: '' };
    if (kind === 'work' || kind === 'travel') line.rate = snap.baseRate;
    if (kind === 'token') { line.qty = 0; line.unit = 'токенов'; }
    state.order.lines = state.order.lines || [];
    state.order.lines.push(O.normalizeLine(line));
    state.focusSelector = '[data-line-id="' + line.id + '"] .ord-line-name';
    scheduleSave();
    renderAll();
  }
  function removeLine(lineId) {
    var line = findLine(lineId);
    if (!line) return;
    state.order.lines = state.order.lines.filter(function (l) { return String(l.id) !== String(lineId); });
    if (state.order.facts) {
      if (state.order.facts.lines) delete state.order.facts.lines[lineId];
      if (state.order.facts.teams) delete state.order.facts.teams[lineId];
    }
    scheduleSave(); renderAll();
  }
  function deleteOrder() {
    if (!state.order || state.deleted) return;
    var ok = true;
    try { ok = window.confirm('Удалить заказ «' + (state.order.title || 'Заказ') + '»? Это действие нельзя отменить.'); } catch (e) { ok = true; }
    if (!ok) return;
    state.deleted = true;
    window.clearTimeout(state.saveTimer); state.saveTimer = 0;
    var orders = O.readOrders(storage).filter(function (o) { return String(o.id) !== String(state.order.id); });
    O.writeOrders(storage, orders);
    O.removeReport(storage, state.order.id);
    window.location.href = 'index.html';
  }
  function chooseService(lineId, svcId) {
    var line = findLine(lineId); if (!line) return;
    var ctx = buildCtx();
    var oldSvc = line.serviceId ? S.find(ctx.store, line.serviceId) : null;
    var oldName = line.name || '';
    line.serviceId = svcId || '';
    line.operationId = '';
    line.unit = 'токенов';
    if (!svcId) { line.autoRate = false; state.focusSelector = '[data-line-id="' + lineId + '"] [data-line-field="serviceId"]'; scheduleSave(); renderAll(); return; }
    var svc = S.find(ctx.store, svcId); if (!svc) return;
    if (!oldName || oldName === 'Токены' || (oldSvc && oldName === oldSvc.name)) line.name = svc.name;
    line.autoRate = true;
    var rate = S.priceFor(svc, ctx.store);
    if (rate !== null) line.rate = rate;
    state.focusSelector = '[data-line-id="' + lineId + '"] [data-line-field="serviceId"]';
    scheduleSave(); renderAll();
  }
  function chooseOperation(lineId, opId) {
    var line = findLine(lineId); if (!line) return;
    var ctx = buildCtx(); var svc = line.serviceId ? S.find(ctx.store, line.serviceId) : null;
    if (!svc) return;
    line.operationId = opId || '';
    var op = opId ? S.findOperation(svc, opId) : null;
    if (op) {
      line.qty = Math.max(0, Number(op.tokens) || 0);
      var oldOpNames = (svc.operations || []).map(function (o) { return o.name; });
      if (!line.name || line.name === svc.name || oldOpNames.indexOf(line.name) >= 0) line.name = op.name;
    }
    line.autoRate = true;
    var rate = S.priceFor(svc, ctx.store); if (rate !== null) line.rate = rate;
    state.focusSelector = '[data-line-id="' + lineId + '"] [data-line-field="operationId"]';
    scheduleSave(); renderAll();
  }

  // ----- fact edits -----
  function updateFactDerived(row) {
    var item = factItemById(row.id);
    if (!item) return;
    item.classList.toggle('is-changed', !!row.changed);
    var amount = item.querySelector('[data-fact-amount]'); if (amount) amount.textContent = UI.money(row.amount);
    var diff = item.querySelector('[data-fact-diff]'); if (diff) diff.textContent = factDiffText(row);
    var meta = item.querySelector('[data-fact-meta]'); if (meta) meta.outerHTML = factMetaHtml(row);
    var team = item.querySelector('[data-team-line] summary'); if (team) team.textContent = teamSummaryText(row);
  }
  function onFactQtyInput(input) {
    var item = input.closest('.ord-fact-item'); if (!item) return;
    var id = item.getAttribute('data-fact-line'); var facts = ensureFacts();
    var v = input.value.trim();
    if (v === '') delete facts.lines[id];
    else facts.lines[id] = { qty: Math.max(0, O.num(v)) };
    facts.updatedAt = Date.now();
    var ctx = buildCtx(); var row = null;
    (ctx.fact.rows || []).forEach(function (r) { if (String(r.id) === String(id)) row = r; });
    if (row) updateFactDerived(row);
    updateSummary(ctx);
    var actions = root.querySelector('.ord-fact-card .ord-fact-actions');
    var anyManual = Object.keys(facts.lines).length > 0 || Object.keys(facts.teams).some(function (k) { return (facts.teams[k] || []).length > 0; });
    if (anyManual && !actions) {
      var note = root.querySelector('.ord-fact-card .ord-fact-card-end');
      var newActions = document.createElement('div'); newActions.className = 'ord-fact-actions';
      newActions.innerHTML = '<button class="ord-linkbtn" type="button" data-action="clear-fact">Сбросить ручные правки</button>';
      var card = root.querySelector('.ord-fact-card'); var anchor = card.querySelector('.ord-help:last-child');
      if (anchor) card.insertBefore(newActions, anchor); else card.appendChild(newActions);
    }
    scheduleSave();
  }
  function onTeamInput(input) {
    var details = input.closest('[data-team-line]'); if (!details) return;
    var lineId = details.getAttribute('data-team-line');
    var rowEl = input.closest('.ord-team-row'); if (!rowEl) return;
    var tid = rowEl.getAttribute('data-team-id');
    var facts = ensureFacts();
    var list = facts.teams[lineId]; if (!list) return;
    var person = list.filter(function (p) { return String(p.id) === String(tid); })[0]; if (!person) return;
    var field = input.getAttribute('data-team-field');
    if (field === 'name') person.name = input.value.slice(0, 120);
    else if (field === 'percent') person.percent = O.clamp(O.num(input.value), 0, 100);
    facts.updatedAt = Date.now();
    if (field === 'percent') {
      var ctx = buildCtx(); var row = null;
      (ctx.fact.rows || []).forEach(function (r) { if (String(r.id) === String(lineId)) row = r; });
      if (row) { updateFactDerived(row); }
      updateSummary(ctx);
    }
    scheduleSave();
  }
  function addTeam(lineId) {
    var facts = ensureFacts();
    if (!Array.isArray(facts.teams[lineId])) facts.teams[lineId] = [];
    var person = { id: O.uid('team'), name: '', percent: 0 };
    facts.teams[lineId].push(person); facts.updatedAt = Date.now();
    state.focusSelector = '[data-team-line="' + lineId + '"] .ord-team-row:last-of-type [data-team-field="name"]';
    scheduleSave(); renderAll();
  }
  function removeTeam(lineId, teamId) {
    var facts = ensureFacts(); var list = facts.teams[lineId] || [];
    facts.teams[lineId] = list.filter(function (p) { return String(p.id) !== String(teamId); });
    if (!facts.teams[lineId].length) delete facts.teams[lineId];
    facts.updatedAt = Date.now();
    scheduleSave(); renderAll();
  }
  function clearFacts() {
    var facts = ensureFacts();
    facts.lines = {}; facts.teams = {}; facts.updatedAt = Date.now();
    scheduleSave(); renderAll();
  }

  // ----- payment -----
  function updatePaymentPreview(ctx) {
    var st = root.querySelector('[data-pay-state]');
    if (st) st.innerHTML = payStateHtml(ctx);
    var sel = byId('orderStatus');
    if (sel) { sel.value = state.order.status; sel.className = 'ord-status-select is-' + state.order.status; }
    updateSummary(ctx);
  }
  function onPayInput(input) {
    state.order.paidAmount = Math.max(0, O.num(input.value));
    O.syncPayment(state.order, buildCtx().fact.price);
    updatePaymentPreview(buildCtx());
    scheduleSave();
  }
  function payFull() {
    var ctx = buildCtx();
    state.order.paidAmount = ctx.fact.price;
    O.syncPayment(state.order, ctx.fact.price);
    if (ctx.fact.price <= 0) { state.order.status = 'paid'; state.order.paymentStatus = 'paid'; }
    scheduleSave(); renderAll();
  }
  function payClear() {
    var ctx = buildCtx();
    state.order.paidAmount = 0; state.order.paidAt = '';
    O.syncPayment(state.order, ctx.fact.price);
    scheduleSave(); renderAll();
  }
  function onStatusChange(value) {
    if (O.STATUSES.indexOf(value) < 0) value = 'agreed';
    state.order.status = value;
    if (value === 'paid') {
      var ctx = buildCtx();
      state.order.paidAmount = ctx.fact.price;
      state.order.paymentStatus = 'paid';
      if (!state.order.paidAt) state.order.paidAt = Date.now();
    }
    scheduleSave(); renderAll();
  }

  // ----- events -----
  function onClick(e) {
    var tabEl = e.target.closest ? e.target.closest('[data-tab-link]') : null;
    if (tabEl) { e.preventDefault(); setTab(tabEl.getAttribute('data-tab-link')); return; }
    var btn = e.target.closest ? e.target.closest('button') : null;
    if (!btn) return;
    if (btn.hasAttribute('data-action')) {
      var action = btn.getAttribute('data-action');
      if (action === 'add-line') addLine(btn.getAttribute('data-add-kind'));
      else if (action === 'remove-line') { var lineEl = btn.closest('.ord-line'); if (lineEl) removeLine(lineEl.getAttribute('data-line-id')); }
      else if (action === 'delete-order') deleteOrder();
      else if (action === 'clear-fact') clearFacts();
    } else if (btn.hasAttribute('data-team-action')) {
      var d = btn.closest('[data-team-line]'); if (!d) return;
      var lineId = d.getAttribute('data-team-line');
      if (btn.getAttribute('data-team-action') === 'add') addTeam(lineId);
      else if (btn.getAttribute('data-team-action') === 'remove') { var rowEl = btn.closest('.ord-team-row'); if (rowEl) removeTeam(lineId, rowEl.getAttribute('data-team-id')); }
    } else if (btn.hasAttribute('data-pay-action')) {
      if (btn.getAttribute('data-pay-action') === 'full') payFull(); else payClear();
    }
  }
  function onInput(e) {
    var t = e.target;
    if (!t || !t.getAttribute) return;
    if (t.hasAttribute('data-line-field')) {
      var lineEl = t.closest('.ord-line'); if (!lineEl) return;
      var lineId = lineEl.getAttribute('data-line-id'); var line = findLine(lineId); if (!line) return;
      var field = t.getAttribute('data-line-field');
      if (field === 'name') line.name = t.value.slice(0, 160);
      else if (field === 'qty') line.qty = Math.max(0, O.num(t.value));
      else if (field === 'rate') { line.rate = Math.max(0, O.num(t.value)); if (line.kind === 'token') line.autoRate = false; }
      else return;
      refreshAfterPlanInput(lineId);
      scheduleSave();
      return;
    }
    if (t.hasAttribute('data-order-field')) {
      var f = t.getAttribute('data-order-field');
      if (f === 'title') { state.order.title = t.value.slice(0, 160); updateDocumentTitle(); updateOfferLink(buildCtx()); scheduleSave(); }
      else if (f === 'client') { state.order.client = t.value.slice(0, 120); updateOfferLink(buildCtx()); scheduleSave(); }
      else if (f === 'note') { state.order.note = t.value.slice(0, 4000); scheduleSave(); }
      return;
    }
    if (t.hasAttribute('data-offer-field')) {
      var of = t.getAttribute('data-offer-field');
      state.order.offer = state.order.offer || {};
      if (of === 'prepayment') state.order.offer.prepayment = O.clamp(O.num(t.value), 0, 100);
      else if (of === 'validity') state.order.offer.validity = Math.max(1, Math.round(O.num(t.value)) || 7);
      else state.order.offer[of] = t.value.slice(0, of === 'contacts' ? 400 : 120);
      updateOfferLink(buildCtx());
      scheduleSave();
      return;
    }
    if (t.hasAttribute('data-fact-qty')) { onFactQtyInput(t); return; }
    if (t.hasAttribute('data-team-field')) { onTeamInput(t); return; }
    if (t.hasAttribute('data-pay-field')) { onPayInput(t); return; }
  }
  function onChange(e) {
    var t = e.target;
    if (!t || !t.getAttribute) return;
    if (t.getAttribute('data-order-field') === 'status') { onStatusChange(t.value); return; }
    if (t.getAttribute('data-line-field') === 'serviceId') {
      var lineEl = t.closest('.ord-line'); if (lineEl) chooseService(lineEl.getAttribute('data-line-id'), t.value); return;
    }
    if (t.getAttribute('data-line-field') === 'operationId') {
      var ll = t.closest('.ord-line'); if (ll) chooseOperation(ll.getAttribute('data-line-id'), t.value); return;
    }
  }

  // ----- new order form -----
  function newFormHtml(profile) {
    var p = O.deriveProfile(profile);
    return '<div class="ord-new"><a class="ord-back" href="index.html">← Все заказы</a>' +
      '<p class="ord-eyebrow">Новый заказ</p><h1>Новый заказ</h1><p class="ord-lead">Назовите работу. Ставку и надбавки калькулятор возьмёт из «Моей ставки», а состав сметы можно уточнить сразу в заказе.</p>' +
      '<form id="newOrderForm" class="ord-card ord-new-card" novalidate>' +
        '<div class="ord-field"><label for="newTitle">Что делаете</label><input class="ord-input" id="newTitle" name="title" maxlength="160" placeholder="Например, видеосъёмка для кафе" autocomplete="off"></div>' +
        '<div class="ord-fields-grid">' +
          '<div class="ord-field"><label for="newClient">Клиент <span class="ord-help">— необязательно</span></label><input class="ord-input" id="newClient" name="client" maxlength="120" autocomplete="off" placeholder="Кто заказал"></div>' +
          '<div class="ord-field"><label for="newHours">Часов работы</label><div class="ord-fld ord-fld--wide"><input class="ord-input" id="newHours" name="hours" inputmode="decimal" autocomplete="off" value="' + UI.esc(UI.plain(profile.avgOrderHours)) + '" placeholder="0"><span class="ord-unit">ч</span></div></div>' +
        '</div>' +
        '<div class="ord-fields-grid ord-fields-grid--3">' +
          '<div class="ord-field"><label for="newTravelHours">Дорога, часов</label><div class="ord-fld ord-fld--wide"><input class="ord-input" id="newTravelHours" name="travelHours" inputmode="decimal" autocomplete="off" placeholder="0"><span class="ord-unit">ч</span></div></div>' +
          '<div class="ord-field"><label for="newTravelCost">Транспорт и выезд</label><div class="ord-fld ord-fld--wide"><input class="ord-input" id="newTravelCost" name="travelCost" inputmode="decimal" autocomplete="off" placeholder="0"><span class="ord-unit">₽</span></div></div>' +
        '</div>' +
        '<p class="ord-new-hint"><strong>Ставка ' + UI.money(p.baseRate) + ' / ч</strong><span>Наценка ' + O.fmtNum(p.profile.markup) + '% · налог ' + O.fmtNum(p.profile.tax) + '% · простои ' + O.fmtNum(p.profile.nonWorkingWeeks) + ' нед. — из «Моей ставки».</span></p>' +
        '<p class="ord-form-error" id="newOrderError" role="alert" hidden></p>' +
        '<div class="ord-new-actions"><button class="ord-btn ord-btn--primary" type="submit">Создать заказ</button><a class="ord-btn" href="index.html">Отмена</a><a class="ord-rate-link" href="rate.html">Моя ставка →</a></div>' +
      '</form></div>';
  }
  function showNewError(text) {
    var node = byId('newOrderError'); if (!node) return;
    node.textContent = text; node.hidden = !text;
  }
  function onCreateSubmit(e) {
    e.preventDefault();
    var titleEl = byId('newTitle'), clientEl = byId('newClient'), hoursEl = byId('newHours'), thEl = byId('newTravelHours'), tcEl = byId('newTravelCost');
    var title = titleEl ? titleEl.value.trim() : '';
    if (!title) { showNewError('Напишите, что делаете, — это название заказа и строки работы.'); if (titleEl) titleEl.focus(); return; }
    var profile = O.readProfile(storage);
    var order = O.createOrder(profile, { title: title, client: clientEl ? clientEl.value.trim() : '', hours: hoursEl ? O.num(hoursEl.value) : 0, travelHours: thEl ? O.num(thEl.value) : 0, travelCost: tcEl ? O.num(tcEl.value) : 0 });
    var orders = O.readOrders(storage); orders.unshift(order); O.writeOrders(storage, orders);
    state.order = order; state.newMode = false; state.tab = 'plan'; state.dirty = false; state.saveText = 'Создано';
    try { history.replaceState(null, '', '?id=' + encodeURIComponent(order.id) + '&tab=plan'); } catch (err) { /* file */ }
    renderAll(); saveNow({ bump: false });
  }

  function initNew() {
    state.newMode = true;
    state.order = null;
    document.title = 'Новый заказ — Калькулятор цен';
    var profile = O.readProfile(storage);
    root.innerHTML = newFormHtml(profile);
    state.saveText = '';
    document.documentElement.setAttribute('data-app-ready', '1');
  }

  function bindEvents() {
    if (state.bound) return; state.bound = true;
    root.addEventListener('click', onClick);
    root.addEventListener('input', onInput);
    root.addEventListener('change', onChange);
    root.addEventListener('submit', function (e) { if (e.target && e.target.id === 'newOrderForm') onCreateSubmit(e); });
    window.addEventListener('pagehide', function () { if (state.saveTimer || state.dirty) saveNow({ bump: true }); });
    document.addEventListener('visibilitychange', function () { if (document.visibilityState === 'hidden' && (state.saveTimer || state.dirty)) saveNow({ bump: true }); });
    window.addEventListener('storage', function (e) {
      if (!state.order || state.newMode) return;
      if (e.key === S.KEY) {
        var store = S.read(storage);
        if (applyServicePricesToOrder(state.order, store)) { scheduleSave(); }
        renderAll();
      } else if (e.key === O.TIMER_KEY && state.tab === 'fact') {
        renderAll();
      }
    });
  }

  function renderMissing() {
    root.innerHTML = '<div class="ord-new"><a class="ord-back" href="index.html">← Все заказы</a><h1>Заказ не найден</h1><p class="ord-lead">Возможно, он был удалён или открыт в другом браузере. Заказы хранятся только в этом браузере.</p><p><a class="ord-btn ord-btn--primary" href="index.html">К заказам</a></p></div>';
    document.title = 'Заказ не найден — Калькулятор цен';
  }

  function init() {
    bindEvents();
    var params = new URLSearchParams(window.location.search || '');
    if (params.get('new') === '1') { initNew(); return; }
    var id = params.get('id') || params.get('record') || params.get('order') || '';
    var orders = O.readOrders(storage);
    var found = null;
    for (var i = 0; i < orders.length; i++) if (String(orders[i].id) === String(id)) { found = orders[i]; break; }
    if (!found) { renderMissing(); document.documentElement.setAttribute('data-app-ready', '1'); return; }
    state.order = found;
    var tab = params.get('tab') || 'plan';
    if (tab === 'payment') tab = 'pay';
    state.tab = (tab === 'fact' || tab === 'pay') ? tab : 'plan';
    var store = S.read(storage);
    var changed = applyServicePricesToOrder(state.order, store);
    if (state.tab === 'pay') O.syncPayment(state.order, buildCtx().fact.price);
    renderAll();
    saveNow({ bump: changed });
    if (changed) scheduleSave();
    document.documentElement.setAttribute('data-app-ready', '1');
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
