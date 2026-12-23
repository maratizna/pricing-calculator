(function (global) {
  'use strict';
  function copy(v) { return JSON.parse(JSON.stringify(v)); }
  function uid() { return 'v-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 9); }
  var fields = ['service', 'serviceLabel', 'client', 'mode', 'tasks', 'subs', 'totalHours', 'price', 'income', 'eff', 'revisions', 'revisionPrice', 'note', 'form', 'items', 'executors'];
  function snapshot(record) { var out = {}; fields.forEach(function (key) { if (record[key] !== undefined) out[key] = copy(record[key]); }); return out; }
  function mergeLists(current, incoming) {
    var out = [], byId = {};
    [current, incoming].forEach(function (list) {
      (Array.isArray(list) ? list : []).forEach(function (version) {
        if (!version || !version.id) return;
        var previous = byId[version.id];
        if (!previous) { var entry = copy(version); byId[version.id] = entry; out.push(entry); return; }
        if ((Number(version.updatedAt) || Number(version.createdAt) || 0) > (Number(previous.updatedAt) || Number(previous.createdAt) || 0)) Object.assign(previous, copy(version));
      });
    });
    return out;
  }
  function withReportTasks(record, raw) {
    var result = copy(record);
    if (raw && Array.isArray(raw.taskStructure)) { result.mode = 'project'; result.tasks = copy(raw.taskStructure); }
    return result;
  }
  function reportDraft(record, raw, Core) {
    var view = withReportTasks(record, raw), report = Core.normalizeReport(raw || {}, view), result = snapshot(view);
    var computed = Core.computeReport(view, report), warnings = [];
    if (!computed.hasHoursData) warnings.push('Время по факту не заполнено: оставлены плановые часы.');
    if (!computed.hasDirectData) warnings.push('Расходы по факту не заполнены: оставлены плановые расходы.');
    result.form = result.form || {}; result.tasks = result.tasks || []; result.items = result.items || [];
    function item(line) {
      var qty = Math.max(0, Core.num(line.qty)), sum = Core.itemMoney(line, report.tariffs);
      return { id: uid(), name: String(line.name || 'Расход'), qty: qty, unit: String(line.unit || 'шт'), price: Core.num(line.price) > 0 ? Core.num(line.price) : (qty ? sum / qty : 0) };
    }
    function directForTask(task) {
      var rt = report.tasks[task.id] || {}, out = [];
      if (rt.actualExpenses != null) out.push({ id: uid(), name: 'Расходы задачи без разбивки', qty: 1, unit: '₽', price: rt.actualExpenses });
      else (task.subs || []).forEach(function (sub) {
        var rs = rt.subs && rt.subs[sub.id] || {};
        if (rs.actualExpenses != null) out.push({ id: uid(), name: (sub.name || 'Подзадача') + ': расходы без разбивки', qty: 1, unit: '₽', price: rs.actualExpenses });
        (rs.expenseItems || []).forEach(function (line) { out.push(item(line)); });
      });
      (rt.expenseItems || []).forEach(function (line) { out.push(item(line)); });
      return out;
    }
    if (computed.hasDirectData) {
      if (result.mode === 'project' && report.actualExpenses == null && result.tasks.some(function (task) { return computed.tasks[task.id] && computed.tasks[task.id].expenses.value == null; })) warnings.push('По некоторым задачам фактические расходы не заполнены; в этой версии они равны нулю.');
      result.form.travelCost = 0;
      result.items = [];
      if (report.actualExpenses != null) {
        result.tasks.forEach(function (task) { task.expenses = []; });
        result.items.push({ id: uid(), kind: 'money', name: 'Фактические расходы без разбивки', qty: 1, price: report.actualExpenses });
      } else {
        result.tasks.forEach(function (task) { task.expenses = directForTask(task); });
      }
      (report.expenseItems || []).forEach(function (line) { var e = item(line); result.items.push({ id: e.id, kind: 'tool', name: e.name, qty: e.qty, price: e.price, templateUnit: e.unit }); });
    }
    if (computed.hasHoursData) {
      result.form.travelHours = 0;
      if (result.mode !== 'project' || !result.tasks.length) result.form.hours = computed.actualHours;
      else {
        if (report.actualHours == null && result.tasks.some(function (task) { return computed.tasks[task.id] && computed.tasks[task.id].hours.value == null; })) warnings.push('По некоторым задачам фактическое время не заполнено; в этой версии стоит 0 часов.');
        result.tasks.forEach(function (task) {
          var rt = report.tasks[task.id] || {}, subs = task.subs || [];
          if (subs.length) {
            subs.forEach(function (sub) { var rs = rt.subs && rt.subs[sub.id] || {}; sub.hours = rt.actualHours == null && rs.actualHours != null ? rs.actualHours : 0; });
            if (rt.actualHours != null) subs.push({ id: uid(), name: 'Общее время задачи по отчёту', hours: rt.actualHours, rate: Core.num(task.rate) });
          } else task.hours = rt.actualHours != null ? rt.actualHours : 0;
        });
        if (report.actualHours != null) {
          var taskTotal = result.tasks.reduce(function (sum, task) { return sum + Core.plannedTask(task).hours; }, 0);
          if (Math.abs(taskTotal - report.actualHours) > 0.000001) {
            result.tasks.forEach(function (task) { task.hours = 0; (task.subs || []).forEach(function (sub) { sub.hours = 0; }); });
            result.tasks.push({ id: uid(), name: 'Общее время проекта по отчёту', hours: report.actualHours, rate: Math.max(0, Core.num(result.form.rate)), subs: [], expenses: [] });
            warnings.push('Общее время указано отдельной задачей: распределите его по задачам вручную.');
          }
        }
      }
    }
    if (computed.hasRevisionsData) result.form.revisions = computed.actualRevisions;
    if (report.revisionPrice != null) result.form.revisionPrice = report.revisionPrice;
    result.note = String(result.note || '');
    return { snapshot: result, warnings: warnings };
  }
  var api = { id: uid, snapshot: snapshot, withReportTasks: withReportTasks, reportDraft: reportDraft, mergeLists: mergeLists };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  global.PricingVersions = api;
})(typeof window !== 'undefined' ? window : globalThis);
