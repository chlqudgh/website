(function () {
  'use strict';

  var WD = ['일', '월', '화', '수', '목', '금', '토'];
  var CK_SCHOOL = 'geupsik_school';
  var CK_ALLERGY = 'geupsik_allergies';
  var CK_MEAL = 'geupsik_meal';
  var CK_SAFE = 'geupsik_safeonly';
  var CK_RECENT = 'geupsik_recent';
  var MEAL_LABEL = { '2': '점심', '3': '저녁' };
  var API = 'https://open.neis.go.kr/hub/mealServiceDietInfo';
  var LIST_CAP = 60;
  var MIN_DATE = '2020-03-02';

  var state = {
    allergens: [],
    schools: [],
    regions: [],
    school: null,
    weekStart: null,
    weekMeals: null,
    date: null,
    status: 'idle',
    error: '',
    source: null,
    loadedAt: null,
    allergies: new Set(),
    cache: {},
    bundle: {},
    req: 0,
    region: '전체',
    mealType: '2',
    safeOnly: false,
    recent: [],
    query: '',
    listOpen: false
  };

  var el = {};
  ['schoolBtn', 'schoolName', 'week', 'mealCard', 'prevWeek', 'nextWeek', 'todayJump', 'todayBtn',
    'allergyChips', 'clearAllergy', 'allergyPanel', 'schoolSheet', 'schoolList', 'schoolSearch',
    'sheetEmpty', 'closeSheet', 'regionChips', 'sheetMeta', 'dataNote',
    'weekToggle', 'weekView', 'weekList', 'shareBtn', 'shareNote',
    'mealTypeSeg', 'weekViewTitle', 'datePick', 'printBtn', 'safeRow', 'safeToggle', 'weekSum',
    'recentRow', 'recentChips', 'wkBadge', 'searchClear'].forEach(function (id) {
    el[id] = document.getElementById(id);
  });

  /* ── date helpers (KST dates, UTC math) ───────────────── */
  function pad(n) { return n < 10 ? '0' + n : '' + n; }
  function toKey(y, m, d) { return y + '-' + pad(m) + '-' + pad(d); }
  function parseKey(k) {
    var p = k.split('-');
    return Date.UTC(+p[0], +p[1] - 1, +p[2]);
  }
  function keyFromUTC(ms) {
    var d = new Date(ms);
    return toKey(d.getUTCFullYear(), d.getUTCMonth() + 1, d.getUTCDate());
  }
  function todayKey() {
    var d = new Date(Date.now() + 9 * 3600 * 1000);
    return toKey(d.getUTCFullYear(), d.getUTCMonth() + 1, d.getUTCDate());
  }
  function addDays(key, n) { return keyFromUTC(parseKey(key) + n * 86400000); }
  function weekdayOf(key) { return new Date(parseKey(key)).getUTCDay(); }
  function mondayOf(key) { return addDays(key, -((weekdayOf(key) + 6) % 7)); }
  function ymd(key) { return key.replace(/-/g, ''); }
  function labelOf(key) {
    var d = new Date(parseKey(key));
    return (d.getUTCMonth() + 1) + '월 ' + d.getUTCDate() + '일 ' + WD[d.getUTCDay()] + '요일';
  }
  function shortDate(key) {
    var d = new Date(parseKey(key));
    return (d.getUTCMonth() + 1) + '/' + d.getUTCDate();
  }
  function fmt(n) { return String(n).replace(/\B(?=(\d{3})+(?!\d))/g, ','); }
  function maxDate() { return addDays(todayKey(), 365); }

  /* ── storage ──────────────────────────────────────────── */
  function readCookie(name) {
    try {
      var m = document.cookie.match(new RegExp('(?:^|; )' + name + '=([^;]*)'));
      return m ? decodeURIComponent(m[1]) : null;
    } catch (e) { return null; }
  }
  function writeCookie(name, value) {
    try {
      document.cookie = name + '=' + encodeURIComponent(value) + '; path=/; max-age=' + (180 * 86400) + '; SameSite=Lax';
    } catch (e) { /* ignore */ }
  }
  function loadAllergies() {
    var raw = readCookie(CK_ALLERGY);
    if (!raw) return;
    var list = raw.split(',').map(function (v) { return parseInt(v, 10); });
    state.allergies = new Set(list.filter(function (n) {
      return typeof n === 'number' && n >= 1 && n <= 19;
    }));
  }
  function saveAllergies() {
    writeCookie(CK_ALLERGY, Array.from(state.allergies).join(','));
  }
  function loadSafeOnly() {
    state.safeOnly = readCookie(CK_SAFE) === '1';
  }
  function saveSafeOnly() {
    writeCookie(CK_SAFE, state.safeOnly ? '1' : '0');
  }
  function loadRecent() {
    var raw = readCookie(CK_RECENT);
    if (!raw) return;
    state.recent = raw.split('|').filter(function (c) { return c; }).slice(0, 3);
  }
  function pushRecent(code) {
    if (!code) return;
    state.recent = [code].concat(state.recent.filter(function (c) { return c !== code; })).slice(0, 3);
    writeCookie(CK_RECENT, state.recent.join('|'));
  }
  function initialSchool() {
    var code = readCookie(CK_SCHOOL);
    var found = code && state.schools.filter(function (s) { return s.c === code; })[0];
    return found ||
      state.schools.filter(function (s) { return s.n === '오상고등학교'; })[0] ||
      state.schools[0];
  }

  /* ── 데이터 파싱 (나이스 응답 → 앱 구조) ──────────────── */
  var ALLERGEN_PAT = /\(([0-9.]+)\)/g;
  function parseDish(s) {
    s = String(s || '').trim();
    var al = [];
    var m;
    ALLERGEN_PAT.lastIndex = 0;
    while ((m = ALLERGEN_PAT.exec(s))) {
      m[1].split('.').forEach(function (x) {
        if (/^\d+$/.test(x)) {
          var n = +x;
          if (n >= 1 && n <= 19 && al.indexOf(n) < 0) al.push(n);
        }
      });
    }
    var name = s.replace(/\([0-9.]+\)/g, '').replace(/\([^)]*$/, '').replace(/&amp;/g, '&');
    name = name.replace(/\s+/g, ' ').trim();
    al.sort(function (a, b) { return a - b; });
    return { n: name, a: al };
  }
  function parseNut(s) {
    var out = {};
    String(s || '').split('<br/>').forEach(function (p) {
      var i = p.indexOf(':');
      if (i < 0) return;
      out[p.slice(0, i).trim()] = p.slice(i + 1).trim();
    });
    return out;
  }
  function toMeal(row) {
    var dishes = String(row.DDISH_NM || '').split('<br/>').map(parseDish).filter(function (d) { return d.n; });
    if (!dishes.length) return null;
    var nut = parseNut(row.NTR_INFO);
    var cm = String(row.CAL_INFO || '').match(/([\d.]+)/);
    return {
      d: dishes,
      cal: cm ? parseFloat(cm[1]) : null,
      prot: nut['단백질(g)'] || null,
      ca: nut['칼슘(mg)'] || null,
      carb: nut['탄수화물(g)'] || null,
      fat: nut['지방(g)'] || null,
      fe: nut['철분(mg)'] || null,
      vc: nut['비타민C(mg)'] || null
    };
  }

  /* ── 인기 메뉴(HOT) 판별 ──────────────────────────────
     "누구나 좋아할 만한 메뉴"를 메뉴 이름의 재료·조리법 어휘로 추정한다.
     고기구이·튀김·면·분식처럼 선호도가 높은 메뉴에만 표시하고,
     국·일반밥·김치·나물·후식은 대상에서 제외한다. */
  var HOT_LOVE = ['돈까스','돈가스','까스','카츠','커틀릿','커틀렛','치킨','닭강정','텐더','너겟','윙','탕수육','꿔바로우','불고기','갈비','스테이크','바베큐','바비큐','떡볶이','햄버거','버거','피자','스파게티','파스타','짜장','볶음밥','오므라이스','카레','김밥','주먹밥','만두','핫도그','감자튀김','프렌치프라이','리조또','함박','미트볼','치즈','마카로니','그라탕','삼겹','목살','보쌈','수육','제육','닭갈비','찜닭','훈제','탕수','돈육','우육','소불','떡갈비','너비아니','동그랑땡','완자','소시지','베이컨','스팸','떡국','라볶이','쫄면','우동','칼국수','냉면','비빔밥','덮밥','볶음면','짬뽕','탕면','통닭','순살','오리','햄','새우튀김','크로켓','고로케','파니니','샌드위치','토스트','부리또','타코','퀘사디아','마라탕','튀김','고기튀김','바질','로제','스프링롤','회오리감자','해쉬브라운','웨지감자','비엔나','후라이드','프라이드','치즈볼','핫윙','떡강정','닭꼬치','소떡소떡','국수','강정','오코노미야끼','돈스틱','짜장밥','카레밥','김치볶음밥','텐동','규동','가츠동'];
  var HOT_HATE = ['고등어','갈치','조기','삼치','꽁치','임연수','가자미','대구','명태','동태','북어','황태','연어','장어','붕어','잉어','오징어','낙지','주꾸미','문어','조개','홍합','굴','전복','해물','해산','곱창','대창','막창','선지','순대','족발','닭발','닭똥집','마라','청국장','도토리묵','우엉','연근','더덕','도라지','미나리','쑥갓','씀바귀','취나물','깻잎','부추','양파','피망','파프리카','가지','오이','숙주','콩나물','시금치','브로콜리','버섯','표고','느타리','새송이','팽이','김치','깍두기','단무지','나물','무침','장아찌','젓갈','생채','겉절이','추어','민어','복어','홍어','내장','비계','무말랭이','고사리','고구마줄기','호박','당근','무생채','아귀','코다리','달고기','멸치','진미채','오리엔탈','피클','샐러드','절임','무쌈','치킨무','냉채','숙회','회무침'];
  var HOT_DESSERT = ['주스','쥬스','에이드','라떼','요거트','요구르트','쿠키','파이','타르트','케이크','푸딩','젤리','아이스크림','셔벗','빙수','화채','식혜','수정과','과일','사과','배','귤','오렌지','바나나','포도','수박','멜론','파인애플','망고','키위','복숭아','자몽','레몬','딸기','블루베리','샤인머스캣','청포도','곶감','건포도','견과','호두','아몬드','땅콩','빵','케이크','과자','스낵','칩','사탕','캔디','도넛','와플','마카롱','브라우니','츄러스'];
  var HOT_SOUP = ['국','탕','찌개','스프','전골','죽','탕면'];
  var HOT_SOUP_OK = ['국수','국밥','떡국','만둣국','수제비','탕수','마라탕','그라탕','닭볶음탕','짬뽕','우동','칼국수','냉면'];
  var HOT_RICE_MAIN = ['볶음밥','비빔밥','덮밥','김밥','주먹밥','오므라이스','카레','리조또','볶음밥','죽'];
  var HOT_SOUP_NOW = ['까스','카츠','커틀릿','커틀렛','버거','피자','파스타','스파게티','떡볶이','볶음밥'];
  var HOT_BONUS = ['돈까스','돈가스','치킨','탕수육','떡볶이','불고기','갈비','피자','햄버거','스테이크','바베큐','바비큐','떡볶이'];

  function hasAny(text, words) {
    for (var i = 0; i < words.length; i++) if (text.indexOf(words[i]) >= 0) return true;
    return false;
  }
  function mainScore(dish, idx) {
    var n = String(dish.n || '').replace(/\s+/g, '');
    var base = n.replace(/오리엔탈/g, '');
    if (hasAny(base, HOT_DESSERT)) return -99;
    var love = hasAny(base, HOT_LOVE);
    var hate = hasAny(base, HOT_HATE);
    if (hasAny(base, HOT_SOUP) && !hasAny(base, HOT_SOUP_OK) && !hasAny(base, HOT_SOUP_NOW)) return -99;
    if (!love && /밥(\(.*\))?$/.test(base) && !hasAny(base, HOT_RICE_MAIN)) return -99;
    var s = love ? 10 : 1;
    if (love && hasAny(base, HOT_BONUS)) s += 1;
    if (hate) {
      s -= 7;
      if (love && hasAny(base, ['까스','카츠','튀김','강정','탕수','버거','피자','파스타','볶음밥','덮밥','주먹밥','김밥'])) s += 5;
    }
    s += Math.max(0, 1.6 - idx * 0.4);
    return s;
  }
  function hotIndex(meal) {
    var best = -1e9, bi = -1;
    meal.d.forEach(function (d, i) {
      var sc = mainScore(d, i);
      if (sc > best) { best = sc; bi = i; }
    });
    return best >= 10 ? bi : -1;
  }

  /* ── 데이터 불러오기 ──────────────────────────────────── */
  function cacheKey(mon) { return state.school.c + '|' + mon + '|' + state.mealType; }
  function subset(meals, mon) {
    var out = {};
    for (var i = 0; i < 5; i++) {
      var k = addDays(mon, i);
      if (meals[k]) out[k] = meals[k];
    }
    return out;
  }
  function fetchLive(school, mon) {
    var url = API + '?Type=json&pIndex=1&pSize=5&MMEAL_SC_CODE=' + state.mealType +
      '&ATPT_OFCDC_SC_CODE=' + encodeURIComponent(school.o) +
      '&SD_SCHUL_CODE=' + encodeURIComponent(school.c) +
      '&MLSV_FROM_YMD=' + ymd(mon) + '&MLSV_TO_YMD=' + ymd(addDays(mon, 4));
    return fetchWithRetry(url).then(function (d) {
      if (d && d.mealServiceDietInfo) {
        var rows = d.mealServiceDietInfo[1].row;
        if (!Array.isArray(rows)) rows = [rows];
        var out = {};
        rows.forEach(function (row) {
          var meal = toMeal(row);
          if (!meal) return;
          var y = row.MLSV_YMD;
          out[y.slice(0, 4) + '-' + y.slice(4, 6) + '-' + y.slice(6, 8)] = meal;
        });
        return out;
      }
      if (d && d.RESULT && d.RESULT.CODE === 'INFO-200') return {};
      throw new Error((d && d.RESULT && d.RESULT.CODE) || 'API 응답을 읽지 못했습니다');
    });
  }
  function fetchWithRetry(url, tries) {
    if (tries == null) tries = 1;
    return fetch(url).then(function (r) {
      if (!r.ok) throw new Error('HTTP ' + r.status);
      return r.json();
    }).catch(function (err) {
      if (tries <= 0) throw err;
      return new Promise(function (res) { setTimeout(res, 700); }).then(function () {
        return fetchWithRetry(url, tries - 1);
      });
    });
  }
  function loadBundle(school) {
    if (state.bundle[school.c]) return Promise.resolve(state.bundle[school.c]);
    return fetch('./meals/' + school.c + '.json').then(function (r) {
      if (!r.ok) throw new Error('no bundle');
      return r.json();
    }).then(function (data) {
      var keys = Object.keys(data.meals || {}).sort();
      var b = { meals: data.meals || {}, min: keys[0] || null, max: keys[keys.length - 1] || null };
      state.bundle[school.c] = b;
      return b;
    });
  }
  function resolveWeek(mon) {
    var school = state.school;
    var fri = addDays(mon, 4);
    var live = function () {
      return fetchLive(school, mon).then(function (meals) {
        return { meals: meals, source: 'live', at: Date.now() };
      });
    };
    if (!school.b || state.mealType !== '2') return live();
    return loadBundle(school).then(function (b) {
      if (b.min && mon >= b.min && fri <= b.max) {
        return { meals: subset(b.meals, mon), source: 'bundle', at: null };
      }
      return live();
    }).catch(live);
  }

  function chooseDate(meals) {
    var today = todayKey();
    if (meals[today]) return today;
    var keys = Object.keys(meals).sort();
    if (keys.length) {
      var near = keys.filter(function (k) { return k >= today; })[0] || keys[keys.length - 1];
      return near;
    }
    return state.weekStart;
  }

  function loadWeek(mon, opts) {
    opts = opts || {};
    var token = ++state.req;
    state.weekStart = mon;
    var cached = state.cache[cacheKey(mon)];
    if (cached) {
      state.weekMeals = cached.meals;
      state.source = cached.source;
      state.loadedAt = cached.at;
      state.status = 'ready';
      if (!opts.keepDate) state.date = chooseDate(cached.meals);
      render();
      return;
    }
    state.status = 'loading';
    state.weekMeals = null;
    state.error = '';
    render();

    resolveWeek(mon).then(function (res) {
      if (token !== state.req) return;
      state.cache[cacheKey(mon)] = res;
      state.weekMeals = res.meals;
      state.source = res.source;
      state.loadedAt = res.at;
      state.status = 'ready';
      if (!opts.keepDate || !res.meals[state.date]) state.date = chooseDate(res.meals);
      render();
    }).catch(function (err) {
      if (token !== state.req) return;
      state.status = 'error';
      state.error = (err && err.message) || '알 수 없는 오류';
      render();
    });
  }

  function selectSchool(meta) {
    state.school = meta;
    el.schoolName.textContent = meta.n;
    writeCookie(CK_SCHOOL, meta.c);
    pushRecent(meta.c);
    state.cache = {};
    state.weekMeals = null;
    if (!state.date) state.date = todayKey();
    loadWeek(mondayOf(state.date), { keepDate: true });
  }

  /* ── 렌더링 ───────────────────────────────────────────── */
  function mealAt(key) { return (state.weekMeals && state.weekMeals[key]) || null; }

  function hitCount(meal) {
    if (!meal || !state.allergies.size) return 0;
    var n = 0;
    meal.d.forEach(function (d) {
      if (d.a.some(function (c) { return state.allergies.has(c); })) n++;
    });
    return n;
  }

  function renderWeek() {
    var today = todayKey();
    var mon = state.weekStart || mondayOf(today);
    el.week.innerHTML = '';
    for (var i = 0; i < 5; i++) {
      var key = addDays(mon, i);
      var d = new Date(parseKey(key));
      var meal = mealAt(key);
      var has = !!meal;
      var hits = hitCount(meal);
      var btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'day' + (has ? '' : ' is-empty') + (key === today ? ' is-today' : '');
      btn.setAttribute('aria-pressed', key === state.date ? 'true' : 'false');
      btn.setAttribute('aria-label', labelOf(key) + (has ? (hits ? ' 알레르기 주의 메뉴 ' + hits + '개' : ' 식단 있음') : ' 식단 없음'));
      btn.dataset.date = key;
      btn.innerHTML = '<span class="day__w">' + WD[d.getUTCDay()] + '</span>' +
        '<span class="day__d">' + d.getUTCDate() + '</span>' +
        (hits ? '<span class="day__dot" aria-hidden="true"></span>' : '');
      btn.addEventListener('click', function () {
        state.date = this.dataset.date;
        render();
      });
      el.week.appendChild(btn);
    }
    el.todayJump.hidden = mon === mondayOf(today);
    el.prevWeek.disabled = addDays(mon, -1) < MIN_DATE;
    el.nextWeek.disabled = addDays(mon, 7) > maxDate();
  }

  function allergenNames(codes) {
    return codes.map(function (c) { return state.allergens[c - 1]; }).filter(Boolean);
  }

  function renderSkeleton() {
    var rows = '';
    for (var i = 0; i < 5; i++) rows += '<li class="skel-row"></li>';
    el.mealCard.className = 'meal-card is-loading';
    el.mealCard.innerHTML =
      '<div class="skel-head"><span class="skel-bar" style="width:38%"></span><span class="skel-bar" style="width:16%"></span></div>' +
      '<ul class="dishes">' + rows + '</ul>';
  }

  function renderError() {
    el.mealCard.className = 'meal-card is-empty';
    el.mealCard.innerHTML =
      '<div class="empty">' +
        '<p class="empty__title">식단을 불러오지 못했습니다</p>' +
        '<p class="empty__text">나이스 서버가 잠시 응답하지 않았습니다. 잠시 후 다시 시도해 주세요.</p>' +
        '<button type="button" class="empty__cta" id="retryBtn">다시 불러오기</button>' +
      '</div>';
    var retry = document.getElementById('retryBtn');
    if (retry) retry.addEventListener('click', function () {
      delete state.cache[cacheKey(state.weekStart)];
      loadWeek(state.weekStart, { keepDate: true });
    });
  }

  function renderEmptyWeek() {
    el.mealCard.className = 'meal-card is-empty';
    el.mealCard.innerHTML =
      '<div class="empty">' +
        '<p class="empty__title">' + shortDate(state.weekStart) + ' ~ ' + shortDate(addDays(state.weekStart, 4)) + '에는 등록된 ' + MEAL_LABEL[state.mealType] + ' 식단이 없습니다</p>' +
        '<p class="empty__text">방학이나 재량휴업일이면 급식이 등록되지 않습니다. 다른 주를 확인해 보세요.</p>' +
      '</div>';
  }

  function renderEmptyDay() {
    var keys = Object.keys(state.weekMeals || {}).sort();
    var target = keys[0];
    el.mealCard.className = 'meal-card is-empty';
    el.mealCard.innerHTML =
      '<div class="empty">' +
        '<p class="empty__title">' + labelOf(state.date) + '에는 ' + MEAL_LABEL[state.mealType] + ' 식단이 없습니다</p>' +
        '<p class="empty__text">주말이거나 휴업일이면 급식이 등록되지 않습니다. 같은 주의 다른 급식일을 확인해 보세요.</p>' +
        (target ? '<button type="button" class="empty__cta" id="jumpMeal">' + labelOf(target) + ' 식단 보기</button>' : '') +
      '</div>';
    var jump = document.getElementById('jumpMeal');
    if (jump) jump.addEventListener('click', function () {
      state.date = target;
      render();
    });
  }

  function renderMeal() {
    var meal = mealAt(state.date);
    if (!meal) {
      if (!Object.keys(state.weekMeals || {}).length) renderEmptyWeek();
      else renderEmptyDay();
      return;
    }
    var mine = state.allergies;

    var hitDishes = [];
    var noInfo = 0;
    var hot = hotIndex(meal);
    var rows = meal.d.map(function (d, i) {
      var names = allergenNames(d.a);
      var hits = mine.size ? d.a.filter(function (c) { return mine.has(c); }) : [];
      if (hits.length) hitDishes.push({ name: d.n, hits: allergenNames(hits) });
      if (!names.length) noInfo++;
      var label = names.length ? names.join('·') : '정보 미등록';
      var isHot = i === hot;
      return {
        hit: hits.length > 0,
        html: '<li class="dish' + (hits.length ? ' dish--hit' : '') + (isHot ? ' dish--main' : '') + '">' +
          '<span class="dish__name">' + escapeHtml(d.n) +
            (isHot ? '<span class="dish__hot">HOT</span>' : '') +
            (hits.length ? '<span class="dish__warn">주의</span>' : '') +
          '</span>' +
          '<span class="dish__allergens' + (names.length ? '' : ' dish__allergens--none') + '"' +
            (names.length ? '' : ' title="학교가 이 메뉴의 알레르기 정보를 등록하지 않았습니다"') + '>' +
            escapeHtml(label) + '</span>' +
        '</li>'
      };
    });
    var hiddenSafe = 0;
    if (state.safeOnly && mine.size) {
      var kept = rows.filter(function (r) { return r.hit; });
      hiddenSafe = rows.length - kept.length;
      rows = kept;
    }
    var dishHtml = rows.map(function (r) { return r.html; }).join('');
    var filterNote = hiddenSafe > 0
      ? '<div class="dish-filter">안전한 메뉴 ' + hiddenSafe + '가지는 접었습니다. <button type="button" id="showAllDishes">전체 메뉴 보기</button></div>'
      : (state.safeOnly && mine.size && !rows.length
        ? '<div class="dish-filter">설정한 알레르기가 들어간 메뉴가 없어 모두 접었습니다. <button type="button" id="showAllDishes">전체 메뉴 보기</button></div>'
        : '');

    var banner;
    if (mine.size === 0) {
      banner = '<div class="banner banner--info">' + iconInfo() +
        '<span>내 알레르기를 설정하면 위험한 메뉴를 바로 표시해 드려요. <a href="#allergyPanel" id="goAllergy">설정하러 가기</a></span></div>';
    } else if (hitDishes.length) {
      var names2 = [];
      hitDishes.forEach(function (h) { h.hits.forEach(function (n) { if (names2.indexOf(n) < 0) names2.push(n); }); });
      var nameText = names2.join('·');
      banner = '<div class="banner banner--danger">' + iconWarn() +
        '<span><strong>' + escapeHtml(nameText) + subjectParticle(nameText) + '</strong> 들어간 메뉴가 ' +
        hitDishes.length + '개 있습니다. 아래 <strong>주의</strong> 표시를 확인하세요.</span></div>';
    } else {
      banner = '<div class="banner banner--safe">' + iconCheck() +
        '<span>등록된 알레르기 정보 기준으로, 설정한 유발 식품이 들어간 메뉴가 없습니다.</span></div>';
    }

    var caution = '';
    if (noInfo > 0) {
      caution = '<div class="banner banner--caution">' + iconWarn() +
        '<span>' + (mine.size
          ? '이 식단의 메뉴 ' + noInfo + '개는 알레르기 정보가 등록되지 않아 안전 여부를 확인할 수 없습니다. 급식실에 확인해 주세요.'
          : '이 식단의 메뉴 ' + noInfo + '개는 알레르기 정보가 등록되지 않았습니다. 알레르기가 있다면 급식실에 확인해 주세요.') +
        '</span></div>';
    }

    var bal = '';
    var carbG = parseFloat(meal.carb), protG = parseFloat(meal.prot), fatG = parseFloat(meal.fat);
    if (carbG > 0 && protG > 0 && fatG > 0) {
      var eCarb = carbG * 4, eProt = protG * 4, eFat = fatG * 9;
      var eTot = eCarb + eProt + eFat;
      if (eTot > 0) {
        var pCarb = Math.round(eCarb / eTot * 100);
        var pProt = Math.round(eProt / eTot * 100);
        var pFat = 100 - pCarb - pProt;
        var rows = [
          { name: '탄수화물', pct: pCarb, lo: 50, hi: 65, cls: 'carb' },
          { name: '단백질', pct: pProt, lo: 10, hi: 20, cls: 'prot' },
          { name: '지방', pct: pFat, lo: 15, hi: 30, cls: 'fat' }
        ];
        var legend = rows.map(function (r) {
          var tag = r.pct > r.hi ? '높음' : (r.pct < r.lo ? '낮음' : '적정');
          return '<li><span class="balance__dot balance__dot--' + r.cls + '"></span>' +
            r.name + ' <b>' + r.pct + '%</b>' +
            '<span class="balance__tag' + (tag === '적정' ? '' : ' is-off') + '">' + tag + '</span></li>';
        }).join('');
        var bars = rows.map(function (r) {
          return '<span class="balance__seg balance__seg--' + r.cls + '" style="width:' + r.pct + '%"></span>';
        }).join('');
        bal = '<div class="balance">' +
          '<div class="balance__head"><span class="balance__title">열량 구성</span>' +
          '<span class="balance__sub">학교급식 영양관리기준과 비교</span></div>' +
          '<div class="balance__bar" role="img" aria-label="탄수화물 ' + pCarb + '퍼센트, 단백질 ' + pProt +
          '퍼센트, 지방 ' + pFat + '퍼센트">' + bars + '</div>' +
          '<ul class="balance__legend">' + legend + '</ul></div>';
      }
    }

    var nut = [];
    if (meal.carb) nut.push('탄수화물 <b>' + escapeHtml(meal.carb) + 'g</b>');
    if (meal.prot) nut.push('단백질 <b>' + escapeHtml(meal.prot) + 'g</b>');
    if (meal.fat) nut.push('지방 <b>' + escapeHtml(meal.fat) + 'g</b>');
    if (meal.ca) nut.push('칼슘 <b>' + escapeHtml(meal.ca) + 'mg</b>');
    if (meal.fe) nut.push('철분 <b>' + escapeHtml(meal.fe) + 'mg</b>');
    if (meal.vc) nut.push('비타민C <b>' + escapeHtml(meal.vc) + 'mg</b>');

    el.mealCard.className = 'meal-card';
    el.mealCard.innerHTML =
      '<div class="meal-head">' +
        '<div>' +
          '<span class="meal-kicker">' + MEAL_LABEL[state.mealType] + ' · ' + escapeHtml(state.school.n) + '</span>' +
          '<h2 class="meal-date">' + labelOf(state.date) + '</h2>' +
        '</div>' +
        '<div class="meal-stats">' +
          (meal.cal ? '<span class="kcal">' + meal.cal.toFixed(1) + '<i>kcal</i></span>' : '') +
          '<span class="count">' + meal.d.length + '가지</span>' +
        '</div>' +
      '</div>' +
      banner + caution +
      '<ul class="dishes">' + dishHtml + '</ul>' + filterNote +
      bal +
      (nut.length ? '<div class="nutrition">' + nut.join('') + '</div>' : '');

    var go = document.getElementById('goAllergy');
    if (go) {
      go.addEventListener('click', function (e) {
        e.preventDefault();
        el.allergyPanel.scrollIntoView({ behavior: 'smooth', block: 'center' });
        el.allergyChips.querySelector('button').focus({ preventScroll: true });
      });
    }
    var showAll = document.getElementById('showAllDishes');
    if (showAll) {
      showAll.addEventListener('click', function () {
        state.safeOnly = false;
        saveSafeOnly();
        renderSafeRow();
        renderMeal();
      });
    }
  }

  function renderDataNote() {
    if (state.status !== 'ready') { el.dataNote.textContent = ''; return; }
    if (state.source === 'bundle') {
      el.dataNote.textContent = '내장 데이터 · ' + escapeText(state.school.n) + ' 2026년 3월~12월 ' + MEAL_LABEL[state.mealType] + ' 식단';
    } else if (state.loadedAt) {
      var d = new Date(state.loadedAt + 9 * 3600 * 1000);
      var hh = pad(d.getUTCHours()), mm = pad(d.getUTCMinutes());
      el.dataNote.textContent = '나이스에서 방금 불러온 데이터 · ' + hh + ':' + mm + ' 기준';
    } else {
      el.dataNote.textContent = '나이스 실시간 조회';
    }
  }
  function escapeText(s) { return String(s); }

  function subjectParticle(word) {
    var last = word.charAt(word.length - 1);
    var code = last.charCodeAt(0);
    if (code < 0xac00 || code > 0xd7a3) return '이';
    return (code - 0xac00) % 28 > 0 ? '이' : '가';
  }

  function escapeHtml(s) {
    return String(s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function iconWarn() {
    return '<svg viewBox="0 0 20 20" fill="none" aria-hidden="true"><path d="M10 2.8L18 17H2L10 2.8z" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round"/><path d="M10 8v3.6M10 14.2v.1" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"/></svg>';
  }
  function iconCheck() {
    return '<svg viewBox="0 0 20 20" fill="none" aria-hidden="true"><circle cx="10" cy="10" r="7.4" stroke="currentColor" stroke-width="1.5"/><path d="M6.6 10.4l2.3 2.2 4.5-4.8" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"/></svg>';
  }
  function iconInfo() {
    return '<svg viewBox="0 0 20 20" fill="none" aria-hidden="true"><circle cx="10" cy="10" r="7.4" stroke="currentColor" stroke-width="1.5"/><path d="M10 9v4.4M10 6.3v.1" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"/></svg>';
  }

  function renderAllergyChips() {
    el.allergyChips.innerHTML = '';
    state.allergens.forEach(function (name, i) {
      var code = i + 1;
      var b = document.createElement('button');
      b.type = 'button';
      b.className = 'chip';
      b.textContent = name;
      b.setAttribute('aria-pressed', state.allergies.has(code) ? 'true' : 'false');
      b.addEventListener('click', function () {
        if (state.allergies.has(code)) state.allergies.delete(code);
        else state.allergies.add(code);
        b.setAttribute('aria-pressed', state.allergies.has(code) ? 'true' : 'false');
        saveAllergies();
        renderSafeRow();
        if (state.weekMeals) { renderWeek(); renderMeal(); }
        renderWeekView();
      });
      el.allergyChips.appendChild(b);
    });
  }

  function renderSafeRow() {
    if (!el.safeRow) return;
    var has = state.allergies.size > 0;
    el.safeRow.hidden = !has;
    if (!has && state.safeOnly) {
      state.safeOnly = false;
      saveSafeOnly();
    }
    if (el.safeToggle) el.safeToggle.setAttribute('aria-checked', state.safeOnly ? 'true' : 'false');
  }

  function render() {
    renderWeek();
    if (state.status === 'loading') renderSkeleton();
    else if (state.status === 'error') renderError();
    else if (state.status === 'ready') renderMeal();
    renderDataNote();
    renderWeekView();
    syncDatePick();
    syncUrl();
  }

  function syncDatePick() {
    if (!el.datePick || !state.date) return;
    el.datePick.min = MIN_DATE;
    el.datePick.max = maxDate();
    if (el.datePick.value !== state.date) el.datePick.value = state.date;
  }

  /* ── 주소 공유 ───────────────────────────────────────── */
  function syncUrl() {
    if (!state.school || !state.date) return;
    try {
      var q = '?school=' + encodeURIComponent(state.school.c) + '&date=' + state.date + '&meal=' + state.mealType;
      history.replaceState(null, '', location.pathname + q + location.hash);
    } catch (e) { /* 주소 변경이 막힌 환경은 무시 */ }
  }
  function readUrlState() {
    try {
      var p = new URLSearchParams(location.search || '');
      return { school: p.get('school'), date: p.get('date'), meal: p.get('meal') };
    } catch (e) { return {}; }
  }

  var shareTimer = null;
  function copyLink() {
    syncUrl();
    var url = location.href;
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(url).then(function () { shareDone(true); }, function () { fallbackCopy(url); });
    } else {
      fallbackCopy(url);
    }
  }
  function fallbackCopy(text) {
    var ok = false;
    try {
      var ta = document.createElement('textarea');
      ta.value = text;
      ta.setAttribute('readonly', '');
      ta.style.position = 'fixed';
      ta.style.top = '-1000px';
      document.body.appendChild(ta);
      ta.select();
      ok = document.execCommand('copy');
      document.body.removeChild(ta);
    } catch (e) { ok = false; }
    shareDone(ok);
  }
  function shareDone(ok) {
    if (!el.shareNote) return;
    el.shareNote.textContent = ok ? '링크를 복사했어요' : '주소창의 주소를 복사해 주세요';
    el.shareNote.classList.toggle('is-error', !ok);
    if (shareTimer) clearTimeout(shareTimer);
    shareTimer = setTimeout(function () {
      el.shareNote.textContent = '';
      el.shareNote.classList.remove('is-error');
    }, 3200);
  }

  /* ── 이번 주 한눈에 ──────────────────────────────────── */
  function renderWeekView() {
    if (!el.weekList) return;
    if (el.weekViewTitle) el.weekViewTitle.textContent = '이번 주 ' + MEAL_LABEL[state.mealType] + ' 급식 한눈에';
    if (state.status !== 'ready' || !state.weekMeals) {
      el.weekList.innerHTML = '';
      if (el.weekSum) el.weekSum.textContent = '';
      if (el.wkBadge) el.wkBadge.hidden = true;
      return;
    }
    var mon = state.weekStart || mondayOf(state.date);
    var html = '';
    var dangerDays = 0, daysWithMeal = 0;
    for (var i = 0; i < 5; i++) {
      var key = addDays(mon, i);
      var d = new Date(parseKey(key));
      var meal = mealAt(key);
      var dateText = (d.getUTCMonth() + 1) + '/' + d.getUTCDate() + ' ' + WD[d.getUTCDay()];
      if (!meal) {
        html += '<li><div class="wv wv--empty"><span class="wv__date">' + dateText + '</span>' +
          '<span class="wv__body"><span class="wv__main">식단 없음</span></span></div></li>';
        continue;
      }
      var hi = hotIndex(meal);
      var hotName = hi >= 0 ? meal.d[hi].n : '';
      var hits = hitCount(meal);
      if (state.allergies.size) { daysWithMeal++; if (hits) dangerDays++; }
      var meta = [];
      if (meal.cal) meta.push(Math.round(meal.cal) + 'kcal');
      if (state.allergies.size) meta.push(hits ? '주의 ' + hits + '개' : '주의 없음');
      html += '<li><button type="button" class="wv' + (key === state.date ? ' is-active' : '') +
        '" data-date="' + key + '">' +
        '<span class="wv__date">' + dateText + '</span>' +
        '<span class="wv__body">' +
          '<span class="wv__main">' + escapeHtml(hotName || meal.d[0].n) +
            (hotName ? '<em class="wv__hot">HOT</em>' : '') + '</span>' +
          '<span class="wv__meta">' + escapeHtml(meta.join(' · ')) + '</span>' +
        '</span>' +
        (hits ? '<span class="wv__warn" aria-label="알레르기 주의 ' + hits + '개">!</span>' : '') +
      '</button></li>';
    }
    el.weekList.innerHTML = html;
    if (el.wkBadge) {
      el.wkBadge.textContent = dangerDays;
      el.wkBadge.hidden = !(state.allergies.size && dangerDays);
      el.wkBadge.setAttribute('aria-label', '이번 주 알레르기 주의 ' + dangerDays + '일');
    }
    if (el.weekSum) {
      var kcal = 0, kn = 0, prot = 0, pn = 0;
      for (var j = 0; j < 5; j++) {
        var mm = mealAt(addDays(mon, j));
        if (!mm) continue;
        if (mm.cal) { kcal += mm.cal; kn++; }
        var pv = parseFloat(mm.prot);
        if (!isNaN(pv)) { prot += pv; pn++; }
      }
      var bits = [];
      if (kn) bits.push('하루 평균 ' + fmt(Math.round(kcal / kn)) + 'kcal');
      if (pn) bits.push('단백질 ' + (Math.round(prot / pn * 10) / 10) + 'g');
      if (state.allergies.size && daysWithMeal) {
        bits.push(dangerDays ? '알레르기 주의 ' + dangerDays + '일' : '알레르기 주의 없음');
      }
      el.weekSum.textContent = bits.length
        ? '이번 주 ' + kn + '일 식단 기준 · ' + bits.join(' · ')
        : '';
    }
    Array.prototype.forEach.call(el.weekList.querySelectorAll('.wv[data-date]'), function (b) {
      b.addEventListener('click', function () {
        state.date = this.dataset.date;
        render();
      });
    });
  }

  /* ── 학교 선택 ────────────────────────────────────────── */
  var lastFocus = null;

  function updateSearchClear() {
    if (el.searchClear) el.searchClear.hidden = !el.schoolSearch.value;
  }

  function openSheet() {
    lastFocus = document.activeElement;
    el.schoolSheet.hidden = false;
    el.schoolBtn.setAttribute('aria-expanded', 'true');
    el.schoolSearch.value = '';
    state.query = '';
    updateSearchClear();
    renderRecent();
    renderRegionChips();
    renderSchoolList();
    document.body.style.overflow = 'hidden';
    var sel = el.schoolList.querySelector('[aria-selected="true"]');
    if (sel) el.schoolList.scrollTop = Math.max(0, sel.offsetTop - el.schoolList.clientHeight / 2 + sel.offsetHeight / 2);
    setTimeout(function () { el.schoolSearch.focus(); }, 30);
  }
  function closeSheet() {
    el.schoolSheet.hidden = true;
    el.schoolBtn.setAttribute('aria-expanded', 'false');
    document.body.style.overflow = '';
    if (lastFocus) lastFocus.focus();
  }

  function renderRecent() {
    if (!el.recentRow) return;
    var items = state.recent.map(function (code) {
      return state.schools.filter(function (s) { return s.c === code; })[0];
    }).filter(Boolean);
    el.recentChips.innerHTML = '';
    el.recentRow.hidden = items.length === 0;
    items.forEach(function (s) {
      var b = document.createElement('button');
      b.type = 'button';
      b.className = 'chip chip--recent';
      b.textContent = s.n;
      b.setAttribute('aria-pressed', s.c === state.school.c ? 'true' : 'false');
      b.addEventListener('click', function () {
        closeSheet();
        if (s.c === state.school.c) return;
        selectSchool(s);
      });
      el.recentChips.appendChild(b);
    });
  }

  function renderRegionChips() {
    el.regionChips.innerHTML = '';
    state.regions.forEach(function (r) {
      var count = r === '전체' ? state.schools.length :
        state.schools.filter(function (s) { return s.r === r; }).length;
      if (!count) return;
      var b = document.createElement('button');
      b.type = 'button';
      b.className = 'chip chip--region';
      b.textContent = r;
      b.setAttribute('aria-pressed', state.region === r ? 'true' : 'false');
      b.addEventListener('click', function () {
        state.region = r;
        renderRegionChips();
        renderSchoolList();
      });
      el.regionChips.appendChild(b);
    });
    requestAnimationFrame(updateRegionFade);
  }

  function updateRegionFade() {
    var c = el.regionChips;
    if (!c) return;
    var max = c.scrollWidth - c.clientWidth;
    c.classList.toggle('no-left', c.scrollLeft <= 2);
    c.classList.toggle('no-right', c.scrollLeft >= max - 2);
  }

  var CHOSEONG = ['ㄱ','ㄲ','ㄴ','ㄷ','ㄸ','ㄹ','ㅁ','ㅂ','ㅃ','ㅅ','ㅆ','ㅇ','ㅈ','ㅉ','ㅊ','ㅋ','ㅌ','ㅍ','ㅎ'];
  function choseong(str) {
    var out = '';
    for (var i = 0; i < str.length; i++) {
      var c = str.charCodeAt(i);
      if (c >= 0xac00 && c <= 0xd7a3) out += CHOSEONG[Math.floor((c - 0xac00) / 588)];
      else out += str.charAt(i);
    }
    return out;
  }

  function score(s, q) {
    var name = s.n.replace(/\s+/g, '');
    if (name === q) return 0;
    if (name.indexOf(q) === 0) return 1;
    if (name.indexOf(q) > 0) return 2;
    return 9;
  }

  function markName(name, q) {
    if (!q) return escapeHtml(name);
    var i = name.toLowerCase().indexOf(q.toLowerCase());
    if (i < 0) return escapeHtml(name);
    return escapeHtml(name.slice(0, i)) +
      '<mark class="hit">' + escapeHtml(name.slice(i, i + q.length)) + '</mark>' +
      escapeHtml(name.slice(i + q.length));
  }

  function sortedSchools() {
    if (!state.schoolsSorted) {
      state.schoolsSorted = state.schools.slice().sort(function (a, b) {
        return a.n.localeCompare(b.n, 'ko');
      });
    }
    return state.schoolsSorted;
  }

  function renderSchoolList() {
    var q = state.query.trim().replace(/\s+/g, '');
    var all = sortedSchools();
    var base = state.region === '전체' ? all : all.filter(function (s) {
      return s.r === state.region;
    });
    var list = base;
    var cho = /^[ㄱ-ㅎ]+$/.test(q);
    if (q && cho) {
      list = base.filter(function (s) { return choseong(s.n.replace(/\s+/g, '')).indexOf(q) >= 0; })
        .sort(function (a, b) {
          var pa = choseong(a.n).indexOf(q), pb = choseong(b.n).indexOf(q);
          return pa - pb || a.n.localeCompare(b.n, 'ko');
        });
    } else if (q) {
      list = base.filter(function (s) { return s.n.replace(/\s+/g, '').indexOf(q) >= 0; })
        .sort(function (a, b) { return score(a, q) - score(b, q) || a.n.localeCompare(b.n, 'ko'); });
    }
    var shown = list.slice(0, LIST_CAP);

    el.schoolList.innerHTML = '';
    if (list.length) {
      el.sheetEmpty.hidden = true;
    } else {
      el.sheetEmpty.hidden = false;
      if (state.region !== '전체') {
        el.sheetEmpty.innerHTML = '<strong>' + escapeHtml(state.region) +
          '</strong> 지역에서는 찾지 못했습니다.' +
          '<br><button type="button" class="sheet__empty__btn" id="searchAllRegion">전체 지역에서 찾기</button>';
        var alt = document.getElementById('searchAllRegion');
        if (alt) {
          alt.addEventListener('click', function () {
            state.region = '전체';
            renderRegionChips();
            renderSchoolList();
            el.schoolSearch.focus();
          });
        }
      } else {
        el.sheetEmpty.innerHTML = '검색 결과가 없습니다. 학교 이름 일부나 초성(예: ㅇㅅㄱ)으로 다시 찾아보세요.';
      }
    }

    var meta = '';
    if (list.length) {
      meta = (state.region !== '전체' ? state.region + ' · ' : '') + fmt(list.length) + '곳';
      if (list.length > shown.length) meta += ' 중 ' + shown.length + '곳 표시 · 검색어로 좁혀 보세요';
    }
    el.sheetMeta.textContent = meta;

    shown.forEach(function (s) {
      var li = document.createElement('li');
      var b = document.createElement('button');
      b.type = 'button';
      b.className = 'school-item';
      b.setAttribute('role', 'option');
      b.setAttribute('aria-selected', s.c === state.school.c ? 'true' : 'false');
      b.innerHTML = '<span class="school-item__body">' +
          '<span class="school-item__name">' + markName(s.n, q) + '</span>' +
          '<span class="school-item__meta">' + escapeHtml(s.r) + (s.t ? ' · ' + escapeHtml(s.t) : '') + '</span>' +
        '</span>' +
        '<svg class="school-item__check" viewBox="0 0 20 20" fill="none" aria-hidden="true"><path d="M4.5 10.5l3.4 3.3 7.6-8" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>';
      b.addEventListener('click', function () {
        closeSheet();
        if (s.c === state.school.c) return;
        selectSchool(s);
      });
      li.appendChild(b);
      el.schoolList.appendChild(li);
    });
  }

  /* ── 이벤트 ───────────────────────────────────────────── */
  el.schoolBtn.addEventListener('click', openSheet);
  el.closeSheet.addEventListener('click', closeSheet);
  el.schoolSheet.addEventListener('click', function (e) {
    if (e.target.hasAttribute('data-close')) closeSheet();
  });
  el.schoolSearch.addEventListener('input', function () {
    state.query = this.value;
    updateSearchClear();
    renderSchoolList();
    el.schoolList.scrollTop = 0;
  });
  if (el.searchClear) {
    el.searchClear.addEventListener('click', function () {
      el.schoolSearch.value = '';
      state.query = '';
      updateSearchClear();
      renderSchoolList();
      el.schoolSearch.focus();
    });
  }
  el.regionChips.addEventListener('scroll', updateRegionFade, { passive: true });
  window.addEventListener('resize', function () {
    if (!el.schoolSheet.hidden) updateRegionFade();
  });

  /* 목록 키보드 이동 */
  function sheetItems() {
    return Array.prototype.slice.call(el.schoolList.querySelectorAll('.school-item'));
  }
  el.schoolList.addEventListener('keydown', function (e) {
    if (['ArrowDown', 'ArrowUp', 'Home', 'End'].indexOf(e.key) < 0) return;
    var items = sheetItems();
    if (!items.length) return;
    var i = items.indexOf(document.activeElement);
    var next = e.key === 'Home' ? 0 : e.key === 'End' ? items.length - 1 : e.key === 'ArrowDown' ? i + 1 : i - 1;
    if (next < 0) next = 0;
    if (next > items.length - 1) next = items.length - 1;
    e.preventDefault();
    items[next].focus();
  });
  el.schoolSearch.addEventListener('keydown', function (e) {
    if (e.key !== 'ArrowDown') return;
    var items = sheetItems();
    if (!items.length) return;
    e.preventDefault();
    items[0].focus();
  });
  function trapFocus(e) {
    if (e.key !== 'Tab' || el.schoolSheet.hidden) return;
    var nodes = el.schoolSheet.querySelectorAll('button, input, a[href], [tabindex]:not([tabindex="-1"])');
    var list = Array.prototype.filter.call(nodes, function (n) {
      return !n.disabled && n.offsetParent !== null;
    });
    if (!list.length) return;
    var first = list[0], last = list[list.length - 1];
    if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
    else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
  }
  document.addEventListener('keydown', function (e) {
    if (e.key === 'Escape' && !el.schoolSheet.hidden) closeSheet();
    trapFocus(e);
  });

  function renderMealType() {
    if (!el.mealTypeSeg) return;
    Array.prototype.forEach.call(el.mealTypeSeg.querySelectorAll('[data-meal]'), function (b) {
      b.setAttribute('aria-pressed', b.dataset.meal === state.mealType ? 'true' : 'false');
    });
  }
  if (el.mealTypeSeg) {
    Array.prototype.forEach.call(el.mealTypeSeg.querySelectorAll('[data-meal]'), function (b) {
      b.addEventListener('click', function () {
        if (b.dataset.meal === state.mealType) return;
        state.mealType = b.dataset.meal;
        writeCookie(CK_MEAL, state.mealType);
        renderMealType();
        var mon = state.weekStart || mondayOf(state.date);
        loadWeek(mon, { keepDate: true });
      });
    });
  }

  if (el.weekToggle) {
    el.weekToggle.addEventListener('click', function () {
      var open = el.weekView.hidden;
      el.weekView.hidden = !open;
      el.weekToggle.setAttribute('aria-expanded', open ? 'true' : 'false');
      el.weekToggle.classList.toggle('is-open', open);
      if (open) renderWeekView();
    });
  }
  if (el.shareBtn) el.shareBtn.addEventListener('click', copyLink);
  if (el.printBtn) el.printBtn.addEventListener('click', function () { window.print(); });

  if (el.safeToggle) {
    el.safeToggle.addEventListener('click', function () {
      state.safeOnly = !state.safeOnly;
      saveSafeOnly();
      renderSafeRow();
      if (state.status === 'ready') renderMeal();
    });
  }

  if (el.datePick) {
    el.datePick.addEventListener('change', function () {
      var v = this.value;
      if (!/^\d{4}-\d{2}-\d{2}$/.test(v) || v < MIN_DATE || v > maxDate()) {
        syncDatePick();
        return;
      }
      state.date = v;
      var mon = mondayOf(v);
      if (mon === state.weekStart) render();
      else loadWeek(mon, { keepDate: true });
    });
  }

  el.todayBtn.addEventListener('click', function () {
    var today = todayKey();
    if (mondayOf(today) === state.weekStart) {
      state.date = today;
      render();
    } else {
      state.date = today;
      loadWeek(mondayOf(today), { keepDate: true });
    }
  });

  el.prevWeek.addEventListener('click', function () {
    var target = mondayOf(state.date);
    var mon = addDays(target, -7);
    state.date = addDays(state.date, -7);
    loadWeek(mon, { keepDate: true });
  });
  el.nextWeek.addEventListener('click', function () {
    var mon = addDays(mondayOf(state.date), 7);
    state.date = addDays(state.date, 7);
    loadWeek(mon, { keepDate: true });
  });

  el.clearAllergy.addEventListener('click', function () {
    state.allergies.clear();
    saveAllergies();
    renderAllergyChips();
    renderSafeRow();
    if (state.weekMeals) { renderWeek(); renderMeal(); }
    renderWeekView();
  });

  /* ── 시작 ─────────────────────────────────────────────── */
  loadAllergies();
  loadSafeOnly();
  loadRecent();
  if (readCookie(CK_MEAL) === '3') state.mealType = '3';
  state.date = todayKey();

  fetch('./index.json')
    .then(function (r) { return r.json(); })
    .then(function (index) {
      state.allergens = index.allergens;
      state.regions = index.regions || ['전체'];
      state.schools = index.schools.map(function (s) {
        return { n: s.n, c: s.c, o: s.o, r: s.r, t: s.t, b: s.b };
      }).sort(function (a, b) {
        var ra = state.regions.indexOf(a.r), rb = state.regions.indexOf(b.r);
        return (ra < 0 ? 99 : ra) - (rb < 0 ? 99 : rb) || a.n.localeCompare(b.n, 'ko');
      });
      renderAllergyChips();
      renderSafeRow();
      var urlState = readUrlState();
      if (urlState.meal === '2' || urlState.meal === '3') state.mealType = urlState.meal;
      renderMealType();
      var start = initialSchool();
      if (urlState.school) {
        var picked = state.schools.filter(function (x) { return x.c === urlState.school; })[0];
        if (picked) start = picked;
      }
      state.school = start;
      el.schoolName.textContent = start.n;
      writeCookie(CK_SCHOOL, start.c);
      pushRecent(start.c);
      var urlDate = urlState.date;
      if (urlDate && /^\d{4}-\d{2}-\d{2}$/.test(urlDate) && urlDate >= MIN_DATE && urlDate <= maxDate()) {
        state.date = urlDate;
      }
      loadWeek(mondayOf(state.date), { keepDate: !!urlDate });
    })
    .catch(function () {
      el.mealCard.className = 'meal-card is-empty';
      el.mealCard.innerHTML = '<div class="empty"><p class="empty__title">서비스를 불러오지 못했습니다</p>' +
        '<p class="empty__text">잠시 후 새로고침해 주세요.</p></div>';
    });
})();
