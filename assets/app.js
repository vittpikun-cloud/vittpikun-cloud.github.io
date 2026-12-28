/* Грошык · локальный каталог, калькулятор, корзина и меню. Vanilla JS, без зависимостей. */
(() => {
  'use strict';

  const DATA = window.GROSHYK_DATA || null;
  const LS = { cart: 'gr_cart_v2', budget: 'gr_budget_v2', menu: 'gr_menu_v2' };
  const PER_PAGE = 48;

  // ---------- helpers ----------
  const $ = (sel, root = document) => root.querySelector(sel);
  const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const icon = (name, cls = 'ic') => `<svg class="${cls}"><use href="#i-${name}"/></svg>`;
  const nf2 = new Intl.NumberFormat('ru-RU', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const nf0 = new Intl.NumberFormat('ru-RU', { maximumFractionDigits: 0 });
  const nf1 = new Intl.NumberFormat('ru-RU', { maximumFractionDigits: 1 });
  const nf3 = new Intl.NumberFormat('ru-RU', { maximumFractionDigits: 3 });
  const money = (n) => (Number.isFinite(+n) ? nf2.format(+n) : '0,00') + ' р.';
  const moneyShort = (n) => (Number.isFinite(+n) ? nf2.format(+n) : '0,00');
  const num3 = (n) => (Number.isFinite(+n) ? nf3.format(+n) : '0');
  const norm = (s) => String(s || '').toLowerCase().replace(/ё/g, 'е').replace(/[«»"'`]/g, '').replace(/\s+/g, ' ').trim();
  const clamp = (n, a, b) => Math.max(a, Math.min(b, n));
  const roundTo = (n, step) => Math.round(n / step) * step;

  function weightLabel(g) {
    if (!Number.isFinite(g) || g <= 0) return '';
    if (g >= 1000) return nf3.format(g / 1000).replace(/,0+$/, '') + ' кг';
    return Math.round(g) + ' г';
  }
  function qtyText(unit, qty) {
    if (unit === 'kg') return weightLabel(qty * 1000) || '0 г';
    return `${nf3.format(qty)} шт`;
  }
  function debounce(fn, ms) {
    let t; return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); };
  }
  function copyText(text) {
    if (navigator.clipboard && window.isSecureContext) return navigator.clipboard.writeText(text);
    return new Promise((res, rej) => {
      const ta = document.createElement('textarea');
      ta.value = text; ta.style.position = 'fixed'; ta.style.opacity = '0';
      document.body.appendChild(ta); ta.select();
      try { document.execCommand('copy') ? res() : rej(new Error('copy failed')); } catch (e) { rej(e); }
      ta.remove();
    });
  }

  // ---------- toast ----------
  function toast(msg, kind = '') {
    const root = $('#toast-root');
    const el = document.createElement('div');
    el.className = 'toast ' + kind;
    el.textContent = msg;
    root.appendChild(el);
    setTimeout(() => { el.style.transition = 'opacity .25s'; el.style.opacity = '0'; setTimeout(() => el.remove(), 260); }, 2400);
  }

  // ---------- catalog index ----------
  const PRODUCTS = (DATA && Array.isArray(DATA.products)) ? DATA.products : [];
  const CATEGORIES = (DATA && Array.isArray(DATA.categories)) ? DATA.categories : [];
  const META = (DATA && DATA.meta) || {};
  const byId = new Map(PRODUCTS.map((p) => [p.id, p]));
  PRODUCTS.forEach((p, i) => { if (typeof p.popular !== 'number') p.popular = i; });

  const catCounts = new Map();
  PRODUCTS.forEach((p) => { const c = p.category || 'Разное'; catCounts.set(c, (catCounts.get(c) || 0) + 1); });
  const CAT_LIST = CATEGORIES.length
    ? CATEGORIES.map((c) => ({ name: c, count: catCounts.get(c) || 0 })).filter((c) => c.count > 0).sort((a, b) => b.count - a.count)
    : Array.from(catCounts.entries()).map(([name, count]) => ({ name, count })).sort((a, b) => b.count - a.count);

  const promoCount = PRODUCTS.filter((p) => p.promo).length;

  // короткие подписи для длинных категорий из каталога
  const CAT_LABELS = {
    'Мясо, рыба, птица, колбасные изделия, готовая еда сторонних поставщиков': 'Мясо, рыба, колбасы, готовая еда',
    'Рыба, морепродукты, квашеные и соленые овощи, салаты(готовые)': 'Рыба, морепродукты, соленья, салаты',
    'Собственное производство и мясные полуфабрикаты': 'Своё производство и полуфабрикаты',
    'Вода, напитки, соки, кофе, чай': 'Напитки, соки, кофе, чай',
    'Шоколад, конфеты, печенье и другие сладости': 'Сладости и кондитерка',
    'Хлеб и хлебобулочные изделия': 'Хлеб и выпечка',
    'Товары для дома, зоотовары': 'Дом и зоотовары',
    'Бытовая химия, хозтовары': 'Бытовая химия и хозтовары',
    'Сад, огород, отдых на природе': 'Сад и отдых на природе',
  };
  const catLabel = (name) => CAT_LABELS[name] || name;

  function ppk(p) {
    if (Number.isFinite(p.pricePerKg) && p.pricePerKg > 0) return p.pricePerKg;
    if (p.unit === 'kg') return p.price;
    if (p.weightG > 0) return p.price / (p.weightG / 1000);
    return null;
  }
  function unitWord(p) { return p.unit === 'kg' ? 'кг' : 'шт'; }
  function packText(p) {
    if (p.unit === 'kg') return 'весовой, цена за кг';
    const parts = [];
    if (p.weightG) parts.push(weightLabel(p.weightG));
    if (p.packPcs > 1) parts.push(p.packPcs + ' шт');
    if (!parts.length) parts.push('поштучно');
    return parts.join(' · ');
  }
  function discountPercent(p) {
    if (p.oldPrice && p.oldPrice > p.price) return Math.round((1 - p.price / p.oldPrice) * 100);
    return null;
  }

  // ---------- купоны «Мой Грошык» (со страницы groshyk.by/coupon/) ----------
  const COUPONS_BLOCK = (DATA && DATA.coupons) || null;
  const COUPONS = (COUPONS_BLOCK && Array.isArray(COUPONS_BLOCK.items)) ? COUPONS_BLOCK.items : [];
  const couponByProduct = new Map();
  COUPONS.forEach((c) => { if (c.productId && c.price > 0) couponByProduct.set(String(c.productId), c); });
  function couponPct(c) { return (c && c.discountPct) || 0; }
  // купон считаем выгодным, только если его цена реально ниже текущей цены каталога
  function couponFor(p) {
    const c = couponByProduct.get(String(p.id));
    if (!c) return null;
    return p.price > c.price + 0.004 ? c : null;
  }
  function effPrice(p) { const c = couponFor(p); return c ? c.price : p.price; }
  function couponEffective(c) {
    if (c.productId) { const p = byId.get(c.productId); if (p) return Math.min(p.price, c.price); }
    return c.price;
  }
  function plural(n, one, few, many) {
    const n10 = n % 10, n100 = n % 100;
    if (n10 === 1 && n100 !== 11) return one;
    if (n10 >= 2 && n10 <= 4 && (n100 < 10 || n100 >= 20)) return few;
    return many;
  }

  // ---------- state ----------
  const state = {
    view: 'catalog',
    q: '', cat: null, promoOnly: false, type: 'all', discountOnly: false, sort: 'relevance', page: 1,
    cart: [], budget: null, customSeq: 1,
    menuPersons: 6, menuChoices: {},
    calcProductId: null, calcQty: null, calcMode: 'qty',
    quickMode: 'pcs',
  };

  function loadLS(key, fallback) { try { const v = localStorage.getItem(key); return v ? JSON.parse(v) : fallback; } catch { return fallback; } }
  function saveLS(key, val) { try { localStorage.setItem(key, JSON.stringify(val)); } catch { /* quota/private */ } }

  function loadState() {
    const cart = loadLS(LS.cart, null);
    if (cart && Array.isArray(cart.items)) {
      state.cart = cart.items.filter((c) => c && c.key && c.name);
      state.customSeq = cart.seq || 1;
    }
    const budget = loadLS(LS.budget, null);
    if (typeof budget === 'number' && budget > 0) state.budget = budget;
    const menu = loadLS(LS.menu, null);
    if (menu) {
      if (Number.isFinite(menu.persons)) state.menuPersons = clamp(Math.round(menu.persons), 2, 12);
      if (menu.choices && typeof menu.choices === 'object') state.menuChoices = menu.choices;
    }
    // refresh catalog items from current data (с учётом купонов «Мой Грошык»)
    state.cart.forEach((c) => {
      if (!c.custom) {
        const p = byId.get(c.id);
        if (p) {
          const cp = couponFor(p);
          Object.assign(c, { name: p.name, brand: p.brand || '', category: p.category || '', price: cp ? cp.price : p.price, basePrice: p.price, couponPct: cp ? couponPct(cp) : null, unit: p.unit, weightG: p.weightG || null, packPcs: p.packPcs || null });
        }
      }
    });
  }
  function saveCart() { saveLS(LS.cart, { items: state.cart, seq: state.customSeq }); }
  function saveMenu() { saveLS(LS.menu, { persons: state.menuPersons, choices: state.menuChoices }); }

  // ---------- cart logic ----------
  function roundQty(unit, q) {
    if (unit === 'kg') return Math.max(0.005, Math.round(q * 1000) / 1000);
    return Math.max(1, Math.round(q));
  }
  function cartItemFromProduct(p, qty) {
    const cp = couponFor(p);
    return { key: p.id, id: p.id, name: p.name, brand: p.brand || '', category: p.category || '', price: cp ? cp.price : p.price, basePrice: p.price, couponPct: cp ? couponPct(cp) : null, unit: p.unit, weightG: p.weightG || null, packPcs: p.packPcs || null, qty: roundQty(p.unit, qty), custom: false };
  }
  function defaultQty(p) { return p.unit === 'kg' ? 0.5 : 1; }
  function addProductToCart(pid, qty) {
    const p = byId.get(pid);
    if (!p) return false;
    const q = roundQty(p.unit, qty);
    const cp = couponFor(p);
    const ex = state.cart.find((c) => c.key === p.id && !c.custom);
    if (ex) {
      ex.qty = roundQty(ex.unit, ex.qty + q);
      ex.price = cp ? cp.price : p.price; ex.basePrice = p.price; ex.couponPct = cp ? couponPct(cp) : null;
    } else state.cart.push(cartItemFromProduct(p, q));
    saveCart(); afterCartChange();
    return true;
  }
  function setCartQty(key, qty) {
    const it = state.cart.find((c) => c.key === key);
    if (!it) return;
    it.qty = roundQty(it.unit, qty);
    if (!(it.qty > 0)) state.cart = state.cart.filter((c) => c.key !== key);
    saveCart(); afterCartChange();
  }
  function removeCartItem(key) {
    state.cart = state.cart.filter((c) => c.key !== key);
    saveCart(); afterCartChange();
  }
  function cartTotals() {
    let sum = 0, weightKg = 0, count = 0;
    state.cart.forEach((c) => {
      sum += c.price * c.qty; count++;
      if (c.unit === 'kg') weightKg += c.qty;
      else if (c.weightG) weightKg += c.weightG * c.qty / 1000;
    });
    return { sum, weightKg, count };
  }
  function afterCartChange() {
    renderCart();
    updateCartBadge();
    renderCatalogGridOnly();
    if (typeof renderCoupons === 'function') renderCoupons();
  }
  function updateCartBadge() {
    const n = state.cart.length;
    const b = $('#cart-badge');
    b.hidden = n === 0; b.textContent = n;
  }

  // ---------- view switching ----------
  function switchView(view) {
    state.view = view;
    $$('#tabs .tab').forEach((t) => t.classList.toggle('active', t.dataset.view === view));
    $$('.view').forEach((v) => v.classList.toggle('active', v.id === 'view-' + view));
    try { history.replaceState(null, '', '#' + view); } catch { /* file:// может запрещать */ }
    window.scrollTo({ top: 0, behavior: 'instant' in window ? 'instant' : 'auto' });
    if (view === 'cart') renderCart();
    if (view === 'menu') renderMenu();
    if (view === 'catalog') renderCatalog();
    if (view === 'coupons') renderCoupons();
    if (view === 'kopeechka') renderKopeechka();
    if (view === 'sosedi') renderSosedi();
  }

  // ---------- catalog render ----------
  const GS = window.GrSearch || null; // умный поиск из assets/search.js
  let lastSearch = { active: false, relaxed: false };

  function matchesFilters(p) {
    if (state.cat && (p.category || 'Разное') !== state.cat) return false;
    if (state.promoOnly && !p.promo) return false;
    if (state.type === 'pcs' && p.unit !== 'pcs') return false;
    if (state.type === 'kg' && p.unit !== 'kg') return false;
    if (state.discountOnly && !(p.wasPrice && p.wasPrice > p.price + 1e-9)) return false;
    return true;
  }

  function filteredProducts() {
    const q = state.q.trim();
    let out;
    let scoreMap = null;
    lastSearch = { active: false, relaxed: false };
    if (q && GS) {
      // поиск по ключевым словам: синонимы, сокращения, морфология (курица -> филе цыпл.бр., грудка, бедро...)
      const res = GS.search(q, PRODUCTS);
      scoreMap = new Map();
      out = [];
      for (const r of res.results) {
        if (!matchesFilters(r.p)) continue;
        scoreMap.set(r.p.id, r.score);
        out.push(r.p);
      }
      lastSearch = { active: true, relaxed: res.relaxed };
    } else {
      out = PRODUCTS.filter(matchesFilters);
    }
    const s = state.sort;
    if (q && s === 'relevance' && scoreMap) out.sort((a, b) => (scoreMap.get(b.id) - scoreMap.get(a.id)) || (a.popular ?? 0) - (b.popular ?? 0));
    else if (s === 'price-asc') out.sort((a, b) => a.price - b.price);
    else if (s === 'price-desc') out.sort((a, b) => b.price - a.price);
    else if (s === 'kg-asc') out.sort((a, b) => (ppk(a) ?? 1e12) - (ppk(b) ?? 1e12));
    else if (s === 'kg-desc') out.sort((a, b) => (ppk(b) ?? -1) - (ppk(a) ?? -1));
    else if (s === 'name') out.sort((a, b) => a.name.localeCompare(b.name, 'ru'));
    else out.sort((a, b) => (a.popular ?? 0) - (b.popular ?? 0));
    return out;
  }

  function renderCategoryTree() {
    const tree = $('#cat-tree');
    let html = `<button class="cat-item ${state.cat === null ? 'active' : ''}" data-cat=""><span>Все товары</span><span class="cnt">${PRODUCTS.length}</span></button>`;
    for (const c of CAT_LIST) {
      html += `<button class="cat-item ${state.cat === c.name ? 'active' : ''}" data-cat="${esc(c.name)}" title="${esc(c.name)}"><span>${esc(catLabel(c.name))}</span><span class="cnt">${c.count}</span></button>`;
    }
    tree.innerHTML = html;
  }

  function renderChips() {
    const chips = [];
    if (state.q.trim()) chips.push({ k: 'q', t: `Поиск: «${state.q.trim()}»` });
    if (state.cat) chips.push({ k: 'cat', t: `Категория: ${catLabel(state.cat)}` });
    if (state.promoOnly) chips.push({ k: 'promo', t: 'Только по акции' });
    if (state.type !== 'all') chips.push({ k: 'type', t: state.type === 'pcs' ? 'Только штучные' : 'Только за кг' });
    if (state.discountOnly) chips.push({ k: 'disc', t: 'Подешевели' });
    $('#active-chips').innerHTML = chips.map((c) => `<span class="chip">${esc(c.t)}<button data-chip="${c.k}" aria-label="Убрать">${icon('close')}</button></span>`).join('');
  }

  function cardHtml(p) {
    const cp = couponFor(p);                       // выгодный купон «Мой Грошык», если есть
    const eff = cp ? cp.price : p.price;           // цена, по которой товар уйдёт в корзину
    const disc = discountPercent(p);
    const pPerKg = cp ? (p.unit === 'kg' ? cp.price : p.weightG ? cp.price / (p.weightG / 1000) : null) : ppk(p);
    let per = '';
    if (p.unit === 'kg') {
      per = `<span>цена за кг</span>`;
    } else {
      per = `<span>${esc(packText(p))}</span>`;
      if (pPerKg) per += `<span class="ppk">${moneyShort(pPerKg)} р/кг</span>`;
    }
    if (cp) per += `<span class="less">по купону −${couponPct(cp)}%</span>`;
    if (p.wasPrice && p.wasPrice > p.price + 1e-9) {
      const d = Math.round((1 - p.price / p.wasPrice) * 100);
      per += `<span class="less">было ${moneyShort(p.wasPrice)}${d > 0 ? ` · −${d}%` : ''}</span>`;
    }
    const inCart = state.cart.find((c) => c.key === p.id && !c.custom);
    const badges = [];
    if (cp) badges.push(`<span class="badge coupon">Купон −${couponPct(cp)}%</span>`);
    else if (p.promo && disc) badges.push(`<span class="badge promo">−${disc}%</span>`);
    if (p.unit === 'kg') badges.push(`<span class="badge kg">за кг</span>`);
    const img = p.image ? `<img src="${esc(p.image)}" alt="" loading="lazy" onload="this.parentElement.classList.add('has-img')" onerror="this.remove()">` : '';
    const addLabel = inCart ? `В корзине · ${qtyText(inCart.unit, inCart.qty)}` : 'В корзину';
    const oldShow = cp ? p.price : (p.oldPrice && p.oldPrice > p.price ? p.oldPrice : null);
    return `<article class="card" data-id="${esc(p.id)}">
      <div class="card-img" data-act="open" title="Подробнее">
        <div class="ph">${icon('basket')}<span>нет фото</span></div>${img}${badges.join('')}
      </div>
      <div class="card-body">
        <div class="card-brand">${esc(p.brand || catLabel(p.category) || '')}</div>
        <div class="card-name" data-act="open" title="${esc(p.name)}">${esc(p.name)}</div>
        <div class="card-per">${per}</div>
        <div class="card-price-row">
          <span class="card-price">${moneyShort(eff)}<small>р.</small></span>
          ${oldShow ? `<span class="card-old">${moneyShort(oldShow)}</span>` : ''}
        </div>
        <div class="card-actions">
          <button class="add-btn ${inCart ? 'in-cart' : ''}" data-act="add" title="${inCart ? 'Добавить ещё' : 'Добавить в корзину'}">${inCart ? '' : icon('plus')} ${esc(addLabel)}</button>
          <button class="calc-btn" data-act="calc" title="Рассчитать количество">${icon('calc')}</button>
        </div>
      </div>
    </article>`;
  }

  let currentFiltered = [];

  function renderCatalogGridOnly() {
    if (!DATA) return;
    const list = currentFiltered;
    const grid = $('#product-grid');
    const shown = list.slice(0, state.page * PER_PAGE);
    grid.innerHTML = shown.map(cardHtml).join('');
    $('#catalog-empty').hidden = list.length !== 0;
    $('#load-more-wrap').hidden = shown.length >= list.length;
    const prefix = lastSearch.active ? (lastSearch.relaxed ? 'Точных совпадений нет — похожие: ' : 'Найдено: ') : 'Найдено: ';
    $('#result-count').textContent = list.length ? `${prefix}${list.length}${list.length > shown.length ? ` · показано ${shown.length}` : ''}` : '';
  }

  function renderCatalog() {
    currentFiltered = filteredProducts();
    renderCategoryTree();
    renderChips();
    renderCatalogGridOnly();
    const hint = $('#result-hint');
    if (lastSearch.active) hint.textContent = lastSearch.relaxed ? 'совпадений по всем словам нет — показаны товары по части запроса' : 'поиск по ключевым словам: синонимы, сокращения и морфология';
    else hint.textContent = state.sort === 'relevance' ? 'порядок как в приложении' : '';
    $('#f-promo').checked = state.promoOnly;
    $('#f-discount').checked = state.discountOnly;
    $$('#f-type button').forEach((b) => b.classList.toggle('active', b.dataset.type === state.type));
    $('#search').value = state.q;
    $('#sort').value = state.sort;
    $('#search-clear').hidden = !state.q;
  }

  function resetFilters() {
    state.q = ''; state.cat = null; state.promoOnly = false; state.type = 'all'; state.discountOnly = false; state.sort = 'relevance'; state.page = 1;
    renderCatalog();
  }

  function renderStats() {
    const el = $('#catalog-stats');
    if (!el || !DATA) return;
    const cats = CAT_LIST.length;
    const up = PRODUCTS.filter((p) => p.wasPrice && p.price > p.wasPrice + 1e-9).length;
    const down = PRODUCTS.filter((p) => p.wasPrice && p.price < p.wasPrice - 1e-9).length;
    el.innerHTML = `<div class="panel-title">В каталоге</div>
      <div class="stat-row"><span>Товаров</span><b>${nf0.format(PRODUCTS.length)}</b></div>
      <div class="stat-row"><span>Категорий</span><b>${cats}</b></div>
      <div class="stat-row"><span>По акции</span><b>${promoCount}</b></div>
      <div class="stat-row"><span>Подешевели</span><b>${down}</b></div>
      <div class="stat-row"><span>Подорожали</span><b>${up}</b></div>`;
  }

  function renderNoData() {
    $('#product-grid').innerHTML = '';
    $('#catalog-empty').hidden = false;
    $('#catalog-empty .empty-title').textContent = 'Каталог пока не загружен';
    $('#catalog-empty .empty-sub').textContent = 'Файл data/catalog.js не найден или пуст. Запусти update.bat в папке сайта — он скачает каталог «Грошык» и обновит данные.';
    $('#data-status-text').textContent = 'Нет данных';
  }

  // ---------- product modal + calculator ----------
  let modalCalc = null;
  function openModal(html, narrow = false) {
    $('#modal-content').innerHTML = html;
    $('#modal').classList.toggle('narrow', narrow);
    $('#modal-root').hidden = false;
    document.body.style.overflow = 'hidden';
  }
  function closeModal() {
    $('#modal-root').hidden = true;
    $('#modal-content').innerHTML = '';
    document.body.style.overflow = '';
    modalCalc = null;
  }

  function calcDefaults(p) {
    if (p.unit === 'kg') return { qty: 500, step: 50, min: 10, unit: 'г', chips: [100, 200, 300, 500, 1000] };
    return { qty: 1, step: 1, min: 1, unit: 'шт', chips: [1, 2, 3, 5, 10] };
  }

  function calcCompute(p, rawQty, mode) {
    // mode: 'qty' — количество (г для кг / шт для штучных); 'sum' — на сумму в рублях
    const q = Number(rawQty);
    if (!Number.isFinite(q) || q <= 0) return { valid: false, total: 0, formula: 'Введи количество.', extra: '', addQty: 0, bigLabel: 'Итого', big: '0,00 р.' };
    const perKg = ppk(p);
    if (mode === 'sum') {
      if (p.unit === 'kg') {
        const kg = q / p.price;
        return { valid: true, total: q, addQty: kg, bigLabel: 'Получится', big: weightLabel(kg * 1000),
          formula: `${money(q)} ÷ ${moneyShort(p.price)} р./кг = <b>${num3(kg)} кг</b>`, extra: `Цена за кг: ${moneyShort(p.price)} р.` };
      }
      const pcs = Math.floor(q / p.price + 1e-9);
      const cost = pcs * p.price;
      const extra = p.weightG ? `Общий вес: ${weightLabel(p.weightG * pcs)}` : '';
      return { valid: true, total: cost, addQty: pcs, bigLabel: 'Получится', big: pcs > 0 ? `${pcs} шт` : 'мало денег',
        formula: `${money(q)} ÷ ${moneyShort(p.price)} р./шт = <b>${pcs} шт</b>`, extra };
    }
    if (p.unit === 'kg') {
      const kg = q / 1000;
      const total = kg * p.price;
      return { valid: true, total, addQty: kg, bigLabel: 'Итого', big: money(total),
        formula: `${moneyShort(p.price)} р./кг × <b>${num3(kg)} кг</b> (${nf0.format(Math.round(q))} г)`, extra: '' };
    }
    const cnt = Math.floor(q + 1e-9);
    const total = cnt * p.price;
    let extra = '';
    if (p.weightG) extra = `Общий вес: ${weightLabel(p.weightG * cnt)}${perKg ? ` · ${moneyShort(perKg)} р./кг` : ''}`;
    return { valid: cnt > 0, total, addQty: cnt, bigLabel: 'Итого', big: money(total),
      formula: `${moneyShort(p.price)} р./шт × <b>${cnt} шт</b>`, extra };
  }

  function renderModalCalc() {
    if (!modalCalc) return;
    const { p, qty, mode } = modalCalc;
    const d = calcDefaults(p);
    const res = calcCompute(p, qty, mode);
    const out = $('#pmc-out');
    if (out) out.innerHTML = `<span>${res.bigLabel}</span><b>${res.big}</b>`;
    const f = $('#pmc-formula');
    if (f) f.innerHTML = res.formula + (res.extra ? `<div class="calc-extra">${esc(res.extra)}</div>` : '');
    const unitEl = $('#pmc-unit');
    if (unitEl) unitEl.textContent = mode === 'sum' ? 'р.' : (p.unit === 'kg' ? 'г' : 'шт');
    const addBtn = $('#pmc-add');
    if (addBtn) addBtn.disabled = !(res.addQty > 0);
    $$('#pmc-modes button').forEach((b) => b.classList.toggle('active', b.dataset.mode === mode));
    const chips = $('#pmc-chips');
    if (chips) {
      chips.innerHTML = mode === 'sum'
        ? [5, 10, 20, 50].map((v) => `<button type="button" data-chip="${v}">${v} р.</button>`).join('')
        : d.chips.map((v) => `<button type="button" data-chip="${v}">${p.unit === 'kg' ? weightLabel(v) : v + ' шт'}</button>`).join('');
    }
  }

  function openProductModal(id, focusCalc = false) {
    const base = byId.get(id);
    if (!base) return;
    const cp = couponFor(base);
    // если на товар есть выгодный купон — считаем всё по цене купона, обычную цену каталога показываем зачёркнутой
    const p = cp ? { ...base, price: cp.price, oldPrice: base.price, pricePerKg: base.unit === 'kg' ? cp.price : base.weightG ? cp.price / (base.weightG / 1000) : null } : base;
    const disc = discountPercent(p);
    const perKg = ppk(p);
    const d = calcDefaults(p);
    modalCalc = { p, qty: d.qty, mode: 'qty' };
    const img = `<div class="ph">${icon('basket')}<span>нет фото</span></div>` + (p.image ? `<img src="${esc(p.image)}" alt="" onload="this.parentElement.classList.add('has-img')" onerror="this.remove()">` : '');
    const tags = [];
    if (p.brand) tags.push(`<span class="pm-tag">${esc(p.brand)}</span>`);
    if (p.category) tags.push(`<span class="pm-tag" title="${esc(p.category)}">${esc(catLabel(p.category))}</span>`);
    tags.push(`<span class="pm-tag">${esc(packText(p))}</span>`);
    if (cp) tags.push(`<span class="pm-tag coupon">Купон «Мой Грошык» −${couponPct(cp)}%</span>`);
    else if (p.promo) tags.push(`<span class="pm-tag" style="color:#ff9d9d;border-color:rgba(255,107,107,.4)">Акция${disc ? ' −' + disc + '%' : ''}</span>`);
    const priceRows = [`<span class="pm-price">${moneyShort(p.price)} <span style="font-size:16px;font-weight:600;color:var(--muted)">р. / ${unitWord(p)}</span></span>`];
    if (p.oldPrice && p.oldPrice > p.price) priceRows.push(`<span class="pm-old">${moneyShort(p.oldPrice)}</span>`);
    if (cp) priceRows.push(`<span class="badge coupon" style="position:static">Купон −${couponPct(cp)}%</span>`);
    else if (p.promo && disc) priceRows.push(`<span class="badge down" style="position:static">−${disc}%</span>`);
    const perLine = perKg ? `Цена за кг: ${money(perKg)}` : '';
    const wasLine = (!cp && p.wasPrice && p.wasPrice !== p.price) ? ` · в прошлую загрузку: ${money(p.wasPrice)}` : '';
    const desc = p.description ? `<div class="pm-desc">${esc(p.description).replace(/\n/g, '<br>')}</div>` : '';
    const html = `<div class="pm">
      <div class="pm-img">${img}</div>
      <div>
        <div class="pm-brand">${esc(p.brand || '')}</div>
        <div class="pm-name">${esc(p.name)}</div>
        <div class="pm-meta">${tags.join('')}</div>
        <div class="pm-price-row">${priceRows.join('')}</div>
        <div class="pm-per">${perLine}${esc(wasLine)}</div>
        <div class="pm-calc" id="pmc">
          <div class="calc-modes" id="pmc-modes">
            <button type="button" data-mode="qty" class="active">По количеству</button>
            <button type="button" data-mode="sum">На сумму</button>
          </div>
          <div class="pm-calc-row">
            <button class="step-btn" type="button" id="pmc-minus">${icon('minus')}</button>
            <input type="number" class="num-input" id="pmc-qty" min="0" step="any" value="${d.qty}" inputmode="decimal">
            <span class="unit-tag" id="pmc-unit">${p.unit === 'kg' ? 'г' : 'шт'}</span>
            <button class="step-btn" type="button" id="pmc-plus">${icon('plus')}</button>
          </div>
          <div class="quick-chips" id="pmc-chips"></div>
          <div class="pm-calc-out" id="pmc-out"></div>
          <div class="calc-extra" id="pmc-formula"></div>
        </div>
        <div class="pm-actions">
          <button class="btn primary" id="pmc-add" type="button">${icon('cart')} Добавить в корзину</button>
        </div>
        ${desc}
      </div>
    </div>`;
    openModal(html);
    renderModalCalc();
    const qEl = $('#pmc-qty');
    const setMode = (mode) => {
      modalCalc.mode = mode;
      modalCalc.qty = mode === 'sum' ? (p.unit === 'kg' ? 10 : 50) : calcDefaults(p).qty;
      qEl.value = modalCalc.qty;
      renderModalCalc();
    };
    $$('#pmc-modes button').forEach((b) => b.addEventListener('click', () => setMode(b.dataset.mode)));
    $('#pmc-minus').addEventListener('click', () => {
      const step = modalCalc.mode === 'sum' ? 1 : calcDefaults(p).step;
      modalCalc.qty = Math.max(0, (Number(qEl.value) || 0) - step); qEl.value = modalCalc.qty; renderModalCalc();
    });
    $('#pmc-plus').addEventListener('click', () => {
      const step = modalCalc.mode === 'sum' ? 1 : calcDefaults(p).step;
      modalCalc.qty = (Number(qEl.value) || 0) + step; qEl.value = modalCalc.qty; renderModalCalc();
    });
    qEl.addEventListener('input', () => { modalCalc.qty = Number(qEl.value) || 0; renderModalCalc(); });
    $('#pmc-chips').addEventListener('click', (e) => {
      const b = e.target.closest('button[data-chip]'); if (!b) return;
      modalCalc.qty = Number(b.dataset.chip); qEl.value = modalCalc.qty; renderModalCalc();
    });
    $('#pmc-add').addEventListener('click', () => {
      const res = calcCompute(p, Number(qEl.value) || 0, modalCalc.mode);
      if (!(res.addQty > 0)) { toast('Слишком мало для добавления', 'warn'); return; }
      if (p.unit === 'pcs') addProductToCart(p.id, Math.max(1, Math.floor(res.addQty)));
      else addProductToCart(p.id, res.addQty);
      toast(`Добавлено: ${p.name} — ${qtyText(p.unit, res.addQty)}`, 'good');
      closeModal();
    });
    if (focusCalc) { const el = $('#pmc'); if (el) el.scrollIntoView({ block: 'center' }); }
  }

  // ---------- calculator tab ----------
  function renderCalcCombo(filter = '') {
    const list = $('#calc-combo-list');
    const q = filter.trim();
    let items;
    if (q && GS) items = GS.search(q, PRODUCTS).results.slice(0, 40).map((r) => r.p);
    else items = PRODUCTS.slice().sort((a, b) => (a.popular ?? 0) - (b.popular ?? 0)).slice(0, 40);
    if (!items.length) { list.innerHTML = `<div class="combo-empty">Ничего не найдено</div>`; list.hidden = false; return; }
    list.innerHTML = items.map((p) => `<div class="combo-opt" data-pick="${esc(p.id)}">
      <div class="co-thumb"><div class="ph">${icon('basket')}</div>${p.image ? `<img src="${esc(p.image)}" alt="" loading="lazy" onload="this.parentElement.classList.add('has-img')" onerror="this.remove()">` : ''}</div>
      <div class="co-name">${esc(p.name)}<small>${esc(packText(p))}</small></div>
      <div class="co-price">${moneyShort(p.price)} р.</div>
    </div>`).join('');
    list.hidden = false;
  }

  function renderCalcProduct() {
    const picked = state.calcProductId ? byId.get(state.calcProductId) : null;
    const form = $('#calc-form');
    const box = $('#calc-product-picked');
    if (!picked) { form.hidden = true; box.hidden = true; box.innerHTML = ''; return; }
    const d = calcDefaults(picked);
    if (state.calcQty == null || !Number.isFinite(state.calcQty)) state.calcQty = state.calcMode === 'sum' ? (picked.unit === 'kg' ? 10 : 50) : d.qty;
    box.hidden = false;
    box.innerHTML = `<div class="picked-card">
      ${picked.image ? `<img src="${esc(picked.image)}" alt="" onerror="this.style.visibility='hidden'">` : `<div class="pk-ph"></div>`}
      <div class="pk-info"><div class="pk-name">${esc(picked.name)}</div><div class="pk-meta">${esc(packText(picked))}${picked.brand ? ' · ' + esc(picked.brand) : ''}</div></div>
      <div class="pk-price">${moneyShort(picked.price)}<small> / ${unitWord(picked)}</small></div>
    </div>`;
    form.hidden = false;
    $('#calc-modes').innerHTML = `<button type="button" data-mode="qty" class="${state.calcMode === 'qty' ? 'active' : ''}">По количеству</button><button type="button" data-mode="sum" class="${state.calcMode === 'sum' ? 'active' : ''}">На сумму</button>`;
    $('#calc-qty-label').textContent = state.calcMode === 'sum' ? 'Сумма, р.' : (picked.unit === 'kg' ? 'Вес, г' : 'Количество, шт');
    $('#calc-qty-unit').textContent = state.calcMode === 'sum' ? 'р.' : (picked.unit === 'kg' ? 'г' : 'шт');
    $('#calc-qty').value = state.calcQty;
    $('#calc-qty').step = state.calcMode === 'sum' ? 1 : d.step;
    $('#calc-qty').min = 0;
    const chips = state.calcMode === 'sum' ? [5, 10, 20, 50] : d.chips;
    $('#calc-quick').innerHTML = chips.map((v) => `<button type="button" data-chip="${v}">${state.calcMode === 'sum' ? v + ' р.' : (picked.unit === 'kg' ? weightLabel(v) : v + ' шт')}</button>`).join('');
    renderCalcOutput();
  }

  function renderCalcOutput() {
    const picked = state.calcProductId ? byId.get(state.calcProductId) : null;
    if (!picked) return;
    const res = calcCompute(picked, state.calcQty, state.calcMode);
    $('#calc-formula').innerHTML = res.formula + (res.extra ? `<div class="calc-extra">${esc(res.extra)}</div>` : '');
    const totalEl = $('#calc-total');
    if (state.calcMode === 'sum' && res.valid) {
      totalEl.previousElementSibling.textContent = 'Получится';
      totalEl.textContent = res.big;
    } else {
      totalEl.previousElementSibling.textContent = 'Итого';
      totalEl.textContent = res.valid ? money(res.total) : '0,00 р.';
    }
    const extra = $('#calc-extra');
    if (state.calcMode !== 'sum' && res.valid) {
      let t = '';
      if (picked.oldPrice && picked.oldPrice > picked.price) t = `Старая цена: ${money(picked.oldPrice)} — экономия ${money((picked.oldPrice - picked.price) * (picked.unit === 'kg' ? state.calcQty / 1000 : Math.floor(state.calcQty)))}`;
      extra.innerHTML = t;
    } else extra.innerHTML = '';
    const addBtn = $('#calc-add-cart');
    addBtn.disabled = !(res.addQty > 0);
  }

  function bindCalcTab() {
    const input = $('#calc-product-input');
    const list = $('#calc-combo-list');
    input.addEventListener('focus', () => renderCalcCombo(input.value));
    input.addEventListener('input', () => renderCalcCombo(input.value));
    list.addEventListener('mousedown', (e) => {
      const opt = e.target.closest('[data-pick]'); if (!opt) return;
      e.preventDefault();
      state.calcProductId = opt.dataset.pick; state.calcQty = null; state.calcMode = 'qty';
      input.value = ''; list.hidden = true; input.blur();
      renderCalcProduct();
    });
    document.addEventListener('click', (e) => { if (!e.target.closest('#calc-combo')) list.hidden = true; });
    $('#calc-modes').addEventListener('click', (e) => {
      const b = e.target.closest('button[data-mode]'); if (!b) return;
      const p = byId.get(state.calcProductId); if (!p) return;
      state.calcMode = b.dataset.mode;
      state.calcQty = state.calcMode === 'sum' ? (p.unit === 'kg' ? 10 : 50) : calcDefaults(p).qty;
      renderCalcProduct();
    });
    $('#calc-qty').addEventListener('input', (e) => { state.calcQty = Number(e.target.value) || 0; renderCalcOutput(); });
    $('#calc-quick').addEventListener('click', (e) => {
      const b = e.target.closest('button[data-chip]'); if (!b) return;
      state.calcQty = Number(b.dataset.chip); $('#calc-qty').value = state.calcQty; renderCalcOutput();
    });
    $('#calc-minus').addEventListener('click', () => {
      const p = byId.get(state.calcProductId); if (!p) return;
      const step = state.calcMode === 'sum' ? 1 : calcDefaults(p).step;
      state.calcQty = Math.max(0, (state.calcQty || 0) - step); $('#calc-qty').value = state.calcQty; renderCalcOutput();
    });
    $('#calc-plus').addEventListener('click', () => {
      const p = byId.get(state.calcProductId); if (!p) return;
      const step = state.calcMode === 'sum' ? 1 : calcDefaults(p).step;
      state.calcQty = (state.calcQty || 0) + step; $('#calc-qty').value = state.calcQty; renderCalcOutput();
    });
    $('#calc-add-cart').addEventListener('click', () => {
      const p = byId.get(state.calcProductId); if (!p) return;
      const res = calcCompute(p, state.calcQty, state.calcMode);
      if (!(res.addQty > 0)) return;
      if (p.unit === 'pcs') { const n = Math.max(1, Math.floor(res.addQty)); addProductToCart(p.id, n); toast(`В корзине: ${p.name} — ${n} шт`, 'good'); }
      else { addProductToCart(p.id, res.addQty); toast(`В корзине: ${p.name} — ${weightLabel(res.addQty * 1000)}`, 'good'); }
    });
    // quick calc
    const qMode = state.quickMode;
    const updQuick = () => {
      const price = Number($('#quick-price').value);
      const qty = Number($('#quick-qty').value);
      const mode = state.quickMode;
      const f = $('#quick-formula'), t = $('#quick-total');
      if (!(price > 0) || !(qty > 0)) { f.textContent = 'Введи цену и количество.'; t.textContent = '0,00 р.'; return; }
      if (mode === 'pcs') {
        f.innerHTML = `${moneyShort(price)} р./шт × <b>${nf0.format(qty)} шт</b>`;
        t.textContent = money(price * qty);
      } else {
        const kg = qty / 1000;
        f.innerHTML = `${moneyShort(price)} р./кг × <b>${num3(kg)} кг</b> (${nf0.format(qty)} г)`;
        t.textContent = money(price * kg);
      }
    };
    $$('#quick-mode button').forEach((b) => b.addEventListener('click', () => {
      state.quickMode = b.dataset.mode;
      $$('#quick-mode button').forEach((x) => x.classList.toggle('active', x === b));
      if (state.quickMode === 'pcs') { $('#quick-price-label').textContent = 'Цена за штуку, р.'; $('#quick-qty-label').textContent = 'Количество, шт.'; $('#quick-qty').placeholder = '0'; }
      else { $('#quick-price-label').textContent = 'Цена за килограмм, р.'; $('#quick-qty-label').textContent = 'Вес, г'; $('#quick-qty').placeholder = 'например, 500'; }
      updQuick();
    }));
    $('#quick-price').addEventListener('input', updQuick);
    $('#quick-qty').addEventListener('input', updQuick);
    const updConv = () => {
      const price = Number($('#conv-price').value), w = Number($('#conv-weight').value);
      const el = $('#conv-result');
      if (!(price > 0) || !(w > 0)) { el.textContent = 'Укажи цену и вес упаковки — покажу цену за 100 г и за кг.'; return; }
      const perKg = price / (w / 1000), per100 = price / (w / 100);
      el.innerHTML = `Цена за кг: <b>${money(perKg)}</b> · за 100 г: <b>${money(per100)}</b>`;
    };
    $('#conv-price').addEventListener('input', updConv);
    $('#conv-weight').addEventListener('input', updConv);
  }

  // ---------- cart ----------
  function cartRowHtml(it) {
    const meta = [];
    meta.push(it.unit === 'kg' ? 'весовой' : (it.weightG ? weightLabel(it.weightG) : 'штучно'));
    if (it.couponPct) meta.push(`<span class="cr-tag coupon">купон −${it.couponPct}%</span>`);
    if (it.custom && !it.coupon) meta.push('добавлено вручную');
    if (!it.custom) {
      const p = byId.get(it.id);
      if (p && !it.couponPct && p.wasPrice && p.wasPrice > p.price + 1e-9) meta.push(`<span class="was">${moneyShort(p.wasPrice)}</span>`);
      if (p && p.promo && !it.couponPct) meta.push(`<span class="cr-tag">акция</span>`);
    }
    const isKg = it.unit === 'kg';
    const inputVal = isKg ? Math.round(it.qty * 1000) : Math.round(it.qty);
    const unitLabel = isKg ? 'г' : 'шт';
    const baseNote = (it.couponPct && it.basePrice && it.basePrice > it.price + 0.004) ? ` · обычная ${moneyShort(it.basePrice)}` : '';
    return `<div class="cart-row" data-key="${esc(it.key)}">
      <div>
        <div class="cr-name">${esc(it.name)}</div>
        <div class="cr-meta">${meta.join(' · ')}</div>
      </div>
      <div class="cr-price">${moneyShort(it.price)} р.<small>за ${isKg ? 'кг' : 'шт'}${baseNote}</small></div>
      <div class="cr-qty">
        <button class="step-btn" data-step="-1" title="Уменьшить">${icon('minus')}</button>
        <input type="number" class="num-input" data-qty-input value="${inputVal}" min="0" step="${isKg ? 50 : 1}" inputmode="decimal">
        <span class="cr-unit">${unitLabel}</span>
        <button class="step-btn" data-step="1" title="Увеличить">${icon('plus')}</button>
      </div>
      <div class="cr-sum">${money(it.price * it.qty)}</div>
      <button class="cr-del" data-del title="Удалить">${icon('trash')}</button>
    </div>`;
  }

  function renderCart() {
    const rows = $('#cart-rows');
    $('#cart-empty').hidden = state.cart.length !== 0;
    $('#cart-table').style.display = state.cart.length ? '' : 'none';
    rows.innerHTML = state.cart.map(cartRowHtml).join('');
    $('#budget-input').value = state.budget ?? '';
    updateCartTotals();
  }

  function updateCartTotals() {
    const t = cartTotals();
    $('#t-positions').textContent = t.count;
    $('#t-weight').textContent = t.weightKg > 0 ? weightLabel(t.weightKg * 1000) : '0 г';
    $('#t-sum').textContent = money(t.sum);
    const fill = $('#budget-fill'), note = $('#budget-note');
    if (state.budget && state.budget > 0) {
      const pct = clamp(t.sum / state.budget * 100, 0, 100);
      fill.style.width = pct + '%';
      fill.classList.toggle('warn', pct >= 70 && t.sum <= state.budget);
      fill.classList.toggle('over', t.sum > state.budget);
      const rest = state.budget - t.sum;
      if (rest >= 0) { note.className = 'budget-note'; note.innerHTML = `Останется <b>${money(rest)}</b> из ${money(state.budget)}`; }
      else { note.className = 'budget-note over'; note.innerHTML = `Перерасход <b>${money(-rest)}</b> · бюджет ${money(state.budget)}`; }
    } else {
      fill.style.width = '0'; fill.classList.remove('warn', 'over');
      note.className = 'budget-note'; note.textContent = 'Введи бюджет — покажу, сколько останется или не хватит.';
    }
  }

  function cartAsText() {
    const lines = ['Грошык · пр-т Октября, 26 — список покупок', ''];
    state.cart.forEach((c) => {
      const q = c.unit === 'kg' ? weightLabel(c.qty * 1000) : c.qty + ' шт';
      lines.push(`• ${c.name} — ${q} × ${moneyShort(c.price)} = ${money(c.price * c.qty)}`);
    });
    const t = cartTotals();
    lines.push('', `Итого: ${money(t.sum)} (${t.count} поз.)`);
    if (state.budget) lines.push(`Бюджет: ${money(state.budget)} · ${t.sum <= state.budget ? 'остаток ' + money(state.budget - t.sum) : 'перерасход ' + money(t.sum - state.budget)}`);
    return lines.join('\n');
  }

  function bindCart() {
    const rows = $('#cart-rows');
    rows.addEventListener('click', (e) => {
      const row = e.target.closest('.cart-row'); if (!row) return;
      const key = row.dataset.key; const it = state.cart.find((c) => c.key === key); if (!it) return;
      const del = e.target.closest('[data-del]');
      if (del) { removeCartItem(key); return; }
      const stepBtn = e.target.closest('[data-step]');
      if (stepBtn) {
        const dir = Number(stepBtn.dataset.step);
        const step = it.unit === 'kg' ? 0.1 : 1;
        if (it.unit === 'kg') {
          const grams = Math.max(0, Math.round(it.qty * 1000) + dir * 100);
          if (grams <= 0) removeCartItem(key); else setCartQty(key, grams / 1000);
        } else {
          if (it.qty + dir <= 0) removeCartItem(key); else setCartQty(key, it.qty + dir);
        }
        renderCart();
      }
    });
    rows.addEventListener('change', (e) => {
      const inp = e.target.closest('[data-qty-input]'); if (!inp) return;
      const row = inp.closest('.cart-row'); const key = row.dataset.key; const it = state.cart.find((c) => c.key === key); if (!it) return;
      const v = Number(inp.value);
      if (!Number.isFinite(v) || v <= 0) { removeCartItem(key); renderCart(); return; }
      if (it.unit === 'kg') {
        const grams = Math.max(10, Math.round(v));
        setCartQty(key, grams / 1000);
      } else setCartQty(key, Math.max(1, Math.round(v)));
      renderCart();
    });
    rows.addEventListener('keydown', (e) => { if (e.key === 'Enter' && e.target.matches('[data-qty-input]')) e.target.blur(); });

    $('#budget-input').addEventListener('input', (e) => {
      const v = Number(e.target.value);
      state.budget = (Number.isFinite(v) && v > 0) ? v : null;
      saveLS(LS.budget, state.budget);
      updateCartTotals();
    });
    $('#btn-clear-cart').addEventListener('click', () => {
      if (!state.cart.length) return;
      if (!confirm('Очистить корзину полностью?')) return;
      state.cart = []; saveCart(); afterCartChange(); toast('Корзина очищена');
    });
    $('#btn-print').addEventListener('click', () => { if (state.cart.length) window.print(); else toast('Корзина пуста', 'warn'); });
    $('#btn-copy').addEventListener('click', () => {
      if (!state.cart.length) { toast('Корзина пуста', 'warn'); return; }
      copyText(cartAsText()).then(() => toast('Список скопирован в буфер', 'good')).catch(() => toast('Не удалось скопировать', 'warn'));
    });
    $('#m-add').addEventListener('click', () => {
      const name = $('#m-name').value.trim();
      const price = Number($('#m-price').value);
      const unit = $('#m-unit').value;
      const qtyRaw = Number($('#m-qty').value);
      if (!name) { toast('Введи название позиции', 'warn'); return; }
      if (!(price >= 0) || !Number.isFinite(price)) { toast('Введи цену', 'warn'); return; }
      const qty = unit === 'kg' ? Math.max(0.005, (Number.isFinite(qtyRaw) && qtyRaw > 0 ? (qtyRaw > 50 ? qtyRaw / 1000 : qtyRaw) : 0.5)) : Math.max(1, Math.round(qtyRaw || 1));
      const key = 'custom-' + (state.customSeq++);
      state.cart.push({ key, id: null, name, brand: '', category: '', price, unit, weightG: null, packPcs: null, qty, custom: true });
      saveCart(); afterCartChange();
      $('#m-name').value = ''; $('#m-price').value = ''; $('#m-qty').value = '1';
      toast(`Добавлено: ${name}`, 'good');
    });
  }

  // ---------- menu planner ----------
  const MENU_DISHES = [
    {
      id: 'olivier', title: 'Салат «Оливье»', note: 'классический, ~6 порций',
      ings: [
        { key: 'potato', name: 'Картофель', amount: 500, kind: 'g', kw: ['картофель'], ex: ['фри', 'чипс', 'пюре', 'снэк', 'снеки', 'соломка', 'крахмал', 'д/жарки', 'хашбраун', 'зразы', 'драник'] },
        { key: 'carrot', name: 'Морковь', amount: 200, kind: 'g', kw: ['морковь'], ex: ['корейск', 'пикант', 'салат', 'соус', 'сок', 'пюре', 'заморож', 'бланш', 'свёкл', 'капуст'] },
        { key: 'sausage-boiled', name: 'Колбаса варёная', amount: 300, kind: 'g', kw: ['колбаса вар', 'кол.вар'], ex: ['сырокопч', 'полукопч', 'с/к', 'п/к', 'салями', 'копч', 'ливерн', 'кровян', 'намазка', 'сосиск'] },
        { key: 'eggs', name: 'Яйца куриные', amount: 4, kind: 'pcs', kw: ['яйцо', 'яйца'], ex: ['перепел', 'бисер', 'майонез'] },
        { key: 'pickles', name: 'Огурцы солёные', amount: 200, kind: 'g', kw: ['огурцы солен', 'огурцы солён', 'огурцы марин', 'огурцы марин', 'корнишон', 'огурцы "сваё" (с хрустом'], ex: ['свежие'] },
        { key: 'peas', name: 'Горошек зелёный', amount: 200, kind: 'g', kw: ['горошек зел', 'горошек кон', 'горошек молод', 'горошек мозг'], ex: ['перец', 'душист', 'черн', 'чипс', 'приправ'] },
        { key: 'mayo', name: 'Майонез', amount: 150, kind: 'g', kw: ['майонез'], ex: ['оливк', 'легк'] },
        { key: 'onion', name: 'Лук репчатый', amount: 50, kind: 'g', kw: ['лук репчатый'], ex: ['порей', 'зелен', 'шалот', 'зелён'] }
      ]
    },
    {
      id: 'shuba', title: 'Сельдь под шубой', note: 'слоями, ~6 порций',
      ings: [
        { key: 'herring', name: 'Сельдь', amount: 300, kind: 'g', kw: ['сельдь', 'филе сельди', 'селёдка'], ex: ['шпрот', 'пряная', 'маринован', 'сельдерей', 'икра'] },
        { key: 'potato', name: 'Картофель', amount: 400, kind: 'g', kw: ['картофель'], ex: ['фри', 'чипс', 'пюре', 'снэк', 'снеки', 'соломка', 'крахмал', 'д/жарки', 'хашбраун', 'зразы', 'драник'] },
        { key: 'carrot', name: 'Морковь', amount: 200, kind: 'g', kw: ['морковь'], ex: ['корейск', 'пикант', 'салат', 'соус', 'сок', 'пюре', 'заморож', 'бланш', 'свёкл', 'капуст'] },
        { key: 'beet', name: 'Свёкла', amount: 400, kind: 'g', kw: ['свекла', 'свёкла'], ex: ['сок', 'салат', 'икра', 'стерилиз', 'марин', 'хрен'] },
        { key: 'onion', name: 'Лук репчатый', amount: 60, kind: 'g', kw: ['лук репчатый'], ex: ['порей', 'зелен', 'шалот', 'зелён'] },
        { key: 'eggs', name: 'Яйца куриные', amount: 2, kind: 'pcs', kw: ['яйцо', 'яйца'], ex: ['перепел', 'бисер', 'майонез'] },
        { key: 'mayo', name: 'Майонез', amount: 200, kind: 'g', kw: ['майонез'], ex: ['оливк', 'легк'] }
      ]
    },
    {
      id: 'cuts', title: 'Мясная нарезка', note: 'к столу',
      ings: [
        { key: 'sausage-smoked', name: 'Колбаса сырокопчёная', amount: 200, kind: 'g', kw: ['колбаса с/к', 'колб.с/к', 'колб с/к', 'колбаса ск', 'колбас вк', 'сервелат', 'салями', 'полукопч', 'колбаса п/к'], ex: ['мак.изд', 'рожки', 'макарон', 'филе сельди', 'рыба', 'с/кр', 'салат', 'пицц', 'чипс', 'сухар', 'сэндвич', 'круас', 'бекон', 'намазка'] },
        { key: 'cheese', name: 'Сыр твёрдый', amount: 250, kind: 'g', kw: ['сыр'], ex: ['плавлен', 'плавл', 'твор', 'глазир', 'колбас', 'колб', 'кол.вар', 'сырок', 'сметан', 'спред', 'соус', 'чипс', 'слойк', 'крем', 'маскарпоне', 'моцарел', 'рикотт', 'бри ', 'камамбер', 'фета', 'брынза', 'сулугуни', 'адыгейск', 'мягк', 'слайс', 'к чаю', 'плав', 'свеза', 'президент', 'bonfesto', 'с сыр', 'сырн', 'в сыр', 'со вкусом', 'салат', 'пицц', 'сэндвич', 'круас', 'булоч', 'печень', 'крекер', 'чипс'] },
        { key: 'olives', name: 'Маслины / оливки', amount: 150, kind: 'g', kw: ['маслины', 'оливки'], ex: ['масло', 'майонез', 'салат', 'чипс', 'паста'] }
      ]
    },
    {
      id: 'chicken', title: 'Курица запечённая', note: 'горячее, на противне',
      ings: [
        { key: 'chicken', name: 'Курица (тушка)', amount: 1500, kind: 'g', kw: ['тушка кв', 'тушка цып', 'цыпленок-таба', 'полутушк', 'тушка кури', 'тушка цыпл', 'тушка бройлер', 'курица', 'цыпленок', 'бройлер'], ex: ['утк', 'кальмар', 'рыба', 'хек', 'желе', 'салат', 'лапш', 'бульон', 'приправ', 'смесь', 'пюре', 'конс', 'фарш', 'филе', 'крыл', 'окороч', 'голен', 'бедр', 'груд', 'палочк', 'наггет', 'печен', 'желуд', 'сердечк', 'супов', 'рублен', 'шашлык', 'рулька', 'ножк', 'спинка', 'котлет'] },
        { key: 'garlic', name: 'Чеснок', amount: 30, kind: 'g', kw: ['чеснок'], ex: ['соус', 'сушен', 'порошок', 'маринован', 'кетчуп', 'смесь', 'гренк', 'рулька', 'колбас', 'прод'] },
        { key: 'salt', name: 'Соль', amount: 5, kind: 'g', kw: ['соль'], ex: ['ванн', 'морск', 'чипс', 'палочк', 'семечк', 'напиток', 'попкорн', 'орех', 'ядра', 'прян', 'котлет', 'фасол'] }
      ]
    },
    {
      id: 'veggies', title: 'Овощная нарезка', note: 'свежие овощи',
      ings: [
        { key: 'tomato', name: 'Помидоры', amount: 400, kind: 'g', kw: ['томат', 'помидор'], ex: ['черри', 'паст', 'кетчуп', 'сок', 'консерв', 'солен', 'солён', 'маринован', 'соус', 'чипс', 'хлебц', 'кускус', 'с/с', 'очищ', 'резан', 'паприк', 'краб', 'снек', 'автомат'] },
        { key: 'cucumber', name: 'Огурцы свежие', amount: 400, kind: 'g', kw: ['огурец', 'огурцы'], ex: ['солен', 'солён', 'марин', 'консерв', 'корнишон', 'green ray', 'сэндвич', 'маска', 'с хрустом', 'стерилиз', 'по-корейск', 'по-китайск', 'соус'] },
        { key: 'pepper', name: 'Перец болгарский', amount: 300, kind: 'g', kw: ['перец красный', 'перец сладкий', 'перец болгарский'], ex: ['молот', 'чипс', 'халапеньо', 'марин', 'сухарик', 'паприк', 'оливк', 'брускет', 'минтай', 'соус', 'горош', 'душист', 'черн'] }
      ]
    },
    {
      id: 'drinks', title: 'Напитки', note: 'безалкогольные',
      ings: [
        { key: 'water', name: 'Вода питьевая', amount: 2, kind: 'l', kw: ['вода "сваё"', 'вода "свае"', 'вода "бонаква"', 'вода питьевая', 'вода "святой источник"'], ex: ['минеральн', 'мин.', 'лечебн', 'леч', 'сильн', 'ст/б'] },
        { key: 'juice', name: 'Сок', amount: 2, kind: 'l', kw: ['сок'], ex: ['нектар', 'напит', 'морс', 'смузи', 'желе', 'десерт', 'майонез', 'салат', 'соус', 'уксус', 'концентрат', 'кусок', 'сокол', 'волосок', 'песок', 'сочный'] },
        { key: 'lemonade', name: 'Лимонад', amount: 2, kind: 'l', kw: ['лимонад', 'тархун', 'дюшес', 'буратино', 'кола ', 'пепси', 'спрайт', 'фанта', 'напиток газ', 'напиток сильн', 'сильногазир'], ex: ['гель', 'конфет', 'салат', 'йогурт', 'жвачк', 'шоколад', 'коктейл', 'сырок', 'мюсли', 'попкорн', 'вафл', 'рулет', 'набор', 'чипс', 'сок', 'десерт', 'желе', 'пюре', 'сироп', 'концентрат'] }
      ]
    },
    {
      id: 'sweet', title: 'Десерт и фрукты', note: 'сладкий стол',
      ings: [
        { key: 'cake', name: 'Торт', amount: 1000, kind: 'g', kw: ['торт'], ex: ['конфет', 'рафаэлло', 'пирожн', 'мерси', 'тортиль', 'тортел'] },
        { key: 'mandarin', name: 'Мандарины', amount: 1000, kind: 'g', kw: ['мандарин'], ex: ['напиток', 'квас', 'гель', 'мыло', 'сок', 'конфет', 'лимон', 'сироп', 'желе', 'пюре', 'чай', 'набор'] },
        { key: 'candy', name: 'Конфеты', amount: 400, kind: 'g', kw: ['конфеты', 'конфета'], ex: ['торт', 'ассорти', 'набор', 'подарочн', 'коробк', 'рафаэлло', 'мерси'] }
      ]
    },
    {
      id: 'bread', title: 'Хлеб', note: 'к столу',
      ings: [
        { key: 'bread', name: 'Хлеб / батон', amount: 1, kind: 'pcs', kw: ['хлеб', 'батон', 'буханка'], ex: ['сухар', 'хлебц', 'лаваш', 'торт', 'чипс', 'гренк', 'палочк', 'сэндвич', 'водар', 'пицц', 'круас', 'дрожж', 'хлебопек', 'хлебн', 'панир'] }
      ]
    }
  ];
  const ALL_INGS = [];
  MENU_DISHES.forEach((d) => d.ings.forEach((ing) => ALL_INGS.push({ ...ing, dishId: d.id, uid: d.id + ':' + ing.key + ':' + ALL_INGS.length })));

  function ingMatches(ing, p) {
    // ищем только по названию товара: бренд («Сыродельный комбинат») и категория («соки, кофе»)
    // дают ложные срабатывания вроде «сыр» -> кефир или «сок» -> вода
    const name = p._n || (p._n = norm(p.name));
    const kws = ing.kw || [];
    let matched = false;
    for (const k of kws) { if (name.includes(norm(k))) { matched = true; break; } }
    if (!matched) return false;
    for (const x of (ing.ex || [])) { if (name.includes(norm(x))) return false; }
    return true;
  }

  function ingNeed(ing, persons) {
    const scale = persons / 6;
    if (ing.kind === 'g') return { kind: 'g', value: Math.max(1, Math.round(ing.amount * scale)) };
    if (ing.kind === 'l') return { kind: 'l', value: Math.max(0.1, Math.round(ing.amount * scale * 10) / 10) };
    return { kind: 'pcs', value: Math.max(1, Math.ceil(ing.amount * scale - 1e-9)) };
  }

  // cost to satisfy need with product p; returns null if impossible
  // цена — с учётом выгодного купона «Мой Грошык», если он есть на товар
  function ingCost(ing, need, p) {
    const price = effPrice(p);
    if (ing.kind === 'g') {
      if (p.unit === 'kg') {
        const kg = need.value / 1000;
        return { cost: price * kg, addUnit: 'kg', addQty: kg, detail: `${weightLabel(need.value)} × ${moneyShort(price)}/кг`, label: `${moneyShort(price)}/кг` };
      }
      if (p.unit === 'pcs' && p.weightG > 0) {
        const packs = Math.ceil(need.value / p.weightG - 1e-9);
        return { cost: packs * price, addUnit: 'pcs', addQty: packs, detail: `${packs} × ${weightLabel(p.weightG)}`, label: `${moneyShort(price)} за упак.` };
      }
      return null;
    }
    if (ing.kind === 'l') {
      // drinks are pcs with weightG in ml (~g); весовые — кг
      if (p.unit === 'kg') {
        const kg = need.value;
        return { cost: price * kg, addUnit: 'kg', addQty: kg, detail: `${num3(kg)} кг × ${moneyShort(price)}`, label: `${moneyShort(price)}/кг` };
      }
      if (p.unit === 'pcs') {
        const g = p.weightG || 0;
        const packs = g > 0 ? Math.ceil(need.value * 1000 / g - 1e-9) : Math.ceil(need.value);
        return { cost: packs * price, addUnit: 'pcs', addQty: packs, detail: `${packs} шт`, label: `${moneyShort(price)} / шт` };
      }
      return null;
    }
    // pieces
    if (p.unit === 'pcs') {
      const per = p.packPcs > 0 ? p.packPcs : 1;
      const packs = Math.ceil(need.value / per - 1e-9);
      return { cost: packs * price, addUnit: 'pcs', addQty: packs, detail: `${packs} × ${moneyShort(price)}`, label: `${moneyShort(price)} / ${per > 1 ? 'упак.' : 'шт'}` };
    }
    return null;
  }

  const matchCache = new Map();
  function candidatesFor(ing) {
    const cacheKey = ing.key + '|' + (ing.kw || []).join(',') + '|' + (ing.ex || []).join(',');
    if (matchCache.has(cacheKey)) return matchCache.get(cacheKey);
    const list = PRODUCTS.filter((p) => ingMatches(ing, p));
    matchCache.set(cacheKey, list);
    return list;
  }

  function pickForIngredient(ing, need) {
    const choice = state.menuChoices[ing.key];
    if (choice === '__off__') return { off: true };
    let p = null;
    if (choice) p = byId.get(choice) || null;
    if (!p) {
      const cands = candidatesFor(ing);
      let best = null;
      for (const c of cands) {
        const r = ingCost(ing, need, c);
        if (!r) continue;
        if (!best || r.cost < best.r.cost - 1e-9 || (Math.abs(r.cost - best.r.cost) <= 1e-9 && (c.popular ?? 0) < (best.c.popular ?? 0))) best = { c, r };
      }
      if (!best) return { none: true };
      p = best.c;
    }
    const r = ingCost(ing, need, p);
    if (!r) return { p, bad: true };
    return { p, r };
  }

  function menuCompute() {
    const persons = state.menuPersons;
    let total = 0;
    const plan = [];
    const agg = new Map();
    MENU_DISHES.forEach((dish) => {
      const rows = [];
      let dishSum = 0;
      dish.ings.forEach((ing) => {
        const need = ingNeed(ing, persons);
        const pick = pickForIngredient(ing, need);
        const row = { dish, ing, need, pick };
        if (pick.r) {
          // only count unique (key+amount+product) rows; same key repeated across dishes counts each time
          dishSum += pick.r.cost; total += pick.r.cost;
          const k = pick.p.id;
          const cur = agg.get(k) || { p: pick.p, kg: 0, pcs: 0, cost: 0 };
          if (pick.r.addUnit === 'kg') cur.kg += pick.r.addQty; else cur.pcs += pick.r.addQty;
          cur.cost += pick.r.cost;
          agg.set(k, cur);
        }
        rows.push(row);
      });
      plan.push({ dish, rows, sum: dishSum });
    });
    return { persons, total, plan, agg };
  }

  function renderMenu() {
    if (!DATA) { $('#menu-dishes').innerHTML = `<div class="empty"><div class="empty-title">Каталог не загружен</div></div>`; return; }
    const calc = menuCompute();
    $('#menu-persons').value = state.menuPersons;
    $('#menu-total').textContent = money(calc.total);
    const dishesEl = $('#menu-dishes');
    dishesEl.innerHTML = calc.plan.map(({ dish, rows, sum }) => {
      const rowsHtml = rows.map(({ ing, need, pick }) => {
        const needTxt = need.kind === 'g' ? weightLabel(need.value) : need.kind === 'l' ? (need.value >= 1 ? nf1.format(need.value) + ' л' : Math.round(need.value * 1000) + ' мл') : need.value + ' шт';
        const off = pick.off;
        let pickBtn = '', costHtml = '';
        if (off) {
          pickBtn = `<span class="muted" style="font-size:12px">не учитываем</span>`;
          costHtml = `<span class="ing-cost none">—</span>`;
        } else if (pick.r) {
          const p = pick.p;
          pickBtn = `<button type="button" class="ing-pick-btn matched" data-ing="${esc(dish.id)}:${esc(ing.key)}" title="${esc(p.name)} · ${esc(pick.r.detail)}">${esc(p.name)}<br><span style="color:var(--dim)">${esc(pick.r.detail)}</span></button>`;
          const buyTxt = pick.r.addUnit === 'kg' ? weightLabel(pick.r.addQty * 1000) : pick.r.addQty + ' уп.';
          costHtml = `<span class="ing-cost">${money(pick.r.cost)}<small>${esc(buyTxt)}</small></span>`;
        } else if (pick.none) {
          pickBtn = `<button type="button" class="ing-pick-btn" data-ing="${esc(dish.id)}:${esc(ing.key)}">подобрать вручную</button>`;
          costHtml = `<span class="ing-cost none">нет</span>`;
        } else {
          pickBtn = `<button type="button" class="ing-pick-btn" data-ing="${esc(dish.id)}:${esc(ing.key)}">${esc(pick.p.name)} (не подходит)</button>`;
          costHtml = `<span class="ing-cost none">—</span>`;
        }
        return `<div class="ing ${off ? 'off' : ''}">
          <div class="ing-name">${esc(ing.name)}</div>
          <div class="ing-need">${needTxt}</div>
          <div class="ing-pick">${pickBtn}</div>
          <div class="ing-cost-wrap" style="text-align:right">${costHtml}</div>
        </div>`;
      }).join('');
      // simplify: use 3-column layout by merging cost into pick cell? keep grid 4 cols from CSS (.ing-cost-wrap acts as 4th col)
      return `<div class="dish panel" data-dish="${esc(dish.id)}">
        <div class="dish-head">
          <div><div class="dish-title">${esc(dish.title)}</div><div class="dish-sub">${esc(dish.note)}</div></div>
          <div class="dish-sum">${money(sum)}</div>
        </div>
        <div class="dish-ings">${rowsHtml}</div>
      </div>`;
    }).join('');
    $('#menu-footnote').innerHTML = `Расчёт на ${state.menuPersons} чел. Весовые продукты считаются по граммовке, штучные — целыми упаковками. Клик по подобранному товару — замена или исключение ингредиента.`;
  }

  function openPicker(dishId, key) {
    const dish = MENU_DISHES.find((d) => d.id === dishId); if (!dish) return;
    const ing = dish.ings.find((i) => i.key === key); if (!ing) return;
    const need = ingNeed(ing, state.menuPersons);
    const curChoice = state.menuChoices[ing.key];
    const needTxt = need.kind === 'g' ? weightLabel(need.value) : need.kind === 'l' ? need.value + ' л' : need.value + ' шт';
    const renderList = (q) => {
      const qq = (q || '').trim();
      const scored = [];
      if (qq && GS) {
        // поиск по ключевым словам: «курица» найдёт и филе цыпл.бр., и грудку, и окорочок
        for (const x of GS.search(qq, PRODUCTS).results.slice(0, 80)) scored.push({ p: x.p, r: ingCost(ing, need, x.p) });
      } else {
        for (const p of PRODUCTS) {
          const r = ingCost(ing, need, p);
          const mt = ingMatches(ing, p);
          if (!r && !mt) continue;
          scored.push({ p, r });
        }
        scored.sort((a, b) => {
          const ac = a.r ? a.r.cost : 1e12, bc = b.r ? b.r.cost : 1e12;
          if (ac !== bc) return ac - bc;
          return (a.p.popular ?? 0) - (b.p.popular ?? 0);
        });
      }
      const list = scored.slice(0, 60);
      if (!list.length) return `<div class="combo-empty">Ничего не найдено</div>`;
      return list.map(({ p, r }) => `<div class="pick-opt ${curChoice === p.id ? 'current' : ''}" data-pick="${esc(p.id)}">
        ${p.image ? `<img src="${esc(p.image)}" alt="" loading="lazy" onerror="this.style.visibility='hidden'">` : `<div class="po-ph"></div>`}
        <div class="po-info"><div class="po-name">${esc(p.name)}</div><div class="po-meta">${esc(packText(p))}${r ? ` · нужно: ${esc(r.detail)}` : ''}</div></div>
        <div class="po-price">${moneyShort(p.price)} р.${r ? `<div style="font-size:11.5px;color:var(--good);text-align:right">итого ${moneyShort(r.cost)} р.</div>` : ''}</div>
      </div>`).join('');
    };
    openModal(`<div class="help-h">Замена: ${esc(ing.name)}</div>
      <p class="help-p">Нужно: <b style="color:var(--txt)">${needTxt}</b>. Подходящие товары отсортированы по стоимости: сверху — чем дешевле закрыть потребность.</p>
      <div class="pick-search"><div class="search-box"><svg class="ic"><use href="#i-search"/></svg><input type="search" id="pick-q" placeholder="Поиск по каталогу: курица, сыр, молоко…" autocomplete="off"></div></div>
      <div class="pick-list" id="pick-list">${renderList('')}</div>
      <div style="display:flex;gap:8px;margin-top:14px;flex-wrap:wrap">
        <button class="btn sm ghost" id="pick-auto" type="button">Автоподбор</button>
        <button class="btn sm ghost danger" id="pick-off" type="button">Не учитывать ингредиент</button>
      </div>`, true);
    const rerender = (q) => { $('#pick-list').innerHTML = renderList(q); };
    $('#pick-q').addEventListener('input', (e) => rerender(e.target.value));
    $('#pick-list').addEventListener('click', (e) => {
      const opt = e.target.closest('[data-pick]'); if (!opt) return;
      state.menuChoices[ing.key] = opt.dataset.pick; saveMenu(); closeModal(); renderMenu();
    });
    $('#pick-auto').addEventListener('click', () => { delete state.menuChoices[ing.key]; saveMenu(); closeModal(); renderMenu(); });
    $('#pick-off').addEventListener('click', () => { state.menuChoices[ing.key] = '__off__'; saveMenu(); closeModal(); renderMenu(); });
  }

  function menuToCart() {
    const calc = menuCompute();
    if (!calc.agg.size) { toast('Нечего добавлять: ингредиенты не подобраны', 'warn'); return; }
    let added = 0;
    for (const [, v] of calc.agg) {
      const p = v.p;
      const qty = p.unit === 'kg' ? v.kg : v.pcs;
      if (qty > 0) { addProductToCart(p.id, qty); added++; }
    }
    toast(`Меню добавлено в корзину: ${added} поз. на ${money(calc.total)}`, 'good');
    updateCartBadge();
  }

  function bindMenu() {
    $('#menu-persons').addEventListener('change', (e) => {
      const v = clamp(Math.round(Number(e.target.value) || 6), 2, 12);
      state.menuPersons = v; saveMenu(); renderMenu();
    });
    $('#menu-persons-minus').addEventListener('click', () => { state.menuPersons = clamp(state.menuPersons - 1, 2, 12); saveMenu(); renderMenu(); });
    $('#menu-persons-plus').addEventListener('click', () => { state.menuPersons = clamp(state.menuPersons + 1, 2, 12); saveMenu(); renderMenu(); });
    $('#menu-to-cart').addEventListener('click', menuToCart);
    $('#menu-dishes').addEventListener('click', (e) => {
      const b = e.target.closest('.ing-pick-btn'); if (!b) return;
      const [dishId, key] = b.dataset.ing.split(':');
      openPicker(dishId, key);
    });
  }

  // ---------- Копеечка и Соседи: акции, купоны, акционный каталог ----------
  const PARTNERS = (DATA && DATA.partners) || {};
  const KOP = PARTNERS.kopeechka || { promos: [], leaflet: { pages: [] } };
  const SOS = PARTNERS.sosedi || { stock: [], coupons: [], catalog: { menus: [], products: [] } };
  const partnerState = { sosType: 'all', sosOld: false, sosMenu: 'all', sosQ: '', sosPage: 1 };
  const SOS_PAGE = 36;

  function parseRuDate(s) {
    const m = /^(\d{2})\.(\d{2})\.(\d{4})$/.exec(String(s || '').trim());
    return m ? new Date(+m[3], +m[2] - 1, +m[1]) : null;
  }
  function partnerUpdatedTxt(iso) {
    const d = iso ? new Date(iso) : null;
    return d && !isNaN(d) ? d.toLocaleString('ru-RU', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' }) : '—';
  }
  function extLink(href, label = 'На сайте') {
    return `<a class="ext-link" href="${esc(href)}" target="_blank" rel="noopener">${esc(label)} ${icon('ext')}</a>`;
  }
  function promoImgHtml(src, alt = '') {
    return `<div class="ph">${icon('tag')}<span>нет фото</span></div>` + (src ? `<img src="${esc(src)}" alt="${esc(alt)}" loading="lazy" onload="this.parentElement.classList.add('has-img')" onerror="this.remove()">` : '');
  }

  // --- Копеечка
  function kopPromoCard(p, idx) {
    const d = parseRuDate(p.date);
    const arch = d && (Date.now() - d.getTime()) > 40 * 864e5;
    return `<article class="promo-card ${arch ? 'old' : ''}">
      <div class="promo-img">${promoImgHtml(p.image, p.title)}</div>
      <div class="promo-body">
        <div class="promo-badges"><span class="ptype">${arch ? 'Архив' : 'Акция'}</span>${p.date ? `<span class="promo-date">${esc(p.date)}</span>` : ''}</div>
        <h3 class="promo-title">${esc(p.title)}</h3>
        <p class="promo-text">${esc(p.short || '')}</p>
        <div class="promo-foot">
          <button class="btn sm" type="button" data-kop-open="${idx}">Подробнее</button>
          ${p.href ? extLink(p.href, 'kopeechka.by') : ''}
        </div>
      </div>
    </article>`;
  }

  function renderKopeechka() {
    if (!DATA) return;
    const leaf = KOP.leaflet || { pages: [] };
    const pages = leaf.pages || [];
    $('#kop-meta').innerHTML = `<b>Копеечка</b>акций: ${(KOP.promos || []).length} · страниц листовки: ${pages.length}<br>обновлено: ${esc(partnerUpdatedTxt(PARTNERS.updatedAt))}<br>источник: kopeechka.by/promotions`;
    $('#kop-leaflet-period').textContent = leaf.period || 'Акционная листовка с сайта Копеечки';
    $('#kop-leaflet-actions').innerHTML = leaf.pdf ? extLink(leaf.pdf, 'Открыть PDF') : '';
    const grid = $('#kop-leaflet-pages');
    if (pages.length) {
      grid.innerHTML = pages.map((src, i) => `<button class="leaflet-page" type="button" data-leaflet="${i}" title="Открыть страницу ${i + 1}"><span class="leaflet-num">стр. ${i + 1}</span><img src="${esc(src)}" alt="Листовка Копеечки, стр. ${i + 1}" loading="lazy"></button>`).join('');
    } else {
      grid.innerHTML = `<div class="empty" style="grid-column:1/-1"><div class="empty-title">Листовка не загружена</div><div class="empty-sub">Запусти update.bat — страницы PDF отрисуются автоматически (нужен пакет pymupdf).</div></div>`;
    }
    $('#kop-promos').innerHTML = (KOP.promos || []).map(kopPromoCard).join('') || `<div class="empty" style="grid-column:1/-1"><div class="empty-sub">Акций не найдено.</div></div>`;
  }

  function openLeaflet(index) {
    const pages = (KOP.leaflet && KOP.leaflet.pages) || [];
    if (!pages.length) return;
    let i = clamp(index, 0, pages.length - 1);
    const render = () => {
      openModal(`<div class="leaflet-viewer">
        <img src="${esc(pages[i])}" alt="Листовка Копеечки, стр. ${i + 1}">
        <div class="leaflet-nav">
          <button class="btn sm" id="lf-prev" type="button" ${i <= 0 ? 'disabled' : ''}>${icon('left')} Назад</button>
          <span class="ln-mid">Страница ${i + 1} из ${pages.length}</span>
          <button class="btn sm" id="lf-next" type="button" ${i >= pages.length - 1 ? 'disabled' : ''}>Вперёд ${icon('right')}</button>
        </div>
      </div>`);
      const prev = $('#lf-prev'), next = $('#lf-next');
      if (prev) prev.addEventListener('click', () => { if (i > 0) { i--; render(); } });
      if (next) next.addEventListener('click', () => { if (i < pages.length - 1) { i++; render(); } });
    };
    render();
  }

  function openPromoModal(item) {
    const imgSrc = item.image || item.img || '';
    const dateLine = [item.dates, item.date].filter(Boolean).join(' · ');
    openModal(`<div>
      <div class="help-h" style="margin-right:34px">${esc(item.title)}</div>
      ${dateLine ? `<div class="promo-date" style="margin-bottom:10px">${esc(dateLine)}</div>` : ''}
      ${imgSrc ? `<div class="promo-modal-img">${promoImgHtml(imgSrc, item.title)}</div>` : ''}
      <div class="promo-modal-text">${esc(item.text || item.short || '').replace(/\n/g, '<br>')}</div>
      ${item.href ? `<div style="margin-top:16px">${extLink(item.href, 'Открыть на сайте')}</div>` : ''}
    </div>`);
  }

  // --- Соседи
  function sosStockCard(it) {
    const color = it.typeColor && /^#[0-9a-fA-F]{3,8}$/.test(it.typeColor) ? it.typeColor : '#8d9bb0';
    return `<article class="promo-card ${it.isold ? 'old' : ''}">
      <div class="promo-img">${promoImgHtml(it.img, it.title)}</div>
      <div class="promo-body">
        <div class="promo-badges"><span class="ptype" style="background:${esc(color)}26;color:${esc(color)}">${esc(it.typeTitle || 'Акция')}</span>${it.isold ? '<span class="pill old">завершена</span>' : ''}</div>
        ${it.dates ? `<div class="promo-date" style="margin-bottom:5px">${esc(it.dates)}</div>` : ''}
        <h3 class="promo-title">${esc(it.title)}</h3>
        <p class="promo-text">${esc(it.text || '')}</p>
        <div class="promo-foot">${it.href ? extLink(it.href, 'sosedi.by') : ''}</div>
      </div>
    </article>`;
  }

  function sosCouponCard(c) {
    const img = `<div class="ph">${icon('ticket')}<span>нет фото</span></div>` + (c.img ? `<img src="${esc(c.img)}" alt="${esc(c.title)}" loading="lazy" onload="this.parentElement.classList.add('has-img')" onerror="this.remove()">` : '');
    const hasOffers = (c.offers || []).length > 0;
    const lines = (c.text || '').split('\n').filter((l) => l
      && !/^[cс]\s+\d{1,2}\s+\S+\s+\d{4}/i.test(l)
      && !(hasOffers && /^[-–—•]\s+/.test(l)));
    const text = lines.join('\n');
    const offers = (c.offers || []).length ? `<div class="sos-offers">${c.offers.map((o) => `<div class="sos-offer"><div class="sos-offer-name">${esc(o.title)}</div><div class="sos-offer-price">${esc(o.text)}</div></div>`).join('')}</div>` : '';
    return `<article class="sos-coupon ${c.isold ? 'old' : ''}">
      <div class="sos-coupon-img">${img}</div>
      <div class="sos-coupon-body">
        <div class="promo-badges"><span class="pill ${c.isold ? 'old' : 'good'}">${c.isold ? 'Завершён' : 'Активен'}</span><span class="ptype" style="background:rgba(9,130,229,.16);color:#6cb4ff">Купоны</span></div>
        <h3 class="sos-coupon-title">${esc(c.title)}</h3>
        <div class="sos-coupon-dates">${esc(c.dates || '')}${c.before ? ' · ' + esc(c.before) : ''}</div>
        ${offers}
        <div class="sos-coupon-text">${esc(text).replace(/\n/g, '<br>')}</div>
        <div class="sos-coupon-actions">
          ${c.btnText && c.btnLink ? `<a class="btn violet" href="${esc(c.btnLink)}" target="_blank" rel="noopener">${esc(c.btnText)}</a>` : ''}
          ${c.href ? extLink(c.href, 'sosedi.by') : ''}
        </div>
      </div>
    </article>`;
  }

  function renderSosedi() {
    if (!DATA) return;
    const stock = SOS.stock || [];
    const coupons = SOS.coupons || [];
    const actStock = stock.filter((x) => !x.isold && x.type !== 'kupony').length;
    const actCoupons = coupons.filter((c) => !c.isold).length;
    $('#sos-meta').innerHTML = `<b>Соседи</b>акций: ${actStock} · активных купонов: ${actCoupons}<br>товаров в акц. каталоге: ${((SOS.catalog && SOS.catalog.products) || []).length}<br>обновлено: ${esc(partnerUpdatedTxt(PARTNERS.updatedAt))} · sosedi.by`;
    $('#sos-coupons').innerHTML = coupons.map(sosCouponCard).join('') || `<div class="empty"><div class="empty-sub">Купонов не найдено.</div></div>`;
    // акции
    const items = stock.filter((x) => x.type !== 'kupony');
    const avail = items.filter((x) => partnerState.sosOld || !x.isold);
    const types = [{ id: 'all', title: 'Все' }];
    avail.forEach((x) => {
      if (!types.find((t) => t.id === x.type)) types.push({ id: x.type, title: x.typeTitle || 'Акция' });
    });
    if (partnerState.sosType !== 'all' && !types.find((t) => t.id === partnerState.sosType)) partnerState.sosType = 'all';
    $('#sos-stock-filter').innerHTML = types.map((t) => {
      const cnt = avail.filter((x) => t.id === 'all' || x.type === t.id).length;
      return `<button class="fchip ${partnerState.sosType === t.id ? 'active' : ''}" type="button" data-stype="${esc(t.id)}">${esc(t.title)}<span class="fc-cnt">${cnt}</span></button>`;
    }).join('');
    const list = avail.filter((x) => partnerState.sosType === 'all' || x.type === partnerState.sosType);
    list.sort((a, b) => Number(a.isold) - Number(b.isold));
    $('#sos-stock').innerHTML = list.map(sosStockCard).join('') || `<div class="empty" style="grid-column:1/-1"><div class="empty-sub">Акций не найдено.</div></div>`;
    $('#sos-show-old').checked = partnerState.sosOld;
    renderSosCatalog();
  }

  // --- Соседи: акционный каталог
  function sosCatalogFiltered() {
    const prods = (SOS.catalog && SOS.catalog.products) || [];
    const q = norm(partnerState.sosQ);
    const toks = q ? q.split(' ').filter(Boolean) : [];
    return prods.filter((p) => {
      if (partnerState.sosMenu !== 'all' && p.menu !== partnerState.sosMenu) return false;
      if (toks.length) {
        const t = norm(p.title + ' ' + (p.menuTitle || ''));
        return toks.every((x) => t.includes(x));
      }
      return true;
    });
  }
  function sosProductCard(p) {
    const badges = [];
    if (p.sale > 0) badges.push(`<span class="sos-badge sale">−${p.sale}%</span>`);
    badges.push(`<span class="sos-badge menu">${esc(p.menuTitle || 'Акция')}</span>`);
    return `<a class="sos-card" href="${esc(p.href || '#')}" target="_blank" rel="noopener" title="${esc(p.title)} — открыть на sosedi.by">
      <div class="sos-img"><div class="ph">${icon('shop')}<span>нет фото</span></div>${p.img ? `<img src="${esc(p.img)}" alt="" loading="lazy" onload="this.parentElement.classList.add('has-img')" onerror="this.remove()">` : ''}<div class="sos-badges">${badges.join('')}</div><span class="ext-ico">${icon('ext')}</span></div>
      <div class="sos-body">
        <div class="sos-name">${esc(p.title)}</div>
        <div class="sos-price-row"><span class="sos-price">${moneyShort(p.price)}<small> р.</small></span>${p.priceBack && p.priceBack > p.price ? `<span class="sos-old">${moneyShort(p.priceBack)}</span>` : ''}</div>
        ${p.note ? `<div class="sos-note">${esc(p.note)}</div>` : ''}
      </div>
    </a>`;
  }
  function renderSosCatalog() {
    const prods = (SOS.catalog && SOS.catalog.products) || [];
    $('#sos-cat-sub').textContent = prods.length
      ? `${prods.length} товаров по акционным ценам сети «Соседи» · цены и наличие — как на sosedi.by/sales (листовка с 23 декабря по 5 января)`
      : 'Акционный каталог не загружен';
    const menus = (SOS.catalog && SOS.catalog.menus) || [];
    const counts = {};
    prods.forEach((p) => { counts[p.menu] = (counts[p.menu] || 0) + 1; });
    $('#sos-cat-menus').innerHTML = menus.map((m) => `<button class="fchip ${partnerState.sosMenu === m.id ? 'active' : ''}" type="button" data-smenu="${esc(m.id)}">${esc(m.title)}<span class="fc-cnt">${m.id === 'all' ? prods.length : (counts[m.id] || 0)}</span></button>`).join('');
    const list = sosCatalogFiltered();
    const shown = list.slice(0, partnerState.sosPage * SOS_PAGE);
    $('#sos-cat-count').textContent = list.length ? `Показано: ${shown.length} из ${list.length}` : '';
    $('#sos-cat-grid').innerHTML = shown.map(sosProductCard).join('');
    $('#sos-cat-empty').hidden = list.length !== 0;
    $('#sos-cat-more-wrap').hidden = shown.length >= list.length;
    if (shown.length < list.length) $('#sos-cat-more').textContent = `Показать ещё ${Math.min(SOS_PAGE, list.length - shown.length)}`;
  }

  function bindPartners() {
    $('#kop-leaflet-pages').addEventListener('click', (e) => {
      const b = e.target.closest('[data-leaflet]');
      if (b) openLeaflet(Number(b.dataset.leaflet));
    });
    $('#kop-promos').addEventListener('click', (e) => {
      const b = e.target.closest('[data-kop-open]');
      if (!b) return;
      const p = (KOP.promos || [])[Number(b.dataset.kopOpen)];
      if (p) openPromoModal(p);
    });
    $('#sos-stock-filter').addEventListener('click', (e) => {
      const b = e.target.closest('[data-stype]');
      if (!b) return;
      partnerState.sosType = b.dataset.stype;
      renderSosedi();
    });
    $('#sos-show-old').addEventListener('change', (e) => {
      partnerState.sosOld = e.target.checked;
      renderSosedi();
    });
    $('#sos-cat-menus').addEventListener('click', (e) => {
      const b = e.target.closest('[data-smenu]');
      if (!b) return;
      partnerState.sosMenu = b.dataset.smenu;
      partnerState.sosPage = 1;
      renderSosCatalog();
    });
    $('#sos-cat-q').addEventListener('input', debounce(() => {
      partnerState.sosQ = $('#sos-cat-q').value;
      partnerState.sosPage = 1;
      renderSosCatalog();
    }, 110));
    $('#sos-cat-more').addEventListener('click', () => { partnerState.sosPage++; renderSosCatalog(); });
  }

  // ---------- купоны: раздел сайта ----------
  function couponCardHtml(c) {
    const p = c.productId ? byId.get(c.productId) : null;
    const eff = p ? Math.min(p.price, c.price) : c.price;
    const pct = couponPct(c);
    const inCart = p ? state.cart.find((x) => x.key === p.id && !x.custom) : state.cart.find((x) => x.key === 'coupon-' + c.id);
    let note, noteCls = '';
    if (p) {
      if (p.price > c.price + 0.004) {
        note = `В каталоге приложения сейчас ${money(p.price)} — по купону дешевле на ${money(p.price - c.price)} · товар в каталоге: «${p.name}»`;
        noteCls = 'good';
      } else {
        note = `В каталоге приложения уже дешевле: ${money(p.price)} — купон не нужен, в корзину пойдёт цена каталога.`;
        noteCls = 'warn';
      }
    } else {
      note = 'Этой позиции сейчас нет в каталоге приложения — название, вес и цена взяты со страницы купонов.';
    }
    const img = `<div class="ph">${icon('ticket')}<span>нет фото</span></div>` + (c.image ? `<img src="${esc(c.image)}" alt="" loading="lazy" onload="this.parentElement.classList.add('has-img')" onerror="this.remove()">` : '');
    const oldPrice = (c.oldPrice && c.oldPrice > eff + 0.004) ? `<span class="coupon-old">${moneyShort(c.oldPrice)}</span>` : '';
    const weight = c.weightG && (p ? !p.weightG : true) ? ` · ${weightLabel(c.weightG)}` : '';
    const addLabel = inCart ? `В корзине · ${qtyText(inCart.unit, inCart.qty)}` : 'В корзину по купону';
    return `<article class="coupon-card panel" data-coupon="${esc(c.id)}">
      <div class="coupon-img">${img}<div class="coupon-disc">−${pct}%</div></div>
      <div class="coupon-body">
        <div class="coupon-title" title="${esc(c.title)}">${esc(c.title)}</div>
        <div class="coupon-codes">Артикул: ${esc((c.codes || []).join(', '))}${weight}</div>
        <div class="coupon-prices"><span class="coupon-price">${moneyShort(eff)} <small>р.</small></span>${oldPrice}<span class="coupon-per">по купону</span></div>
        <div class="coupon-note ${noteCls}">${esc(note)}</div>
        <div class="coupon-actions">
          <button class="btn violet" type="button" data-cp-add="${esc(c.id)}">${esc(addLabel)}</button>
          ${p ? `<button class="btn ghost" type="button" data-cp-open="${esc(p.id)}" title="Открыть карточку товара">Подробнее</button>` : ''}
        </div>
      </div>
    </article>`;
  }

  function renderCoupons() {
    const grid = $('#coupon-grid');
    if (!grid) return;
    const items = DATA ? COUPONS : [];
    const badge = $('#coupon-badge');
    if (badge) { badge.hidden = items.length === 0; badge.textContent = items.length; }
    $('#coupons-empty').hidden = items.length !== 0;
    grid.hidden = items.length === 0;
    const blk = COUPONS_BLOCK || {};
    const upd = blk.updatedAt ? new Date(blk.updatedAt) : null;
    const updTxt = upd && !isNaN(upd) ? upd.toLocaleString('ru-RU', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' }) : '—';
    $('#coupons-period').textContent = blk.period
      ? `${blk.period}  (формулировка со страницы groshyk.by/coupon)`
      : 'Период акции на странице купонов не указан';
    const useful = items.filter((c) => { const p = c.productId ? byId.get(c.productId) : null; return !p || p.price > c.price + 0.004; }).length;
    $('#coupons-meta').innerHTML = `<b>${items.length} ${plural(items.length, 'купон', 'купона', 'купонов')}</b>из них выгодных сейчас: ${useful}<br>обновлено: ${esc(updTxt)}<br>источник: groshyk.by/coupon`;
    grid.innerHTML = items.map(couponCardHtml).join('');
  }

  function addCouponToCart(c) {
    const p = c.productId ? byId.get(c.productId) : null;
    if (p) {
      const q = defaultQty(p);
      addProductToCart(p.id, q);
      toast(`Купон −${couponPct(c)}%: ${p.name} — ${qtyText(p.unit, q)} по ${money(effPrice(p))}`, 'good');
      return;
    }
    const key = 'coupon-' + c.id;
    const ex = state.cart.find((x) => x.key === key);
    if (ex) ex.qty = roundQty('pcs', ex.qty + 1);
    else state.cart.push({ key, id: null, name: c.title, brand: 'Купон «Мой Грошык»', category: '', price: c.price, basePrice: c.oldPrice || null, couponPct: couponPct(c), unit: 'pcs', weightG: c.weightG || null, packPcs: null, qty: 1, custom: true, coupon: true, couponId: c.id });
    saveCart(); afterCartChange();
    toast(`Купон −${couponPct(c)}%: ${c.title} — 1 шт по ${money(c.price)}`, 'good');
  }

  function bindCoupons() {
    const grid = $('#coupon-grid');
    if (!grid) return;
    grid.addEventListener('click', (e) => {
      const add = e.target.closest('[data-cp-add]');
      if (add) {
        const c = COUPONS.find((x) => x.id === add.dataset.cpAdd);
        if (c) addCouponToCart(c);
        return;
      }
      const open = e.target.closest('[data-cp-open]');
      if (open) openProductModal(open.dataset.cpOpen, false);
    });
  }

  // ---------- help modal & status ----------
  function openHelp() {
    const gen = META.generatedAt ? new Date(META.generatedAt) : null;
    const genTxt = gen && !isNaN(gen) ? gen.toLocaleString('ru-RU', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' }) : '—';
    const st = LIVE.status;
    const site = (st && st.siteUrl) || 'https://vittpikun-cloud.github.io/';
    const pubTxt = st && st.publishedAt ? new Date(st.publishedAt).toLocaleString('ru-RU', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' }) : null;
    openModal(`<div class="help-h">Как обновляются данные</div>
      <p class="help-p">Сайт опубликован на GitHub Pages: <a href="${esc(site)}" target="_blank" rel="noopener" style="color:var(--accent-2)">${esc(site.replace(/^https?:\/\//, ''))}</a> — открывается с телефона и любого ПК в любое время, даже когда этот компьютер выключен.${pubTxt ? ` Последняя публикация: <b style="color:var(--txt)">${esc(pubTxt)}</b>.` : ''}</p>
      <p class="help-p">Каталог в файле <b style="color:var(--txt)">data/catalog.js</b>: данные от <b style="color:var(--txt)">${genTxt}</b>${META.count ? ` · товаров: ${nf0.format(META.count)}` : ''}. Цены обновляются автоматически: GitHub Actions в облаке каждые 4 часа синкает данные и публикует сайт (даже без ПК); Планировщик Windows на этом ПК тоже обновляет данные и запускает облачную сборку при входе и каждые 4 часа. Пока ПК выключен, сайт показывает последние опубликованные данные.</p>
      <ol class="help-steps">
        <li><b>Обновить вручную сейчас:</b> двойной клик по <b>publish.bat</b> в папке сайта (синк + запуск облачной публикации), либо запусти <b>start_server.bat</b> и нажми круглую кнопку ⟳ в шапке сайта на этом ПК. Через ~4 минуты обновление будет на сайте.</li>
        <li><b>Только скачать свежие данные локально:</b> <b>update.bat</b> (обновляет файлы на ПК; сайт в облаке обновится по расписанию или через <b>publish.bat</b>).</li>
        <li>Если сайт открыт в браузере, он сам предложит обновиться, когда появится новая публикация.</li>
      </ol>
      <div class="help-code">publish.bat          синк + запуск облачной сборки (GitHub Actions)
start_server.bat     локальный сервер + кнопка «Обновить сейчас»
python tools\\sync.py --partners   только акции Копеечки и Соседей (~30 c)</div>
      <p class="help-p">Страницы листовки Копеечки перерисовываются из PDF, если установлен пакет <b style="color:var(--txt)">pymupdf</b>; без него остаётся ссылка на PDF. Доступы к GitHub/Cloudflare хранятся только в секретах репозитория и в <b style="color:var(--txt)">tools/publish_config.json</b> на этом ПК и в сайт не попадают.</p>
      <p class="help-p" style="margin-bottom:0">Источники: приложение «Мой Грошык» (by.groshik.app), магазин «Грошык», Гомель, пр-т Октября, 26; купоны — groshyk.by/coupon; Копеечка — kopeechka.by/promotions; Соседи — sosedi.by. Цены справочные: на кассе и на весовых товарах возможны отличия.</p>`, true);
  }

  // ---------- статус публикации, автообновление, локальный сервер ----------
  const LIVE = {
    status: null,        // data/status.json с сайта (что сейчас опубликовано)
    seenVersion: null,
    updateReady: false,
    local: false,        // сайт открыт с локального сервера (есть /api/status)
    busy: false,         // на локальном сервере идёт синк/публикация
    watching: false,
    lastLocal: null,
  };
  function fmtShort(iso) {
    const d = iso ? new Date(iso) : null;
    return d && !isNaN(d) ? d.toLocaleString('ru-RU', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' }) : '';
  }
  function renderFooter() {
    const st = LIVE.status;
    const pubTxt = st && st.publishedAt ? ' · опубликовано ' + fmtShort(st.publishedAt) : '';
    $('#footer-text').textContent = `Каталог «Грошык» (${META.store ? META.store.address || META.store.title || '' : 'пр-т Октября, 26'}) · источник: ${META.source || 'приложение «Мой Грошык»'}${pubTxt}`;
  }
  function renderStatus() {
    const el = $('#data-status-text');
    if (!DATA) { el.textContent = 'Нет данных'; return; }
    const gen = META.generatedAt ? new Date(META.generatedAt) : null;
    if (gen && !isNaN(gen)) {
      el.textContent = `Каталог от ${gen.toLocaleString('ru-RU', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' })} · ${nf0.format(PRODUCTS.length)} тов.`;
      const hours = (Date.now() - gen.getTime()) / 36e5;
      $('#data-status').classList.toggle('stale', hours > 72);
      $('#data-status').title = 'Данные каталога от ' + gen.toLocaleString('ru-RU', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' });
    }
    renderFooter();
  }
  function applyPublishedStatus(st) {
    if (!st || !st.version) return;
    LIVE.status = st;
    const pub = $('#data-published');
    if (pub) {
      const t = fmtShort(st.publishedAt);
      if (t) {
        pub.hidden = false;
        pub.textContent = '· опубл. ' + t;
        try { pub.title = 'Опубликовано на Cloudflare Pages: ' + new Date(st.publishedAt).toLocaleString('ru-RU'); } catch { /* ignore */ }
      }
    }
    renderFooter();
    if (LIVE.seenVersion === null) {
      LIVE.seenVersion = st.version;
      // страница могла загрузиться со старым каталогом из кэша, пока на CDN уже новый
      if (st.syncedAt && META.generatedAt && st.syncedAt !== META.generatedAt) markUpdateReady();
      return;
    }
    if (st.version !== LIVE.seenVersion) markUpdateReady();
  }
  function markUpdateReady() {
    if (LIVE.updateReady) return;
    LIVE.updateReady = true;
    if (document.hidden) { reloadWithScroll(LIVE.status && LIVE.status.version); return; }
    const pill = $('#btn-update');
    if (pill) pill.hidden = false;
  }
  function reloadWithScroll(version) {
    try { sessionStorage.setItem('gr_reload_scroll', JSON.stringify({ y: window.scrollY, at: Date.now() })); } catch { /* ignore */ }
    // version в адресе сбрасывает кэш GitHub Pages (HTML и версионированный catalog.<v>.js), чтобы обновление применилось сразу
    try {
      const u = new URL(location.href);
      u.searchParams.set('v', String(version || Date.now()));
      location.replace(u.toString());
    } catch { location.reload(); }
  }
  async function fetchPublishedStatus() {
    try {
      const res = await fetch('data/status.json?t=' + Date.now(), { cache: 'no-store' });
      if (!res.ok) return null;
      return await res.json();
    } catch { return null; }
  }
  function startLive() {
    fetchPublishedStatus().then(applyPublishedStatus).catch(() => {});
    setInterval(async () => {
      if (LIVE.busy) return; // идёт локальное обновление — не мешаем
      const st = await fetchPublishedStatus();
      if (st) applyPublishedStatus(st);
    }, 60000);
    document.addEventListener('visibilitychange', async () => {
      if (document.hidden || LIVE.busy) return;
      const st = await fetchPublishedStatus();
      if (st) applyPublishedStatus(st);
      if (LIVE.local) pollLocalStatus();
    });
    const pill = $('#btn-update');
    if (pill) pill.addEventListener('click', () => reloadWithScroll(LIVE.status && LIVE.status.version));
    // локальный сервер (только localhost / 127.0.0.1)
    const host = location.hostname;
    if (host === 'localhost' || host === '127.0.0.1' || host === '::1') initLocalServer();
  }

  // --- локальный сервер: /api/status, /api/refresh (только этот ПК)
  async function localApi(path, opts) {
    try {
      const r = await fetch(path + (path.includes('?') ? '&' : '?') + 't=' + Date.now(), Object.assign({ cache: 'no-store' }, opts || {}));
      const j = await r.json().catch(() => null);
      return { ok: r.ok, status: r.status, data: j };
    } catch { return { ok: false, status: 0, data: null }; }
  }
  async function initLocalServer() {
    const r = await localApi('/api/status');
    if (!r.ok || !r.data || !r.data.local) return;
    LIVE.local = true;
    document.body.classList.add('has-local');
    const btn = $('#btn-refresh');
    if (btn) {
      btn.hidden = false;
      btn.title = r.data.publishConfigured
        ? 'Обновить данные и опубликовать сайт (синк ~2–3 мин, только с этого ПК)'
        : 'Обновить данные локально (публикация не настроена: нет tools/publish_config.json)';
      btn.addEventListener('click', startLocalRefresh);
    }
    applyLocalStatus(r.data);
    if (r.data.busy) watchLocalJob();
  }
  function statusText(text) { const el = $('#data-status-text'); if (el) el.textContent = text; }
  function applyLocalStatus(j) {
    LIVE.lastLocal = j;
    LIVE.busy = !!j.busy;
    const ds = $('#data-status');
    const btn = $('#btn-refresh');
    if (ds) ds.classList.toggle('working', LIVE.busy);
    if (btn) btn.classList.toggle('spinning', LIVE.busy);
    if (j.status) applyPublishedStatus(j.status);
  }
  async function startLocalRefresh() {
    if (LIVE.busy) { toast('Обновление уже идёт…'); return; }
    const r = await localApi('/api/refresh', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ mode: 'full' }) });
    if (!r.ok) {
      toast((r.data && r.data.error) || 'Не удалось запустить обновление', 'bad');
      return;
    }
    LIVE.busy = true;
    const btn = $('#btn-refresh'); if (btn) btn.classList.add('spinning');
    const ds = $('#data-status'); if (ds) ds.classList.add('working');
    statusText('Запускаю обновление…');
    watchLocalJob();
  }
  function watchLocalJob() {
    if (LIVE.watching) return;
    LIVE.watching = true;
    LIVE.busy = true;
    const t0 = Date.now();
    const tick = async () => {
      const r = await localApi('/api/status');
      if (!r.ok || !r.data) { LIVE.watching = false; LIVE.busy = false; return; }
      const j = r.data;
      applyLocalStatus(j);
      if (j.busy) {
        const secs = Math.round((Date.now() - t0) / 1000);
        const ln = (j.job && j.job.lines && j.job.lines.length) ? String(j.job.lines[j.job.lines.length - 1]).replace(/^\[\d{4}-\d\d-\d\d[^\]]*\]\s*/, '') : '';
        statusText(`Обновляю… ${secs} с${ln ? ' · ' + ln.slice(0, 46) : ''}`);
        setTimeout(tick, 1500);
        return;
      }
      LIVE.watching = false;
      LIVE.busy = false;
      const job = j.job || {};
      if (job.ok) {
        toast('Данные обновлены — перезагружаю…', 'good');
        setTimeout(() => reloadWithScroll(Date.now()), 700);
      } else {
        const log = (job.lines || []).slice(-14).join('\n');
        openModal(`<div class="help-h" style="margin-right:34px">Обновление не удалось</div>
          <p class="help-p">Синк или публикация завершились с ошибкой. Сайт продолжает работать на прошлых данных.</p>
          <pre class="job-log">${esc(log || 'Лог пуст')}</pre>
          <p class="help-p" style="margin-bottom:0">Полный лог: <b style="color:var(--txt)">tools\\server.log</b> и <b style="color:var(--txt)">tools\\auto_publish.log</b>.</p>`, true);
        renderStatus();
        const ds = $('#data-status'); if (ds) ds.classList.remove('working');
        const btn = $('#btn-refresh'); if (btn) btn.classList.remove('spinning');
      }
    };
    setTimeout(tick, 700);
  }

  // ---------- global events ----------
  function bindGlobal() {
    $('#tabs').addEventListener('click', (e) => { const t = e.target.closest('.tab'); if (t) switchView(t.dataset.view); });
    document.addEventListener('click', (e) => {
      const g = e.target.closest('[data-goto]'); if (g) switchView(g.dataset.goto);
    });
    $('#btn-help').addEventListener('click', openHelp);
    $('#modal-close').addEventListener('click', closeModal);
    $('#modal-backdrop').addEventListener('click', closeModal);
    document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !$('#modal-root').hidden) closeModal(); });

    // catalog filters
    $('#cat-tree').addEventListener('click', (e) => {
      const b = e.target.closest('[data-cat]'); if (!b) return;
      state.cat = b.dataset.cat || null; state.page = 1; renderCatalog();
    });
    const onSearch = debounce(() => { state.q = $('#search').value; state.page = 1; renderCatalog(); }, 110);
    $('#search').addEventListener('input', () => { $('#search-clear').hidden = !$('#search').value; onSearch(); });
    $('#search-clear').addEventListener('click', () => { $('#search').value = ''; state.q = ''; state.page = 1; $('#search-clear').hidden = true; renderCatalog(); $('#search').focus(); });
    $('#sort').addEventListener('change', (e) => { state.sort = e.target.value; state.page = 1; renderCatalog(); });
    $('#f-promo').addEventListener('change', (e) => { state.promoOnly = e.target.checked; state.page = 1; renderCatalog(); });
    $('#f-discount').addEventListener('change', (e) => { state.discountOnly = e.target.checked; state.page = 1; renderCatalog(); });
    $('#f-type').addEventListener('click', (e) => { const b = e.target.closest('button[data-type]'); if (!b) return; state.type = b.dataset.type; state.page = 1; renderCatalog(); });
    $('#btn-reset-filters').addEventListener('click', resetFilters);
    $('#btn-empty-reset').addEventListener('click', resetFilters);
    $('#btn-load-more').addEventListener('click', () => { state.page++; renderCatalogGridOnly(); });
    $('#active-chips').addEventListener('click', (e) => {
      const b = e.target.closest('[data-chip]'); if (!b) return;
      const k = b.dataset.chip;
      if (k === 'q') state.q = '';
      if (k === 'cat') state.cat = null;
      if (k === 'promo') state.promoOnly = false;
      if (k === 'type') state.type = 'all';
      if (k === 'disc') state.discountOnly = false;
      state.page = 1; renderCatalog();
    });

    // product grid actions
    $('#product-grid').addEventListener('click', (e) => {
      const card = e.target.closest('.card'); if (!card) return;
      const id = card.dataset.id;
      const actEl = e.target.closest('[data-act]');
      const act = actEl ? actEl.dataset.act : 'open';
      if (act === 'add') {
        const p = byId.get(id); if (!p) return;
        const ex = state.cart.find((c) => c.key === p.id && !c.custom);
        if (!ex) { addProductToCart(p.id, defaultQty(p)); toast(`${p.name} — ${qtyText(p.unit, defaultQty(p))} в корзине`, 'good'); }
        else { addProductToCart(p.id, defaultQty(p)); toast(`Ещё ${qtyText(p.unit, defaultQty(p))} · итого ${qtyText(p.unit, ex.qty)}`, 'good'); }
      } else if (act === 'calc') {
        openProductModal(id, true);
      } else {
        openProductModal(id, false);
      }
    });
  }

  // ---------- init ----------
  function init() {
    loadState();
    if (DATA && GS) GS.buildIndex(PRODUCTS);
    bindGlobal();
    bindCart();
    bindCalcTab();
    bindMenu();
    bindCoupons();
    bindPartners();
    renderStatus();
    renderStats();
    updateCartBadge();
    renderCatalog();
    renderCart();
    renderMenu();
    renderCoupons();
    renderKopeechka();
    renderSosedi();
    if (!DATA) {
      $('#menu-dishes').innerHTML = `<div class="empty"><div class="empty-title">Каталог не загружен</div><div class="empty-sub">Запусти update.bat в папке сайта.</div></div>`;
    }
    const h = (location.hash || '').replace('#', '');
    if (['catalog', 'coupons', 'kopeechka', 'sosedi', 'calc', 'cart', 'menu'].includes(h) && h !== 'catalog') switchView(h);
    // восстановить прокрутку после авто-обновления страницы
    try {
      const raw = sessionStorage.getItem('gr_reload_scroll');
      if (raw) {
        sessionStorage.removeItem('gr_reload_scroll');
        const s = JSON.parse(raw);
        if (s && Date.now() - s.at < 30000) setTimeout(() => window.scrollTo(0, s.y || 0), 60);
      }
    } catch { /* ignore */ }
    startLive();
    // expose for debugging in console
    window.__gr = { state, PRODUCTS, byId, menuCompute, COUPONS, couponFor, LIVE, applyPublishedStatus };
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
