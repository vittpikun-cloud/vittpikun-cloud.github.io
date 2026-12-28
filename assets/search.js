/*
 * Грошык · умный поиск по каталогу.
 * Умеет: морфологию (курица/курицы/куриное), словарь синонимов и сокращений каталога
 * (цыпл.бр., ц/б, бум.туал, смс, мак.изд, сл/слив...), семантические метки товаров
 * (грудка/бедро/окорочок → курица) и релевантность (мясо курицы — выше лапши с курицей).
 *
 * Работает и в браузере (window.GrSearch), и в Node (module.exports).
 */
(function (root, factory) {
  const api = factory();
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  root.GrSearch = api;
})(typeof window !== 'undefined' ? window : globalThis, function () {
  'use strict';

  function norm(s) {
    // кавычки заменяем пробелом: «Сосиски"МОЛОЧН"» -> «сосиски молочн», слова не слипаются
    return String(s || '').toLowerCase().replace(/ё/g, 'е').replace(/[«»"'`]/g, ' ').replace(/\s+/g, ' ').trim();
  }

  // ---------------------------------------------------------------- словарь
  const CHICKEN = ['куриц', 'курин', 'цыпл', 'ц/б', 'цб', 'ц-б', 'цбр', 'ц/бр', 'цып-бр', 'цып.бр', 'цып.-бр', 'бройлер'];
  const MEAT_PARTS = ['мяс', 'мясо', 'мясн', 'филе', 'грудк', 'окороч', 'бедр', 'голен', 'крыл', 'тушк', 'фарш', 'вырезк', 'корейк', 'лопатк', 'антрекот', 'гуляш', 'ошеек', 'рульк', 'грудинк', 'ребр', 'стейк', 'шашлык', 'ножк', 'плечев'];

  // ключ — основа слова (после отсечения окончания), значение — дополнительные основы
  const DICT = {};
  const add = (keys, alts) => { keys.forEach((k) => { DICT[k] = (DICT[k] || []).concat(alts); }); };

  add(CHICKEN, CHICKEN);
  add(['курица', 'куриное', 'куриный', 'куриная', 'куриные', 'курицу', 'курицы', 'курицей', 'курин', 'куриц', 'цыпленок', 'цыпленка', 'цыплята', 'цыплят', 'бройлер', 'бройлера'], CHICKEN);
  add(['мясо', 'мяса', 'мясом', 'мясе', 'мясн'], MEAT_PARTS);
  add(['рыба', 'рыбы', 'рыбу', 'рыбе', 'рыбой', 'рыбн'], ['рыб', 'рыбн', 'рыба', 'рыбы', 'рыбу', 'рыбе', 'морепродукт', 'морепрод']);
  add(['вода', 'воды', 'воду', 'воде', 'водой'], ['вода', 'воды', 'водой', 'воде', 'воду', 'водичк', 'минеральн', 'питьев']);
  add(['яйц', 'яйца', 'яйцо', 'яиц', 'яйцам'], ['яйц', 'яиц', 'яичн']);
  add(['картошк', 'картофел', 'картошка', 'картофель', 'картохи'], ['картофел', 'картошк', 'картох']);
  add(['помидор', 'томат', 'помидоры', 'томаты'], ['помидор', 'томат']);
  add(['огурец', 'огурц', 'огурцы', 'огурцов'], ['огурец', 'огурц', 'огурчик']);
  add(['свекл', 'свекла', 'буряк'], ['свекл', 'буряк']);
  add(['морков', 'морковь', 'морковк'], ['морков', 'морковк', 'морковн']);
  add(['макарон', 'макароны', 'спагетт', 'рожк'], ['макарон', 'мак.изд', 'мак. изд', 'спагетт', 'рожк', 'вермишел', 'лапш', 'пенн', 'фузилл', 'ракушк', 'бантик', 'тальятел', 'каннеллон', 'тортильон', 'феттучин', 'орзо']);
  add(['круп', 'крупа', 'крупы'], ['круп', 'рис', 'гречк', 'гречнев', 'греча', 'пшен', 'перлов', 'овсян', 'геркулес', 'манн', 'булгур', 'кускус', 'ячн', 'ячка', 'киноа', 'полб', 'толокн', 'хлопья']);
  add(['гречк', 'гречка', 'гречу'], ['гречк', 'гречнев', 'греча']);
  add(['хлеб', 'хлеба'], ['хлеб', 'батон', 'буханк', 'каравай', 'лаваш', 'багет', 'чиабатт', 'тостов']);
  add(['колбас', 'колбаса', 'колбасы'], ['колбас', 'колб', 'сосиск', 'сардельк', 'ветчин']);
  add(['сосиск', 'сосиски', 'сардельк'], ['сосиск', 'сардельк']);
  add(['пельмен', 'пельмени'], ['пельмен', 'хинкали', 'манты', 'равиоли', 'колдун']);
  add(['котлет', 'котлета', 'котлеты'], ['котлет', 'биточк', 'шницел', 'тефтел', 'фрикадел']);
  add(['творог', 'творога'], ['творог', 'творож']);
  add(['сливочн', 'сливочное', 'сливочный'], ['сливочн', 'сл/слив', 'сл/сл', 'сл/cл', 'сл/сл.', 'сл слив', 'сл.слив']);
  add(['растительн', 'растительное'], ['растительн', 'подсолнечн', 'подсолн', 'рапсов', 'кукурузн', 'соев']);
  add(['подсолнечн', 'подсолнечное'], ['подсолнечн', 'подсолн']);
  add(['оливков', 'оливковое'], ['оливков', 'оливк']);
  add(['туалетн', 'туалетная'], ['туалетн', 'туал.', 'туал ']);
  add(['бумаг', 'бумага'], ['бумаг', 'бум.']);
  add(['стиральн', 'стиральный'], ['стиральн', 'стир', 'смс', 'стирк']);
  add(['чай', 'чая', 'чаю', 'чае'], ['чай', 'чае']);
  add(['кофе'], ['кофе', 'коф.', 'кофейн']);
  add(['соли', 'солью'], ['соль', 'соли', 'солью']);
  add(['муки', 'мука'], ['мука', 'муки', 'муке', 'муку', 'мучной']);
  add(['пиво', 'пива'], ['пиво', 'пивн', 'пива']);
  add(['вино', 'вина'], ['вино', 'винн', 'вина']);
  add(['кош', 'кошка', 'кошки', 'кошек', 'котам', 'котов', 'кот'], ['кош', 'кошач', 'котика', 'котик']);
  add(['собак', 'собака', 'собаки', 'собаке'], ['собак', 'собач']);
  add(['селедк', 'селедка', 'селедки', 'селедочк'], ['сельдь', 'селед', 'селедоч']);
  add(['сельдь', 'сельди', 'сельдью'], ['селед', 'селедоч']);
  add(['сгущенк', 'сгущенка', 'сгущенное', 'сгущенный', 'сгущенн'], ['сгущ', 'сгущен', 'сгущенн']);
  add(['молоко', 'молочко'], ['молок', 'мол.']);

  const STOP = new Set(['для', 'и', 'в', 'во', 'с', 'со', 'на', 'из', 'под', 'без', 'к', 'ко', 'по', 'от', 'до', 'не', 'а', 'или', 'же', 'ли', 'о', 'об', 'про', 'у', 'за', 'над', 'что', 'как']);
  const ENDINGS = ['ями', 'ами', 'ого', 'его', 'ому', 'ему', 'ыми', 'ими', 'ией', 'иях', 'ах', 'ях', 'ов', 'ев', 'ей', 'ой', 'ою', 'ею', 'ам', 'ям', 'ом', 'ем', 'ую', 'юю', 'ая', 'яя', 'ое', 'ее', 'ый', 'ий', 'ые', 'ие', 'ых', 'их', 'ым', 'им', 'а', 'я', 'о', 'е', 'ы', 'и', 'у', 'ю', 'ь'];
  const SHORT_ENDINGS = ['ек', 'ок'];

  const SOFT_KEEP = new Set(['сельдь']); // иначе «сельд» совпадает с «сельдереем»

  function wordVariants(tok) {
    const out = [tok];
    if (tok.length >= 5) {
      for (const e of ENDINGS) {
        if (e === 'ь' && SOFT_KEEP.has(tok)) continue;
        if (tok.endsWith(e) && tok.length - e.length >= 4 && tok.length - e.length < tok.length) out.push(tok.slice(0, -e.length));
      }
    }
    if (tok.length >= 5) {
      for (const e of SHORT_ENDINGS) {
        if (tok.endsWith(e) && tok.length - e.length >= 3) out.push(tok.slice(0, -e.length));
      }
    }
    return out;
  }

  // ---------------------------------------------------------------- авто-метки товаров
  const RE_CHICKEN_MARK = /куриц|курин|цыпл|ц\/б|ц-б|(^|[^а-яa-z])цб([^а-яa-z]|$)|цбр|цып-бр|цып\.бр|бройлер/;
  const RE_CHICKEN_PART = /грудк|окороч|бедр|голен|крыл|тушк|ножк|плечев/;
  const RE_NOT_CHICKEN = /утк|уток|утин|утка|утки|утку|индей|индюш|индюк|рыб|хек|кальмар|минтай|анчоус|сельд|скумбр|форел|семг|лосос|свин|говяд|баранин|кролик|телят|язык/;
  const RE_MEAT_CAT = /^мясо, рыба, птица|^собственное производство и мясные/;
  const RE_BUTTER_NAME = /масло/;
  const RE_NOT_BUTTER = /подсолн|растительн|оливк|рапсов|кукурузн|соев|пальмов|кокосов|шоколад|шокол|топлен|гхи|масл\.?\s*эфир|эфирн/;

  function autoTags(p) {
    const n = p._n;
    const cat = (p.category || '').toLowerCase();
    const sub = (p.subcategory || '').toLowerCase();
    const tags = [];
    // курица
    const isChicken = (RE_CHICKEN_MARK.test(n) || (RE_CHICKEN_PART.test(n) && !RE_NOT_CHICKEN.test(n)));
    if (isChicken) {
      tags.push('курица');
      if (RE_MEAT_CAT.test(cat)) {
        tags.push('__ck куриный цыпленок бройлер мясо птица');   // __ck — реальное куриное мясо, а не «со вкусом курицы»
        if (/(^|[^а-яa-z])(грудк|филе)/.test(n)) tags.push('филе грудка');
        if (/(^|[^а-яa-z])фарш/.test(n)) tags.push('фарш');
        if (/(^|[^а-яa-z])печен[ьи]/.test(n)) tags.push('печень');
        if (/(^|[^а-яa-z])желуд/.test(n)) tags.push('желудки');
        if (/(^|[^а-яa-z])сердеч/.test(n)) tags.push('сердечки');
        if (/(^|[^а-яa-z])крыл/.test(n)) tags.push('крылья');
        if (/(^|[^а-яa-z])бедр/.test(n)) tags.push('бедро');
        if (/(^|[^а-яa-z])голен/.test(n)) tags.push('голень');
        if (/(^|[^а-яa-z])окороч/.test(n)) tags.push('окорочок');
        if (/(^|[^а-яa-z])тушк/.test(n)) tags.push('тушка');
      }
    }
    // сливочное масло (в названии часто «сл/слив», «сл/сл» или просто «Масло ... 82.5%»)
    if (RE_BUTTER_NAME.test(n) && /молочн|жиры/.test(cat + ' ' + sub) && !RE_NOT_BUTTER.test(n)) {
      tags.push('масло сливочное');
    }
    // сгущённое молоко (в отличие от конфет и сырков «со вкусом сгущёнки»)
    if (/сгущ/.test(n) && /молочн/.test(cat) && !/сырок|творог|творож|глазир|конфет|печень|вафл|пряник|батончик|крем|начинк|соус|кофе|чай|шоколад/.test(n)) {
      tags.push('__cg сгущенка сгущенное молоко');
    }
    // рыба и морепродукты (чтобы «рыба» находила филе, хека, сельдь и т.п.)
    if (/рыб|морепродукт/.test(sub) || /^рыба, морепродукты/.test(cat)) {
      tags.push('рыба морепродукты рыбный');
    }
    // свежие овощи и фрукты — выше солёных/маринованных и кондитерки с такими же словами
    if (/^овощи, фрукты, ягоды/.test(cat)) tags.push('__fresh');
    // стиральные порошки и СМС
    if (/(^|[^а-яa-z])смс([^а-яa-z]|$)/.test(n) || (/стир/.test(n) && /порош/.test(n))) {
      tags.push('стиральный порошок порошок для стирки');
    }
    // средства для мытья посуды
    if (/посуд/.test(n) && !/посудомоечн|посудомойк|губк|щетк|ерш|мочалк|полотенц|салфет|перчат|бутылк|дозатор|коврик|подставк|лоток|сушилк|контейнер/.test(n) && /бытовая химия/.test(cat)) {
      tags.push('средство для мытья посуды гель для посуды');
    }
    return tags.join(' ');
  }

  function buildIndex(products) {
    products.forEach((p, i) => {
      if (p._idx != null) return;
      p._n = norm(p.name);
      p._x = norm([p.brand || '', p.category || '', p.subcategory || ''].join(' '));
      p._t = autoTags(p);
      p._idx = i;
    });
  }

  // ---------------------------------------------------------------- запрос
  function expandToken(tok) {
    const primary = [];
    const alias = [];
    const seen = new Set();
    const pushP = (s) => { if (s && !seen.has(s)) { seen.add(s); primary.push(s); } };
    const pushA = (s) => { if (s && !seen.has(s)) { seen.add(s); alias.push(s); } };
    const variants = [];
    for (const v of wordVariants(tok)) {
      if (!variants.includes(v)) variants.push(v);
    }
    for (const v of variants) pushP(v);
    for (const v of variants) {
      const extra = DICT[v];
      if (extra) extra.forEach(pushA);
    }
    // ключи словаря могут быть длиннее/короче токена (например, «кош» и «кошек»)
    for (const k in DICT) {
      if (k.length >= 4 && (tok.startsWith(k) || k.startsWith(tok))) {
        if (tok.startsWith(k) || (tok.length >= 4 && k.startsWith(tok))) DICT[k].forEach(pushA);
      }
    }
    return { primary, alias };
  }

  function parseQuery(q) {
    const nq = norm(q);
    if (!nq) return [];
    const words = nq.split(' ').filter((w) => w && !STOP.has(w));
    return words.map((w) => ({ word: w, ...expandToken(w) }));
  }

  const W_PRIMARY_START = 175;
  const W_PRIMARY = 150;
  const W_ALIAS = 115;
  const W_TAG = 70;
  const W_EXTRA = 30;

  const isWordChar = (ch) => !!ch && /[a-zа-я0-9]/.test(ch) && ch !== 'ь' && ch !== 'ъ';

  // Совпадение основы в названии: целое слово ценится выше, чем «печень» в «печенье»,
  // «печен» в «запеченное» или «томат» в «автомат».
  function bestInName(name, alts, base) {
    let best = 0;
    for (const a of alts) {
      if (!a) continue;
      let pos = name.indexOf(a);
      while (pos >= 0) {
        const before = pos > 0 ? name[pos - 1] : '';
        // совпадения с середины слова не считаем: «печен» внутри «запеченное» — не печень
        if (isWordChar(before)) { pos = name.indexOf(a, pos + 1); continue; }
        const after = name[pos + a.length] || '';
        const endWord = !isWordChar(after);
        let s = base - Math.min(pos, 70) * 0.7;
        if (endWord) s += 20; else s -= 10; // «томат» в «томатный» — слабее, чем отдельное слово
        if (s > best) best = s;
        pos = name.indexOf(a, pos + 1);
      }
    }
    return best;
  }

  // оценка одного токена запроса для товара: 0 — не найден
  function tokenScore(p, token) {
    let best = 0;
    let hitTag = false;
    const n = p._n, t = p._t;
    // 1) название: точные формы и морфология
    let s = bestInName(n, token.primary, W_PRIMARY);
    if (s > best) best = s;
    // 2) название: синонимы и сокращения
    s = bestInName(n, token.alias, W_ALIAS);
    if (s > best) best = s;
    // 3) семантические метки
    if (t) {
      for (const a of token.primary) if (t.includes(a)) { best = Math.max(best, W_TAG); hitTag = true; break; }
      if (!hitTag) for (const a of token.alias) if (t.includes(a)) { best = Math.max(best, W_TAG - 5); hitTag = true; break; }
    }
    return best;
  }

  const CHICKEN_SET = new Set(CHICKEN);
  const PART_SET = new Set(['грудк', 'окороч', 'бедр', 'голен', 'крыл', 'тушк', 'ножк', 'плечев', 'фарш', 'грудка', 'грудинк']);

  function scoreAll(products, tokens, mode) {
    // mode: 'and' | 'or'
    const res = [];
    // если в запросе есть «куриные» слова — поднимаем реальное куриное мясо выше приправ/лапши/чипсов со вкусом курицы
    let chickenTokens = 0, milkTokens = 0, partTokens = 0;
    for (const tk of tokens) {
      const alts = tk.primary.concat(tk.alias);
      if (alts.some((a) => CHICKEN_SET.has(a))) chickenTokens++;
      if (alts.some((a) => a.includes('сгущ'))) milkTokens++;
      if (alts.some((a) => PART_SET.has(a))) partTokens++;
    }
    for (const p of products) {
      let total = 0, matched = 0, fail = false;
      for (const tk of tokens) {
        const s = tokenScore(p, tk);
        if (s > 0) { total += s; matched++; }
        else if (mode === 'and') { fail = true; break; }
      }
      if (fail || matched === 0) continue;
      const full = matched === tokens.length;
      if (full && p._t.includes('__ck')) {
        // реальное куриное мясо (филе, грудка, окорочок, тушка...) — выше приправ, лапши и чипсов
        if (chickenTokens) total += 95 * chickenTokens;
        else if (partTokens) total += 40; // «грудка», «окорочок», «тушка» — куриные выше утиных/индюшиных
      }
      if (full && p._t.includes('__cg') && milkTokens) total += 95 * milkTokens;
      if (full && p._t.includes('__fresh') && !chickenTokens && !milkTokens) total += 55;
      total -= (p._idx || 0) * 0.0001; // тай-брейк по порядку каталога
      res.push({ p, score: total, matched });
    }
    res.sort((a, b) => b.score - a.score || b.matched - a.matched || (a.p._idx || 0) - (b.p._idx || 0));
    return res;
  }

  function search(query, products) {
    const tokens = parseQuery(query);
    if (!tokens.length) return { results: [], relaxed: false, tokens: 0 };
    let scored = scoreAll(products, tokens, 'and');
    let relaxed = false;
    if (!scored.length && tokens.length > 1) {
      scored = scoreAll(products, tokens, 'or');
      relaxed = scored.length > 0;
    }
    return { results: scored, relaxed, tokens: tokens.length };
  }

  return { norm, buildIndex, parseQuery, search, autoTags };
});
