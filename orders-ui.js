(function (global) {
  'use strict';
  var O = global.PricingOrders;

  function esc(v) {
    return String(v === null || v === undefined ? '' : v).replace(/[&<>"']/g, function (c) {
      return ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c];
    });
  }
  function money(n) {
    n = Math.round(Number(n) || 0);
    var s = n.toLocaleString('ru-RU');
    if (s.charAt(0) === '-') s = '−' + s.slice(1);
    return s + ' ₽';
  }
  function pct(part, total) {
    if (!(total > 0)) return '0%';
    var p = Math.max(0, part) / total * 100;
    var s = p < 10 ? p.toFixed(1).replace('.', ',') : String(Math.round(p));
    return s + '%';
  }
  function plain(n) {
    n = Number(n);
    if (!isFinite(n) || n === 0) return '';
    return String(Math.round(n * 10000) / 10000).replace('.', ',');
  }
  function num(input) { return Math.max(0, O.num(input)); }
  function dateText(ts) {
    var d = new Date(Number(ts));
    if (!isFinite(d.getTime())) return '';
    try { return d.toLocaleDateString('ru-RU', { day: 'numeric', month: 'long', year: 'numeric' }); }
    catch (e) { return d.toLocaleDateString('ru-RU'); }
  }
  function dateShort(ts) {
    var d = new Date(Number(ts));
    if (!isFinite(d.getTime())) return '';
    try { return d.toLocaleDateString('ru-RU', { day: 'numeric', month: 'short' }); }
    catch (e) { return d.toLocaleDateString('ru-RU'); }
  }
  function kindLabel(kind) {
    return kind === 'travel' ? 'Дорога' : kind === 'revision' ? 'Правка' : kind === 'expense' ? 'Расход' : kind === 'token' ? 'Токены' : kind === 'extra' ? 'Доплата' : 'Работа';
  }
  function statusBadge(code) { return '<span class="ord-badge is-' + esc(code) + '">' + esc(O.statusLabel(code)) + '</span>'; }
  function statusOptions(selected) {
    return O.STATUSES.map(function (c) {
      return '<option value="' + c + '"' + (c === selected ? ' selected' : '') + '>' + esc(O.statusLabel(c)) + '</option>';
    }).join('');
  }

  function structureHtml(calc) {
    var total = Math.max(0, Number(calc.price) || 0);
    var segs = Array.isArray(calc.segments) ? calc.segments : [];
    var shown = O.roundParts(segs.map(function (s) { return s.value; }), Math.round(total));
    var bar = '', label = 'Структура цены: ', legend = '';
    segs.forEach(function (s, i) {
      var w = total > 0 ? (Math.max(0, s.value) / total * 100) : 0;
      if (s.value > 0.004) bar += '<span class="ord-seg ord-seg--' + esc(s.key) + '" style="width:' + w.toFixed(2) + '%"></span>';
      label += (i ? ', ' : '') + s.name + ' ' + money(shown[i]) + ' (' + pct(s.value, total) + ')';
      legend += '<li class="ord-leg' + (s.value > 0.004 ? '' : ' is-zero') + '">' +
        '<span class="ord-leg-name"><i class="ord-swatch ord-swatch--' + esc(s.key) + '"></i><span>' + esc(s.name) + '</span><span class="ord-leg-pct">' + pct(s.value, total) + '</span></span>' +
        '<strong class="ord-leg-val">' + money(shown[i]) + '</strong></li>';
    });
    return '<div class="ord-structure"><div class="ord-structure-title">Структура цены</div>' +
      '<div class="ord-bar" role="img" aria-label="' + esc(label) + '">' + bar + '</div>' +
      '<ul class="ord-legend">' + legend + '</ul></div>';
  }

  function calcDetailsHtml(calc) {
    var rows = [
      ['Работа и правки', money(calc.workCost)],
      ['Расходы на заказ', money(calc.direct)],
      ['Доля постоянных расходов', money(calc.fixedShare)],
      ['Наценка ' + O.fmtNum(calc.markup) + '%', '+ ' + money(calc.markupAmount)],
      ['Простои · нерабочих недель: ' + O.fmtNum(calc.nonWorkingWeeks), '+ ' + money(calc.downtime)],
      ['Налог ' + O.fmtNum(calc.tax) + '%', '+ ' + money(calc.taxAmount)]
    ];
    var min = 0;
    (calc.segments || []).forEach(function (s) { if (s.key === 'minimum') min = s.value; });
    if (calc.minApplied) rows.push(['Минимальная цена заказа', money(min)]);
    var html = '<div class="ord-calc-body"><dl class="ord-calc-list">';
    rows.forEach(function (r) {
      html += '<div class="ord-calc-row"><dt>' + esc(r[0]) + '</dt><dd>' + esc(r[1]) + '</dd></div>';
    });
    html += '<div class="ord-calc-row ord-calc-row--total"><dt>Клиенту</dt><dd>' + money(calc.price) + '</dd></div></dl>';
    if (calc.teamTotal > 0) html += '<p class="ord-calc-foot">Доля команды уже вычтена из «Вам на руки»: ' + money(calc.teamTotal) + '.</p>';
    html += '<p class="ord-calc-foot">Суммы округлены до целого рубля; проценты — для ориентира.</p></div>';
    return '<details class="ord-calc"><summary>Как посчитано</summary>' + html + '</details>';
  }

  function summaryHtml(calc, opts) {
    opts = opts || {};
    var isFact = !!opts.isFact;
    var total = Math.max(0, Number(calc.price) || 0);
    var note;
    if (isFact) {
      var diff = total - (Number(opts.planPrice) || 0);
      note = Math.abs(diff) < 0.5 ? 'Совпадает с планом' : 'На ' + money(Math.abs(diff)) + (diff > 0 ? ' больше' : ' меньше') + ' плана';
    } else {
      note = calc.minApplied ? 'Действует минимальная цена' : 'Наценка ' + O.fmtNum(calc.markup) + '% и налог ' + O.fmtNum(calc.tax) + '% уже внутри';
    }
    return '<section class="ord-price-card' + (isFact ? ' is-fact' : ' is-plan') + '" aria-label="' + (isFact ? 'Итог по факту' : 'Итог по плану') + '">' +
      '<div class="ord-price-head"><span>' + (isFact ? 'Клиенту по факту' : 'Клиенту') + '</span><span class="ord-tag ' + (isFact ? 'ord-tag--fact' : 'ord-tag--plan') + '">' + (isFact ? 'Факт' : 'План') + '</span></div>' +
      '<div class="ord-price-value">' + money(total) + '</div>' +
      '<div class="ord-price-note">' + esc(note) + '</div>' +
      '<div class="ord-price-kpis">' +
        '<div><span>Вам на руки</span><strong>' + money(calc.income) + '</strong></div>' +
        '<div><span>За час</span><strong>' + (calc.hours > 0 ? money(calc.eff) : '—') + '</strong></div>' +
      '</div>' +
      structureHtml(calc) +
      calcDetailsHtml(calc) +
    '</section>';
  }

  function encodePayload(obj) {
    var json = JSON.stringify(obj);
    var bytes;
    if (typeof TextEncoder !== 'undefined') bytes = new TextEncoder().encode(json);
    else bytes = Uint8Array.from(unescape(encodeURIComponent(json)), function (c) { return c.charCodeAt(0); });
    var bin = '';
    for (var i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
    return global.btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  }
  function offerUrl(order, calc, profile) {
    var payload = O.buildOfferPayload(order, calc, profile);
    var url = new URL('offer.html', global.location.href).href;
    return url + '#d=' + encodePayload(payload);
  }
  function htmlFrom(markup) { var d = document.createElement('div'); d.innerHTML = markup; return d.firstElementChild; }

  global.OrdersUI = {
    esc: esc, money: money, pct: pct, plain: plain, num: num,
    dateText: dateText, dateShort: dateShort, kindLabel: kindLabel,
    statusBadge: statusBadge, statusOptions: statusOptions,
    structureHtml: structureHtml, calcDetailsHtml: calcDetailsHtml, summaryHtml: summaryHtml,
    encodePayload: encodePayload, offerUrl: offerUrl, htmlFrom: htmlFrom
  };
})(window);
