(function () {
  'use strict';
  var Store = window.PricingTemplates, data = Store.read(localStorage);
  var status = document.getElementById('templateStatus');
  function save() { try { Store.write(localStorage, data); status.textContent = 'Сохранено в этом браузере'; } catch (e) { status.textContent = 'Не удалось сохранить. Проверьте доступное место.'; } }
  function field(labelText, value, key, type) {
    var label = document.createElement('label'); label.textContent = labelText;
    var input = document.createElement('input'); input.className = 'input'; input.type = type || 'text'; input.value = value == null ? '' : String(value); input.dataset.field = key; if (type === 'number') { input.min = '0'; input.step = 'any'; } label.appendChild(input); return label;
  }
  function button(text, action) { var b = document.createElement('button'); b.type = 'button'; b.className = 'btn btn-ghost btn-small'; b.textContent = text; b.dataset.action = action; return b; }
  function draw() {
    var services = document.getElementById('servicesList'), expenses = document.getElementById('expensesList'); services.replaceChildren(); expenses.replaceChildren();
    document.getElementById('servicesEmpty').hidden = data.services.length > 0; document.getElementById('expensesEmpty').hidden = data.expenses.length > 0;
    data.services.forEach(function (item) {
      var card = document.createElement('div'); card.className = 'template-card'; card.dataset.id = item.id; card.dataset.kind = 'services';
      var head = document.createElement('div'); head.className = 'template-card-head'; var name = field('Название услуги', item.name, 'name'); name.style.flex = '1'; head.append(name, button('Удалить', 'delete')); card.appendChild(head);
      var note = document.createElement('small'); note.textContent = 'Часы: ' + (item.form && item.form.hours || 0) + ' · ставка: ' + (item.form && item.form.rate || 0) + ' ₽/ч · расходов: ' + ((item.items || []).length); card.appendChild(note); services.appendChild(card);
    });
    data.expenses.forEach(function (item) {
      var card = document.createElement('div'); card.className = 'template-card'; card.dataset.id = item.id; card.dataset.kind = 'expenses';
      var head = document.createElement('div'); head.className = 'template-card-head'; var title = document.createElement('strong'); title.textContent = item.name || 'Новый расход'; head.append(title, button('Удалить', 'delete')); card.appendChild(head);
      var fields = document.createElement('div'); fields.className = 'template-fields'; fields.append(field('Название', item.name, 'name'), field('Количество', item.qty, 'qty', 'number'), field('Единица', item.unit, 'unit'), field('Цена за единицу, ₽', item.price, 'price', 'number'), field('Токенов в пакете', item.packageTokens || '', 'packageTokens', 'number'), field('Стоимость пакета, ₽', item.packageCost || '', 'packageCost', 'number')); card.appendChild(fields);
      var note = document.createElement('small'); note.dataset.rate = '1'; note.textContent = item.packageTokens > 0 ? 'Цена токена по пакету: ' + (item.packageCost / item.packageTokens).toLocaleString('ru-RU', {maximumFractionDigits: 6}) + ' ₽' : 'Для обычного расхода поля пакета можно оставить пустыми.'; card.appendChild(note); expenses.appendChild(card);
    });
  }
  document.getElementById('addExpenseTemplate').addEventListener('click', function () { var item = { id: Store.id(), name: '', qty: 1, unit: '₽', price: 0, packageTokens: 0, packageCost: 0 }; data.expenses.push(item); save(); draw(); var fields = document.querySelectorAll('#expensesList [data-field="name"]'); if (fields.length) fields[fields.length - 1].focus(); });
  document.addEventListener('input', function (event) {
    var input = event.target, card = input.closest('.template-card'); if (!card || !input.dataset.field) return;
    var item = data[card.dataset.kind].find(function (entry) { return entry.id === card.dataset.id; }); if (!item) return;
    var key = input.dataset.field; item[key] = input.type === 'number' ? Math.max(0, Number(input.value) || 0) : input.value.slice(0, 200);
    if (card.dataset.kind === 'expenses') {
      if ((key === 'packageTokens' || key === 'packageCost') && item.packageTokens > 0) { item.price = item.packageCost / item.packageTokens; card.querySelector('[data-field="price"]').value = String(item.price); }
      if (key === 'price') { item.packageTokens = 0; item.packageCost = 0; card.querySelector('[data-field="packageTokens"]').value = ''; card.querySelector('[data-field="packageCost"]').value = ''; }
      if (key === 'name') card.querySelector('strong').textContent = item.name || 'Новый расход';
      card.querySelector('[data-rate]').textContent = item.packageTokens > 0 ? 'Цена токена по пакету: ' + (item.packageCost / item.packageTokens).toLocaleString('ru-RU', {maximumFractionDigits: 6}) + ' ₽' : 'Для обычного расхода поля пакета можно оставить пустыми.';
    }
    save();
  });
  document.addEventListener('click', function (event) { var target = event.target.closest('[data-action="delete"]'); if (!target) return; var card = target.closest('.template-card'); if (!window.confirm('Удалить этот шаблон? Уже добавленные расходы и заказы останутся.')) return; data[card.dataset.kind] = data[card.dataset.kind].filter(function (entry) { return entry.id !== card.dataset.id; }); save(); draw(); });
  draw();
})();
