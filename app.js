/*
 * 결혼식 축의금·답례품 정산기
 * 땅끝 청년어부 생존 노트 — https://blog.naver.com/vinza99
 *
 * 외부 라이브러리 없음. 파일 3개(index.html · style.css · app.js)를 GitHub Pages에 올리면 그대로 동작합니다.
 * 모든 기록은 브라우저 localStorage에만 저장되고 서버로 보내지 않습니다.
 * (은행 앱 캡처 OCR을 쓸 때만 tesseract.js 인식 엔진을 CDN에서 내려받습니다 — 사진·글자는 전송하지 않음)
 */
(function (global) {
  'use strict';

  /* =====================================================================
   * 1. 기준 상수
   * ===================================================================== */
  var STANDARDS = {
    verifiedAt: '2026-12-26',
    blogUrl: 'https://blog.naver.com/vinza99',
    benefitCalcUrl: 'https://a01049912497-crypto.github.io/benefit-calc-2027/',
    storageKey: 'wedding-gift-calc-v1',
    quickAmounts: [50000, 100000, 150000, 200000, 300000, 500000],
    quickMealCosts: [50000, 70000, 80000, 100000, 150000],
    quickFavorPrices: [10000, 15000, 20000],
    limits: {
      nameMax: 30,
      memoMax: 80,
      ticketsMax: 20,
      amountMax: 1000000000,
      costMax: 10000000
    },
    sides: [
      { key: 'groom', label: '신랑측' },
      { key: 'bride', label: '신부측' }
    ],
    relations: [
      { key: 'family', label: '친척' },
      { key: 'work', label: '직장' },
      { key: 'friend', label: '지인' },
      { key: 'group', label: '모임' },
      { key: 'other', label: '기타' }
    ],
    ocr: {
      scriptUrl: 'https://cdn.jsdelivr.net/npm/tesseract.js@5.1.1/dist/tesseract.min.js',
      workerPath: 'https://cdn.jsdelivr.net/npm/tesseract.js@5.1.1/dist/worker.min.js',
      corePath: 'https://cdn.jsdelivr.net/npm/tesseract.js-core@5.1.1',
      langPath: 'https://tessdata.projectnaptha.com/4.0.0',
      lang: 'kor+eng'
    },
    deposit: {
      minAmount: 100,
      minBareAmount: 1000
    }
  };

  var sideLabel = {};
  var relationLabel = {};
  var relationKeys = [];
  STANDARDS.sides.forEach(function (s) { sideLabel[s.key] = s.label; });
  STANDARDS.relations.forEach(function (r) { relationLabel[r.key] = r.label; relationKeys.push(r.key); });

  /* =====================================================================
   * 2. 공통 도우미
   * ===================================================================== */
  function clampInt(n, min, max) {
    return Math.min(max, Math.max(min, Math.round(Number(n) || 0)));
  }

  function toHalfWidthDigits(s) {
    return String(s == null ? '' : s).replace(/[０-９]/g, function (c) {
      return String.fromCharCode(c.charCodeAt(0) - 0xFEE0);
    });
  }

  /** '50,000원' · '₩50000' · 50000 → 50000 */
  function parseAmountDigits(v) {
    if (typeof v === 'number') return Number.isFinite(v) ? Math.max(0, Math.round(v)) : 0;
    var d = toHalfWidthDigits(v).replace(/[^\d]/g, '');
    return d ? parseInt(d, 10) : 0;
  }

  function toInt(v, fallback) {
    if (v === null || v === undefined || v === '') return fallback;
    if (typeof v === 'number') return Number.isFinite(v) ? Math.round(v) : fallback;
    var d = toHalfWidthDigits(v).replace(/[^\d]/g, '');
    if (!d) return fallback;
    var n = parseInt(d, 10);
    return Number.isFinite(n) ? n : fallback;
  }

  function fmt(n) {
    var v = Math.round(Number(n) || 0);
    var neg = v < 0;
    var s = String(Math.abs(v)).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
    return (neg ? '-' : '') + s;
  }

  function fmtWon(n) {
    return fmt(n) + '원';
  }

  function fmtSignedWon(n) {
    var v = Math.round(Number(n) || 0);
    if (v > 0) return '+' + fmt(v) + '원';
    if (v < 0) return '-' + fmt(-v) + '원';
    return '0원';
  }

  function pad2(n) {
    return (n < 10 ? '0' : '') + n;
  }

  function cleanText(v, max) {
    var s = String(v == null ? '' : v).replace(/[\r\n\t]+/g, ' ').replace(/\s+/g, ' ').trim();
    return max ? s.slice(0, max) : s;
  }

  function validSide(v) {
    return v === 'groom' || v === 'bride' ? v : null;
  }

  function validRelation(v) {
    return relationLabel[v] ? v : null;
  }

  var idCounter = 0;
  function makeId() {
    idCounter += 1;
    return 'e' + Date.now().toString(36) + idCounter.toString(36) + Math.random().toString(36).slice(2, 6);
  }

  /* =====================================================================
   * 3. 봉투 데이터 (순수 함수)
   * ===================================================================== */
  function normalizeEntry(raw) {
    if (!raw || typeof raw !== 'object') return null;
    var L = STANDARDS.limits;
    var name = cleanText(raw.name, L.nameMax);
    if (!name) return null;
    var createdAt = Number.isFinite(Number(raw.createdAt)) ? Number(raw.createdAt) : Date.now();
    return {
      id: (typeof raw.id === 'string' && raw.id) ? raw.id : makeId(),
      name: name,
      side: validSide(raw.side) || 'groom',
      relation: validRelation(raw.relation) || 'other',
      amount: clampInt(parseAmountDigits(raw.amount), 0, L.amountMax),
      tickets: clampInt(toInt(raw.tickets, 1), 0, L.ticketsMax),
      favor: raw.favor === true || raw.favor === 'true' || raw.favor === 1,
      memo: cleanText(raw.memo, L.memoMax),
      createdAt: createdAt
    };
  }

  /** 입력 폼 값 검사 → { ok, errors, value } */
  function validateEntryInput(input) {
    var raw = input || {};
    var L = STANDARDS.limits;
    var name = cleanText(raw.name, L.nameMax);
    var amount = parseAmountDigits(raw.amount);
    var errors = {};
    if (!name) errors.name = '이름을 적어 주세요.';
    if (!amount) errors.amount = '축의금 금액을 넣어 주세요.';
    else if (amount > L.amountMax) errors.amount = '금액이 너무 커요. 다시 확인해 주세요.';
    var value = {
      name: name,
      side: validSide(raw.side) || 'groom',
      relation: validRelation(raw.relation) || 'other',
      amount: amount,
      tickets: clampInt(toInt(raw.tickets, 1), 0, L.ticketsMax),
      favor: !!raw.favor,
      memo: cleanText(raw.memo, L.memoMax)
    };
    return { ok: !errors.name && !errors.amount, errors: errors, value: value };
  }

  function addEntry(entries, value, now) {
    var L = STANDARDS.limits;
    var entry = {
      id: makeId(),
      name: cleanText(value.name, L.nameMax),
      side: validSide(value.side) || 'groom',
      relation: validRelation(value.relation) || 'other',
      amount: clampInt(parseAmountDigits(value.amount), 0, L.amountMax),
      tickets: clampInt(toInt(value.tickets, 1), 0, L.ticketsMax),
      favor: !!value.favor,
      memo: cleanText(value.memo, L.memoMax),
      createdAt: Number.isFinite(now) ? now : Date.now()
    };
    return (entries || []).concat([entry]);
  }

  function updateEntry(entries, id, value) {
    var L = STANDARDS.limits;
    return (entries || []).map(function (e) {
      if (e.id !== id) return e;
      return {
        id: e.id,
        name: cleanText(value.name, L.nameMax),
        side: validSide(value.side) || e.side,
        relation: validRelation(value.relation) || e.relation,
        amount: clampInt(parseAmountDigits(value.amount), 0, L.amountMax),
        tickets: clampInt(toInt(value.tickets, e.tickets), 0, L.ticketsMax),
        favor: !!value.favor,
        memo: cleanText(value.memo, L.memoMax),
        createdAt: e.createdAt
      };
    });
  }

  function removeEntry(entries, id) {
    return (entries || []).filter(function (e) { return e.id !== id; });
  }

  /** 처음 방문자용 샘플 3건 (createdAt이 클수록 목록 위에 표시) */
  function sampleEntries(now) {
    var t = Number.isFinite(now) ? now : Date.now();
    return [
      { id: 'sample-1', name: '김영수', side: 'groom', relation: 'family', amount: 200000, tickets: 2, favor: true, memo: '큰아버지', createdAt: t - 1000 },
      { id: 'sample-2', name: '박지은', side: 'bride', relation: 'work', amount: 100000, tickets: 1, favor: true, memo: '', createdAt: t - 2000 },
      { id: 'sample-3', name: '이철민', side: 'groom', relation: 'friend', amount: 50000, tickets: 0, favor: false, memo: '불참, 축의만', createdAt: t - 3000 }
    ];
  }

  function emptyBucket() {
    return { count: 0, amount: 0, tickets: 0, favorCount: 0, average: 0 };
  }

  function finishBucket(b) {
    b.average = b.count > 0 ? Math.round(b.amount / b.count) : 0;
    return b;
  }

  /** 전체 정산 요약: 합계 · 측별 · 관계별 · 식권/답례품 · 식대 차액 */
  function computeSummary(entries, settings) {
    var L = STANDARDS.limits;
    var list = Array.isArray(entries) ? entries : [];
    var st = settings || {};
    var mealUnit = clampInt(toInt(st.mealUnit, 0), 0, L.costMax);
    var favorUnit = clampInt(toInt(st.favorUnit, 0), 0, L.costMax);

    var totalAmount = 0;
    var totalTickets = 0;
    var favorCount = 0;
    var sides = { groom: emptyBucket(), bride: emptyBucket() };
    var rel = {};
    relationKeys.forEach(function (k) { rel[k] = emptyBucket(); });

    list.forEach(function (e) {
      var amount = typeof e.amount === 'number' ? Math.round(e.amount) : parseAmountDigits(e.amount);
      var tickets = typeof e.tickets === 'number' ? Math.round(e.tickets) : toInt(e.tickets, 0);
      var favor = e.favor ? 1 : 0;
      totalAmount += amount;
      totalTickets += tickets;
      favorCount += favor;

      var sideKey = sides[e.side] ? e.side : 'groom';
      sides[sideKey].count += 1;
      sides[sideKey].amount += amount;
      sides[sideKey].tickets += tickets;
      sides[sideKey].favorCount += favor;

      var relKey = rel[e.relation] ? e.relation : 'other';
      rel[relKey].count += 1;
      rel[relKey].amount += amount;
      rel[relKey].tickets += tickets;
      rel[relKey].favorCount += favor;
    });

    finishBucket(sides.groom);
    finishBucket(sides.bride);
    var relationList = STANDARDS.relations.map(function (r) {
      var b = finishBucket(rel[r.key]);
      return { key: r.key, label: r.label, count: b.count, amount: b.amount, tickets: b.tickets, favorCount: b.favorCount, average: b.average };
    });

    var mealCost = mealUnit * totalTickets;
    var favorCost = favorUnit * favorCount;
    return {
      count: list.length,
      totalAmount: totalAmount,
      totalTickets: totalTickets,
      favorCount: favorCount,
      averageAmount: list.length ? Math.round(totalAmount / list.length) : 0,
      sides: sides,
      relations: rel,
      relationList: relationList,
      settings: { mealUnit: mealUnit, favorUnit: favorUnit },
      mealCost: mealCost,
      favorCost: favorCost,
      net: totalAmount - mealCost - favorCost
    };
  }

  /** 측/관계/검색어 필터 (요약에는 쓰지 않고 목록에만 쓴다) */
  function filterEntries(entries, filter) {
    var f = filter || {};
    var side = f.side && f.side !== 'all' ? f.side : 'all';
    var relation = f.relation && f.relation !== 'all' ? f.relation : 'all';
    var q = String(f.query == null ? '' : f.query).trim().toLowerCase();
    return (entries || []).filter(function (e) {
      if (side !== 'all' && e.side !== side) return false;
      if (relation !== 'all' && e.relation !== relation) return false;
      if (q) {
        var hay = (String(e.name || '') + ' ' + String(e.memo || '')).toLowerCase();
        if (hay.indexOf(q) < 0) return false;
      }
      return true;
    });
  }

  /** 화면·CSV·상세 요약에 쓰는 표시 순서: 최신 입력이 위로 */
  function sortForDisplay(entries) {
    return (entries || []).slice().sort(function (a, b) {
      return (Number(b.createdAt) || 0) - (Number(a.createdAt) || 0);
    });
  }

  /* =====================================================================
   * 4. 저장(localStorage) · CSV · 공유 텍스트
   * ===================================================================== */
  function emptyState() {
    return { entries: [], settings: { mealUnit: 0, favorUnit: 0 } };
  }

  function serializeState(state) {
    var s = state || {};
    var st = s.settings || {};
    var L = STANDARDS.limits;
    return JSON.stringify({
      v: 1,
      entries: Array.isArray(s.entries) ? s.entries : [],
      settings: {
        mealUnit: clampInt(toInt(st.mealUnit, 0), 0, L.costMax),
        favorUnit: clampInt(toInt(st.favorUnit, 0), 0, L.costMax)
      }
    });
  }

  function loadState(rawStr) {
    var base = emptyState();
    if (!rawStr) return base;
    var parsed;
    try { parsed = JSON.parse(rawStr); } catch (err) { return base; }
    if (!parsed || typeof parsed !== 'object') return base;

    var entries = [];
    if (Array.isArray(parsed.entries)) {
      var seen = {};
      parsed.entries.forEach(function (raw) {
        var e = normalizeEntry(raw);
        if (!e) return;
        if (seen[e.id]) e.id = makeId();
        seen[e.id] = true;
        entries.push(e);
      });
    }
    var st = (parsed.settings && typeof parsed.settings === 'object') ? parsed.settings : {};
    var L = STANDARDS.limits;
    return {
      entries: entries,
      settings: {
        mealUnit: clampInt(toInt(st.mealUnit, 0), 0, L.costMax),
        favorUnit: clampInt(toInt(st.favorUnit, 0), 0, L.costMax)
      }
    };
  }

  function todayString(dateObj) {
    var d = dateObj instanceof Date ? dateObj : new Date();
    return d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate());
  }

  /** CSV 셀: 쉼표·따옴표·줄바꿈은 감싸고, 수식 주입(= + - @)은 막는다 */
  function csvCell(value) {
    var s = value == null ? '' : String(value);
    s = s.replace(/\r\n?/g, '\n');
    if (/^[=+\-@\t]/.test(s)) s = "'" + s;
    if (/[",\n]/.test(s)) s = '"' + s.replace(/"/g, '""') + '"';
    return s;
  }

  function csvNum(n) {
    return String(Math.round(Number(n) || 0));
  }

  function csvFilename(dateStr) {
    return 'wedding-gift-settlement-' + (dateStr || todayString(new Date())) + '.csv';
  }

  /** UTF-8 BOM 포함 CSV 문자열 (엑셀에서 한글 안 깨짐) */
  function buildCsv(entries, settings, dateStr) {
    var list = Array.isArray(entries) ? entries : [];
    var s = computeSummary(list, settings);
    var lines = [];
    lines.push(['번호', '이름', '소속', '관계', '축의금(원)', '식권(장)', '답례품', '메모'].map(csvCell).join(','));
    list.forEach(function (e, i) {
      lines.push([
        csvNum(i + 1),
        csvCell(e.name),
        csvCell(sideLabel[e.side] || sideLabel.groom),
        csvCell(relationLabel[e.relation] || relationLabel.other),
        csvNum(e.amount),
        csvNum(e.tickets),
        csvCell(e.favor ? 'O' : 'X'),
        csvCell(e.memo || '')
      ].join(','));
    });
    lines.push('');
    lines.push([csvCell('[정산 요약]'), csvCell('값')].join(','));
    var rows = [
      ['총 축의금(원)', s.totalAmount],
      ['총 봉투 수', s.count],
      ['신랑측 합계(원)', s.sides.groom.amount],
      ['신부측 합계(원)', s.sides.bride.amount],
      ['총 식권(장)', s.totalTickets],
      ['총 답례품(개)', s.favorCount],
      ['1인당 식대(원)', s.settings.mealUnit],
      ['총 식대(원)', s.mealCost],
      ['답례품 단가(원)', s.settings.favorUnit],
      ['총 답례품비(원)', s.favorCost],
      ['순수 차액(원)', s.net]
    ];
    rows.forEach(function (r) {
      lines.push(csvCell(r[0]) + ',' + csvNum(r[1]));
    });
    return '\uFEFF' + lines.join('\r\n') + '\r\n';
  }

  /** 카톡 가족방에 붙여넣을 요약문 (기본: 합계만 / includeDetails: 이름별 내역 포함) */
  function buildSummaryText(summary, entries, opts) {
    var s = summary;
    var o = opts || {};
    var list = Array.isArray(entries) ? entries : [];
    var out = [];
    out.push('[축의금 정산 요약]');
    if (!s || !s.count) {
      out.push('아직 기록한 봉투가 없어요.');
      out.push('');
      out.push('— 땅끝 청년어부 생존 노트 결혼식 축의금 정산기');
      return out.join('\n');
    }
    out.push('총 축의금: ' + fmtWon(s.totalAmount) + ' (' + s.count + '건)');
    out.push('· 신랑측 ' + fmtWon(s.sides.groom.amount) + ' (' + s.sides.groom.count + '건) / 신부측 ' + fmtWon(s.sides.bride.amount) + ' (' + s.sides.bride.count + '건)');
    out.push('총 식권: ' + s.totalTickets + '장 · 총 답례품: ' + s.favorCount + '개');
    out.push('1건당 평균: ' + fmtWon(s.averageAmount));

    var relParts = s.relationList.filter(function (r) { return r.count > 0; }).map(function (r) {
      return r.label + ' ' + fmtWon(r.amount) + '(' + r.count + '건)';
    });
    if (relParts.length) out.push('관계별: ' + relParts.join(' · '));

    if (s.settings.mealUnit > 0 || s.settings.favorUnit > 0) {
      out.push('');
      out.push('[식대·답례품 차액]');
      out.push('총 식대: ' + fmtWon(s.mealCost) + ' (1인당 ' + fmtWon(s.settings.mealUnit) + ' × 식권 ' + s.totalTickets + '장)');
      out.push('총 답례품비: ' + fmtWon(s.favorCost) + ' (개당 ' + fmtWon(s.settings.favorUnit) + ' × ' + s.favorCount + '개)');
      var netWord = s.net > 0 ? '남는 금액' : (s.net < 0 ? '부족한 금액' : '본전');
      out.push('순수 차액: ' + fmtSignedWon(s.net) + (s.net !== 0 ? ' (' + netWord + ')' : ''));
    } else {
      out.push('');
      out.push('식대·답례품 단가를 아직 안 넣어서 순수 차액 = 총 축의금 ' + fmtWon(s.totalAmount));
    }

    if (o.includeDetails && list.length) {
      out.push('');
      out.push('[받은 봉투 ' + list.length + '건]');
      list.forEach(function (e, i) {
        var line = (i + 1) + '. ' + e.name + ' (' + (sideLabel[e.side] || '') + '·' + (relationLabel[e.relation] || '') + ') ' +
          fmtWon(e.amount) + ' · 식권 ' + e.tickets + '장 · 답례품 ' + (e.favor ? 'O' : 'X');
        if (e.memo) line += ' · ' + e.memo;
        out.push(line);
      });
    }
    out.push('');
    out.push('— 땅끝 청년어부 생존 노트 결혼식 축의금 정산기');
    return out.join('\n');
  }

  /* =====================================================================
   * 5. 계좌 입금 내역 파서 (문자·알림톡 복붙 / OCR 결과 공용 · 순수 함수)
   * ===================================================================== */
  var DEPOSIT_OUTFLOW_RE = /(출금|결제|사용|지출|납부|구매|충전|취소|반환|수수료|보냄|송금\s*완료|이체\s*완료|출금\s*완료|에게(?!서)|께(?!서))/;

  var DEPOSIT_STOP_TOKENS = [
    '입금', '출금', '이체', '송금', '완료', '입금완료', '이체완료', '송금완료', '알림', '알림톡', '문자',
    '잔액', '계좌', '계좌번호', '카드', '결제', '사용', '취소', '반환', '보냄', '받음', '도착', '어제', '오늘',
    '오전', '오후', '방금', '고객', '고객님', '주식회사', '입금액', '보낸분', '보낸사람', '입금자', '송금인',
    '받는분', '받는사람', '적요', '메모', '내역', '거래', '이용', '앱', '뱅킹', '수수료', '자동이체', '받기',
    '이체금액', '은행', '뱅크', '국민', '신한', '우리', '하나', '농협', '기업', '제일', '토스', '카카오', '카뱅',
    '카카오뱅크', '토스뱅크', '국민은행', '신한은행', '우리은행', '하나은행', '농협은행', '기업은행', '제일은행',
    '케이', '케이뱅크', 'ibk', 'kb', 'nh', 'sc', '우체국', '신협', '수협', '새마을금고', '당행', '타행', '계좌입금',
    '입출금', '통장', '예금', '페이', '결제완료', '승인', '취소됨', '거절', '실패', '성공', '정상'
  ];
  var DEPOSIT_STOP = {};
  DEPOSIT_STOP_TOKENS.forEach(function (t) { DEPOSIT_STOP[t] = true; });

  var DEPOSIT_BAD_NAME_RE = /(은행|뱅크|카드|입금|출금|계좌|잔액|송금|이체|알림|완료|수수료|결제|취소|거래|내역)/;

  function isOutflowLine(line) {
    return DEPOSIT_OUTFLOW_RE.test(String(line == null ? '' : line));
  }

  function validYMD(y, m, d) {
    return m >= 1 && m <= 12 && d >= 1 && d <= 31 && y >= 2000 && y <= 2099;
  }

  /** 줄에서 날짜·시간을 뽑는다 (있으면 메모에 기록) */
  function extractDateTime(line) {
    var s = toHalfWidthDigits(String(line == null ? '' : line));
    var date = '';
    var time = '';
    var m;

    if ((m = s.match(/(20\d{2})\s*[.\-\/]\s*(\d{1,2})\s*[.\-\/]\s*(\d{1,2})/))) {
      if (validYMD(Number(m[1]), Number(m[2]), Number(m[3]))) {
        date = m[1] + '-' + pad2(Number(m[2])) + '-' + pad2(Number(m[3]));
      }
    }
    if (!date) {
      m = s.match(/(\d{1,2})\s*월\s*(\d{1,2})\s*일/);
      if (m && validYMD(2026, Number(m[1]), Number(m[2]))) {
        var yearM = s.match(/(20\d{2})\s*년/);
        if (yearM) date = yearM[1] + '-' + pad2(Number(m[1])) + '-' + pad2(Number(m[2]));
        else date = Number(m[1]) + '/' + Number(m[2]);
      }
    }
    if (!date) {
      m = s.match(/(?:^|[\s(\[|,])(\d{1,2})\s*[\/.\-]\s*(\d{1,2})(?=[\s)\]|,]|$)/);
      if (m && validYMD(2026, Number(m[1]), Number(m[2]))) {
        date = Number(m[1]) + '/' + Number(m[2]);
      }
    }

    m = s.match(/(?:^|[^\d])(오전|오후|AM|PM|am|pm)?\s*(\d{1,2}):(\d{2})(?::\d{2})?(?!\d)/);
    if (m) {
      var hh = Number(m[2]);
      var mi = Number(m[3]);
      var ap = (m[1] || '').toLowerCase();
      if (hh >= 0 && hh <= 23 && mi >= 0 && mi <= 59) {
        if ((ap === '오후' || ap === 'pm') && hh < 12) hh += 12;
        if ((ap === '오전' || ap === 'am') && hh === 12) hh = 0;
        time = pad2(hh) + ':' + pad2(mi);
      }
    }
    if (!time) {
      m = s.match(/(오전|오후)\s*(\d{1,2})\s*시(?:\s*(\d{1,2})\s*분)?/);
      if (m) {
        var h2 = Number(m[2]);
        var m2 = m[3] ? Number(m[3]) : 0;
        if (m[1] === '오후' && h2 < 12) h2 += 12;
        if (m[1] === '오전' && h2 === 12) h2 = 0;
        if (h2 >= 0 && h2 <= 23 && m2 >= 0 && m2 <= 59) time = pad2(h2) + ':' + pad2(m2);
      }
    }

    if (!date && !time) return null;
    return { date: date, time: time, label: [date, time].filter(Boolean).join(' ') };
  }

  /** 금액·잔액·계좌·날짜 잡음을 걷어내고 이름/금액만 남길 준비를 한다 */
  function stripLineNoise(line) {
    var s = toHalfWidthDigits(String(line == null ? '' : line));
    s = s.replace(/\[[^\]]*\]/g, ' ').replace(/【[^】]*】/g, ' ');
    // 괄호 안 잔액·계좌 안내
    s = s.replace(/\((?:[^)]*(?:잔\s*액|계좌)[^)]*)\)/g, ' ');
    // 잔액
    s = s.replace(/(?:잔\s*액|남은\s*금액|현재\s*잔액)\s*[:：]?\s*[+\-]?\s*₩?\s*[\d,\.]+\s*원?/g, ' ');
    // 계좌번호
    s = s.replace(/(?:입금)?\s*계좌(?:\s*번호)?\s*[:：]?\s*[\d\-*]+/g, ' ');
    s = s.replace(/\b\d{2,6}(?:[-*]\d{1,6}){2,3}(?:[-*]\d{1,4})?\b/g, ' ');
    s = s.replace(/\b\d{2,4}-\d{3,4}-\d{4}\b/g, ' ');
    s = s.replace(/\b\d{9,}\b(?!\s*원)/g, ' ');
    // 천 단위 구분: '100, 000' → '100,000', OCR이 ','를 '.'로 읽은 경우 보정
    s = s.replace(/(\d)\s*,\s*(\d{3})(?!\d)/g, '$1,$2');
    s = s.replace(/(\d{1,3})\.(\d{3})(?!\d)/g, '$1,$2');
    // 날짜·시간
    s = s.replace(/20\d{2}\s*[.\-\/]\s*\d{1,2}\s*[.\-\/]\s*\d{1,2}/g, ' ');
    s = s.replace(/20\d{2}\s*년/g, ' ');
    s = s.replace(/\d{1,2}\s*월\s*\d{1,2}\s*일/g, ' ');
    s = s.replace(/(^|[\s(\[|,])\d{1,2}\s*[\/.\-]\s*\d{1,2}(?=[\s)\]|,]|$)/g, '$1 ');
    s = s.replace(/(^|[^\d])(?:오전|오후|AM|PM|am|pm)?\s*\d{1,2}:\d{2}(?::\d{2})?(?!\d)/g, '$1 ');
    s = s.replace(/(?:오전|오후)\s*\d{1,2}\s*시(?:\s*\d{1,2}\s*분)?/g, ' ');
    s = s.replace(/₩/g, ' ');
    return s.replace(/\s+/g, ' ').trim();
  }

  /**
   * 정리된 줄에서 입금 금액 후보를 뽑는다.
   * 반환: null | { outflow: true } | { value, confidence }
   */
  function extractAmounts(cleaned) {
    var s = String(cleaned || '');
    var cands = [];
    var seen = {};
    var mask = s.split('');

    function erase(start, end) {
      for (var k = start; k < end; k++) mask[k] = ' ';
    }
    function push(numStr, sign, start, end, hasWon, hasComma) {
      var value = parseInt(numStr.replace(/,/g, ''), 10);
      if (!Number.isFinite(value)) return;
      var key = start + ':' + value;
      if (seen[key]) return;
      seen[key] = true;
      var confidence = hasWon ? 3 : (hasComma ? 2 : 1);
      cands.push({ value: value, sign: sign || '', start: start, confidence: confidence, hasWon: hasWon, hasComma: hasComma });
    }

    // 1) '...원' 이 붙은 숫자
    var re1 = /([+\-−])?\s*(\d{1,3}(?:,\d{3})+|\d{1,9})\s*원/g;
    var m;
    while ((m = re1.exec(s))) {
      var numStart = m.index + m[0].indexOf(m[2], m[1] ? m[1].length : 0);
      push(m[2], m[1], numStart, m.index + m[0].length, true, m[2].indexOf(',') >= 0);
      erase(m.index, m.index + m[0].length);
    }

    var masked = mask.join('');

    // 2) 쉼표가 있는 숫자 (원 없이)
    var re2 = /([+\-−])?\s*(\d{1,3}(?:,\d{3})+)(?!\d)/g;
    while ((m = re2.exec(masked))) {
      var s2 = m.index + m[0].indexOf(m[2], m[1] ? m[1].length : 0);
      push(m[2], m[1], s2, m.index + m[0].length, false, true);
    }

    // 3) 부호가 붙은 숫자 (+50,000 / -30,000) — 쉼표 숫자는 2)에서 이미 처리됨
    var re3 = /([+\-−])\s*(\d{2,9})(?![\d,])/g;
    while ((m = re3.exec(masked))) {
      var s3 = m.index + m[0].indexOf(m[2], 1);
      push(m[2], m[1], s3, m.index + m[0].length, false, false);
    }

    // 4) 부호·단위 없는 숫자 (4~8자리) — 마지막 수단
    var re4 = /(?:^|[^\d,])(\d{4,8})(?!\d)/g;
    while ((m = re4.exec(masked))) {
      var s4 = m.index + m[0].indexOf(m[1]);
      var bare = parseInt(m[1], 10);
      if (bare >= STANDARDS.deposit.minBareAmount) push(m[1], '', s4, m.index + m[0].length, false, false);
    }

    if (!cands.length) return null;

    // 음수 부호가 명확한 금액만 있으면 출금으로 본다
    var positive = cands.filter(function (c) { return c.sign !== '-' && c.sign !== '−'; });
    var negatives = cands.filter(function (c) { return c.sign === '-' || c.sign === '−'; });
    if (!positive.length) return { outflow: true };

    var best = null;
    positive.forEach(function (c) {
      if (c.value < STANDARDS.deposit.minAmount || c.value > STANDARDS.limits.amountMax) return;
      if (!best) { best = c; return; }
      if (c.confidence > best.confidence || (c.confidence === best.confidence && c.start < best.start)) best = c;
    });

    if (!best) {
      return negatives.length ? { outflow: true } : null;
    }
    return { value: best.value, confidence: best.confidence };
  }

  var NAME_PARTICLE = '(?:이|가|은|는|을|를|의|도|만|과|와|로|으로|께|께서|에게|에게서|한테|한테서)';

  function cleanNameToken(tok) {
    var t = String(tok == null ? '' : tok).replace(/^[^가-힣*]+|[^가-힣*]+$/g, '');
    t = t.replace(new RegExp('(?:님|씨)' + NAME_PARTICLE + '?$'), '');
    // "홍길동이"처럼 4글자 이상일 때만 조사를 떼어 낸다 ("박지은" 같은 3글자 이름 보호)
    if (t.length >= 4) t = t.replace(new RegExp(NAME_PARTICLE + '$'), '');
    return t;
  }

  function isValidNameToken(t) {
    if (!t || t.length < 2 || t.length > 6) return false;
    if (!/^[가-힣*]+$/.test(t)) return false;
    if (t.replace(/\*/g, '').length < 1) return false;
    if (DEPOSIT_STOP[t.toLowerCase()]) return false;
    if (DEPOSIT_BAD_NAME_RE.test(t)) return false;
    return true;
  }

  /** 정리된 줄에서 입금자 이름을 뽑는다. 없으면 '' */
  function extractName(cleanedLine) {
    var s = String(cleanedLine || '');
    // 금액으로 보이는 토막 제거
    s = s.replace(/[+\-−]?\s*(?:\d{1,3}(?:,\d{3})+|\d+)\s*원?/g, ' ');
    var m;
    m = s.match(/(?:입금자|보낸\s*(?:분|사람)|송금인|받는\s*(?:분|사람)|from)\s*[:：]?\s*([가-힣*]{2,6})/i);
    if (m) {
      var labeled = cleanNameToken(m[1]);
      if (isValidNameToken(labeled)) return labeled;
    }
    var tokens = s.split(/[\s,，/|:：()\[\]{}·•~_+=<>"'“”‘’-]+/).filter(Boolean);

    // 1차: 토큰 하나하나 (홍길동 / 홍길동님이 / 홍*동)
    for (var i = 0; i < tokens.length; i++) {
      var t = cleanNameToken(tokens[i]);
      if (isValidNameToken(t)) return t;
    }
    // 2차: OCR이 '홍 길 동'처럼 한 글자씩 띄어 놓은 경우 합치기 (연속된 한 글자 토큰을 다 모아서 검사)
    var run = '';
    for (var j = 0; j <= tokens.length; j++) {
      var tk = j < tokens.length ? tokens[j] : null;
      if (tk !== null && /^[가-힣]$/.test(tk)) {
        run += tk;
        continue;
      }
      if (run.length >= 2) {
        var cleanedRun = cleanNameToken(run);
        if (isValidNameToken(cleanedRun)) return cleanedRun;
      }
      run = '';
    }
    return '';
  }

  /**
   * 입금 알림 문자·앱 내역·OCR 글자를 줄 단위로 읽어 입금 후보를 만든다.
   * 카카오뱅크처럼 여러 줄에 걸친 알림도 이름/날짜 줄을 다음 금액 줄과 묶는다.
   * 반환: [{ name, amount, memo, date, raw }]
   */
  function parseDepositText(text) {
    var src = toHalfWidthDigits(String(text == null ? '' : text)).replace(/\r\n?/g, '\n');
    var lines = src.split('\n');
    var records = [];
    var pendingNames = [];
    var pendingDate = '';
    var skipNext = false;

    function resetPending() {
      pendingNames = [];
      pendingDate = '';
    }

    for (var i = 0; i < lines.length; i++) {
      if (skipNext) { skipNext = false; continue; }
      var raw = lines[i].trim();
      if (!raw) { resetPending(); continue; }
      if (/^\[[^\]]+\]$/.test(raw) || /^【[^】]+】$/.test(raw)) { resetPending(); continue; }
      if (isOutflowLine(raw)) { resetPending(); continue; }

      var dt = extractDateTime(raw);
      var cleaned = stripLineNoise(raw);
      var amt = extractAmounts(cleaned);

      if (amt && amt.outflow) { resetPending(); continue; }

      if (!amt) {
        var nameOnly = extractName(cleaned);
        if (nameOnly) {
          pendingNames.push(nameOnly);
          if (pendingNames.length > 3) pendingNames.shift();
        }
        if (dt) pendingDate = dt.label;
        continue;
      }

      var name = extractName(cleaned);
      var dateLabel = dt ? dt.label : '';

      // 바로 다음 줄이 순수 날짜 줄이면 그 줄의 날짜를 쓴다 (카카오뱅크 형식: 금액 → 날짜)
      if (!dateLabel && i + 1 < lines.length) {
        var nextLine = lines[i + 1].trim();
        if (nextLine && !isOutflowLine(nextLine) && !/^\[[^\]]+\]$/.test(nextLine)) {
          var nextDt = extractDateTime(nextLine);
          if (nextDt) {
            var nextCleaned = stripLineNoise(nextLine);
            var nextAmt = extractAmounts(nextCleaned);
            var nextName = extractName(nextCleaned);
            if (!nextAmt && (!nextName || !name)) {
              dateLabel = nextDt.label;
              if (!name && nextName) name = nextName;
              skipNext = true;
            }
          }
        }
      }

      // 바로 다음 줄이 이름만 있는 줄이면 이름으로 쓴다
      if (!name && i + 1 < lines.length) {
        var nameLine = lines[i + 1].trim();
        if (nameLine && !isOutflowLine(nameLine) && !/^\[[^\]]+\]$/.test(nameLine)) {
          var nameCleaned = stripLineNoise(nameLine);
          if (!extractAmounts(nameCleaned)) {
            var nextNameOnly = extractName(nameCleaned);
            if (nextNameOnly) { name = nextNameOnly; skipNext = true; }
          }
        }
      }

      if (!name && pendingNames.length) name = pendingNames[pendingNames.length - 1];
      if (!dateLabel && pendingDate) dateLabel = pendingDate;

      records.push({
        name: name || '',
        amount: amt.value,
        memo: dateLabel,
        date: dateLabel,
        raw: raw
      });
      resetPending();
    }
    return records;
  }

  /* =====================================================================
   * 6. 중복 의심 표시 (순수 함수)
   * ===================================================================== */
  function entryKey(name, amount) {
    return cleanText(name, STANDARDS.limits.nameMax).replace(/\s+/g, '') + '|' + Math.round(Number(amount) || 0);
  }

  /**
   * 후보 목록에 duplicate(이미 있거나 앞 후보와 같은 이름+금액) · needsReview(이름/금액 없음) ·
   * selected(기본 체크 여부)를 붙여 돌려준다. 중복 의심과 확인 필요는 기본 체크 해제.
   */
  function markDuplicates(candidates, existingEntries) {
    var seen = {};
    (existingEntries || []).forEach(function (e) {
      if (!e || !cleanText(e.name)) return;
      seen[entryKey(e.name, e.amount)] = true;
    });
    return (candidates || []).map(function (c) {
      var name = cleanText(c.name, STANDARDS.limits.nameMax);
      var amount = Math.round(Number(c.amount) || 0);
      var needsReview = !name || !(amount > 0);
      var key = entryKey(name, amount);
      var duplicate = !needsReview && !!seen[key];
      if (!needsReview && !duplicate) seen[key] = true;
      var copy = {};
      Object.keys(c || {}).forEach(function (k) { copy[k] = c[k]; });
      copy.name = name;
      copy.amount = amount;
      copy.duplicate = duplicate;
      copy.needsReview = needsReview;
      copy.selected = !needsReview && !duplicate;
      return copy;
    });
  }

  /* =====================================================================
   * 6-2. 감사 인사 문구 (순수 함수)
   * ===================================================================== */
  var THANKS_VARIANTS = [
    { key: 'attend', label: '참석 기본' },
    { key: 'polite', label: '정중하게' },
    { key: 'absent', label: '입금·미참석' }
  ];
  var THANKS_REASONS = {
    attend: '참석하신 분께 보내는 기본 인사',
    polite: '20만 원 이상이거나 친척·지인께 보내는 정중한 인사',
    absent: '식권 0장이거나 메모에 계좌·입금이 있어서 고른 인사'
  };

  function thanksSideWord(side) {
    return side === 'bride' ? '신부' : '신랑';
  }

  /** 이름·소속·관계·금액·식권·메모를 보고 기본으로 고를 감사 문구 종류 */
  function defaultThanksVariant(entry) {
    var e = entry || {};
    var memo = String(e.memo || '');
    var tickets = Number(e.tickets);
    if (tickets === 0 || /계좌|입금/.test(memo)) return 'absent';
    var amount = Math.round(Number(e.amount) || 0);
    if (amount >= 200000 || e.relation === 'family' || e.relation === 'friend') return 'polite';
    return 'attend';
  }

  /** 봉투 1건에 보낼 감사 인사 카톡 문구 */
  function buildThanksText(entry, variant) {
    var e = entry || {};
    var name = cleanText(e.name, STANDARDS.limits.nameMax) || '고객';
    var side = thanksSideWord(e.side);
    var v = (variant === 'attend' || variant === 'polite' || variant === 'absent') ? variant : defaultThanksVariant(e);
    if (v === 'polite') {
      return name + '님, 오늘 저희 ' + side + ' 측 결혼식에 함께해 주시고 큰 마음까지 보내 주셔서 정말 감사합니다. ' +
        name + '님 덕분에 저희 ' + side + '의 새 출발이 더 든든했어요. 앞으로도 자주 뵙고 인사드리겠습니다.';
    }
    if (v === 'absent') {
      return name + '님, 오늘 마음 보내 주시고 축하해 주셔서 진심으로 감사합니다. 따뜻한 마음 잘 받았어요. ' +
        '다음에 꼭 뵙고 감사 인사 다시 드리겠습니다.';
    }
    return name + '님, 오늘 저희 ' + side + ' 측 결혼식에 와 주시고 따뜻한 마음까지 보태 주셔서 감사합니다. 덕분에 기쁜 하루 잘 마쳤어요.';
  }

  /* =====================================================================
   * 6-3. JSON 백업 · 불러오기 · 합치기 (순수 함수)
   * ===================================================================== */
  var BACKUP_APP = 'wedding-gift-settlement';

  function buildBackup(entries, settings, exportedAt) {
    var L = STANDARDS.limits;
    var st = settings || {};
    var payload = {
      app: BACKUP_APP,
      version: 1,
      exportedAt: exportedAt || new Date().toISOString(),
      settings: {
        mealUnit: clampInt(toInt(st.mealUnit, 0), 0, L.costMax),
        favorUnit: clampInt(toInt(st.favorUnit, 0), 0, L.costMax)
      },
      entries: (entries || []).map(function (e) {
        return {
          id: e.id,
          name: e.name,
          side: e.side,
          relation: e.relation,
          amount: e.amount,
          tickets: e.tickets,
          favor: !!e.favor,
          memo: e.memo || '',
          createdAt: e.createdAt
        };
      })
    };
    return JSON.stringify(payload, null, 2);
  }

  function backupFilename(dateStr) {
    return 'wedding-gift-backup-' + (dateStr || todayString(new Date())) + '.json';
  }

  /** 백업 JSON 문자열 검사 → { ok, error, entries, settings } */
  function parseBackup(rawStr) {
    var failMsg = '백업 파일을 읽을 수 없어요. 이 정산기에서 “백업 저장(.json)”으로 받은 파일인지 확인해 주세요.';
    var fail = { ok: false, error: failMsg, entries: [], settings: { mealUnit: 0, favorUnit: 0 } };
    if (typeof rawStr !== 'string' || !rawStr.trim()) return fail;
    var parsed;
    try { parsed = JSON.parse(rawStr.replace(/^\uFEFF/, '')); } catch (err) { return fail; }
    var list = null;
    if (Array.isArray(parsed)) list = parsed;
    else if (parsed && typeof parsed === 'object' && Array.isArray(parsed.entries)) list = parsed.entries;
    else return fail;

    var entries = [];
    var seenIds = {};
    list.forEach(function (raw) {
      var e = normalizeEntry(raw);
      if (!e) return;
      if (seenIds[e.id]) e.id = makeId();
      seenIds[e.id] = true;
      entries.push(e);
    });
    var st = (parsed && typeof parsed === 'object' && parsed.settings && typeof parsed.settings === 'object') ? parsed.settings : {};
    var L = STANDARDS.limits;
    return {
      ok: true,
      error: '',
      entries: entries,
      settings: {
        mealUnit: clampInt(toInt(st.mealUnit, 0), 0, L.costMax),
        favorUnit: clampInt(toInt(st.favorUnit, 0), 0, L.costMax)
      }
    };
  }

  /** 기존 내역 유지 + 백업 내역 합치기 (이름+금액 같으면 건너뜀) */
  function mergeEntries(existing, incoming) {
    var keys = {};
    var ids = {};
    var out = (existing || []).slice();
    out.forEach(function (e) {
      if (cleanText(e.name)) keys[entryKey(e.name, e.amount)] = true;
      if (e.id) ids[e.id] = true;
    });
    var added = 0;
    var skipped = 0;
    (incoming || []).forEach(function (e) {
      if (!e || !cleanText(e.name)) return;
      var key = entryKey(e.name, e.amount);
      if (keys[key]) { skipped += 1; return; }
      keys[key] = true;
      var item = e;
      if (!item.id || ids[item.id]) item = Object.assign({}, item, { id: makeId() });
      ids[item.id] = true;
      out.push(item);
      added += 1;
    });
    return { entries: out, added: added, skipped: skipped };
  }

  /* =====================================================================
   * 7. 코어 내보내기 (Node 단위 테스트 · 브라우저 공용)
   * ===================================================================== */
  var Core = {
    STANDARDS: STANDARDS,
    sideLabel: sideLabel,
    relationLabel: relationLabel,
    parseAmountDigits: parseAmountDigits,
    fmt: fmt,
    fmtWon: fmtWon,
    fmtSignedWon: fmtSignedWon,
    normalizeEntry: normalizeEntry,
    validateEntryInput: validateEntryInput,
    addEntry: addEntry,
    updateEntry: updateEntry,
    removeEntry: removeEntry,
    sampleEntries: sampleEntries,
    computeSummary: computeSummary,
    filterEntries: filterEntries,
    sortForDisplay: sortForDisplay,
    serializeState: serializeState,
    loadState: loadState,
    todayString: todayString,
    csvCell: csvCell,
    buildCsv: buildCsv,
    csvFilename: csvFilename,
    buildSummaryText: buildSummaryText,
    entryKey: entryKey,
    markDuplicates: markDuplicates,
    THANKS_VARIANTS: THANKS_VARIANTS,
    THANKS_REASONS: THANKS_REASONS,
    defaultThanksVariant: defaultThanksVariant,
    buildThanksText: buildThanksText,
    buildBackup: buildBackup,
    backupFilename: backupFilename,
    parseBackup: parseBackup,
    mergeEntries: mergeEntries,
    isOutflowLine: isOutflowLine,
    extractDateTime: extractDateTime,
    stripLineNoise: stripLineNoise,
    extractAmounts: extractAmounts,
    extractName: extractName,
    parseDepositText: parseDepositText
  };

  if (typeof document === 'undefined') {
    if (typeof module !== 'undefined' && module.exports) module.exports = Core;
    return;
  }

  global.WeddingGiftCalc = Core;

  /* =====================================================================
   * 8. 브라우저 UI
   * ===================================================================== */
  function $(sel, root) { return (root || document).querySelector(sel); }
  function $all(sel, root) { return Array.prototype.slice.call((root || document).querySelectorAll(sel)); }

  var state = {
    entries: [],
    settings: { mealUnit: 0, favorUnit: 0 },
    filter: { side: 'all', relation: 'all', query: '' },
    includeDetails: false,
    editingId: null,
    form: { side: 'groom', relation: 'family', tickets: 1, favor: false, amount: 0 }
  };
  var lastSummary = null;
  var lastDeleted = null;
  var thanksState = { id: null, variant: null };
  var pendingBackup = null;
  var toastTimer = null;
  var toastAction = null;

  var nameInput, amountInput, memoInput, ticketVal, favorToggle, formTitle, formSub, addBtn, cancelEditBtn, inputCard;
  var mealInput, favorInput;

  /* ---------- 토스트 ---------- */
  function showToast(msg, opts) {
    var el = $('#toast');
    var msgEl = $('#toast-msg');
    var btn = $('#toast-action');
    if (!el) return;
    opts = opts || {};
    msgEl.textContent = msg;
    if (opts.actionLabel && typeof opts.onAction === 'function') {
      btn.textContent = opts.actionLabel;
      btn.hidden = false;
      toastAction = opts.onAction;
    } else {
      btn.hidden = true;
      toastAction = null;
    }
    el.classList.add('is-show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { el.classList.remove('is-show'); toastAction = null; }, opts.duration || 2400);
  }

  function copyText(text) {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      return navigator.clipboard.writeText(text).then(function () { return true; }).catch(function () { return legacyCopy(text); });
    }
    return Promise.resolve(legacyCopy(text));
  }

  function legacyCopy(text) {
    try {
      var ta = document.createElement('textarea');
      ta.value = text;
      ta.setAttribute('readonly', '');
      ta.style.position = 'fixed';
      ta.style.top = '-1000px';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      ta.setSelectionRange(0, text.length);
      var ok = document.execCommand('copy');
      document.body.removeChild(ta);
      return ok;
    } catch (err) {
      return false;
    }
  }

  /* ---------- 저장 ---------- */
  function saveState() {
    try {
      global.localStorage.setItem(STANDARDS.storageKey, serializeState(state));
    } catch (err) { /* 저장소를 못 쓰는 브라우저(시크릿 모드 등)에서도 동작은 계속 */ }
  }

  function safeGet(key) {
    try { return global.localStorage.getItem(key); } catch (err) { return null; }
  }

  function findEntry(id) {
    for (var i = 0; i < state.entries.length; i++) {
      if (state.entries[i].id === id) return state.entries[i];
    }
    return null;
  }

  /* ---------- 입력 폼 ---------- */
  function clearErrors() {
    toggleError('#name-error', '');
    toggleError('#amount-error', '');
  }

  function toggleError(sel, msg) {
    var el = $(sel);
    if (!el) return;
    el.textContent = msg || '';
    el.hidden = !msg;
  }

  function updateAmountChips() {
    $all('[data-amount]').forEach(function (c) {
      c.classList.toggle('is-active', Number(c.getAttribute('data-amount')) === state.form.amount);
    });
  }

  function setSide(side) {
    state.form.side = side === 'bride' ? 'bride' : 'groom';
    $all('[data-side]').forEach(function (b) {
      var on = b.getAttribute('data-side') === state.form.side;
      b.classList.toggle('is-active', on);
      b.setAttribute('aria-pressed', on ? 'true' : 'false');
    });
  }

  function setRelation(rel) {
    state.form.relation = relationLabel[rel] ? rel : 'other';
    $all('[data-relation]').forEach(function (b) {
      b.classList.toggle('is-active', b.getAttribute('data-relation') === state.form.relation);
    });
  }

  function setTickets(n) {
    state.form.tickets = clampInt(n, 0, STANDARDS.limits.ticketsMax);
    ticketVal.textContent = String(state.form.tickets);
    $('#ticket-minus').disabled = state.form.tickets <= 0;
    $('#ticket-plus').disabled = state.form.tickets >= STANDARDS.limits.ticketsMax;
  }

  function setFavor(on) {
    state.form.favor = !!on;
    favorToggle.classList.toggle('is-on', state.form.favor);
    favorToggle.setAttribute('aria-checked', state.form.favor ? 'true' : 'false');
    $('#favor-text').textContent = state.form.favor ? '드렸어요' : '안 드렸어요';
  }

  function resetFormFields() {
    nameInput.value = '';
    memoInput.value = '';
    state.form.amount = 0;
    amountInput.value = '';
    setTickets(1);
    setFavor(false);
    updateAmountChips();
    clearErrors();
  }

  function enterEditMode(id) {
    var e = findEntry(id);
    if (!e) return;
    state.editingId = id;
    nameInput.value = e.name;
    state.form.amount = e.amount;
    amountInput.value = e.amount ? fmt(e.amount) : '';
    memoInput.value = e.memo || '';
    setSide(e.side);
    setRelation(e.relation);
    setTickets(e.tickets);
    setFavor(e.favor);
    updateAmountChips();
    clearErrors();

    formTitle.textContent = '봉투 수정 중';
    $('#edit-pill').hidden = false;
    formSub.textContent = e.name + '님 봉투를 고치는 중이에요. 고친 뒤 “수정 저장”을 눌러 주세요.';
    addBtn.textContent = '✓ 수정 저장';
    cancelEditBtn.hidden = false;
    inputCard.classList.add('is-editing');
    renderList();
    if (inputCard.scrollIntoView) inputCard.scrollIntoView({ behavior: 'smooth', block: 'start' });
    try { nameInput.focus({ preventScroll: true }); } catch (err) { nameInput.focus(); }
  }

  function exitEditMode() {
    state.editingId = null;
    formTitle.textContent = '봉투 하나 적기';
    $('#edit-pill').hidden = true;
    formSub.textContent = '이름을 쓰고 금액 버튼을 누르면 끝. 추가한 봉투는 이 기기에 자동 저장돼요.';
    addBtn.textContent = '+ 봉투 추가';
    cancelEditBtn.hidden = true;
    inputCard.classList.remove('is-editing');
    resetFormFields();
    renderList();
  }

  function submitForm(event) {
    if (event) event.preventDefault();
    var raw = {
      name: nameInput.value,
      amount: state.form.amount,
      side: state.form.side,
      relation: state.form.relation,
      tickets: state.form.tickets,
      favor: state.form.favor,
      memo: memoInput.value
    };
    var v = validateEntryInput(raw);
    toggleError('#name-error', v.errors.name || '');
    toggleError('#amount-error', v.errors.amount || '');
    if (!v.ok) {
      if (v.errors.name) nameInput.focus();
      else amountInput.focus();
      return;
    }

    if (state.editingId) {
      var editingId = state.editingId;
      state.entries = updateEntry(state.entries, editingId, v.value);
      if (thanksState.id === editingId) thanksState = { id: null, variant: null };
      exitEditMode();
      saveState();
      renderAll();
      showToast(v.value.name + '님 봉투를 고쳤어요');
    } else {
      state.entries = addEntry(state.entries, v.value, Date.now());
      saveState();
      resetFormFields();
      renderAll();
      showToast(v.value.name + '님 ' + fmtWon(v.value.amount) + ' 추가했어요');
      try { nameInput.focus({ preventScroll: true }); } catch (err) { /* ignore */ }
    }
  }

  function bindForm() {
    nameInput = $('#in-name');
    amountInput = $('#in-amount');
    memoInput = $('#in-memo');
    ticketVal = $('#ticket-val');
    favorToggle = $('#favor-toggle');
    formTitle = $('#form-title');
    formSub = $('#form-sub');
    addBtn = $('#btn-add');
    cancelEditBtn = $('#btn-cancel-edit');
    inputCard = $('#entry-card');

    $('#entry-form').addEventListener('submit', submitForm);
    cancelEditBtn.addEventListener('click', exitEditMode);

    $all('[data-side]').forEach(function (b) {
      b.addEventListener('click', function () { setSide(b.getAttribute('data-side')); });
    });
    $all('[data-relation]').forEach(function (b) {
      b.addEventListener('click', function () { setRelation(b.getAttribute('data-relation')); });
    });

    amountInput.addEventListener('input', function () {
      state.form.amount = parseAmountDigits(amountInput.value);
      toggleError('#amount-error', '');
      updateAmountChips();
    });
    amountInput.addEventListener('blur', function () {
      if (state.form.amount > 0) amountInput.value = fmt(state.form.amount);
    });
    $all('[data-amount]').forEach(function (c) {
      c.addEventListener('click', function () {
        state.form.amount = Number(c.getAttribute('data-amount'));
        amountInput.value = fmt(state.form.amount);
        toggleError('#amount-error', '');
        updateAmountChips();
      });
    });

    $('#ticket-minus').addEventListener('click', function () { setTickets(state.form.tickets - 1); });
    $('#ticket-plus').addEventListener('click', function () { setTickets(state.form.tickets + 1); });
    favorToggle.addEventListener('click', function () { setFavor(!state.form.favor); });

    nameInput.addEventListener('input', function () { toggleError('#name-error', ''); });
  }

  /* ---------- 목록 ---------- */
  function entryRow(e) {
    var li = document.createElement('li');
    li.className = 'entry' + (state.editingId === e.id ? ' is-editing' : '');
    li.setAttribute('data-id', e.id);

    var main = document.createElement('div');
    main.className = 'entry-main';

    var line1 = document.createElement('div');
    line1.className = 'entry-line';
    var name = document.createElement('strong');
    name.className = 'entry-name';
    name.textContent = e.name;
    var sideTag = document.createElement('span');
    sideTag.className = 'tag tag-' + e.side;
    sideTag.textContent = sideLabel[e.side] || '';
    var relTag = document.createElement('span');
    relTag.className = 'tag';
    relTag.textContent = relationLabel[e.relation] || '';
    line1.appendChild(name);
    line1.appendChild(sideTag);
    line1.appendChild(relTag);
    main.appendChild(line1);

    var meta = document.createElement('p');
    meta.className = 'entry-meta';
    var tk = document.createElement('span');
    tk.textContent = '식권 ' + e.tickets + '장';
    var fv = document.createElement('span');
    fv.className = e.favor ? 'fav-on' : 'fav-off';
    fv.textContent = '답례품 ' + (e.favor ? 'O' : 'X');
    meta.appendChild(tk);
    meta.appendChild(fv);
    if (e.memo) {
      var memo = document.createElement('span');
      memo.className = 'entry-memo';
      memo.textContent = e.memo;
      meta.appendChild(memo);
    }
    main.appendChild(meta);

    var right = document.createElement('div');
    right.className = 'entry-right';
    var amt = document.createElement('strong');
    amt.className = 'entry-amount';
    amt.textContent = fmtWon(e.amount);
    var btns = document.createElement('div');
    btns.className = 'entry-btns';

    var editBtn = document.createElement('button');
    editBtn.type = 'button';
    editBtn.className = 'row-btn';
    editBtn.setAttribute('data-action', 'edit');
    editBtn.setAttribute('data-id', e.id);
    editBtn.setAttribute('aria-label', e.name + ' 봉투 수정');
    editBtn.textContent = '수정';

    var thanksBtn = document.createElement('button');
    thanksBtn.type = 'button';
    thanksBtn.className = 'row-btn thanks' + (thanksState.id === e.id ? ' is-open' : '');
    thanksBtn.setAttribute('data-action', 'thanks');
    thanksBtn.setAttribute('data-id', e.id);
    thanksBtn.setAttribute('aria-expanded', thanksState.id === e.id ? 'true' : 'false');
    thanksBtn.setAttribute('aria-label', e.name + ' 감사 인사 문구');
    thanksBtn.textContent = '감사문';

    var delBtn = document.createElement('button');
    delBtn.type = 'button';
    delBtn.className = 'row-btn danger';
    delBtn.setAttribute('data-action', 'delete');
    delBtn.setAttribute('data-id', e.id);
    delBtn.setAttribute('aria-label', e.name + ' 봉투 삭제');
    delBtn.textContent = '삭제';

    btns.appendChild(thanksBtn);
    btns.appendChild(editBtn);
    btns.appendChild(delBtn);
    right.appendChild(amt);
    right.appendChild(btns);

    li.appendChild(main);
    li.appendChild(right);
    if (thanksState.id === e.id) {
      li.className += ' has-thanks';
      li.appendChild(renderThanksPanel(e));
    }
    return li;
  }

  function renderThanksPanel(e) {
    var variant = thanksState.variant || defaultThanksVariant(e);
    var panel = document.createElement('div');
    panel.className = 'thanks-panel';
    panel.setAttribute('data-thanks-id', e.id);

    var head = document.createElement('div');
    head.className = 'thanks-head';
    var title = document.createElement('span');
    title.className = 'thanks-title';
    title.textContent = e.name + '님께 보낼 감사 인사';
    head.appendChild(title);

    var chips = document.createElement('div');
    chips.className = 'thanks-chips';
    chips.setAttribute('role', 'group');
    chips.setAttribute('aria-label', '감사 문구 종류');
    THANKS_VARIANTS.forEach(function (v) {
      var b = document.createElement('button');
      b.type = 'button';
      b.className = 'chip chip-mini' + (v.key === variant ? ' is-active' : '');
      b.setAttribute('data-thanks-variant', v.key);
      b.setAttribute('data-id', e.id);
      b.setAttribute('aria-pressed', v.key === variant ? 'true' : 'false');
      b.textContent = v.label;
      chips.appendChild(b);
    });
    head.appendChild(chips);

    var reason = document.createElement('p');
    reason.className = 'thanks-reason';
    reason.textContent = THANKS_REASONS[variant] || '';

    var preview = document.createElement('p');
    preview.className = 'thanks-preview';
    preview.textContent = buildThanksText(e, variant);

    var actions = document.createElement('div');
    actions.className = 'thanks-actions';
    var copy = document.createElement('button');
    copy.type = 'button';
    copy.className = 'btn btn-soft btn-small';
    copy.setAttribute('data-action', 'copy-thanks');
    copy.setAttribute('data-id', e.id);
    copy.textContent = '📋 이 문구 복사';
    var close = document.createElement('button');
    close.type = 'button';
    close.className = 'btn btn-ghost btn-small';
    close.setAttribute('data-action', 'close-thanks');
    close.setAttribute('data-id', e.id);
    close.textContent = '닫기';
    actions.appendChild(copy);
    actions.appendChild(close);

    panel.appendChild(head);
    panel.appendChild(reason);
    panel.appendChild(preview);
    panel.appendChild(actions);
    return panel;
  }

  function toggleThanks(id) {
    if (thanksState.id === id) {
      thanksState = { id: null, variant: null };
      renderList();
      return;
    }
    var e = findEntry(id);
    if (!e) return;
    thanksState = { id: id, variant: defaultThanksVariant(e) };
    renderList();
    var panel = document.querySelector('.thanks-panel');
    if (panel && panel.scrollIntoView) panel.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  }

  function copyThanks(id) {
    var e = findEntry(id);
    if (!e) return;
    var variant = thanksState.variant || defaultThanksVariant(e);
    var text = buildThanksText(e, variant);
    copyText(text).then(function (ok) {
      showToast(ok ? e.name + '님께 보낼 감사문을 복사했어요' : '복사에 실패했어요. 길게 눌러 복사해 주세요');
    });
  }

  function renderList() {
    var total = state.entries.length;
    $('#list-count').textContent = total + '건';
    var emptyState = $('#empty-state');
    var listBody = $('#list-body');
    var filterNote = $('#list-filter-note');

    if (!total) {
      emptyState.hidden = false;
      listBody.hidden = true;
      filterNote.hidden = true;
      filterNote.textContent = '';
      $('#entry-list').innerHTML = '';
      $('#empty-filter').hidden = true;
      return;
    }

    emptyState.hidden = true;
    listBody.hidden = false;

    var filtered = filterEntries(state.entries, state.filter);
    var display = sortForDisplay(filtered);

    if (display.length === total) {
      filterNote.hidden = true;
      filterNote.textContent = '';
    } else {
      filterNote.hidden = false;
      filterNote.textContent = '전체 ' + total + '건 중 ' + display.length + '건';
    }

    var list = $('#entry-list');
    list.innerHTML = '';
    display.forEach(function (e) { list.appendChild(entryRow(e)); });
    $('#empty-filter').hidden = display.length !== 0;
  }

  function deleteEntry(id) {
    var idx = -1;
    for (var i = 0; i < state.entries.length; i++) {
      if (state.entries[i].id === id) { idx = i; break; }
    }
    if (idx < 0) return;
    var removed = state.entries[idx];
    state.entries = removeEntry(state.entries, id);
    if (thanksState.id === id) thanksState = { id: null, variant: null };
    if (state.editingId === id) exitEditMode();
    lastDeleted = { entry: removed, index: idx };
    saveState();
    renderAll();
    showToast(removed.name + '님 봉투를 지웠어요', { actionLabel: '되돌리기', onAction: undoDelete, duration: 5000 });
  }

  function undoDelete() {
    if (!lastDeleted) return;
    var list = state.entries.slice();
    var at = Math.min(lastDeleted.index, list.length);
    list.splice(at, 0, lastDeleted.entry);
    state.entries = list;
    lastDeleted = null;
    saveState();
    renderAll();
    showToast('삭제를 되돌렸어요');
  }

  function bindList() {
    $('#entry-list').addEventListener('click', function (event) {
      var t = event.target;
      if (!t || !t.closest) return;
      var chip = t.closest('[data-thanks-variant]');
      if (chip) {
        thanksState.variant = chip.getAttribute('data-thanks-variant');
        renderList();
        return;
      }
      var btn = t.closest('[data-action]');
      if (!btn) return;
      var id = btn.getAttribute('data-id');
      var action = btn.getAttribute('data-action');
      if (action === 'edit') enterEditMode(id);
      else if (action === 'delete') deleteEntry(id);
      else if (action === 'thanks') toggleThanks(id);
      else if (action === 'copy-thanks') copyThanks(id);
      else if (action === 'close-thanks') {
        thanksState = { id: null, variant: null };
        renderList();
      }
    });
  }

  /* ---------- 필터 ---------- */
  function resetFilters() {
    state.filter = { side: 'all', relation: 'all', query: '' };
    $all('[data-filter-side]').forEach(function (b) {
      var on = b.getAttribute('data-filter-side') === 'all';
      b.classList.toggle('is-active', on);
      b.setAttribute('aria-pressed', on ? 'true' : 'false');
    });
    $('#filter-relation').value = 'all';
    $('#filter-query').value = '';
  }

  function bindFilters() {
    $all('[data-filter-side]').forEach(function (b) {
      b.addEventListener('click', function () {
        state.filter.side = b.getAttribute('data-filter-side');
        $all('[data-filter-side]').forEach(function (o) {
          var on = o === b;
          o.classList.toggle('is-active', on);
          o.setAttribute('aria-pressed', on ? 'true' : 'false');
        });
        renderList();
      });
    });
    $('#filter-relation').addEventListener('change', function () {
      state.filter.relation = this.value;
      renderList();
    });
    $('#filter-query').addEventListener('input', function () {
      state.filter.query = this.value;
      renderList();
    });
  }

  /* ---------- 요약 ---------- */
  function renderSummary() {
    var s = computeSummary(state.entries, state.settings);
    lastSummary = s;

    $('#sum-total').textContent = fmtWon(s.totalAmount);
    $('#sum-sub').textContent = s.count
      ? ('봉투 ' + s.count + '건 · 총 식권 ' + s.totalTickets + '장 · 답례품 ' + s.favorCount + '개')
      : '아직 기록한 봉투가 없어요';
    $('#sum-groom').textContent = fmtWon(s.sides.groom.amount);
    $('#sum-groom-meta').textContent = s.sides.groom.count + '건 · 식권 ' + s.sides.groom.tickets + '장';
    $('#sum-bride').textContent = fmtWon(s.sides.bride.amount);
    $('#sum-bride-meta').textContent = s.sides.bride.count + '건 · 식권 ' + s.sides.bride.tickets + '장';
    $('#sum-avg').textContent = fmtWon(s.averageAmount);
    $('#sum-tickets').textContent = s.totalTickets + '장';
    $('#sum-favors').textContent = s.favorCount + '개';

    var tbody = $('#sum-relations');
    tbody.innerHTML = '';
    s.relationList.forEach(function (r) {
      var tr = document.createElement('tr');
      if (!r.count) tr.className = 'is-zero';
      var th = document.createElement('th');
      th.setAttribute('scope', 'row');
      th.textContent = r.label;
      var c1 = document.createElement('td'); c1.textContent = r.count + '명';
      var c2 = document.createElement('td'); c2.textContent = fmtWon(r.amount);
      var c3 = document.createElement('td'); c3.textContent = fmtWon(r.average);
      tr.appendChild(th); tr.appendChild(c1); tr.appendChild(c2); tr.appendChild(c3);
      tbody.appendChild(tr);
    });

    if (document.activeElement !== mealInput) mealInput.value = state.settings.mealUnit ? fmt(state.settings.mealUnit) : '';
    if (document.activeElement !== favorInput) favorInput.value = state.settings.favorUnit ? fmt(state.settings.favorUnit) : '';
    $all('[data-meal]').forEach(function (c) {
      c.classList.toggle('is-active', Number(c.getAttribute('data-meal')) === state.settings.mealUnit);
    });
    $all('[data-favor-price]').forEach(function (c) {
      c.classList.toggle('is-active', Number(c.getAttribute('data-favor-price')) === state.settings.favorUnit);
    });

    $('#meal-detail').textContent = '1인당 ' + fmtWon(s.settings.mealUnit) + ' × 식권 ' + s.totalTickets + '장';
    $('#favor-detail').textContent = '개당 ' + fmtWon(s.settings.favorUnit) + ' × ' + s.favorCount + '개';
    $('#sum-meal').textContent = fmtWon(s.mealCost);
    $('#sum-favor-cost').textContent = fmtWon(s.favorCost);

    var netEl = $('#sum-net');
    netEl.textContent = fmtSignedWon(s.net);
    netEl.classList.toggle('is-plus', s.net > 0);
    netEl.classList.toggle('is-minus', s.net < 0);

    var verdict;
    if (!s.count) verdict = '봉투를 추가하면 식대·답례품 차액까지 바로 계산돼요.';
    else if (!s.settings.mealUnit && !s.settings.favorUnit) verdict = '1인당 식대와 답례품 단가를 넣으면 실제로 남는 금액이 계산돼요.';
    else if (s.net > 0) verdict = '축의금에서 식대·답례품비를 빼고 ' + fmtWon(s.net) + ' 남았어요.';
    else if (s.net < 0) verdict = '식대·답례품비가 축의금보다 ' + fmtWon(-s.net) + ' 많아요.';
    else verdict = '축의금과 식대·답례품비가 딱 맞아요.';
    $('#net-verdict').textContent = verdict;

    var text = buildSummaryText(s, sortForDisplay(state.entries), { includeDetails: state.includeDetails });
    $('#btn-copy-summary').setAttribute('data-text', text);

    syncMiniBar();
  }

  function setCost(kind, value, fromInput) {
    var key = kind === 'meal' ? 'mealUnit' : 'favorUnit';
    var el = kind === 'meal' ? mealInput : favorInput;
    var n = clampInt(parseAmountDigits(value), 0, STANDARDS.limits.costMax);
    state.settings[key] = n;
    saveState();
    renderSummary();
    if (!fromInput) el.value = n ? fmt(n) : '';
  }

  function bindSummaryInputs() {
    mealInput = $('#in-meal');
    favorInput = $('#in-favor');

    mealInput.addEventListener('input', function () { setCost('meal', mealInput.value, true); });
    mealInput.addEventListener('blur', function () {
      mealInput.value = state.settings.mealUnit ? fmt(state.settings.mealUnit) : '';
    });
    favorInput.addEventListener('input', function () { setCost('favor', favorInput.value, true); });
    favorInput.addEventListener('blur', function () {
      favorInput.value = state.settings.favorUnit ? fmt(state.settings.favorUnit) : '';
    });
    $all('[data-meal]').forEach(function (c) {
      c.addEventListener('click', function () { setCost('meal', c.getAttribute('data-meal'), false); });
    });
    $all('[data-favor-price]').forEach(function (c) {
      c.addEventListener('click', function () { setCost('favor', c.getAttribute('data-favor-price'), false); });
    });
  }

  /* ---------- 공유·백업 ---------- */
  function bindShare() {
    $('#opt-details').addEventListener('change', function () {
      state.includeDetails = this.checked;
      renderSummary();
    });

    $('#btn-copy-summary').addEventListener('click', function () {
      if (!lastSummary || !lastSummary.count) {
        showToast('아직 기록한 봉투가 없어요');
        return;
      }
      var text = this.getAttribute('data-text') || '';
      copyText(text).then(function (ok) {
        showToast(ok ? '카톡 가족방에 붙여넣을 요약을 복사했어요' : '복사에 실패했어요. 길게 눌러 복사해 주세요');
      });
    });

    $('#btn-download-csv').addEventListener('click', function () {
      if (!state.entries.length) {
        showToast('CSV로 저장할 기록이 없어요');
        return;
      }
      var dateStr = todayString(new Date());
      var filename = csvFilename(dateStr);
      var csv = buildCsv(sortForDisplay(state.entries), state.settings, dateStr);
      var blob = new Blob([csv], { type: 'text/csv;charset=utf-8' });
      var url = URL.createObjectURL(blob);
      var a = document.createElement('a');
      a.href = url;
      a.download = filename;
      a.style.display = 'none';
      document.body.appendChild(a);
      a.click();
      setTimeout(function () {
        if (a.parentNode) a.parentNode.removeChild(a);
        URL.revokeObjectURL(url);
      }, 1500);
      showToast('엑셀(CSV) 파일을 내려받았어요 · ' + filename);
    });

    // ---- JSON 백업 저장 · 불러오기 ----
    $('#btn-backup-save').addEventListener('click', function () {
      if (!state.entries.length && !state.settings.mealUnit && !state.settings.favorUnit) {
        setBackupMsg('백업할 기록이 없어요. 봉투를 먼저 추가해 주세요.', true);
        showToast('백업할 기록이 없어요');
        return;
      }
      var dateStr = todayString(new Date());
      var filename = backupFilename(dateStr);
      var json = buildBackup(state.entries, state.settings, new Date().toISOString());
      var blob = new Blob([json], { type: 'application/json;charset=utf-8' });
      var url = URL.createObjectURL(blob);
      var a = document.createElement('a');
      a.href = url;
      a.download = filename;
      a.style.display = 'none';
      document.body.appendChild(a);
      a.click();
      setTimeout(function () {
        if (a.parentNode) a.parentNode.removeChild(a);
        URL.revokeObjectURL(url);
      }, 1500);
      setBackupMsg('백업 파일을 저장했어요 · ' + filename + ' (봉투 ' + state.entries.length + '건)', false);
      showToast('백업 파일(.json)을 내려받았어요 · ' + filename);
    });

    $('#btn-backup-load').addEventListener('click', function () {
      $('#backup-file').click();
    });

    $('#backup-file').addEventListener('change', function () {
      var file = this.files && this.files[0];
      this.value = '';
      if (!file) return;
      var reader = new FileReader();
      reader.onload = function () {
        var parsed = parseBackup(String(reader.result || ''));
        if (!parsed.ok) {
          setBackupMsg(parsed.error, true);
          showToast('백업 파일을 읽을 수 없어요');
          return;
        }
        pendingBackup = parsed;
        var preview = mergeEntries(state.entries, parsed.entries);
        $('#backup-sub').textContent = '백업에 봉투 ' + parsed.entries.length + '건이 있어요. 지금 기록은 ' + state.entries.length + '건이에요.';
        $('#backup-merge-desc').textContent = '새로 더할 내역 ' + preview.added + '건 · 이미 있는 내역(이름+금액 같음) ' + preview.skipped + '건은 건너뛰어요';
        $('#backup-overwrite-desc').textContent = '지금 기록 ' + state.entries.length + '건을 지우고 백업의 ' + parsed.entries.length + '건으로 바꿔요';
        $('#backup-modal').hidden = false;
        document.body.classList.add('modal-open');
        $('#backup-close').focus();
      };
      reader.onerror = function () {
        setBackupMsg('파일을 읽지 못했어요. 다시 골라 주세요.', true);
      };
      reader.readAsText(file, 'utf-8');
    });

    $('#backup-close').addEventListener('click', closeBackupModal);
    $('#backup-cancel').addEventListener('click', closeBackupModal);
    $('#backup-modal').addEventListener('click', function (event) {
      if (event.target === this) closeBackupModal();
    });
    $('#backup-merge').addEventListener('click', applyBackupMerge);
    $('#backup-overwrite').addEventListener('click', applyBackupOverwrite);
  }

  function setBackupMsg(msg, isError) {
    var el = $('#backup-msg');
    if (!el) return;
    el.textContent = msg || '';
    el.hidden = !msg;
    el.classList.toggle('is-error', !!isError);
  }

  function closeBackupModal() {
    $('#backup-modal').hidden = true;
    if (!review.open) document.body.classList.remove('modal-open');
    pendingBackup = null;
  }

  function applyBackupMerge() {
    if (!pendingBackup) return;
    if (state.editingId) exitEditMode();
    var r = mergeEntries(state.entries, pendingBackup.entries);
    state.entries = r.entries;
    if (!state.settings.mealUnit && !state.settings.favorUnit) {
      state.settings = { mealUnit: pendingBackup.settings.mealUnit, favorUnit: pendingBackup.settings.favorUnit };
    }
    resetFilters();
    saveState();
    closeBackupModal();
    renderAll();
    var msg = '백업에서 ' + r.added + '건을 합쳤어요' + (r.skipped ? ' (이미 있는 내역 ' + r.skipped + '건은 건너뜀)' : '');
    setBackupMsg(msg, false);
    showToast(msg);
  }

  function applyBackupOverwrite() {
    if (!pendingBackup) return;
    if (state.editingId) exitEditMode();
    var n = pendingBackup.entries.length;
    state.entries = pendingBackup.entries.slice();
    state.settings = { mealUnit: pendingBackup.settings.mealUnit, favorUnit: pendingBackup.settings.favorUnit };
    thanksState = { id: null, variant: null };
    lastDeleted = null;
    resetFilters();
    saveState();
    closeBackupModal();
    renderAll();
    var msg = '백업으로 덮어썼어요 (봉투 ' + n + '건)';
    setBackupMsg(msg, false);
    showToast(msg);
  }

  /* ---------- 샘플 · 초기화 ---------- */
  function fillSamples() {
    if (state.entries.length > 0) {
      if (!global.confirm('샘플 3건으로 바꿀까요?\n지금 기록 ' + state.entries.length + '건은 지워져요.')) return;
    }
    if (state.editingId) exitEditMode();
    state.entries = sampleEntries(Date.now());
    lastDeleted = null;
    resetFilters();
    saveState();
    renderAll();
    showToast('샘플 3건을 채웠어요');
  }

  function resetAll() {
    var hasSomething = state.entries.length > 0 || state.settings.mealUnit > 0 || state.settings.favorUnit > 0;
    if (!hasSomething) {
      showToast('지울 기록이 없어요');
      return;
    }
    var ok = global.confirm('기록 ' + state.entries.length + '건과 식대·답례품 설정을 모두 지울까요?\n지우면 되돌릴 수 없어요.');
    if (!ok) return;
    if (state.editingId) exitEditMode();
    state.entries = [];
    state.settings = { mealUnit: 0, favorUnit: 0 };
    lastDeleted = null;
    resetFilters();
    try { global.localStorage.removeItem(STANDARDS.storageKey); } catch (err) { /* ignore */ }
    renderAll();
    showToast('모두 지웠어요');
  }

  /* ---------- 모바일 하단 미니바 ---------- */
  function syncMiniBar() {
    var bar = $('#minibar');
    if (!bar || !lastSummary) return;
    var show = global.innerWidth < 960;
    if (show) {
      var card = $('#summary-card');
      var rect = card.getBoundingClientRect();
      if (rect.top < global.innerHeight - 100 && rect.bottom > 80) show = false;
    }
    bar.classList.toggle('is-show', show);
    $('#minibar-total').textContent = fmtWon(lastSummary.totalAmount);
    $('#minibar-label').textContent = lastSummary.count ? ('총 축의금 · ' + lastSummary.count + '건') : '총 축의금';
  }

  function initMiniBar() {
    var go = $('#minibar-go');
    if (!go) return;
    go.addEventListener('click', function () {
      var card = $('#summary-card');
      if (card && card.scrollIntoView) card.scrollIntoView({ behavior: 'smooth', block: 'start' });
    });
    global.addEventListener('scroll', syncMiniBar, { passive: true });
    global.addEventListener('resize', syncMiniBar);
  }

  /* =====================================================================
   * 9. 계좌 입금 한 번에 넣기 — OCR(브라우저 로컬) / 텍스트 붙여넣기
   * ===================================================================== */
  var ocr = {
    files: [],
    previewUrls: [],
    worker: null,
    running: false,
    cancelled: false,
    scriptPromise: null,
    currentIndex: 0,
    currentTotal: 0
  };

  var review = { open: false, rows: [], source: '', bulkSide: 'groom', bulkRelation: 'family', refs: [] };

  function loadTesseractScript() {
    if (global.Tesseract) return Promise.resolve(global.Tesseract);
    if (ocr.scriptPromise) return ocr.scriptPromise;
    ocr.scriptPromise = new Promise(function (resolve, reject) {
      var s = document.createElement('script');
      s.src = STANDARDS.ocr.scriptUrl;
      s.async = true;
      var timer = setTimeout(function () { reject(new Error('script-timeout')); }, 25000);
      s.onload = function () {
        clearTimeout(timer);
        if (global.Tesseract) resolve(global.Tesseract);
        else reject(new Error('no-tesseract'));
      };
      s.onerror = function () { clearTimeout(timer); reject(new Error('script-error')); };
      document.head.appendChild(s);
    }).catch(function (err) {
      ocr.scriptPromise = null;
      throw err;
    });
    return ocr.scriptPromise;
  }

  function ocrStatusLabel(status) {
    switch (status) {
      case 'loading tesseract core': return '인식 엔진 준비 중';
      case 'initializing tesseract': return '인식 엔진 초기화 중';
      case 'loading language traineddata': return '한국어·영어 글자 데이터 내려받는 중 (처음 한 번만)';
      case 'initializing api': return '글자 인식 준비 중';
      case 'recognizing text': return '글자 읽는 중';
      default: return '준비 중';
    }
  }

  function setOcrProgress(pct, text, visible) {
    var wrap = $('#ocr-progress');
    var fill = $('#ocr-bar-fill');
    var status = $('#ocr-status');
    if (visible !== false) wrap.hidden = false;
    var p = Math.max(0, Math.min(100, Math.round(pct)));
    fill.style.width = p + '%';
    fill.parentNode.setAttribute('aria-valuenow', String(p));
    status.textContent = text || '';
  }

  function showOcrError(msg) {
    var box = $('#ocr-error');
    var text = $('#ocr-error-text');
    if (!msg) {
      box.hidden = true;
      text.textContent = '';
      return;
    }
    text.textContent = msg;
    box.hidden = false;
  }

  function showPasteError(msg) {
    var el = $('#paste-error');
    el.textContent = msg || '';
    el.hidden = !msg;
  }

  function renderOcrFileList() {
    var ul = $('#ocr-file-list');
    ul.innerHTML = '';
    ocr.previewUrls.forEach(function (u) { try { URL.revokeObjectURL(u); } catch (err) { /* ignore */ } });
    ocr.previewUrls = [];
    if (!ocr.files.length) {
      ul.hidden = true;
      $('#ocr-run').disabled = true;
      return;
    }
    ul.hidden = false;
    ocr.files.forEach(function (f, idx) {
      var li = document.createElement('li');
      li.className = 'file-item';
      var thumb = document.createElement('img');
      thumb.className = 'file-thumb';
      thumb.alt = '';
      try {
        var u = URL.createObjectURL(f);
        ocr.previewUrls.push(u);
        thumb.src = u;
      } catch (err) { /* ignore */ }
      var nm = document.createElement('span');
      nm.className = 'file-name';
      nm.textContent = f.name || ('사진 ' + (idx + 1));
      var sz = document.createElement('span');
      sz.className = 'file-size';
      sz.textContent = (f.size >= 1024 * 1024) ? (f.size / 1024 / 1024).toFixed(1) + 'MB' : Math.max(1, Math.round(f.size / 1024)) + 'KB';
      var rm = document.createElement('button');
      rm.type = 'button';
      rm.className = 'file-remove';
      rm.setAttribute('aria-label', (f.name || '사진') + ' 빼기');
      rm.setAttribute('data-remove-file', String(idx));
      rm.textContent = '✕';
      li.appendChild(thumb);
      li.appendChild(nm);
      li.appendChild(sz);
      li.appendChild(rm);
      ul.appendChild(li);
    });
    $('#ocr-run').disabled = ocr.running;
  }

  function setOcrRunning(running) {
    ocr.running = running;
    $('#ocr-run').disabled = running || !ocr.files.length;
    $('#ocr-cancel').hidden = !running;
    $('#ocr-pick').disabled = running;
    $('#ocr-input').disabled = running;
    $all('[data-remove-file]').forEach(function (b) { b.disabled = running; });
  }

  function onOcrProgressMessage(m) {
    if (!m || !m.status || !ocr.running) return;
    var label = ocrStatusLabel(m.status);
    var pct;
    var extra = '';
    if (m.status === 'recognizing text') {
      var total = ocr.currentTotal || ocr.files.length || 1;
      var idx = ocr.currentIndex || 0;
      pct = 12 + ((idx + Math.max(0, Math.min(1, m.progress || 0))) / total) * 88;
      extra = ' · ' + (idx + 1) + '/' + total + '장';
    } else {
      pct = Math.max(1, Math.min(12, (m.progress || 0) * 12));
    }
    setOcrProgress(pct, label + extra + ' ' + Math.round(pct) + '%');
  }

  function runOcr() {
    if (ocr.running || !ocr.files.length) return;
    ocr.cancelled = false;
    ocr.currentIndex = 0;
    ocr.currentTotal = ocr.files.length;
    showOcrError('');
    setOcrRunning(true);
    setOcrProgress(1, '인식 엔진을 불러오는 중…');

    loadTesseractScript().then(function (T) {
      if (ocr.cancelled) throw new Error('cancelled');
      if (!ocr.worker) {
        setOcrProgress(2, '한국어·영어 글자 데이터를 준비하는 중… (처음 한 번만 내려받아요)');
        return T.createWorker(STANDARDS.ocr.lang, 1, {
          workerPath: STANDARDS.ocr.workerPath,
          corePath: STANDARDS.ocr.corePath,
          langPath: STANDARDS.ocr.langPath,
          logger: onOcrProgressMessage
        });
      }
      return ocr.worker;
    }).then(function (worker) {
      if (ocr.cancelled) {
        try { worker.terminate(); } catch (err) { /* ignore */ }
        throw new Error('cancelled');
      }
      ocr.worker = worker;
      var texts = [];
      var files = ocr.files.slice();
      var chain = Promise.resolve();
      files.forEach(function (file, idx) {
        chain = chain.then(function () {
          if (ocr.cancelled) throw new Error('cancelled');
          ocr.currentIndex = idx;
          ocr.currentTotal = files.length;
          return worker.recognize(file);
        }).then(function (res) {
          var t = (res && res.data && res.data.text) ? res.data.text : '';
          texts.push(t);
        });
      });
      return chain.then(function () { return texts.join('\n'); });
    }).then(function (text) {
      if (ocr.cancelled) throw new Error('cancelled');
      var parsed = parseDepositText(text);
      setOcrProgress(100, parsed.length
        ? ('글자 읽기 끝 — 입금 내역 ' + parsed.length + '건을 찾았어요. 아래에서 확인 후 추가하세요.')
        : '글자 읽기 끝 — 입금 내역을 찾지 못했어요.');
      if (!parsed.length) {
        showOcrError('입금 내역을 찾지 못했어요. 캡처가 흐리면 다시 찍거나, “문자·내역 붙여넣기” 탭에 입금 문자를 그대로 붙여넣어 주세요.');
      } else {
        openReview(parsed, '캡처 OCR');
      }
    }).catch(function (err) {
      if (err && err.message === 'cancelled') {
        setOcrProgress(0, '인식을 그만뒀어요.');
        return;
      }
      setOcrProgress(0, '글자를 읽지 못했어요.');
      showOcrError('사진에서 글자를 읽지 못했어요. 인터넷 연결(인식 엔진 내려받기)을 확인하거나, “문자·내역 붙여넣기” 탭에 입금 문자·앱 내역을 그대로 붙여넣어 주세요.');
    }).then(function () {
      setOcrRunning(false);
    });
  }

  function cancelOcr() {
    if (!ocr.running) return;
    ocr.cancelled = true;
    if (ocr.worker) {
      try { ocr.worker.terminate(); } catch (err) { /* ignore */ }
      ocr.worker = null;
    }
    setOcrProgress(0, '인식을 그만뒀어요.');
  }

  function switchBankTab(name) {
    $all('[data-bank-tab]').forEach(function (t) {
      var on = t.getAttribute('data-bank-tab') === name;
      t.classList.toggle('is-active', on);
      t.setAttribute('aria-selected', on ? 'true' : 'false');
    });
    $all('.bank-panel').forEach(function (p) {
      var on = p.id === 'bank-panel-' + name;
      p.classList.toggle('is-active', on);
      p.hidden = !on;
    });
  }

  function fillPasteExample() {
    $('#paste-text').value = [
      '[카카오뱅크] 홍길동 100,000원 입금 12/26 14:32',
      '김민수님이 50,000원을 보냈어요',
      '농협 12-26 14:20 박지은 +200,000 잔액 1,200,000',
      '12/26 13:55 스타벅스 5,400원 출금',
      '[KB국민은행] 12/26 15:01 최영희 300,000원 입금 (잔액 2,300,000원)'
    ].join('\n');
    showPasteError('');
  }

  function runPasteParse() {
    var text = $('#paste-text').value;
    if (!text.trim()) {
      showPasteError('붙여넣은 내용이 없어요. 입금 문자나 은행 앱 내역을 그대로 붙여넣어 주세요.');
      return;
    }
    var parsed = parseDepositText(text);
    if (!parsed.length) {
      showPasteError('입금 내역을 찾지 못했어요. “홍길동 100,000원 입금”처럼 이름과 금액이 함께 있는 줄을 넣어 주세요.');
      return;
    }
    showPasteError('');
    openReview(parsed, '텍스트 붙여넣기');
  }

  function bindBank() {
    $all('[data-bank-tab]').forEach(function (t) {
      t.addEventListener('click', function () { switchBankTab(t.getAttribute('data-bank-tab')); });
    });

    var fileInput = $('#ocr-input');
    $('#ocr-pick').addEventListener('click', function () { fileInput.click(); });
    fileInput.addEventListener('change', function () {
      var picked = Array.prototype.slice.call(fileInput.files || []).filter(function (f) {
        return !f.type || /^image\//.test(f.type);
      });
      ocr.files = picked;
      fileInput.value = '';
      showOcrError('');
      renderOcrFileList();
      if (!picked.length) showOcrError('이미지 파일만 읽을 수 있어요. 은행 앱 캡처(PNG·JPG)를 골라 주세요.');
    });

    $('#ocr-file-list').addEventListener('click', function (event) {
      var btn = event.target && event.target.closest ? event.target.closest('[data-remove-file]') : null;
      if (!btn || ocr.running) return;
      var idx = Number(btn.getAttribute('data-remove-file'));
      ocr.files.splice(idx, 1);
      renderOcrFileList();
    });

    $('#ocr-run').addEventListener('click', runOcr);
    $('#ocr-cancel').addEventListener('click', cancelOcr);
    $('#ocr-go-text').addEventListener('click', function () { switchBankTab('text'); });

    $('#paste-run').addEventListener('click', runPasteParse);
    $('#paste-example').addEventListener('click', fillPasteExample);
    $('#paste-text').addEventListener('input', function () { showPasteError(''); });
  }

  /* =====================================================================
   * 10. 검수 모달 (중복 의심 표시 · 일괄 추가)
   * ===================================================================== */
  function reviewKey(row) {
    return entryKey(row.name, row.amount);
  }

  function recomputeReviewState() {
    var seen = {};
    state.entries.forEach(function (e) {
      if (cleanText(e.name)) seen[entryKey(e.name, e.amount)] = true;
    });
    review.rows.forEach(function (row) {
      var name = cleanText(row.name, STANDARDS.limits.nameMax);
      var amount = Math.round(Number(row.amount) || 0);
      var needsReview = !name || !(amount > 0);
      var key = entryKey(name, amount);
      var duplicate = !needsReview && !!seen[key];
      if (!needsReview && !duplicate) seen[key] = true;
      row.duplicate = duplicate;
      row.needsReview = needsReview;
      if (needsReview || duplicate) row.checked = false;
    });
    syncReviewDom();
  }

  function selectedReviewRows() {
    return review.rows.filter(function (r) { return r.checked && !r.needsReview && !r.duplicate; });
  }

  function updateReviewButton() {
    var n = selectedReviewRows().length;
    var btn = $('#review-add');
    btn.textContent = '선택한 ' + n + '건 추가';
    btn.disabled = n === 0;
    var dupCount = review.rows.filter(function (r) { return r.duplicate; }).length;
    var missCount = review.rows.filter(function (r) { return r.needsReview; }).length;
    var parts = [review.source + '에서 ' + review.rows.length + '건을 찾았어요.'];
    if (dupCount) parts.push('중복 의심 ' + dupCount + '건은 체크를 풀어 뒀어요.');
    if (missCount) parts.push('이름·금액이 비어 있는 ' + missCount + '건은 확인이 필요해요.');
    $('#review-sub').textContent = parts.join(' ');
  }

  function syncReviewDom() {
    review.rows.forEach(function (row, i) {
      var ref = review.refs[i];
      if (!ref) return;
      ref.check.checked = row.checked;
      ref.root.classList.toggle('is-dup', row.duplicate);
      ref.root.classList.toggle('is-miss', row.needsReview);
      ref.dupBadge.hidden = !row.duplicate;
      ref.missBadge.hidden = !row.needsReview;
      ref.side.value = row.side;
      ref.relation.value = row.relation;
    });
    updateReviewButton();
  }

  function buildReviewRow(row, i) {
    var root = document.createElement('div');
    root.className = 'review-row';
    root.setAttribute('data-index', String(i));

    var top = document.createElement('div');
    top.className = 'review-top';

    var checkLabel = document.createElement('label');
    checkLabel.className = 'rv-check';
    var check = document.createElement('input');
    check.type = 'checkbox';
    check.checked = row.checked;
    check.setAttribute('aria-label', (row.name || '이름 없음') + ' ' + fmtWon(row.amount) + ' 선택');
    var checkBox = document.createElement('span');
    checkBox.className = 'rv-check-box';
    checkBox.setAttribute('aria-hidden', 'true');
    checkLabel.appendChild(check);
    checkLabel.appendChild(checkBox);

    var name = document.createElement('input');
    name.type = 'text';
    name.className = 'text-input rv-name';
    name.placeholder = '이름';
    name.setAttribute('aria-label', '이름');
    name.maxLength = STANDARDS.limits.nameMax;
    name.value = row.name || '';
    name.autocomplete = 'off';

    var dupBadge = document.createElement('span');
    dupBadge.className = 'badge badge-dup';
    dupBadge.textContent = '중복 의심';
    dupBadge.hidden = !row.duplicate;

    var missBadge = document.createElement('span');
    missBadge.className = 'badge badge-miss';
    missBadge.textContent = '확인 필요';
    missBadge.hidden = !row.needsReview;

    top.appendChild(checkLabel);
    top.appendChild(name);
    top.appendChild(dupBadge);
    top.appendChild(missBadge);

    var grid = document.createElement('div');
    grid.className = 'review-grid';

    var fAmt = document.createElement('label');
    fAmt.className = 'rv-field';
    var lAmt = document.createElement('span'); lAmt.className = 'rv-label'; lAmt.textContent = '금액';
    var amtBox = document.createElement('span'); amtBox.className = 'value-box rv-value-box';
    var amount = document.createElement('input');
    amount.type = 'text';
    amount.inputMode = 'numeric';
    amount.autocomplete = 'off';
    amount.className = 'rv-amount';
    amount.setAttribute('aria-label', '금액');
    amount.value = row.amount ? fmt(row.amount) : '';
    var won = document.createElement('span'); won.textContent = '원';
    amtBox.appendChild(amount); amtBox.appendChild(won);
    fAmt.appendChild(lAmt); fAmt.appendChild(amtBox);

    var fSide = document.createElement('label');
    fSide.className = 'rv-field';
    var lSide = document.createElement('span'); lSide.className = 'rv-label'; lSide.textContent = '소속';
    var side = document.createElement('select');
    side.className = 'select rv-select';
    side.setAttribute('aria-label', '소속');
    STANDARDS.sides.forEach(function (s) {
      var o = document.createElement('option');
      o.value = s.key; o.textContent = s.label;
      side.appendChild(o);
    });
    side.value = row.side;
    fSide.appendChild(lSide); fSide.appendChild(side);

    var fRel = document.createElement('label');
    fRel.className = 'rv-field';
    var lRel = document.createElement('span'); lRel.className = 'rv-label'; lRel.textContent = '관계';
    var relation = document.createElement('select');
    relation.className = 'select rv-select';
    relation.setAttribute('aria-label', '관계');
    STANDARDS.relations.forEach(function (r) {
      var o = document.createElement('option');
      o.value = r.key; o.textContent = r.label;
      relation.appendChild(o);
    });
    relation.value = row.relation;
    fRel.appendChild(lRel); fRel.appendChild(relation);

    var fMemo = document.createElement('label');
    fMemo.className = 'rv-field rv-field-memo';
    var lMemo = document.createElement('span'); lMemo.className = 'rv-label'; lMemo.textContent = '메모';
    var memo = document.createElement('input');
    memo.type = 'text';
    memo.className = 'text-input rv-memo';
    memo.setAttribute('aria-label', '메모');
    memo.maxLength = STANDARDS.limits.memoMax;
    memo.placeholder = '예: 12/26 14:32';
    memo.autocomplete = 'off';
    memo.value = row.memo || '';
    fMemo.appendChild(lMemo); fMemo.appendChild(memo);

    grid.appendChild(fAmt);
    grid.appendChild(fSide);
    grid.appendChild(fRel);
    grid.appendChild(fMemo);

    root.appendChild(top);
    root.appendChild(grid);

    check.addEventListener('change', function () {
      if (check.checked && (review.rows[i].needsReview || review.rows[i].duplicate)) {
        check.checked = false;
        return;
      }
      review.rows[i].checked = check.checked;
      updateReviewButton();
    });
    name.addEventListener('input', function () {
      review.rows[i].name = name.value;
      recomputeReviewState();
    });
    amount.addEventListener('input', function () {
      review.rows[i].amount = parseAmountDigits(amount.value);
      recomputeReviewState();
    });
    amount.addEventListener('blur', function () {
      amount.value = review.rows[i].amount ? fmt(review.rows[i].amount) : '';
    });
    side.addEventListener('change', function () { review.rows[i].side = side.value; });
    relation.addEventListener('change', function () { review.rows[i].relation = relation.value; });
    memo.addEventListener('input', function () { review.rows[i].memo = memo.value; });

    review.refs[i] = { root: root, check: check, name: name, amount: amount, side: side, relation: relation, memo: memo, dupBadge: dupBadge, missBadge: missBadge };
    return root;
  }

  function renderReviewRows() {
    var wrap = $('#review-rows');
    wrap.innerHTML = '';
    review.refs = [];
    review.rows.forEach(function (row, i) { wrap.appendChild(buildReviewRow(row, i)); });
  }

  function syncBulkControls() {
    $all('[data-bulk-side]').forEach(function (b) {
      var on = b.getAttribute('data-bulk-side') === review.bulkSide;
      b.classList.toggle('is-active', on);
      b.setAttribute('aria-pressed', on ? 'true' : 'false');
    });
    $('#bulk-relation').value = review.bulkRelation;
  }

  function openReview(candidates, sourceLabel) {
    var marked = markDuplicates(candidates, state.entries);
    review.source = sourceLabel;
    review.bulkSide = state.form.side;
    review.bulkRelation = state.form.relation;
    review.rows = marked.map(function (c) {
      return {
        name: c.name || '',
        amount: c.amount || 0,
        memo: c.memo || '',
        side: review.bulkSide,
        relation: review.bulkRelation,
        checked: !!c.selected,
        duplicate: !!c.duplicate,
        needsReview: !!c.needsReview
      };
    });
    syncBulkControls();
    renderReviewRows();
    recomputeReviewState();
    review.open = true;
    $('#review-modal').hidden = false;
    document.body.classList.add('modal-open');
    $('#review-close').focus();
  }

  function closeReview() {
    if (!review.open) return;
    review.open = false;
    $('#review-modal').hidden = true;
    document.body.classList.remove('modal-open');
  }

  function applyBulkSide(side) {
    review.bulkSide = side === 'bride' ? 'bride' : 'groom';
    review.rows.forEach(function (row) { row.side = review.bulkSide; });
    syncBulkControls();
    syncReviewDom();
  }

  function applyBulkRelation(rel) {
    if (!relationLabel[rel]) return;
    review.bulkRelation = rel;
    review.rows.forEach(function (row) { row.relation = rel; });
    syncBulkControls();
    syncReviewDom();
  }

  function addReviewedEntries() {
    var picked = selectedReviewRows();
    if (!picked.length) return;
    var base = Date.now();
    var next = state.entries;
    picked.forEach(function (row, i) {
      // 계좌 입금으로 들어온 내역은 메모에 '계좌입금'을 남겨 감사문 기본값(입금·미참석)이 맞게 고르게 한다
      var memo = cleanText(row.memo, STANDARDS.limits.memoMax);
      if (!/계좌|입금/.test(memo)) memo = cleanText((memo ? memo + ' · ' : '') + '계좌입금', STANDARDS.limits.memoMax);
      var value = {
        name: row.name,
        side: row.side,
        relation: row.relation,
        amount: row.amount,
        tickets: 1,
        favor: false,
        memo: memo
      };
      var v = validateEntryInput(value);
      if (!v.ok) return;
      next = addEntry(next, v.value, base + i);
    });
    state.entries = next;
    resetFilters();
    saveState();
    closeReview();
    renderAll();
    showToast('선택한 ' + picked.length + '건을 추가했어요');
  }

  function bindReview() {
    $('#review-close').addEventListener('click', closeReview);
    $('#review-cancel').addEventListener('click', closeReview);
    $('#review-add').addEventListener('click', addReviewedEntries);
    $('#review-modal').addEventListener('click', function (event) {
      if (event.target === this) closeReview();
    });
    document.addEventListener('keydown', function (event) {
      if (event.key !== 'Escape') return;
      if (review.open) closeReview();
      if (!$('#backup-modal').hidden) closeBackupModal();
    });
    $all('[data-bulk-side]').forEach(function (b) {
      b.addEventListener('click', function () { applyBulkSide(b.getAttribute('data-bulk-side')); });
    });
    $('#bulk-relation').addEventListener('change', function () { applyBulkRelation(this.value); });
  }

  /* ---------- 전체 렌더 ---------- */
  function renderAll() {
    renderList();
    renderSummary();
  }

  function init() {
    var loaded = loadState(safeGet(STANDARDS.storageKey));
    state.entries = loaded.entries;
    state.settings = loaded.settings;

    bindForm();
    bindList();
    bindFilters();
    bindSummaryInputs();
    bindShare();
    bindBank();
    bindReview();
    initMiniBar();

    $('#btn-sample-empty').addEventListener('click', fillSamples);
    $('#btn-sample').addEventListener('click', fillSamples);
    $('#btn-reset').addEventListener('click', resetAll);
    $('#toast-action').addEventListener('click', function () {
      var fn = toastAction;
      if (fn) { toastAction = null; fn(); }
    });

    setSide('groom');
    setRelation('family');
    setTickets(1);
    setFavor(false);
    resetFilters();
    renderAll();
  }

  /* 쿠팡 파트너스 링크 클릭 추적 — Google 태그(GA4)로 partner_click 이벤트 전송 (이벤트 위임 1블록) */
  function bindPartnerTracking() {
    document.addEventListener('click', function (e) {
      var el = e.target && e.target.closest ? e.target.closest('a[href*="link.coupang.com"]') : null;
      if (!el) return;
      if (typeof gtag === 'function') {
        gtag('event', 'partner_click', {
          link_url: el.href,
          link_text: el.textContent.trim().slice(0, 60),
          page_path: location.pathname
        });
      }
    });
  }

  bindPartnerTracking();

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})(typeof window !== 'undefined' ? window : this);
