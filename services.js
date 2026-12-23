(function () {
  'use strict';
  var Store = window.PricingServices;
  var data = Store.read(localStorage);
  var list = document.getElementById('servicesList');
  var status = document.getElementById('servicesStatus');
  var REPORTS_KEY = 'pricing-calculator-reports-v1';
  function esc(v) { return String(v === null || v === undefined ? '' : v).replace(/[&<>"']/g, function (c) { return ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]; }); }
  function fmt(n, digits) {
    n = Number(n); if (!isFinite(n)) return '—';
    return n.toLocaleString('ru-RU', { maximumFractionDigits: digits === undefined ? 2 : digits });
  }
  function rateText(v) { if (v === null || v === undefined) return '—'; var n = Number(v); return fmt(Math.abs(n) < 0.01 ? Math.round(n * 1e6) / 1e6 : Math.round(n * 10000) / 10000, 6) + ' ₽/токен'; }
  function readReports() { try { var raw = JSON.parse(localStorage.getItem(REPORTS_KEY) || '{}'); return raw && raw.reports && typeof raw.reports === 'object' ? raw.reports : {}; } catch (e) { return {}; } }
  function buyId() { return 'buy-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 7); }
  function save() {
    try { Store.write(localStorage, data); status.textContent = 'Сохранено в этом браузере'; }
    catch (e) { status.textContent = 'Не удалось сохранить — проверьте свободное место в браузере'; }
  }
  function statsHtml(svc, consumed) {
    var avg = Store.averageRate(svc), latest = Store.latestRate(svc), price = Store.priceFor(svc, data);
    var rem = Store.remaining(svc, consumed);
    var mode = Store.modeFor(svc, data);
    return '<span>Куплено: <strong>' + fmt(Store.totalTokens(svc)) + ' ток.</strong></span>' +
      '<span>Потрачено: <strong>' + fmt(Store.totalCost(svc)) + ' ₽</strong></span>' +
      '<span>Средняя: <strong>' + rateText(avg) + '</strong></span>' +
      '<span>Последняя: <strong>' + rateText(latest) + '</strong></span>' +
      '<span>Для расчёта (' + (mode === 'latest' ? 'последняя' : 'средняя') + '): <strong>' + rateText(price) + '</strong></span>' +
      '<span>Списано по отчётам: <strong>' + fmt(consumed) + ' ток.</strong></span>' +
      '<span' + (rem < 0 ? ' class="service-warn"' : '') + '>Остаток: <strong>' + fmt(rem) + ' ток.</strong>' + (svc.manualRemaining !== null && svc.manualRemaining !== undefined ? ' (вручную)' : ' (авто)') + '</span>';
  }
  function draw() {
    var buttons = document.querySelectorAll('[data-global-mode]');
    for (var b = 0; b < buttons.length; b++) buttons[b].setAttribute('aria-pressed', buttons[b].getAttribute('data-global-mode') === data.mode ? 'true' : 'false');
    document.getElementById('servicesEmpty').hidden = data.services.length > 0;
    var consumedMap = Store.consumedAll(readReports());
    list.innerHTML = data.services.map(function (svc) {
      var consumed = consumedMap[svc.id] || 0;
      var rows = svc.purchases.map(function (p) {
        return '<div class="purchase-row" data-purchase-id="' + esc(p.id) + '">' +
          '<label>Дата (необязательно)<input class="input" type="date" data-svc-field="date" value="' + esc(p.date || '') + '"></label>' +
          '<label>Токенов<input class="input" type="text" inputmode="decimal" autocomplete="off" data-svc-field="tokens" value="' + esc(p.tokens || '') + '" placeholder="например, 14000"></label>' +
          '<label>Стоимость, ₽<input class="input" type="text" inputmode="decimal" autocomplete="off" data-svc-field="cost" value="' + esc(p.cost || '') + '" placeholder="например, 2849"></label>' +
          '<button class="icon-btn" type="button" data-action="remove-purchase" title="Удалить покупку" aria-label="Удалить покупку">×</button>' +
        '</div>';
      }).join('');
      var opRows = (Array.isArray(svc.operations) ? svc.operations : []).map(function (op) {
        return '<div class="operation-row" data-operation-id="' + esc(op.id) + '">' +
          '<label>Название операции<input class="input" type="text" data-op-field="name" maxlength="120" value="' + esc(op.name || '') + '" placeholder="Например, клип 5 секунд"></label>' +
          '<label>Токенов<input class="input" type="text" inputmode="decimal" autocomplete="off" data-op-field="tokens" value="' + esc(op.tokens || '') + '" placeholder="177"></label>' +
          '<button class="icon-btn" type="button" data-action="remove-operation" title="Удалить операцию" aria-label="Удалить операцию">×</button>' +
        '</div>';
      }).join('');
      return '<section class="service-card" data-service-id="' + esc(svc.id) + '">' +
        '<div class="service-head"><label>Название сервиса<input class="input" type="text" data-svc-field="name" value="' + esc(svc.name || '') + '" maxlength="120" placeholder="Например, Kling или Midjourney"></label>' +
        '<button class="btn btn-ghost btn-small" type="button" data-action="remove-service">Удалить сервис</button></div>' +
        '<div class="service-stats" data-service-stats>' + statsHtml(svc, consumed) + '</div>' +
        '<div class="service-fields"><label>Цена токена для этого сервиса<select class="select" data-svc-field="mode"><option value=""' + (svc.mode === '' ? ' selected' : '') + '>Как выбрано выше</option><option value="average"' + (svc.mode === 'average' ? ' selected' : '') + '>Средняя за всё время</option><option value="latest"' + (svc.mode === 'latest' ? ' selected' : '') + '>Последняя покупка</option></select></label>' +
        '<label>Остаток вручную, токенов<input class="input" type="text" inputmode="decimal" autocomplete="off" data-svc-field="manualRemaining" value="' + esc(svc.manualRemaining === null || svc.manualRemaining === undefined ? '' : svc.manualRemaining) + '" placeholder="Авто: ' + esc(String(Math.max(0, Store.totalTokens(svc) - consumed))) + '"></label>' +
        '<button class="btn btn-ghost btn-small" type="button" data-action="auto-remaining"' + (svc.manualRemaining === null || svc.manualRemaining === undefined ? ' disabled' : '') + '>Считать автоматически</button></div>' +
        '<div class="operations"><h3>Операции</h3><p class="service-empty-sm">Сохраните типовые операции: в заказе одна операция подставит количество токенов и посчитает цену.</p>' +
        '<div class="operation-list">' + opRows + '</div>' +
        '<div class="purchase-actions"><button class="btn btn-ghost btn-small" type="button" data-action="add-operation">+ Операция</button></div></div>' +
        '<div class="purchases"><h3>Покупки токенов</h3>' + (rows || '<p class="service-empty-sm">Покупок пока нет — добавьте размер пакета и сумму.</p>') +
        '<div class="purchase-actions"><button class="btn btn-ghost btn-small" type="button" data-action="add-purchase">+ Покупка</button></div></div>' +
      '</section>';
    }).join('');
  }
  function refreshCard(card) {
    var svc = Store.find(data, card.getAttribute('data-service-id')); if (!svc) return;
    var consumed = Store.consumedInReport({ tasks: {} }, svc.id);
    var map = Store.consumedAll(readReports());
    consumed = map[svc.id] || 0;
    var stats = card.querySelector('[data-service-stats]'); if (stats) stats.innerHTML = statsHtml(svc, consumed);
    var manual = card.querySelector('[data-svc-field="manualRemaining"]'); if (manual) manual.placeholder = 'Авто: ' + Math.max(0, Store.totalTokens(svc) - consumed);
    var autoBtn = card.querySelector('[data-action="auto-remaining"]'); if (autoBtn) autoBtn.disabled = svc.manualRemaining === null || svc.manualRemaining === undefined;
  }
  document.addEventListener('input', function (event) {
    var t = event.target; if (!t || !t.getAttribute) return;
    var card = t.closest('[data-service-id]'); if (!card) return;
    var svc = Store.find(data, card.getAttribute('data-service-id')); if (!svc) return;
    var opRow = t.closest('[data-operation-id]');
    if (opRow) {
      var opId = opRow.getAttribute('data-operation-id');
      var opList = Array.isArray(svc.operations) ? svc.operations : (svc.operations = []);
      var op = opList.find(function (x) { return String(x.id) === String(opId); }); if (!op) return;
      var opField = t.getAttribute('data-op-field');
      if (opField === 'name') op.name = t.value.slice(0, 120);
      else if (opField === 'tokens') { var opt = t.value.trim(); op.tokens = opt === '' ? 0 : Math.max(0, Number(opt.replace(/\s/g, '').replace(',', '.')) || 0); }
      save(); return;
    }
    var field = t.getAttribute('data-svc-field'); if (!field) return;
    if (field === 'name') { svc.name = t.value.slice(0, 120); save(); return; }
    if (field === 'manualRemaining') {
      var mv = t.value.trim();
      svc.manualRemaining = mv === '' ? null : Math.max(0, Number(mv.replace(/\s/g, '').replace(',', '.')) || 0);
      save(); refreshCard(card); return;
    }
    if (field === 'mode') { svc.mode = t.value === 'average' || t.value === 'latest' ? t.value : ''; save(); refreshCard(card); return; }
    var purchaseRow = t.closest('[data-purchase-id]'); if (!purchaseRow) return;
    var pid = purchaseRow.getAttribute('data-purchase-id');
    var purchase = svc.purchases.find(function (p) { return String(p.id) === String(pid); }); if (!purchase) return;
    if (field === 'date') purchase.date = t.value.slice(0, 10);
    else if (field === 'tokens' || field === 'cost') { var raw = t.value.trim(); purchase[field] = raw === '' ? 0 : Math.max(0, Number(raw.replace(/\s/g, '').replace(',', '.')) || 0); }
    save(); refreshCard(card);
  });
  document.addEventListener('change', function (event) {
    var t = event.target;
    if (t && t.getAttribute && t.getAttribute('data-svc-field') === 'mode') {
      var card = t.closest('[data-service-id]'); var svc = Store.find(data, card.getAttribute('data-service-id')); if (!svc) return;
      svc.mode = t.value === 'average' || t.value === 'latest' ? t.value : ''; save(); refreshCard(card);
    }
  });
  document.addEventListener('click', function (event) {
    var t = event.target; if (!t.closest) return;
    var modeBtn = t.closest('[data-global-mode]');
    if (modeBtn) { data.mode = modeBtn.getAttribute('data-global-mode') === 'latest' ? 'latest' : 'average'; save(); draw(); return; }
    var actionBtn = t.closest('[data-action]'); if (!actionBtn) return;
    var action = actionBtn.getAttribute('data-action');
    var card = actionBtn.closest('[data-service-id]');
    if (action === 'add-service') {
      var svcNew = { id: Store.id(), name: '', mode: '', purchases: [], operations: [], manualRemaining: null };
      data.services.push(svcNew); save(); draw();
      var input = list.querySelector('[data-service-id="' + svcNew.id + '"] [data-svc-field="name"]'); if (input) input.focus(); return;
    }
    if (!card) return;
    var svc = Store.find(data, card.getAttribute('data-service-id')); if (!svc) return;
    if (action === 'add-operation') {
      if (!Array.isArray(svc.operations)) svc.operations = [];
      var newOp = { id: Store.opId(), name: '', tokens: 0 };
      svc.operations.push(newOp); save(); draw();
      var opRows = list.querySelectorAll('[data-service-id="' + svc.id + '"] [data-operation-id]');
      var lastOp = opRows[opRows.length - 1]; if (lastOp) { var opInput = lastOp.querySelector('[data-op-field="name"]'); if (opInput) opInput.focus(); }
      return;
    }
    if (action === 'remove-operation') {
      var delRow = actionBtn.closest('[data-operation-id]'); if (!delRow) return;
      var delId = delRow.getAttribute('data-operation-id');
      svc.operations = (svc.operations || []).filter(function (x) { return String(x.id) !== String(delId); });
      save(); draw(); return;
    }
    if (action === 'remove-service') {
      if (!window.confirm('Удалить сервис «' + (svc.name || 'без названия') + '»? Строки отчётов сохранят уже посчитанную цену.')) return;
      data.services = data.services.filter(function (s) { return String(s.id) !== String(svc.id); }); save(); draw(); return;
    }
    if (action === 'add-purchase') {
      svc.purchases.push({ id: buyId(), tokens: 0, cost: 0, date: '' }); save(); draw();
      var rows = list.querySelectorAll('[data-service-id="' + svc.id + '"] .purchase-row'); var last = rows[rows.length - 1]; if (last) { var f = last.querySelector('[data-svc-field="tokens"]'); if (f) f.focus(); } return;
    }
    if (action === 'remove-purchase') {
      var row = actionBtn.closest('[data-purchase-id]'); var pid = row.getAttribute('data-purchase-id');
      svc.purchases = svc.purchases.filter(function (p) { return String(p.id) !== String(pid); }); save(); draw(); return;
    }
    if (action === 'auto-remaining') { svc.manualRemaining = null; save(); draw(); return; }
  });
  window.addEventListener('storage', function (e) { if (e.key === Store.KEY || e.key === REPORTS_KEY) { data = Store.read(localStorage); draw(); } });
  document.getElementById('addService').addEventListener('click', function () {
    var svcNew = { id: Store.id(), name: '', mode: '', purchases: [], operations: [], manualRemaining: null };
    data.services.push(svcNew); save(); draw();
    var input = list.querySelector('[data-service-id="' + svcNew.id + '"] [data-svc-field="name"]'); if (input) input.focus();
  });
  draw();
})();
