(function () {
  "use strict";

  var STORAGE_KEY = "drinkLog_v1";
  var MODERATION_START = "2026-11-08"; // 절주 시작일 - 혼술/금주 기록이 하나도 없을 때 이 날부터 D+로 센다
  var SITUATIONS = {
    lunch: { label: "점심 막걸리", color: "#f4b942" },
    appointment: { label: "술 약속", color: "#4a90d9" },
    solo: { label: "혼술", color: "#e5484d" },
    // 2026-11-16 관리자님 요청: 혼술이지만 제철 음식(굴 등)에 한 잔은 예외로 친다.
    // 혼술 경고(빨간 배너/혼술 안 한 지 D+)에는 안 걸리고, 이번 주 음주 횟수에는 그대로 센다.
    seasonal: { label: "제철 예외", color: "#3fb37f" }
  };
  var SIT_PRIORITY = ["solo", "seasonal", "appointment", "lunch"]; // 달력 셀 대표색 우선순위
  // 2026-11-16 관리자님 요청: 혼술은 주 1회까지 허용(목표), 넘으면 빨간불.
  // ("일주일에 딱 한 잔 정도는 필요한 것 같다 - 주 1회 혼술을 넘으면 빨간불")
  var SOLO_WEEKLY_ALLOW = 1;
  function soloCountOf(entries) {
    return entries.filter(function (r) { return r.situation === "solo"; }).length;
  }
  // 같은 날 관리자님 추가 요청: 제철 예외는 한 달에 1회까지, 넘으면 그것도 빨간불.
  var SEASONAL_MONTHLY_ALLOW = 1;
  function seasonalCountInMonth(monthPrefix) { // "YYYY-MM"
    return log.filter(function (r) { return r.situation === "seasonal" && r.date.slice(0, 7) === monthPrefix; }).length;
  }
  // 이 기록이 그 달의 몇 번째 제철 예외인지(날짜순, 같은 날이면 입력순) - 허용 횟수를 넘긴 기록인지 판정용
  function isSeasonalOver(rec) {
    if (rec.situation !== "seasonal") return false;
    var same = log.filter(function (r) { return r.situation === "seasonal" && r.date.slice(0, 7) === rec.date.slice(0, 7); });
    same.sort(function (a, b) { return a.date === b.date ? ((a.createdAt || "") < (b.createdAt || "") ? -1 : 1) : (a.date < b.date ? -1 : 1); });
    return same.indexOf(rec) >= SEASONAL_MONTHLY_ALLOW;
  }

  // ---------- 저장소 ----------
  function loadLog() {
    try {
      var raw = localStorage.getItem(STORAGE_KEY);
      if (!raw) return [];
      var arr = JSON.parse(raw);
      return Array.isArray(arr) ? arr : [];
    } catch (e) {
      console.warn("기록 불러오기 실패", e);
      return [];
    }
  }

  function saveLog(log) {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(log));
    } catch (e) {
      alert("저장에 실패했습니다 (브라우저 저장공간 문제일 수 있음): " + e);
    }
  }

  function uid() {
    return Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
  }

  var log = loadLog();

  // ---------- 날짜 유틸 (전부 로컬 타임존 기준, YYYY-MM-DD 문자열로 다룸) ----------
  function todayStr() {
    return fmtDate(new Date());
  }
  function fmtDate(d) {
    var y = d.getFullYear();
    var m = String(d.getMonth() + 1).padStart(2, "0");
    var day = String(d.getDate()).padStart(2, "0");
    return y + "-" + m + "-" + day;
  }
  function parseDate(s) {
    var p = s.split("-").map(Number);
    return new Date(p[0], p[1] - 1, p[2]);
  }
  function addDays(d, n) {
    var nd = new Date(d);
    nd.setDate(nd.getDate() + n);
    return nd;
  }
  function daysBetween(a, b) {
    // a, b: Date (시각 00:00 기준) - b - a (일수)
    var MS = 24 * 60 * 60 * 1000;
    return Math.round((b.getTime() - a.getTime()) / MS);
  }
  // 이번 주(월~일)의 시작일을 Date로 반환
  function weekStart(d) {
    var nd = new Date(d);
    var dow = nd.getDay(); // 0=일 ... 6=토
    var diffToMon = (dow === 0) ? -6 : (1 - dow);
    return addDays(nd, diffToMon);
  }

  // ---------- 양(amount) 병합 ----------
  // "약 1병"/"약1병" 같은 수식어는 떼고 "1병"으로 취급. 숫자+단위로 분해되는 것끼리는
  // 같은 단위면 숫자를 더해서("1병"+"1병" -> "2병") 하나로 합치고, 단위가 다르면
  // 나란히 나열한다("1병"+"2잔" -> "1병 2잔"). "약간"처럼 숫자가 안 들어있는 건
  // 그대로 뒤에 붙인다.
  function parseAmount(raw) {
    var s = (raw || "").trim().replace(/^약\s*/, "");
    var m = s.match(/^(\d+(?:\.\d+)?)\s*(.+)$/);
    if (!m) return null;
    return { num: parseFloat(m[1]), unit: m[2].trim() };
  }

  function mergeAmounts(amounts) {
    var unitSums = {};
    var unitOrder = [];
    var freeform = [];
    amounts.forEach(function (raw) {
      var p = parseAmount(raw);
      if (p) {
        if (!(p.unit in unitSums)) { unitSums[p.unit] = 0; unitOrder.push(p.unit); }
        unitSums[p.unit] += p.num;
      } else if (raw && raw.trim()) {
        freeform.push(raw.trim());
      }
    });
    var parts = unitOrder.map(function (u) {
      var n = unitSums[u];
      var nStr = Number.isInteger(n) ? String(n) : String(Math.round(n * 100) / 100);
      return nStr + u;
    });
    return parts.concat(freeform).join(" ");
  }

  // ---------- 렌더: 주간 카운트 ----------
  function renderWeek() {
    var today = new Date();
    var ws = weekStart(today);
    var we = addDays(ws, 6);
    var wsStr = fmtDate(ws), weStr = fmtDate(we);

    var weekEntries = log.filter(function (r) { return r.date >= wsStr && r.date <= weStr; });
    var count = weekEntries.length;
    var soloCount = soloCountOf(weekEntries);
    var soloOver = soloCount > SOLO_WEEKLY_ALLOW;

    var countEl = document.getElementById("weekCount");
    countEl.textContent = count + "회";
    countEl.className = "count " + (count > 2 ? "over" : (count === 2 ? "caution" : "ok"));

    document.getElementById("weekRange").textContent =
      (ws.getMonth() + 1) + "/" + ws.getDate() + " ~ " + (we.getMonth() + 1) + "/" + we.getDate();

    // 혼술이 있으면 빨간 배너(약속 위반, 더 급한 경고)만 띄우고, 2회 경고는 혼술이
    // 없을 때만 노란 배너로 따로 띄운다(관리자님 요청, 2026-11-05 - "혼술이 있으면
    // 빨간 배너로 경고, 2회 이상이면 노란색으로").
    // 혼술은 주 SOLO_WEEKLY_ALLOW회까지는 허용 - 넘으면 빨간 배너, 딱 다 쓴 상태면 노란 안내.
    var soloLine = document.getElementById("soloAllowLine");
    soloLine.textContent = "혼술 " + soloCount + " / " + SOLO_WEEKLY_ALLOW + "회" +
      (soloOver ? " — 초과!" : (soloCount === SOLO_WEEKLY_ALLOW ? " — 이번 주 몫 다 씀" : " — 아직 여유"));
    soloLine.className = "solo-allow " + (soloOver ? "over" : (soloCount === SOLO_WEEKLY_ALLOW ? "caution" : "ok"));
    document.getElementById("soloBanner").classList.toggle("show", soloOver);

    var monthPrefix = fmtDate(today).slice(0, 7);
    var seaCount = seasonalCountInMonth(monthPrefix);
    var seaOver = seaCount > SEASONAL_MONTHLY_ALLOW;
    var seaLine = document.getElementById("seasonalAllowLine");
    seaLine.textContent = "🦪 제철 예외 이번 달 " + seaCount + " / " + SEASONAL_MONTHLY_ALLOW + "회" +
      (seaOver ? " — 초과!" : (seaCount === SEASONAL_MONTHLY_ALLOW ? " — 이번 달 몫 다 씀" : " — 아직 여유"));
    seaLine.className = "solo-allow " + (seaOver ? "over" : (seaCount === SEASONAL_MONTHLY_ALLOW ? "caution" : "ok"));
    document.getElementById("seasonalBanner").classList.toggle("show", seaOver);

    document.getElementById("countBanner").classList.toggle("show", count >= 2 && !soloOver && !seaOver);
  }

  // ---------- 렌더: 연속 기록 ----------
  function renderStreaks() {
    var today = new Date();
    var todayS = fmtDate(today);

    function lastDateOf(filterFn) {
      // 미래 날짜로 미리 적어둔 "예정" 기록은 아직 안 일어난 일이라 연속 기록
      // 계산에서는 빼야 한다 - 안 그러면 "-2일째" 같은 말이 안 되는 값이 나온다.
      var matches = log.filter(function (r) { return r.date <= todayS && filterFn(r); });
      if (!matches.length) return null;
      matches.sort(function (a, b) { return a.date < b.date ? 1 : -1; });
      return matches[0].date;
    }

    // 혼술/음주 기록이 아직 하나도 없으면(예: 절주 시작 직후) "기록 없음" 대신
    // 절주 시작일(MODERATION_START)부터 센다 - 2026-11-10 관리자님 요청, "지금
    // 이틀밖에 안되긴 했지만"이라고 직접 D+2를 기대하는 발언에서 확인.
    var lastSolo = lastDateOf(function (r) { return r.situation === "solo"; }) || MODERATION_START;
    var lastAny = lastDateOf(function () { return true; }) || MODERATION_START;

    var n1 = daysBetween(parseDate(lastSolo), parseDate(todayS));
    document.getElementById("soloStreak").textContent = "D+" + n1;

    var n2 = daysBetween(parseDate(lastAny), parseDate(todayS));
    document.getElementById("anyStreak").textContent = "D+" + n2;
  }

  // ---------- 주종별 요약 (이번 주 / 달력에 보이는 달) ----------
  function getWeekEntries(refDate) {
    var ws = weekStart(refDate);
    var we = addDays(ws, 6);
    var wsStr = fmtDate(ws), weStr = fmtDate(we);
    return log.filter(function (r) { return r.date >= wsStr && r.date <= weStr; });
  }

  function getMonthEntries(year, month) {
    var prefix = year + "-" + String(month + 1).padStart(2, "0");
    return log.filter(function (r) { return r.date.indexOf(prefix) === 0; });
  }

  function summarizeTypes(entries) {
    // 주종(drinkType)이 비어있으면 "주종 미입력"으로 묶는다. 양(amount)은 자유
    // 텍스트("약간"/"1병" 등 단위가 제각각)라 숫자로 합산하지 않고, 기록된 값들을
    // 그대로 나열해서 보여준다 - 억지로 합산하면 오히려 왜곡된 숫자가 나온다.
    var byType = {};
    entries.forEach(function (r) {
      var key = (r.drinkType || "").trim() || "주종 미입력";
      if (!byType[key]) byType[key] = { count: 0, amounts: [] };
      byType[key].count += 1;
      if (r.amount && r.amount.trim()) byType[key].amounts.push(r.amount.trim());
    });
    return byType;
  }

  function renderTypeSummary(containerId, entries) {
    var container = document.getElementById(containerId);
    container.innerHTML = "";
    if (!entries.length) {
      var empty = document.createElement("div");
      empty.className = "empty-note";
      empty.textContent = "기록 없음";
      container.appendChild(empty);
      return;
    }
    var byType = summarizeTypes(entries);
    var types = Object.keys(byType).sort(function (a, b) { return byType[b].count - byType[a].count; });
    types.forEach(function (type) {
      var info = byType[type];
      var row = document.createElement("div");
      row.className = "type-row";

      var name = document.createElement("div");
      name.className = "type-name";
      name.textContent = type;
      row.appendChild(name);

      var amounts = document.createElement("div");
      amounts.className = "type-amounts";
      amounts.textContent = mergeAmounts(info.amounts);
      row.appendChild(amounts);

      var count = document.createElement("div");
      count.className = "type-count";
      count.textContent = info.count + "회";
      row.appendChild(count);

      container.appendChild(row);
    });

    var total = document.createElement("div");
    total.className = "total-row";
    var hasSolo = entries.some(function (r) { return r.situation === "solo"; });
    total.innerHTML = "<span>총 " + entries.length + "회</span><span>" + (hasSolo ? "🚨 혼술 포함" : "") + "</span>";
    container.appendChild(total);
  }

  function renderWeekTypeSummary() {
    renderTypeSummary("weekTypeSummary", getWeekEntries(new Date()));
  }

  function renderMonthTypeSummary() {
    var y = calCursor.getFullYear(), m = calCursor.getMonth();
    var todayY = new Date().getFullYear(), todayM = new Date().getMonth();
    document.getElementById("monthTypeTitle").textContent =
      (y === todayY && m === todayM) ? "이번 달" : (y + "년 " + (m + 1) + "월");
    renderTypeSummary("monthTypeSummary", getMonthEntries(y, m));
  }

  // ---------- 렌더: 추이 (최근 8주, 오래된 주 -> 이번 주 순) ----------
  var TREND_WEEKS = 8;

  function renderTrend() {
    var container = document.getElementById("trendList");
    container.innerHTML = "";

    var today = new Date();
    var thisWeekStart = weekStart(today);
    var weeks = [];
    for (var i = TREND_WEEKS - 1; i >= 0; i--) {
      var ws = addDays(thisWeekStart, -7 * i);
      var we = addDays(ws, 6);
      var entries = getWeekEntries(ws);
      weeks.push({ ws: ws, we: we, entries: entries, isCurrent: i === 0 });
    }

    var maxCount = Math.max.apply(null, weeks.map(function (w) { return w.entries.length; }).concat([1]));

    weeks.forEach(function (w, idx) {
      var count = w.entries.length;
      var hasSolo = w.entries.some(function (r) { return r.situation === "solo"; });
      var soloOverW = soloCountOf(w.entries) > SOLO_WEEKLY_ALLOW || w.entries.some(isSeasonalOver);
      var amounts = [];
      w.entries.forEach(function (r) { if (r.amount && r.amount.trim()) amounts.push(r.amount); });
      var mergedAmount = mergeAmounts(amounts);

      var tone = soloOverW ? "over" : (count >= 2 ? "caution" : "ok");

      var row = document.createElement("div");
      row.className = "trend-row";

      var label = document.createElement("div");
      label.className = "trend-label";
      label.textContent = (idx + 1) + "주차" + (w.isCurrent ? "(이번주)" : "");
      row.appendChild(label);

      var barWrap = document.createElement("div");
      barWrap.className = "trend-bar-wrap";
      var bar = document.createElement("div");
      bar.className = "trend-bar " + tone;
      bar.style.width = Math.max(4, Math.round((count / maxCount) * 100)) + "%";
      if (count === 0) bar.style.width = "0%";
      barWrap.appendChild(bar);
      row.appendChild(barWrap);

      var info = document.createElement("div");
      info.className = "trend-info";
      info.innerHTML = "<b>" + count + "회</b> " + (hasSolo ? "<span class='solo-mark'>혼술</span> " : "") +
        (mergedAmount ? mergedAmount : "");
      row.appendChild(info);

      container.appendChild(row);
    });
  }

  // ---------- 달력 공용 (일요일 시작) ----------
  var DOW_KO = ["일", "월", "화", "수", "목", "금", "토"];
  function fillDowRow(dowEl) {
    if (dowEl.children.length) return;
    DOW_KO.forEach(function (d, i) {
      var el = document.createElement("div");
      el.className = "cal-dow" + (i === 0 ? " sun" : i === 6 ? " sat" : "");
      el.textContent = d;
      dowEl.appendChild(el);
    });
  }
  function dateLabel(dateStr) {
    var dt = parseDate(dateStr);
    return (dt.getMonth() + 1) + "/" + dt.getDate() + "(" + DOW_KO[dt.getDay()] + ")";
  }
  // 달력 위쪽 안내칸에 간단히 표시. lines: [[굵은글씨, 보조글씨], ...]
  function showCalInfo(id, dateStr, lines) {
    var box = document.getElementById(id);
    box.innerHTML = "";
    lines.forEach(function (ln, i) {
      var row = document.createElement("div");
      if (i === 0) {
        var ds = document.createElement("span");
        ds.className = "ci-date";
        ds.textContent = dateLabel(dateStr);
        row.appendChild(ds);
      }
      var main = document.createElement("span");
      main.textContent = ln[0];
      row.appendChild(main);
      if (ln[1]) {
        var sub = document.createElement("span");
        sub.className = "ci-sub";
        sub.textContent = " " + ln[1];
        row.appendChild(sub);
      }
      box.appendChild(row);
    });
    box.classList.add("show");
  }

  // ---------- 렌더: 달력 ----------
  var calCursor = new Date(); // 현재 보고 있는 달 (일자는 무시, 년/월만 사용)

  function renderCalendarHeader() {
    fillDowRow(document.getElementById("calDow"));
  }

  function renderCalendar() {
    var y = calCursor.getFullYear(), m = calCursor.getMonth();
    document.getElementById("calTitle").textContent = y + "년 " + (m + 1) + "월";

    // 날짜별 기록 맵
    var byDate = {};
    log.forEach(function (r) {
      (byDate[r.date] = byDate[r.date] || []).push(r);
    });

    var first = new Date(y, m, 1);
    var startOffset = first.getDay(); // 일요일 시작
    var daysInMonth = new Date(y, m + 1, 0).getDate();
    var todayS = todayStr();

    var grid = document.getElementById("calGrid");
    grid.innerHTML = "";

    for (var i = 0; i < startOffset; i++) {
      var pad = document.createElement("div");
      pad.className = "cal-day empty";
      grid.appendChild(pad);
    }

    for (var d = 1; d <= daysInMonth; d++) {
      var dateStr = y + "-" + String(m + 1).padStart(2, "0") + "-" + String(d).padStart(2, "0");
      var cell = document.createElement("div");
      cell.className = "cal-day";
      cell.dataset.date = dateStr;
      if (dateStr === todayS) cell.classList.add("today");
      if (dateStr === document.getElementById("fDate").value) cell.classList.add("picked");
      cell.addEventListener("click", function () {
        selectDateForAdd(this.dataset.date);
      });

      var entries = byDate[dateStr] || [];
      if (entries.length) {
        var hasSolo = entries.some(function (r) { return r.situation === "solo"; });
        if (hasSolo) cell.classList.add("has-solo");
        var rep = SIT_PRIORITY.find(function (s) { return entries.some(function (r) { return r.situation === s; }); });
        cell.style.background = SITUATIONS[rep].color + "33";
      }

      var num = document.createElement("div");
      num.textContent = d;
      cell.appendChild(num);

      if (entries.length) {
        var dots = document.createElement("div");
        dots.className = "dots";
        entries.slice(0, 4).forEach(function (r) {
          var dot = document.createElement("span");
          dot.className = "dot";
          dot.style.background = SITUATIONS[r.situation] ? SITUATIONS[r.situation].color : "#888";
          dots.appendChild(dot);
        });
        cell.appendChild(dots);
      }

      grid.appendChild(cell);
    }
  }

  function selectDateForAdd(dateStr) {
    // 달력에서 날짜를 누르면 기록추가 폼의 날짜칸에 바로 적용된다(관리자님 요청,
    // 2026-11-06 - "달력에서 선택해도 바로 적용되게 해줘").
    // 2026-11-12 변경: 아래 폼으로 스크롤하지 않고 달력 위에 그날 기록을 간단히 보여준다.
    document.getElementById("fDate").value = dateStr;
    renderCalendar();
    var entries = log.filter(function (r) { return r.date === dateStr; });
    var lines = entries.length
      ? entries.map(function (r) {
          return [(SITUATIONS[r.situation] ? SITUATIONS[r.situation].label : r.situation),
                  [r.drinkType, r.amount, r.memo].filter(Boolean).join(" · ")];
        })
      : [["기록 없음", "(아래 기록 추가 날짜로 지정됨)"]];
    showCalInfo("calInfo", dateStr, lines);
  }

  document.getElementById("prevMonth").addEventListener("click", function () {
    calCursor = new Date(calCursor.getFullYear(), calCursor.getMonth() - 1, 1);
    renderCalendar();
    renderMonthTypeSummary();
  });
  document.getElementById("nextMonth").addEventListener("click", function () {
    calCursor = new Date(calCursor.getFullYear(), calCursor.getMonth() + 1, 1);
    renderCalendar();
    renderMonthTypeSummary();
  });

  // ---------- 렌더: 최근 기록 목록 ----------
  function renderLogList() {
    var container = document.getElementById("logList");
    container.innerHTML = "";
    if (!log.length) {
      var empty = document.createElement("div");
      empty.className = "empty-note";
      empty.textContent = "아직 기록이 없습니다.";
      container.appendChild(empty);
      return;
    }
    var sorted = log.slice().sort(function (a, b) { return a.date < b.date ? 1 : -1; });
    sorted.slice(0, 30).forEach(function (r) {
      var item = document.createElement("div");
      item.className = "log-item";

      var tag = document.createElement("div");
      tag.className = "tag";
      tag.style.background = SITUATIONS[r.situation] ? SITUATIONS[r.situation].color : "#888";
      item.appendChild(tag);

      var info = document.createElement("div");
      info.className = "info";
      var dateEl = document.createElement("div");
      dateEl.className = "date";
      dateEl.textContent = r.date + " · " + (SITUATIONS[r.situation] ? SITUATIONS[r.situation].label : r.situation);
      var detailParts = [r.drinkType, r.amount, r.memo].filter(Boolean);
      var detailEl = document.createElement("div");
      detailEl.className = "detail";
      detailEl.textContent = detailParts.join(" · ") || "-";
      info.appendChild(dateEl);
      info.appendChild(detailEl);
      item.appendChild(info);

      var del = document.createElement("button");
      del.className = "del";
      del.textContent = "✕";
      del.addEventListener("click", function () {
        if (!confirm("이 기록을 삭제할까요?\n" + r.date + " · " + (SITUATIONS[r.situation] || {}).label)) return;
        log = log.filter(function (x) { return x.id !== r.id; });
        saveLog(log);
        renderAll();
        showToast("삭제했습니다");
      });
      item.appendChild(del);

      container.appendChild(item);
    });
  }

  // ---------- 기록 추가 폼 ----------
  document.getElementById("fDate").value = todayStr();

  var situationPick = document.getElementById("situationPick");
  situationPick.querySelectorAll("label").forEach(function (lbl) {
    lbl.addEventListener("click", function () {
      situationPick.querySelectorAll("label").forEach(function (l) { l.classList.remove("active"); });
      lbl.classList.add("active");
    });
  });

  // 주종 선택 - 막걸리/소주/맥주는 버튼 선택만으로 끝나고, "기타"를 고르면 지금처럼
  // 수기 입력칸(fType)이 나타난다(관리자님 요청, 2026-11-06 - "소주+맥주 폭탄주
  // 8잔" 같은 조합 메뉴는 기타로 직접 쓰면 됨).
  var typePick = document.getElementById("typePick");
  var fTypeInput = document.getElementById("fType");
  typePick.querySelectorAll("label").forEach(function (lbl) {
    lbl.addEventListener("click", function () {
      typePick.querySelectorAll("label").forEach(function (l) { l.classList.remove("active"); });
      lbl.classList.add("active");
      var isEtc = lbl.dataset.type === "기타";
      fTypeInput.style.display = isEtc ? "" : "none";
      if (isEtc) {
        fTypeInput.focus();
      } else {
        fTypeInput.value = "";
      }
    });
  });

  document.getElementById("addForm").addEventListener("submit", function (e) {
    e.preventDefault();
    var date = document.getElementById("fDate").value || todayStr();
    var situation = situationPick.querySelector("input:checked").value;
    var pickedType = typePick.querySelector("input:checked").value;
    var drinkType = pickedType === "기타" ? fTypeInput.value.trim() : pickedType;
    var amount = document.getElementById("fAmount").value.trim();
    var memo = document.getElementById("fMemo").value.trim();
    // 2026-11-26: 오늘이 아닌 날짜면 확인
    if (date !== todayStr() && !confirm(dateLabel(date) + "에 기록할까요?\n(오늘 날짜가 아니에요)")) return;

    log.push({
      id: uid(),
      date: date,
      situation: situation,
      drinkType: drinkType,
      amount: amount,
      memo: memo,
      createdAt: new Date().toISOString()
    });
    saveLog(log);

    fTypeInput.value = "";
    fTypeInput.style.display = "none";
    typePick.querySelectorAll("label").forEach(function (l) { l.classList.remove("active"); });
    typePick.querySelector('label[data-type="막걸리"]').classList.add("active");
    typePick.querySelector('input[value="막걸리"]').checked = true;
    document.getElementById("fAmount").value = "";
    document.getElementById("fMemo").value = "";
    document.getElementById("fDate").value = todayStr();

    renderAll();
    showToast("기록을 추가했습니다");
  });

  // ---------- 내보내기 / 가져오기 ----------
  document.getElementById("exportBtn").addEventListener("click", function () {
    var blob = new Blob([JSON.stringify(log, null, 2)], { type: "application/json" });
    var url = URL.createObjectURL(blob);
    var a = document.createElement("a");
    a.href = url;
    a.download = "drinklog_" + todayStr() + ".json";
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
    showToast("내보냈습니다");
  });

  document.getElementById("importBtn").addEventListener("click", function () {
    document.getElementById("importFile").click();
  });

  document.getElementById("importFile").addEventListener("change", function (e) {
    var file = e.target.files[0];
    if (!file) return;
    var reader = new FileReader();
    reader.onload = function () {
      try {
        var imported = JSON.parse(reader.result);
        if (!Array.isArray(imported)) throw new Error("JSON 배열이 아닙니다");
        var byId = {};
        log.forEach(function (r) { byId[r.id] = r; });
        imported.forEach(function (r) {
          if (!r.id) r.id = uid();
          byId[r.id] = r; // 같은 id면 가져온 쪽으로 덮어씀
        });
        log = Object.values(byId);
        saveLog(log);
        renderAll();
        showToast(imported.length + "건 가져왔습니다");
      } catch (err) {
        alert("가져오기 실패: " + err.message);
      }
      e.target.value = "";
    };
    reader.readAsText(file);
  });

  // ---------- 토스트 ----------
  var toastTimer = null;
  function showToast(msg) {
    var el = document.getElementById("toast");
    el.textContent = msg;
    el.classList.add("show");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { el.classList.remove("show"); }, 1800);
  }

  // ---------- 전체 렌더 ----------
  function renderAll() {
    renderWeek();
    renderStreaks();
    renderCalendar();
    renderWeekTypeSummary();
    renderMonthTypeSummary();
    renderTrend();
    renderLogList();
  }

  // ========== 운동(푸쉬업 등) ==========
  var EX_LOG_KEY = "exerciseLog_v1";
  var EX_GOAL_KEY = "exerciseGoal_v1";
  var EX_DEFAULT_GOAL = 200;

  function loadExLog() {
    try {
      var raw = localStorage.getItem(EX_LOG_KEY);
      if (!raw) return [];
      var arr = JSON.parse(raw);
      return Array.isArray(arr) ? arr : [];
    } catch (e) {
      console.warn("운동 기록 불러오기 실패", e);
      return [];
    }
  }
  function saveExLog(l) {
    try {
      localStorage.setItem(EX_LOG_KEY, JSON.stringify(l));
    } catch (e) {
      alert("저장에 실패했습니다: " + e);
    }
  }
  function loadExGoal() {
    try {
      var raw = localStorage.getItem(EX_GOAL_KEY);
      var n = raw ? parseInt(raw, 10) : NaN;
      return (n && n > 0) ? n : EX_DEFAULT_GOAL;
    } catch (e) {
      return EX_DEFAULT_GOAL;
    }
  }
  function saveExGoal(n) {
    try { localStorage.setItem(EX_GOAL_KEY, String(n)); } catch (e) {}
  }

  // 목표 변경 이력: [{from:"YYYY-MM-DD", goal:N}] — 목표를 바꿔도 지난 날짜 판정은 그대로 유지
  var EX_GOAL_HIST_KEY = "exerciseGoalHist_v1";
  // 이 날짜부터 못 채운 개수가 다음 날로 이월된다 (그 이전 날짜는 이월 없음)
  var EX_CARRY_START = "2026-11-12";
  function loadGoalHist() {
    try {
      var arr = JSON.parse(localStorage.getItem(EX_GOAL_HIST_KEY) || "null");
      if (Array.isArray(arr) && arr.length) return arr;
    } catch (e) {}
    var init = [{ from: "0000-00-00", goal: loadExGoal() }];
    try { localStorage.setItem(EX_GOAL_HIST_KEY, JSON.stringify(init)); } catch (e) {}
    return init;
  }
  function setGoalFrom(dateStr, n) {
    var h = loadGoalHist().filter(function (x) { return x.from !== dateStr; });
    h.push({ from: dateStr, goal: n });
    h.sort(function (a, b) { return a.from < b.from ? -1 : 1; });
    try { localStorage.setItem(EX_GOAL_HIST_KEY, JSON.stringify(h)); } catch (e) {}
    saveExGoal(n);
  }
  function baseGoalOn(dateStr) {
    var h = loadGoalHist(), g = h[0].goal;
    h.forEach(function (x) { if (x.from <= dateStr) g = x.goal; });
    return g;
  }
  // 해당 날짜의 {base, carry, need}. need = 기본 목표 + 전날까지 못 채운 이월분
  var exNeedCache = {};
  function exNeed(dateStr) {
    if (exNeedCache[dateStr]) return exNeedCache[dateStr];
    return (exNeedCache[dateStr] = exNeedCalc(dateStr));
  }
  // 2026-11-17 휴식일(주 1회): 그날 목표는 0. 전날까지 밀린 이월분은 없어지지 않고
  // 다음 날로 그대로 넘어간다(휴식일에 몇 개 했으면 그만큼 이월에서 빠짐).
  var EX_REST_KEY = "exerciseRest_v1";
  function loadRest() {
    try { var a = JSON.parse(localStorage.getItem(EX_REST_KEY) || "[]"); return Array.isArray(a) ? a : []; }
    catch (e) { return []; }
  }
  function saveRest(a) { try { localStorage.setItem(EX_REST_KEY, JSON.stringify(a)); } catch (e) {} }
  var exRest = loadRest();
  function isRest(ds) { return exRest.indexOf(ds) !== -1; }
  function restInWeekOf(ds) { // 같은 주(일~토)에 이미 잡힌 휴식일
    var ws = fmtDate(startOfWeek(parseDate(ds))), we = fmtDate(addDays(startOfWeek(parseDate(ds)), 6));
    return exRest.filter(function (x) { return x >= ws && x <= we && x !== ds; });
  }

  function exNeedCalc(dateStr) {
    var rest = isRest(dateStr);
    var base = rest ? 0 : baseGoalOn(dateStr);
    if (dateStr <= EX_CARRY_START) return { base: base, carry: 0, need: base, rest: rest };
    // 전날 값으로 한 칸만 계산 (캐시 덕분에 날짜마다 한 번씩만 계산됨)
    var prev = fmtDate(addDays(parseDate(dateStr), -1));
    var pn = exNeed(prev);
    var carry = Math.max((pn.rest ? pn.carry : pn.need) - exDayTotal(prev), 0);
    if (rest) return { base: 0, carry: carry, need: 0, rest: true };
    return { base: base, carry: carry, need: base + carry, rest: false };
  }

  var exLog = loadExLog();

  // 2026-11-19 목표 2단계: 위의 goal(이력)은 "최소한"(못 채우면 이월), 아래는 "목표"(채우면 목표 달성).
  // 목표는 이월분을 더해서 판정한다. 목표가 최소한보다 작거나 아직 안 정했으면 최소한과 같게 본다.
  var EX_TARGET_HIST_KEY = "exerciseTargetHist_v1";
  function loadTargetHist() {
    try { var a = JSON.parse(localStorage.getItem(EX_TARGET_HIST_KEY) || "[]"); return Array.isArray(a) ? a : []; }
    catch (e) { return []; }
  }
  function setTargetFrom(dateStr, n) {
    var h = loadTargetHist().filter(function (x) { return x.from !== dateStr; });
    h.push({ from: dateStr, goal: n });
    h.sort(function (a, b) { return a.from < b.from ? -1 : 1; });
    try { localStorage.setItem(EX_TARGET_HIST_KEY, JSON.stringify(h)); } catch (e) {}
  }
  function targetBaseOn(dateStr) {
    var g = 0;
    loadTargetHist().forEach(function (x) { if (x.from <= dateStr) g = x.goal; });
    return Math.max(g, baseGoalOn(dateStr));
  }
  // {total, need(최소+이월), tneed(목표+이월), level: target|min|miss|rest|none}
  function exStatus(ds) {
    var nd = exNeed(ds), t = exDayTotal(ds);
    var tneed = nd.rest ? 0 : targetBaseOn(ds) + nd.carry;
    var level = nd.rest ? "rest" : t >= tneed ? "target" : t >= nd.need ? "min" : "miss";
    return { total: t, nd: nd, need: nd.need, tneed: tneed, level: level };
  }
  function exFirstDate() {
    return exLog.reduce(function (m, x) { return (!m || x.date < m) ? x.date : m; }, "");
  }

  function exDayTotal(dateStr) {
    return exLog.filter(function (r) { return r.date === dateStr; })
      .reduce(function (sum, r) { return sum + r.amount; }, 0);
  }
  // 2026-11-23 종류 구분: kind "bar"(푸쉬업바) / "plain"(일반), 이전 기록은 kind 없음(구분 전)
  function exKindOf(r) { return r.kind === "bar" || r.kind === "plain" ? r.kind : "none"; }
  function exKindLabel(k) { return k === "bar" ? "💪 푸쉬업바" : k === "plain" ? "🙌 일반" : ""; }
  function exDayKinds(dateStr) {
    var o = { bar: 0, plain: 0, none: 0 };
    exLog.forEach(function (r) { if (r.date === dateStr) o[exKindOf(r)] += r.amount; });
    return o;
  }
  function exKindText(o) {
    var p = [];
    if (o.bar) p.push("바 " + o.bar);
    if (o.plain) p.push("일반 " + o.plain);
    if (o.none) p.push("구분전 " + o.none);
    return p.join(" · ");
  }
  function exAchieved(dateStr) {
    return exDayTotal(dateStr) >= exNeed(dateStr).need;
  }

  function renderExToday() {
    var today = todayStr();
    var nd = exNeed(today);
    var goal = nd.need;
    var total = exDayTotal(today);
    var remain = Math.max(goal - total, 0);
    var done = total >= goal;
    var st = exStatus(today);

    var countEl = document.getElementById("exRemainCount");
    countEl.textContent = done ? "0" : remain + "개";
    countEl.className = "count " + (done ? "ok" : "caution");
    renderExRestBtn();
    document.getElementById("exCurrentTarget").textContent = targetBaseOn(today);
    var carryEl = document.getElementById("exCarryLine");
    carryEl.textContent = "";

    if (nd.rest) {
      countEl.textContent = "😴 휴식";
      countEl.className = "count ok";
      document.getElementById("exGoalLine").textContent = "오늘은 휴식일" +
        (nd.carry > 0 ? " · 밀린 " + Math.max(nd.carry - total, 0) + "개는 내일로" : "") +
        (total > 0 ? " · 그래도 " + total + "개 함" : "");
      document.getElementById("exDoneBanner").classList.remove("show");
      document.getElementById("exOverLine").textContent = "";
      document.getElementById("exCurrentGoal").textContent = baseGoalOn(today);
      return;
    }

    document.getElementById("exGoalLine").textContent =
      (nd.carry > 0
        ? "최소 " + nd.base + " + 이월 " + nd.carry + " = " + goal + " · 목표 " + st.tneed + " 중 " + total + "개"
        : "최소 " + goal + " · 목표 " + st.tneed + " 중 " + total + "개");

    var banner = document.getElementById("exDoneBanner");
    if (st.level === "target") {
      countEl.textContent = "0";
      banner.textContent = "🎯 오늘 목표 달성!!";
      banner.className = "banner banner-green show";
    } else if (st.level === "min") {
      countEl.textContent = (st.tneed - total) + "개";
      countEl.className = "count ok";
      banner.textContent = "✅ 기준치 달성 · 목표까지 " + (st.tneed - total) + "개 남음";
      banner.className = "banner banner-yellow show";
    } else {
      banner.className = "banner banner-green";
      carryEl.textContent = "못 채우면 " + remain + "개 내일로 이월";
    }
    document.getElementById("exOverLine").textContent = total > st.tneed ? "🔥 목표 초과 +" + (total - st.tneed) + "개" : "";
    document.getElementById("exCurrentGoal").textContent = nd.base;
  }

  // 오늘 아직 달성 전이면 어제부터, 오늘 이미 달성했으면 오늘부터 거슬러 올라가며
  // 연속 달성일을 센다.
  function renderExStreak() {
    var d = new Date();
    if (!exAchieved(fmtDate(d))) d = addDays(d, -1);
    var count = 0;
    while (exAchieved(fmtDate(d))) {
      count++;
      d = addDays(d, -1);
    }
    document.getElementById("exStreak").textContent = count > 0 ? count + "일째" : "기록 없음";

    // 목표 달성 연속 (휴식일은 건너뜀 - 끊지도 세지도 않음)
    var d2 = new Date(), tc = 0, guard = 0;
    if (exStatus(fmtDate(d2)).level !== "target") d2 = addDays(d2, -1);
    var first = exFirstDate();
    while (guard++ < 2000 && first && fmtDate(d2) >= first) {
      var lv = exStatus(fmtDate(d2)).level;
      if (lv === "target") tc++;
      else if (lv !== "rest") break;
      d2 = addDays(d2, -1);
    }
    document.getElementById("exTargetStreak").textContent = tc > 0 ? tc + "일째" : "-";
  }

  var exCalCursor = new Date();

  function renderExCalendarHeader() {
    fillDowRow(document.getElementById("exCalDow"));
  }

  function renderExCalendar() {
    var y = exCalCursor.getFullYear(), m = exCalCursor.getMonth();
    document.getElementById("exCalTitle").textContent = y + "년 " + (m + 1) + "월";

    var first = new Date(y, m, 1);
    var startOffset = first.getDay(); // 일요일 시작
    var daysInMonth = new Date(y, m + 1, 0).getDate();
    var todayS = todayStr();

    var grid = document.getElementById("exCalGrid");
    grid.innerHTML = "";

    for (var i = 0; i < startOffset; i++) {
      var pad = document.createElement("div");
      pad.className = "cal-day empty";
      grid.appendChild(pad);
    }

    for (var d = 1; d <= daysInMonth; d++) {
      var dateStr = y + "-" + String(m + 1).padStart(2, "0") + "-" + String(d).padStart(2, "0");
      var cell = document.createElement("div");
      cell.className = "cal-day";
      if (dateStr === todayS) cell.classList.add("today");

      cell.dataset.date = dateStr;
      if (dateStr === exPicked) cell.classList.add("picked");
      cell.addEventListener("click", function () { pickExDate(this.dataset.date); });

      var total = exDayTotal(dateStr);
      var goal = dateStr <= todayS ? exNeed(dateStr).need : baseGoalOn(dateStr);
      var done = total >= goal;
      var restDay = isRest(dateStr);
      var stc = dateStr <= todayS ? exStatus(dateStr) : null;
      var firstD = exFirstDate();
      if (restDay) cell.classList.add("ex-rest");
      else if (stc && stc.level === "target") cell.classList.add("ex-done");
      else if (stc && stc.level === "min") cell.classList.add("ex-min");
      else if (stc && dateStr < todayS && firstD && dateStr >= firstD) cell.classList.add("ex-miss");

      var num = document.createElement("div");
      num.textContent = d;
      var maxRec = exMaxOn(dateStr);
      if (maxRec) {
        var mk = document.createElement("span");
        mk.className = "ex-max-mark";
        mk.textContent = " 🏆" + maxRec;
        num.appendChild(mk);
      }
      cell.appendChild(num);

      if (!restDay && stc && stc.level !== "target") {
        var lb2 = document.createElement("div");
        if (stc.level === "min") {
          lb2.className = "ex-min-label";
          lb2.textContent = "기준치";
          cell.appendChild(lb2);
        } else if (dateStr < todayS && firstD && dateStr >= firstD) {
          lb2.className = "ex-miss-label";
          lb2.textContent = "이월 " + (stc.need - stc.total);
          cell.appendChild(lb2);
        } else if (total > 0) {
          lb2.className = "ex-progress";
          lb2.textContent = total + "/" + goal;
          cell.appendChild(lb2);
        }
      } else if (restDay) {
        var rl = document.createElement("div");
        rl.className = "ex-rest-label";
        rl.textContent = total > 0 ? "휴식 " + total : "휴식";
        cell.appendChild(rl);
      } else if (stc && stc.level === "target") {
        var lbl = document.createElement("div");
        lbl.className = "ex-done-label";
        lbl.textContent = "목표달성";
        cell.appendChild(lbl);
        if (total > stc.tneed) {
          var ov = document.createElement("div");
          ov.className = "ex-over";
          ov.textContent = "+" + (total - stc.tneed);
          cell.appendChild(ov);
        }
      }

      grid.appendChild(cell);
    }
  }

  var exPicked = "";
  function pickExDate(dateStr) {
    exPicked = dateStr;
    if (dateStr <= todayStr()) { document.getElementById("exDate").value = dateStr; updateExDateNote(); }
    renderExCalendar();
    var line;
    renderExRestBtn();
    if (isRest(dateStr)) {
      var rn = dateStr <= todayStr() ? exNeed(dateStr) : { carry: 0 };
      var rt = exDayTotal(dateStr);
      line = ["😴 휴식일" + (rt > 0 ? " · " + rt + "개 함" : ""),
              rn.carry > 0 ? "(밀린 " + rn.carry + "개는 다음 날로)" : "(목표 없음)"];
    } else if (dateStr > todayStr()) {
      line = ["아직 안 온 날", "(목표 " + baseGoalOn(dateStr) + "개)"];
    } else {
      var nd = exNeed(dateStr), t = exDayTotal(dateStr), sp = exStatus(dateStr);
      var cnt = exLog.filter(function (r) { return r.date === dateStr; }).length;
      var goalTxt = "최소 " + nd.need + " · 목표 " + sp.tneed + (nd.carry > 0 ? " (이월 " + nd.carry + " 포함)" : "");
      var res = sp.level === "target" ? (t > sp.tneed ? "🎯 목표 달성 · 초과 +" + (t - sp.tneed) : "🎯 목표 달성")
              : sp.level === "min" ? "✅ 기준치 달성 · 목표까지 " + (sp.tneed - t)
              : dateStr < todayStr() ? "❌ " + (nd.need - t) + "개 다음 날로 이월"
              : "최소치까지 " + (nd.need - t) + "개";
      var mx = exMaxOn(dateStr);
      if (mx) res += " · 🏆 기록도전 " + mx + "개";
      var kt = exKindText(exDayKinds(dateStr));
      line = [t + "개" + (kt ? " (" + kt + ")" : "") + " / " + goalTxt, res + (cnt ? " · " + cnt + "번 입력" : "")];
    }
    showCalInfo("exCalInfo", dateStr, [line]);
  }

  // 휴식일 버튼: 달력에서 고른 날(없으면 오늘)을 휴식일로 지정/취소. 주(일~토) 1회까지.
  function exRestTarget() { return exPicked || todayStr(); }
  function renderExRestBtn() {
    var btn = document.getElementById("exRestBtn");
    if (!btn) return;
    var ds = exRestTarget();
    btn.textContent = isRest(ds) ? "😴 " + dateLabel(ds) + " 휴식일 취소" : "😴 " + dateLabel(ds) + " 휴식일로 지정";
    btn.classList.toggle("on", isRest(ds));
  }
  document.getElementById("exRestBtn").addEventListener("click", function () {
    var ds = exRestTarget();
    if (isRest(ds)) {
      exRest = exRest.filter(function (x) { return x !== ds; });
    } else {
      var same = restInWeekOf(ds);
      if (same.length) {
        alert("이번 주 휴식일은 이미 " + dateLabel(same[0]) + "이에요. 휴식은 주 1회!\n(바꾸려면 그날 휴식을 먼저 취소하세요)");
        return;
      }
      exRest.push(ds);
      exRest.sort();
    }
    saveRest(exRest);
    renderExAll();
    if (exPicked) pickExDate(exPicked);
    showToast(isRest(ds) ? dateLabel(ds) + " 휴식일로 지정했어요" : "휴식일을 취소했어요");
  });

  document.getElementById("exPrevMonth").addEventListener("click", function () {
    exCalCursor = new Date(exCalCursor.getFullYear(), exCalCursor.getMonth() - 1, 1);
    renderExCalendar();
  });
  document.getElementById("exNextMonth").addEventListener("click", function () {
    exCalCursor = new Date(exCalCursor.getFullYear(), exCalCursor.getMonth() + 1, 1);
    renderExCalendar();
  });

  function renderExLogList() {
    var container = document.getElementById("exLogList");
    container.innerHTML = "";
    if (!exLog.length) {
      var empty = document.createElement("div");
      empty.className = "empty-note";
      empty.textContent = "아직 기록이 없습니다.";
      container.appendChild(empty);
      return;
    }
    var sorted = exLog.slice().sort(function (a, b) {
      if (a.date !== b.date) return a.date < b.date ? 1 : -1;
      return a.createdAt < b.createdAt ? 1 : -1;
    });
    sorted.slice(0, 30).forEach(function (r) {
      var item = document.createElement("div");
      item.className = "log-item";

      var tag = document.createElement("div");
      tag.className = "tag";
      tag.style.background = "var(--ok)";
      item.appendChild(tag);

      var info = document.createElement("div");
      info.className = "info";
      var dateEl = document.createElement("div");
      dateEl.className = "date";
      dateEl.textContent = r.date + " · " + (r.max ? "🏆 기록도전 " : "") + (exKindLabel(exKindOf(r)) ? exKindLabel(exKindOf(r)) + " " : "") + r.amount + "개";
      info.appendChild(dateEl);
      item.appendChild(info);

      var del = document.createElement("button");
      del.className = "del";
      del.textContent = "✕";
      del.addEventListener("click", function () {
        if (!confirm("이 기록을 삭제할까요?\n" + r.date + " · " + r.amount + "개")) return;
        exLog = exLog.filter(function (x) { return x.id !== r.id; });
        saveExLog(exLog);
        renderExAll();
        showToast("삭제했습니다");
      });
      item.appendChild(del);

      container.appendChild(item);
    });
  }

  document.getElementById("exAddForm").addEventListener("submit", function (e) {
    e.preventDefault();
    var amountInput = document.getElementById("exAmount");
    var barInput = document.getElementById("exAmountBar");
    var dateInput = document.getElementById("exDate");
    var plain = parseInt(amountInput.value, 10) || 0;
    var bar = parseInt(barInput.value, 10) || 0;
    if (plain < 0 || bar < 0) { alert("0 이상의 숫자를 입력해주세요."); return; }
    if (!plain && !bar) { alert("푸쉬업바나 일반 중 하나는 입력해주세요."); return; }
    var ds = dateInput.value || todayStr();
    if (ds > todayStr()) { alert("미래 날짜에는 입력할 수 없어요."); return; }
    var isToday = ds === todayStr();
    if (!isToday && !confirm(dateLabel(ds) + "에 추가할까요?\n" + exKindText({ bar: bar, plain: plain, none: 0 }) + "개")) return;

    var wasAchieved = exAchieved(ds);
    var wasTarget = exStatus(ds).level === "target";

    var now = new Date().toISOString();
    if (bar) exLog.push({ id: uid(), date: ds, amount: bar, kind: "bar", createdAt: now });
    if (plain) exLog.push({ id: uid(), date: ds, amount: plain, kind: "plain", createdAt: now });
    saveExLog(exLog);

    amountInput.value = "";
    barInput.value = "";
    dateInput.value = todayStr();
    updateExDateNote();
    renderExAll();

    var stNow = exStatus(ds), pre = isToday ? "오늘 " : dateLabel(ds) + " ";
    showToast((!wasTarget && stNow.level === "target") ? "🎯 " + pre + "목표 달성!!"
              : (!wasAchieved && stNow.level === "min") ? "✅ " + pre + "기준치 달성! 목표까지 " + (stNow.tneed - stNow.total) + "개"
              : (pre + (bar + plain) + "개 추가했습니다"));
  });

  function updateExDateNote() {
    var v = document.getElementById("exDate").value;
    document.getElementById("exDateNote").textContent = (v && v !== todayStr()) ? "· " + dateLabel(v) + " 추가 입력" : "";
  }
  // 2026-11-26: 앱을 켜둔 채 하루가 지나면 기록 날짜칸(음주/운동/체중)을 전부 오늘로 되돌림
  (function resetDatesOnNewDay() {
    var lastDay = todayStr();
    function check() {
      if (document.hidden) return;
      var t = todayStr();
      if (t === lastDay) return;
      lastDay = t;
      ["fDate", "exDate", "wtDate"].forEach(function (id) { var el = document.getElementById(id); if (el) el.value = t; });
      if (typeof updateExDateNote === "function") updateExDateNote();
    }
    document.addEventListener("visibilitychange", check);
    window.addEventListener("focus", check);
    window.addEventListener("pageshow", check);
  })();
  (function initExDate() {
    var di = document.getElementById("exDate");
    di.value = todayStr(); di.max = todayStr();
    di.addEventListener("change", updateExDateNote);
    // 앱을 켜둔 채 날짜가 바뀌어도 오늘로 맞춰지게
    document.addEventListener("visibilitychange", function () {
      if (!document.hidden && di.value > todayStr()) di.value = todayStr();
      if (!document.hidden) { di.max = todayStr(); updateExDateNote(); }
    });
  })();

  document.getElementById("exGoalSaveBtn").addEventListener("click", function () {
    var input = document.getElementById("exGoalInput");
    var tInput = document.getElementById("exTargetInput");
    var n = input.value.trim() === "" ? null : parseInt(input.value, 10);
    var tn = tInput.value.trim() === "" ? null : parseInt(tInput.value, 10);
    if (n === null && tn === null) { alert("최소한이나 목표 중 하나는 입력해주세요."); return; }
    if ((n !== null && !(n > 0)) || (tn !== null && !(tn > 0))) { alert("1 이상의 숫자를 입력해주세요."); return; }
    var newMin = n !== null ? n : baseGoalOn(todayStr());
    var newT = tn !== null ? tn : targetBaseOn(todayStr());
    if (newT < newMin) { alert("목표(" + newT + ")가 최소한(" + newMin + ")보다 작아요."); return; }
    if (n !== null) setGoalFrom(todayStr(), n);
    if (tn !== null) setTargetFrom(todayStr(), tn);
    input.value = "";
    tInput.value = "";
    renderExAll();
    showToast("최소 " + newMin + "개 · 목표 " + newT + "개로 설정했습니다");
  });

  document.getElementById("exExportBtn").addEventListener("click", function () {
    var data = { goal: loadExGoal(), goalHist: loadGoalHist(), targetHist: loadTargetHist(), rest: exRest, log: exLog };
    var blob = new Blob([JSON.stringify(data, null, 2)], { type: "application/json" });
    var url = URL.createObjectURL(blob);
    var a = document.createElement("a");
    a.href = url;
    a.download = "exerciselog_" + todayStr() + ".json";
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
    showToast("내보냈습니다");
  });

  document.getElementById("exImportBtn").addEventListener("click", function () {
    document.getElementById("exImportFile").click();
  });

  document.getElementById("exImportFile").addEventListener("change", function (e) {
    var file = e.target.files[0];
    if (!file) return;
    var reader = new FileReader();
    reader.onload = function () {
      try {
        var imported = JSON.parse(reader.result);
        var importedLog = Array.isArray(imported) ? imported : (imported.log || []);
        var byId = {};
        exLog.forEach(function (r) { byId[r.id] = r; });
        importedLog.forEach(function (r) {
          if (!r.id) r.id = uid();
          byId[r.id] = r;
        });
        exLog = Object.values(byId);
        saveExLog(exLog);
        if (imported && imported.goalHist) { try { localStorage.setItem(EX_GOAL_HIST_KEY, JSON.stringify(imported.goalHist)); } catch (e2) {} }
        if (imported && imported.goal) saveExGoal(imported.goal);
        if (imported && Array.isArray(imported.rest)) { exRest = imported.rest.slice().sort(); saveRest(exRest); }
        if (imported && Array.isArray(imported.targetHist)) { try { localStorage.setItem(EX_TARGET_HIST_KEY, JSON.stringify(imported.targetHist)); } catch (e3) {} }
        renderExAll();
        showToast(importedLog.length + "건 가져왔습니다");
      } catch (err) {
        alert("가져오기 실패: " + err.message);
      }
      e.target.value = "";
    };
    reader.readAsText(file);
  });

  // ---------- 통계 (일별/주별/월별 막대그래프) ----------
  var exStatMode = "day";
  var exStatAnchor = new Date();

  function startOfWeek(d) { // 일요일 시작 (달력과 동일)
    var x = new Date(d.getFullYear(), d.getMonth(), d.getDate());
    return addDays(x, -x.getDay());
  }
  // 기간 집계: 합계, 목표합(기본 목표 기준), 초과합, 달성일, 경과일, 최고 기록
  function exAgg(from, to) {
    var todayS = todayStr(), r = { total: 0, goal: 0, over: 0, doneDays: 0, days: 0, best: 0, bar: 0, plain: 0, none: 0 };
    var first = exLog.reduce(function (m, x) { return (!m || x.date < m) ? x.date : m; }, "");
    for (var d = new Date(from); d <= to; d = addDays(d, 1)) {
      var ds = fmtDate(d);
      if (ds > todayS) break;
      if (!first || ds < first) continue; // 운동 시작 전 날짜는 통계에서 제외
      var t = exDayTotal(ds), nd = exNeed(ds);
      r.total += t; r.goal += nd.base; r.days++;
      var kd = exDayKinds(ds); r.bar += kd.bar; r.plain += kd.plain; r.none += kd.none;
      if (t > r.best) r.best = t;
      if (t >= nd.need) { r.doneDays++; r.over += t - nd.need; }
    }
    return r;
  }
  function exStatBuckets() {
    var a = exStatAnchor, b = [], todayS = todayStr();
    if (exStatMode === "day") {
      var y = a.getFullYear(), m = a.getMonth(), n = new Date(y, m + 1, 0).getDate();
      for (var i = 1; i <= n; i++) {
        var d = new Date(y, m, i), ds = fmtDate(d);
        b.push({ from: d, to: d, label: (i === 1 || i % 5 === 0) ? String(i) : "", name: (m + 1) + "/" + i,
                 goalOverride: ds <= todayS ? exNeed(ds).need : null });
      }
      return { title: y + "년 " + (m + 1) + "월", buckets: b, from: new Date(y, m, 1), to: new Date(y, m, n) };
    }
    if (exStatMode === "week") {
      var last = startOfWeek(a), start = addDays(last, -7 * 11), end = addDays(last, 6);
      for (var k = 0; k < 12; k++) {
        var f = addDays(start, 7 * k), t = addDays(f, 6);
        b.push({ from: f, to: t, label: (k % 2 === 0) ? (f.getMonth() + 1) + "/" + f.getDate() : "",
                 name: (f.getMonth() + 1) + "/" + f.getDate() + "~" + (t.getMonth() + 1) + "/" + t.getDate() });
      }
      return { title: (start.getMonth() + 1) + "/" + start.getDate() + " ~ " + (end.getMonth() + 1) + "/" + end.getDate() + " (12주)",
               buckets: b, from: start, to: end };
    }
    var yy = a.getFullYear();
    for (var mm = 0; mm < 12; mm++) {
      b.push({ from: new Date(yy, mm, 1), to: new Date(yy, mm + 1, 0), label: String(mm + 1), name: yy + "년 " + (mm + 1) + "월" });
    }
    return { title: yy + "년", buckets: b, from: new Date(yy, 0, 1), to: new Date(yy, 11, 31) };
  }

  function renderExStats() {
    var info = exStatBuckets();
    document.getElementById("exStatTitle").textContent = info.title;
    var rows = info.buckets.map(function (bk) {
      var g = exAgg(bk.from, bk.to);
      return { bk: bk, agg: g, goal: bk.goalOverride != null ? bk.goalOverride : g.goal };
    });
    var max = 1;
    rows.forEach(function (r) { max = Math.max(max, r.agg.total, r.goal); });

    var NS = "http://www.w3.org/2000/svg", W = 320, H = 170, top = 14, bottom = 18, ch = H - top - bottom;
    var n = rows.length, slot = W / n, bw = Math.max(slot * 0.66, 2);
    var svg = document.createElementNS(NS, "svg");
    svg.setAttribute("viewBox", "0 0 " + W + " " + H);
    svg.style.width = "100%"; svg.style.height = "190px"; svg.style.display = "block";
    function el(tag, attrs) {
      var e = document.createElementNS(NS, tag);
      for (var k in attrs) e.setAttribute(k, attrs[k]);
      svg.appendChild(e); return e;
    }
    function y(v) { return top + ch - (v / max) * ch; }
    el("line", { x1: 0, x2: W, y1: top + ch, y2: top + ch, stroke: "#3a414d", "stroke-width": 1 });
    el("text", { x: 2, y: 10, fill: "#8b93a1", "font-size": 9 }).textContent = max.toLocaleString();
    var detail = document.getElementById("exChartDetail");
    detail.textContent = "막대를 누르면 상세가 보여요";

    rows.forEach(function (r, i) {
      var x = i * slot + (slot - bw) / 2, t = r.agg.total;
      var reach = r.goal > 0 && t >= r.goal;
      var base = reach ? r.goal : t;
      if (t > 0) {
        el("rect", { x: x, y: y(base), width: bw, height: Math.max(top + ch - y(base), 0.5),
                     fill: reach ? "#3fb950" : "#d9822b" });
        if (reach && t > r.goal) {
          el("rect", { x: x, y: y(t), width: bw, height: y(r.goal) - y(t), fill: "#f0b429" });
        }
      }
      if (r.goal > 0) {
        el("line", { x1: x - 1, x2: x + bw + 1, y1: y(r.goal), y2: y(r.goal), stroke: "#e6edf3", "stroke-width": 1.2, opacity: 0.75 });
      }
      if (r.bk.label) {
        el("text", { x: i * slot + slot / 2, y: H - 5, fill: "#8b93a1", "font-size": 9, "text-anchor": "middle" }).textContent = r.bk.label;
      }
      var hit = el("rect", { x: i * slot, y: 0, width: slot, height: H, fill: "transparent" });
      hit.style.cursor = "pointer";
      hit.addEventListener("click", function () {
        if (!r.agg.days) { detail.textContent = r.bk.name + " · 아직 안 온 날"; return; }
        var kt = exKindText(r.agg);
        var s = r.bk.name + " · " + t.toLocaleString() + "개" + (kt ? " (" + kt + ")" : "") + " / 목표 " + r.goal.toLocaleString();
        if (exStatMode !== "day") s += " · 달성 " + r.agg.doneDays + "/" + r.agg.days + "일";
        if (r.agg.over > 0) s += " · 초과 +" + r.agg.over;
        else if (exStatMode === "day" && t < r.goal) s += " · 미달 " + (r.goal - t);
        detail.textContent = s;
      });
    });
    var box = document.getElementById("exChart");
    box.innerHTML = ""; box.appendChild(svg);

    var all = exAgg(info.from, info.to);
    var tiles = [
      ["합계", all.total.toLocaleString() + "개", ""],
      ["💪 푸쉬업바", all.bar.toLocaleString() + "개", ""],
      ["🙌 일반", all.plain.toLocaleString() + "개", ""],
      ["하루 평균", all.days ? Math.round(all.total / all.days) + "개" : "-", ""],
      ["달성률", all.days ? Math.round(all.doneDays / all.days * 100) + "%" : "-", ""],
      ["달성일", all.doneDays + "/" + all.days + "일", ""],
      ["초과 합계", "+" + all.over.toLocaleString(), "over"],
      ["최고 기록(하루)", all.best + "개", ""]
    ];
    if (all.none > 0) tiles.splice(3, 0, ["구분 전 기록", all.none.toLocaleString() + "개", ""]);
    var grid = document.getElementById("exStatGrid");
    grid.innerHTML = "";
    tiles.forEach(function (tl) {
      var d = document.createElement("div"); d.className = "stat-tile";
      var v = document.createElement("div"); v.className = "v " + tl[2]; v.textContent = tl[1];
      var k = document.createElement("div"); k.className = "k"; k.textContent = tl[0];
      d.appendChild(v); d.appendChild(k); grid.appendChild(d);
    });
  }

  Array.prototype.forEach.call(document.querySelectorAll("#exStatSeg button"), function (btn) {
    btn.addEventListener("click", function () {
      exStatMode = btn.getAttribute("data-mode");
      exStatAnchor = new Date();
      Array.prototype.forEach.call(document.querySelectorAll("#exStatSeg button"), function (b) {
        b.classList.toggle("active", b === btn);
      });
      renderExStats();
    });
  });
  function shiftExStat(dir) {
    var a = exStatAnchor;
    if (exStatMode === "day") exStatAnchor = new Date(a.getFullYear(), a.getMonth() + dir, 1);
    else if (exStatMode === "week") exStatAnchor = addDays(a, 7 * 12 * dir);
    else exStatAnchor = new Date(a.getFullYear() + dir, 0, 1);
    renderExStats();
  }
  document.getElementById("exStatPrev").addEventListener("click", function () { shiftExStat(-1); });
  document.getElementById("exStatNext").addEventListener("click", function () { shiftExStat(1); });

  // ---------- 🏆 주 1회 최대 기록 도전 ----------
  // 기록 도전 개수는 운동 기록에 {max:true}로 같이 들어가서 그날 개수에도 합산된다.
  function exMaxOn(ds) {
    var m = 0;
    exLog.forEach(function (r) { if (r.max && r.date === ds && r.amount > m) m = r.amount; });
    return m;
  }
  function exMaxRecords() {
    return exLog.filter(function (r) { return r.max; })
      .sort(function (a, b) { return a.date < b.date ? 1 : a.date > b.date ? -1 : (a.createdAt < b.createdAt ? 1 : -1); });
  }
  function renderChallenge() {
    var recs = exMaxRecords();
    var ws = fmtDate(startOfWeek(new Date()));
    var thisWeek = recs.filter(function (r) { return r.date >= ws; });
    var wkBest = thisWeek.reduce(function (m, r) { return Math.max(m, r.amount); }, 0);
    var best = recs.reduce(function (m, r) { return (!m || r.amount > m.amount) ? r : m; }, null);
    document.getElementById("chWeek").textContent = wkBest ? wkBest + "개" : "아직";
    document.getElementById("chBest").textContent = best ? best.amount + "개" : "-";
    document.getElementById("chBestDate").textContent = best ? "· " + best.date.slice(5) : "";
    var btn = document.getElementById("chBtn");
    btn.textContent = wkBest ? "🏆 이번 주 도전 완료 (" + wkBest + "개) · 다시 입력" : "🏆 기록 도전 입력 (한 번에 최대 몇 개?)";
    btn.classList.toggle("done", !!wkBest);
    // 주별 최고 기록 최근 6주
    var byWeek = {};
    recs.forEach(function (r) {
      var w = fmtDate(startOfWeek(parseDate(r.date)));
      if (!byWeek[w] || r.amount > byWeek[w]) byWeek[w] = r.amount;
    });
    var weeks = Object.keys(byWeek).sort().reverse().slice(0, 6);
    document.getElementById("chHist").textContent = weeks.length
      ? "주별 기록: " + weeks.map(function (w) { return w.slice(5).replace("-", "/") + "주 " + byWeek[w] + "개"; }).join(" · ")
      : "컨디션 좋은 날, 힘 빼기 전에 한 번에 최대 몇 개 되는지 재서 입력해요. 그날 개수에도 합산돼요.";
  }
  document.getElementById("chBtn").addEventListener("click", function () {
    var ws = fmtDate(startOfWeek(new Date()));
    var already = exMaxRecords().filter(function (r) { return r.date >= ws; });
    if (already.length && !confirm("이번 주는 이미 " + already[0].amount + "개로 도전했어요.\n한 번 더 기록할까요? (주별 기록은 더 높은 값으로 남아요)")) return;
    var v = prompt("한 번에 최대 몇 개 했어요?\n(오늘 개수에도 합산돼요)");
    if (v === null) return;
    var n = parseInt(v, 10);
    if (!n || n <= 0) { alert("1 이상의 숫자를 입력해주세요."); return; }
    var prevBest = exMaxRecords().reduce(function (m, r) { return Math.max(m, r.amount); }, 0);
    var wasAchieved = exAchieved(todayStr());
    exLog.push({ id: uid(), date: todayStr(), amount: n, max: true, kind: "plain", createdAt: new Date().toISOString() });
    saveExLog(exLog);
    renderExAll();
    showToast(n > prevBest ? (prevBest ? "🏆 신기록!! " + prevBest + " → " + n + "개" : "🏆 첫 기록 " + n + "개!")
              : (!wasAchieved && exAchieved(todayStr())) ? "🏆 " + n + "개 · 기준치 달성!" : "🏆 " + n + "개 기록 (최고 " + prevBest + "개)");
  });

  function renderExAll() {
    exNeedCache = {};
    renderChallenge();
    renderExToday();
    renderExStreak();
    renderExCalendar();
    renderExStats();
    renderExLogList();
  }


  // ========== 체중 / 체지방률 ==========
  var WT_LOG_KEY = "weightLog_v1";

  function loadWtLog() {
    try {
      var raw = localStorage.getItem(WT_LOG_KEY);
      if (!raw) return [];
      var arr = JSON.parse(raw);
      return Array.isArray(arr) ? arr : [];
    } catch (e) {
      console.warn("체중 기록 불러오기 실패", e);
      return [];
    }
  }
  function saveWtLog(l) {
    try {
      localStorage.setItem(WT_LOG_KEY, JSON.stringify(l));
    } catch (e) {
      alert("저장에 실패했습니다: " + e);
    }
  }

  var wtLog = loadWtLog();

  // 같은 날짜에 체중만 혹은 체지방률만 따로 입력해도, 입력한 값만 그 날짜
  // 기록에 덮어써서 합쳐준다(둘 다 한 번에 입력 안 해도 되게).
  function wtUpsert(date, weight, fat, extra, waist) {
    if (waist === undefined) waist = null;
    var existing = wtLog.find(function (r) { return r.date === date; });
    if (existing) {
      if (weight !== null) existing.weight = weight;
      if (fat !== null) existing.fat = fat;
      if (waist !== null) existing.waist = waist;
      if (extra) existing.extra = extra;
      existing.createdAt = new Date().toISOString();
    } else {
      wtLog.push({
        id: uid(),
        date: date,
        weight: weight,
        fat: fat,
        waist: waist,
        extra: extra || undefined,
        createdAt: new Date().toISOString()
      });
    }
    saveWtLog(wtLog);
  }

  function wtSortedByField(field) {
    return wtLog.filter(function (r) { return r[field] !== null && r[field] !== undefined; })
      .slice()
      .sort(function (a, b) { return a.date < b.date ? 1 : -1; });
  }

  function renderWtLatest() {
    var wSorted = wtSortedByField("weight");
    var weightEl = document.getElementById("wtLatestWeight");
    var weightDateEl = document.getElementById("wtLatestWeightDate");
    if (wSorted.length) {
      var cur = wSorted[0].weight;
      var delta = "";
      if (wSorted.length > 1) {
        var diff = cur - wSorted[1].weight;
        delta = " (" + (diff > 0 ? "+" : "") + diff.toFixed(1) + ")";
      }
      weightEl.textContent = cur.toFixed(1) + "kg" + delta;
      weightDateEl.textContent = "· " + wSorted[0].date;
    } else {
      weightEl.textContent = "-";
      weightDateEl.textContent = "";
    }

    var fSorted = wtSortedByField("fat");
    var fatEl = document.getElementById("wtLatestFat");
    var fatDateEl = document.getElementById("wtLatestFatDate");
    if (fSorted.length) {
      var curF = fSorted[0].fat;
      var deltaF = "";
      if (fSorted.length > 1) {
        var diffF = curF - fSorted[1].fat;
        deltaF = " (" + (diffF > 0 ? "+" : "") + diffF.toFixed(1) + ")";
      }
      fatEl.textContent = curF.toFixed(1) + "%" + deltaF;
      fatDateEl.textContent = "· " + fSorted[0].date;
    } else {
      fatEl.textContent = "-";
      fatDateEl.textContent = "";
    }

    // 2026-11-18 허리둘레: 최근값 + 주 1회 측정 안내
    var waSorted = wtSortedByField("waist");
    var waEl = document.getElementById("wtLatestWaist");
    var waDateEl = document.getElementById("wtLatestWaistDate");
    var dueEl = document.getElementById("wtWaistDue");
    if (waSorted.length) {
      var curW = waSorted[0].waist;
      var deltaW = "";
      if (waSorted.length > 1) {
        var diffW = curW - waSorted[1].waist;
        deltaW = " (" + (diffW > 0 ? "+" : "") + diffW.toFixed(1) + ")";
      }
      waEl.textContent = curW.toFixed(1) + "cm" + deltaW;
      waDateEl.textContent = "· " + waSorted[0].date;
      var days = Math.round((parseDate(todayStr()) - parseDate(waSorted[0].date)) / 86400000);
      if (days >= 7) {
        dueEl.textContent = "📏 허리둘레 잰 지 " + days + "일 - 이번 주 잴 차례예요";
        dueEl.className = "waist-due due";
      } else {
        dueEl.textContent = "📏 다음 허리둘레 측정: " + (7 - days) + "일 뒤";
        dueEl.className = "waist-due";
      }
    } else {
      waEl.textContent = "-";
      waDateEl.textContent = "";
      dueEl.textContent = "📏 허리둘레는 일주일에 한 번 재서 기록해요";
      dueEl.className = "waist-due";
    }
  }

  // 외부 차트 라이브러리 없이 가벼운 인라인 SVG 선그래프로 그린다(오프라인 PWA라
  // 서비스워커 캐시 대상에 CDN 의존성을 추가하지 않으려는 의도).
  function renderTrendChart(chartContainerId, minMaxContainerId, field, colorVar) {
    var points = wtLog.filter(function (r) { return r[field] !== null && r[field] !== undefined; })
      .slice()
      .sort(function (a, b) { return a.date < b.date ? -1 : 1; })
      .map(function (r) { return { date: r.date, value: r[field] }; });

    var chartEl = document.getElementById(chartContainerId);
    var minMaxEl = document.getElementById(minMaxContainerId);
    chartEl.innerHTML = "";

    if (points.length < 2) {
      minMaxEl.textContent = points.length === 1
        ? "기록 1개 (" + points[0].date + " · " + points[0].value.toFixed(1) + ")"
        : "기록이 2개 이상 쌓이면 그래프가 보여요.";
      return;
    }

    var w = 300, h = 110, padX = 10, padY = 16;
    var values = points.map(function (p) { return p.value; });
    var min = Math.min.apply(null, values);
    var max = Math.max.apply(null, values);
    if (min === max) { min -= 1; max += 1; }
    var stepX = (w - padX * 2) / (points.length - 1);
    var xy = points.map(function (p, i) {
      return {
        x: padX + i * stepX,
        y: padY + (1 - (p.value - min) / (max - min)) * (h - padY * 2),
        p: p
      };
    });

    var NS = "http://www.w3.org/2000/svg";
    var svg = document.createElementNS(NS, "svg");
    svg.setAttribute("viewBox", "0 0 " + w + " " + h);
    svg.setAttribute("preserveAspectRatio", "none");
    svg.style.width = "100%";
    svg.style.height = "100px";

    var polyline = document.createElementNS(NS, "polyline");
    polyline.setAttribute("points", xy.map(function (c) { return c.x.toFixed(1) + "," + c.y.toFixed(1); }).join(" "));
    polyline.setAttribute("fill", "none");
    polyline.setAttribute("stroke", colorVar);
    polyline.setAttribute("stroke-width", "2");
    polyline.setAttribute("stroke-linecap", "round");
    polyline.setAttribute("stroke-linejoin", "round");
    polyline.setAttribute("vector-effect", "non-scaling-stroke");
    svg.appendChild(polyline);

    xy.forEach(function (c, i) {
      var isEndpoint = (i === 0 || i === xy.length - 1);
      var circle = document.createElementNS(NS, "circle");
      circle.setAttribute("cx", c.x.toFixed(1));
      circle.setAttribute("cy", c.y.toFixed(1));
      circle.setAttribute("r", isEndpoint ? "4" : "2.5");
      circle.setAttribute("fill", colorVar);
      var title = document.createElementNS(NS, "title");
      title.textContent = c.p.date + " · " + c.p.value.toFixed(1);
      circle.appendChild(title);
      svg.appendChild(circle);

      if (isEndpoint) {
        var text = document.createElementNS(NS, "text");
        text.setAttribute("x", c.x.toFixed(1));
        text.setAttribute("y", (c.y - 8).toFixed(1));
        text.setAttribute("text-anchor", i === 0 ? "start" : "end");
        text.setAttribute("font-size", "9");
        text.setAttribute("fill", "var(--muted)");
        text.textContent = c.p.value.toFixed(1);
        svg.appendChild(text);
      }
    });

    chartEl.appendChild(svg);
    minMaxEl.textContent = "최저 " + min.toFixed(1) + " · 최고 " + max.toFixed(1) + " · 최근 " + values[values.length - 1].toFixed(1);
  }

  function renderWtLogList() {
    var container = document.getElementById("wtLogList");
    container.innerHTML = "";
    if (!wtLog.length) {
      var empty = document.createElement("div");
      empty.className = "empty-note";
      empty.textContent = "아직 기록이 없습니다.";
      container.appendChild(empty);
      return;
    }
    var sorted = wtLog.slice().sort(function (a, b) { return a.date < b.date ? 1 : -1; });
    sorted.slice(0, 30).forEach(function (r) {
      var item = document.createElement("div");
      item.className = "log-item";

      var tag = document.createElement("div");
      tag.className = "tag";
      tag.style.background = "var(--appointment)";
      item.appendChild(tag);

      var info = document.createElement("div");
      info.className = "info";
      var dateEl = document.createElement("div");
      dateEl.className = "date";
      var parts = [];
      if (r.weight !== null && r.weight !== undefined) parts.push(r.weight.toFixed(1) + "kg");
      if (r.fat !== null && r.fat !== undefined) parts.push(r.fat.toFixed(1) + "%");
      if (r.waist !== null && r.waist !== undefined) parts.push("허리 " + r.waist.toFixed(1) + "cm");
      dateEl.textContent = r.date + " · " + (parts.join(" / ") || "-");
      info.appendChild(dateEl);
      item.appendChild(info);

      var del = document.createElement("button");
      del.className = "del";
      del.textContent = "✕";
      del.addEventListener("click", function () {
        if (!confirm("이 기록을 삭제할까요?\n" + r.date)) return;
        wtLog = wtLog.filter(function (x) { return x.id !== r.id; });
        saveWtLog(wtLog);
        renderWtAll();
        showToast("삭제했습니다");
      });
      item.appendChild(del);

      container.appendChild(item);
    });
  }

  document.getElementById("wtDate").value = todayStr();

  document.getElementById("wtAddForm").addEventListener("submit", function (e) {
    e.preventDefault();
    var date = document.getElementById("wtDate").value || todayStr();
    var weightInput = document.getElementById("wtWeight");
    var fatInput = document.getElementById("wtFat");
    var weight = weightInput.value.trim() === "" ? null : parseFloat(weightInput.value);
    var fat = fatInput.value.trim() === "" ? null : parseFloat(fatInput.value);
    var waistInput = document.getElementById("wtWaist");
    var waist = waistInput.value.trim() === "" ? null : parseFloat(waistInput.value);

    if (weight === null && fat === null && waist === null) {
      alert("체중, 체지방률, 허리둘레 중 하나는 입력해주세요.");
      return;
    }

    // 2026-11-26: 오늘이 아닌 날짜면 확인 (같은 날 기록이 있으면 덮어쓴다는 것도 알려줌)
    if (date !== todayStr()) {
      var hasOld = wtLog.some(function (x) { return x.date === date; });
      if (!confirm(dateLabel(date) + "에 기록할까요?\n(오늘 날짜가 아니에요" + (hasOld ? " · 그날 기존 기록에 덮어써요" : "") + ")")) return;
    }

    wtUpsert(date, weight, fat, ocrExtra, waist);
    ocrExtra = null;
    document.getElementById("wtOcrBox").className = "ocr-box";

    weightInput.value = "";
    fatInput.value = "";
    waistInput.value = "";
    document.getElementById("wtDate").value = todayStr();
    renderWtAll();
    showToast("기록을 추가했습니다");
  });

  // ---------- PICOOC 측정 보고서 사진에서 숫자 읽기 (2026-11-17) ----------
  // 공유로 받거나(📤 PICOOC 공유 → 자기관리) 사진 선택 버튼으로 고른 이미지를 글자 인식(tesseract.js)으로
  // 읽어서 날짜/체중/체지방률을 칸에 채운다. 잘못 읽을 수 있으니 저장은 사람이 확인하고 누른다.
  var ocrExtra = null;
  var TESS_URL = "https://cdn.jsdelivr.net/npm/tesseract.js@5.1.1/dist/tesseract.min.js";
  function loadTesseract() {
    if (window.Tesseract) return Promise.resolve(window.Tesseract);
    return new Promise(function (resolve, reject) {
      var s = document.createElement("script");
      s.src = TESS_URL;
      s.onload = function () { resolve(window.Tesseract); };
      s.onerror = function () { reject(new Error("글자 인식 엔진을 못 받았어요 (인터넷 연결 확인)")); };
      document.head.appendChild(s);
    });
  }
  function ocrNum(s) { return s == null ? null : parseFloat(String(s).replace(",", ".")); }
  function parsePicooc(raw) {
    var t = raw.replace(/[ \t]+/g, " ");
    var flat = t.replace(/\s+/g, " ");
    function grab(re) { var m = flat.match(re); return m ? ocrNum(m[1]) : null; }
    var out = {};
    out.weight = grab(/체\s?중\s*:?\s*(\d{2,3}[.,]\d)/) ;
    if (out.weight == null) out.weight = grab(/(\d{2,3}[.,]\d)\s*k\s*g/i);
    out.fat = grab(/체\s?지\s?방\s?률\s*:?\s*(\d{1,2}[.,]\d)/);
    if (out.fat == null) out.fat = grab(/(\d{1,2}[.,]\d)\s*%/);
    var ex = {};
    ex.visceral = grab(/내\s?장\s?지\s?방[^\d]{0,12}(\d{1,2})(?![.,\d])/);
    ex.skeletal = grab(/골\s?격\s?근[^\d]{0,8}(\d{1,2}[.,]\d)/);
    ex.muscle = grab(/근\s?육\s?량\s?률?[^\d]{0,8}(\d{1,2}[.,]\d)/);
    ex.water = grab(/수\s?분[^\d]{0,8}(\d{1,2}[.,]\d)/);
    ex.bmi = grab(/B\s?M\s?I[^\d]{0,8}(\d{2}[.,]\d)/i);
    ex.bmr = grab(/B\s?M\s?R[^\d]{0,8}(\d{3,4})/i);
    ex.bodyAge = grab(/신\s?체\s?나\s?이[^\d]{0,8}(\d{2})/);
    Object.keys(ex).forEach(function (k) { if (ex[k] == null || isNaN(ex[k])) delete ex[k]; });
    out.extra = Object.keys(ex).length ? ex : null;
    // 날짜: 위쪽 "11월/17/2026" 형식 우선, 없으면 아래쪽 "17/11/2026"(일/월/년)
    var dm = flat.match(/(\d{1,2})\s?월\s?\/\s?(\d{1,2})\s?\/\s?(20\d\d)/);
    if (dm) out.date = dm[3] + "-" + ("0" + dm[1]).slice(-2) + "-" + ("0" + dm[2]).slice(-2);
    else {
      dm = flat.match(/(\d{1,2})\s?\/\s?(\d{1,2})\s?\/\s?(20\d\d)/);
      if (dm && +dm[2] <= 12) out.date = dm[3] + "-" + ("0" + dm[2]).slice(-2) + "-" + ("0" + dm[1]).slice(-2);
    }
    if (out.weight != null && (out.weight < 30 || out.weight > 200)) out.weight = null;
    if (out.fat != null && (out.fat < 3 || out.fat > 60)) out.fat = null;
    return out;
  }
  function ocrStatus(msg, cls) {
    var box = document.getElementById("wtOcrBox");
    box.className = "ocr-box show " + (cls || "");
    box.innerHTML = msg;
  }
  function readPicoocImage(blob) {
    switchTab("weight");
    ocrStatus("📷 사진 읽는 중... (처음 한 번은 엔진 받느라 10~20초 걸려요)");
    document.getElementById("wtOcrBox").scrollIntoView({ block: "center" });
    loadTesseract().then(function (T) {
      return T.recognize(blob, "kor+eng");
    }).then(function (res) {
      var p = parsePicooc(res.data.text || "");
      if (p.weight == null && p.fat == null) {
        ocrStatus("😥 숫자를 못 읽었어요. PICOOC 측정 보고서 사진이 맞는지 확인하거나 직접 입력해주세요.", "bad");
        return;
      }
      if (p.date) document.getElementById("wtDate").value = p.date;
      if (p.weight != null) document.getElementById("wtWeight").value = p.weight.toFixed(1);
      if (p.fat != null) document.getElementById("wtFat").value = p.fat.toFixed(1);
      ocrExtra = p.extra;
      var bits = [];
      bits.push("<b>" + (p.date ? dateLabel(p.date) : "날짜 못 읽음(오늘로)") + "</b>");
      bits.push("체중 " + (p.weight != null ? p.weight.toFixed(1) + "kg" : "?"));
      bits.push("체지방 " + (p.fat != null ? p.fat.toFixed(1) + "%" : "?"));
      var e = p.extra || {};
      var more = [];
      if (e.visceral != null) more.push("내장지방 " + e.visceral);
      if (e.skeletal != null) more.push("골격근 " + e.skeletal + "%");
      if (e.bmi != null) more.push("BMI " + e.bmi);
      ocrStatus("✅ 읽은 값: " + bits.join(" · ") + (more.length ? "<br><span class='ci-sub'>" + more.join(" · ") + "</span>" : "") +
        "<br>맞으면 아래 <b>기록 추가</b>를 눌러주세요. 틀린 칸은 고쳐서 저장하면 돼요.", "good");
    }).catch(function (err) {
      ocrStatus("😥 " + (err && err.message ? err.message : "사진 읽기 실패") + " — 직접 입력해주세요.", "bad");
    });
  }
  document.getElementById("wtOcrBtn").addEventListener("click", function () {
    document.getElementById("wtOcrFile").click();
  });
  document.getElementById("wtOcrFile").addEventListener("change", function (e) {
    var f = e.target.files && e.target.files[0];
    if (f) readPicoocImage(f);
    e.target.value = "";
  });
  // 공유로 열렸을 때(?shared=1): 서비스워커가 넣어둔 사진 꺼내서 읽기
  function checkSharedImage() {
    var q = location.search;
    if (q.indexOf("shared=") === -1) return;
    try { history.replaceState(null, "", location.pathname); } catch (e) {}
    if (q.indexOf("shared=err") !== -1 || !window.caches) {
      switchTab("weight");
      ocrStatus("😥 공유받은 사진을 못 받았어요. '📷 사진에서 읽기' 버튼으로 골라주세요.", "bad");
      return;
    }
    caches.open("share-inbox").then(function (cache) {
      return cache.match("./__shared_image").then(function (resp) {
        if (!resp) { switchTab("weight"); ocrStatus("😥 공유받은 사진이 없어요. 사진(이미지)으로 공유해주세요.", "bad"); return; }
        return resp.blob().then(function (blob) {
          cache.delete("./__shared_image");
          cache.delete("./__shared_text");
          readPicoocImage(blob);
        });
      });
    });
  }

  document.getElementById("wtExportBtn").addEventListener("click", function () {
    var blob = new Blob([JSON.stringify(wtLog, null, 2)], { type: "application/json" });
    var url = URL.createObjectURL(blob);
    var a = document.createElement("a");
    a.href = url;
    a.download = "weightlog_" + todayStr() + ".json";
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
    showToast("내보냈습니다");
  });

  document.getElementById("wtImportBtn").addEventListener("click", function () {
    document.getElementById("wtImportFile").click();
  });

  document.getElementById("wtImportFile").addEventListener("change", function (e) {
    var file = e.target.files[0];
    if (!file) return;
    var reader = new FileReader();
    reader.onload = function () {
      try {
        var imported = JSON.parse(reader.result);
        if (!Array.isArray(imported)) throw new Error("JSON 배열이 아닙니다");
        var byId = {};
        wtLog.forEach(function (r) { byId[r.id] = r; });
        imported.forEach(function (r) {
          if (!r.id) r.id = uid();
          byId[r.id] = r;
        });
        wtLog = Object.values(byId);
        saveWtLog(wtLog);
        renderWtAll();
        showToast(imported.length + "건 가져왔습니다");
      } catch (err) {
        alert("가져오기 실패: " + err.message);
      }
      e.target.value = "";
    };
    reader.readAsText(file);
  });

  // ---------- 체중 달력 ----------
  var wtCalCursor = new Date();
  var wtPicked = "";
  function renderWtCalendar() {
    fillDowRow(document.getElementById("wtCalDow"));
    var y = wtCalCursor.getFullYear(), m = wtCalCursor.getMonth();
    document.getElementById("wtCalTitle").textContent = y + "년 " + (m + 1) + "월";
    var byDate = {};
    wtLog.forEach(function (r) { byDate[r.date] = r; });
    var startOffset = new Date(y, m, 1).getDay();
    var daysInMonth = new Date(y, m + 1, 0).getDate();
    var todayS = todayStr();
    var grid = document.getElementById("wtCalGrid");
    grid.innerHTML = "";
    for (var i = 0; i < startOffset; i++) {
      var pad = document.createElement("div");
      pad.className = "cal-day empty";
      grid.appendChild(pad);
    }
    for (var d = 1; d <= daysInMonth; d++) {
      var dateStr = y + "-" + String(m + 1).padStart(2, "0") + "-" + String(d).padStart(2, "0");
      var cell = document.createElement("div");
      cell.className = "cal-day";
      cell.dataset.date = dateStr;
      if (dateStr === todayS) cell.classList.add("today");
      if (dateStr === wtPicked) cell.classList.add("picked");
      var num = document.createElement("div");
      num.textContent = d;
      cell.appendChild(num);
      var r = byDate[dateStr];
      if (r && r.weight != null) {
        cell.classList.add("has-wt");
        var v = document.createElement("div");
        v.className = "wt-val";
        v.textContent = r.weight.toFixed(1);
        cell.appendChild(v);
      }
      cell.addEventListener("click", function () { pickWtDate(this.dataset.date); });
      grid.appendChild(cell);
    }
  }
  function pickWtDate(dateStr) {
    wtPicked = dateStr;
    document.getElementById("wtDate").value = dateStr;
    renderWtCalendar();
    var r = wtLog.find(function (x) { return x.date === dateStr; });
    var line;
    if (r) {
      var parts = [];
      if (r.weight != null) parts.push(r.weight.toFixed(1) + "kg");
      if (r.fat != null) parts.push("체지방 " + r.fat.toFixed(1) + "%");
      if (r.waist != null) parts.push("허리 " + r.waist.toFixed(1) + "cm");
      // 직전 기록 대비 체중 변화
      var prev = wtSortedByField("weight").filter(function (x) { return x.date < dateStr; })[0];
      var diff = (prev && r.weight != null) ? (r.weight - prev.weight) : null;
      if (r.extra && r.extra.visceral != null) parts.push("내장지방 " + r.extra.visceral);
      if (r.extra && r.extra.skeletal != null) parts.push("골격근 " + r.extra.skeletal + "%");
      line = [parts.join(" · ") || "-",
              diff != null ? "(직전 " + prev.date.slice(5).replace("-", "/") + " 대비 " + (diff > 0 ? "+" : "") + diff.toFixed(1) + "kg)" : ""];
    } else {
      line = ["기록 없음", "(위 입력 날짜로 지정됨)"];
    }
    showCalInfo("wtCalInfo", dateStr, [line]);
  }
  document.getElementById("wtPrevMonth").addEventListener("click", function () {
    wtCalCursor = new Date(wtCalCursor.getFullYear(), wtCalCursor.getMonth() - 1, 1);
    renderWtCalendar();
  });
  document.getElementById("wtNextMonth").addEventListener("click", function () {
    wtCalCursor = new Date(wtCalCursor.getFullYear(), wtCalCursor.getMonth() + 1, 1);
    renderWtCalendar();
  });

  function renderWtAll() {
    renderWtLatest();
    renderWtCalendar();
    renderTrendChart("wtWeightChart", "wtWeightMinMax", "weight", "var(--appointment)");
    renderTrendChart("wtFatChart", "wtFatMinMax", "fat", "var(--lunch)");
    renderTrendChart("wtWaistChart", "wtWaistMinMax", "waist", "var(--seasonal)");
    renderWtLogList();
  }

  // ========== 약 복용 체크 (2026-12-02) ==========
  // 하루 1회 복용. 기록: [{id, date:"YYYY-MM-DD", time:"HH:MM", createdAt}]
  var MED_LOG_KEY = "medLog_v1";
  var MED_REMIND_HM = "08:30"; // 이 시각 이후 안 먹었으면 안내 배너
  function loadMedLog() {
    try { var a = JSON.parse(localStorage.getItem(MED_LOG_KEY) || "[]"); return Array.isArray(a) ? a : []; }
    catch (e) { return []; }
  }
  function saveMedLog(l) {
    try { localStorage.setItem(MED_LOG_KEY, JSON.stringify(l)); }
    catch (e) { alert("저장 실패: " + e.message); }
    syncMedState();
  }
  // 서비스워커가 알림 올 때 "오늘 이미 먹었는지" 알 수 있게 캐시에 적어둔다
  function syncMedState() {
    if (!("caches" in window)) return;
    var t = todayStr();
    var taken = medLog.some(function (r) { return r.date === t; });
    caches.open("med-state").then(function (c) {
      return c.put("./__med_taken", new Response(taken ? t : "", { headers: { "Content-Type": "text/plain" } }));
    }).catch(function () {});
  }
  var medLog = loadMedLog();
  function medOn(ds) { return medLog.find(function (r) { return r.date === ds; }) || null; }
  function nowHM() {
    var d = new Date();
    return String(d.getHours()).padStart(2, "0") + ":" + String(d.getMinutes()).padStart(2, "0");
  }
  function medFirstDate() {
    return medLog.reduce(function (m, r) { return (!m || r.date < m) ? r.date : m; }, "");
  }
  function medToggle(ds) {
    var r = medOn(ds);
    if (r) {
      if (!confirm(dateLabel(ds) + " 복용 기록을 취소할까요?")) return;
      medLog = medLog.filter(function (x) { return x.id !== r.id; });
      saveMedLog(medLog);
      showToast("복용 기록을 취소했습니다");
    } else {
      var isToday = ds === todayStr();
      if (!isToday && !confirm(dateLabel(ds) + "에 먹은 걸로 기록할까요?")) return;
      medLog.push({ id: uid(), date: ds, time: isToday ? nowHM() : "", createdAt: new Date().toISOString() });
      saveMedLog(medLog);
      showToast(isToday ? "💊 오늘 복용 체크 완료!" : dateLabel(ds) + " 복용으로 기록했습니다");
    }
    renderMedAll();
  }

  function renderMedToday() {
    var todayS = todayStr();
    var r = medOn(todayS);
    var st = document.getElementById("medStatus");
    var btn = document.getElementById("medTakeBtn");
    document.getElementById("medTodayLabel").textContent = "오늘 " + dateLabel(todayS);
    if (r) {
      st.textContent = "✅ 먹었어요";
      st.className = "med-status done";
      document.getElementById("medSub").textContent = r.time ? r.time + "에 체크" : "";
      btn.textContent = "잘못 눌렀으면 취소";
      btn.classList.add("done");
    } else {
      st.textContent = "아직 안 먹었어요";
      st.className = "med-status todo";
      document.getElementById("medSub").textContent = "매일 " + MED_REMIND_HM;
      btn.textContent = "💊 약 먹었어";
      btn.classList.remove("done");
    }
    document.getElementById("medLateBanner").classList.toggle("show", !r && nowHM() >= MED_REMIND_HM);
  }
  document.getElementById("medTakeBtn").addEventListener("click", function () { medToggle(todayStr()); });

  function renderMedStats() {
    // 연속 복용: 오늘 먹었으면 오늘부터, 아직이면 어제부터 거꾸로 센다
    var d = new Date();
    if (!medOn(todayStr())) d = addDays(d, -1);
    var n = 0;
    while (medOn(fmtDate(d))) { n++; d = addDays(d, -1); }
    document.getElementById("medStreak").textContent = n + "일";
    // 이번 달 복용률: 이번 달 1일(또는 첫 기록일)부터 오늘까지
    var todayS = todayStr();
    var first = medFirstDate();
    var start = todayS.slice(0, 8) + "01";
    if (first && first > start) start = first;
    var rateEl = document.getElementById("medMonthRate");
    if (!first || start > todayS) { rateEl.textContent = "-"; return; }
    var total = daysBetween(parseDate(start), parseDate(todayS)) + 1;
    var taken = medLog.filter(function (r) { return r.date >= start && r.date <= todayS; }).length;
    if (!medOn(todayS)) total -= 1; // 오늘은 아직 안 먹었어도 빠진 날로 안 침
    rateEl.textContent = total > 0 ? Math.round(taken / total * 100) + "%" : "-";
  }

  var medCalCursor = new Date();
  var medPicked = "";
  function renderMedCalendar() {
    fillDowRow(document.getElementById("medCalDow"));
    var y = medCalCursor.getFullYear(), m = medCalCursor.getMonth();
    document.getElementById("medCalTitle").textContent = y + "년 " + (m + 1) + "월";
    var startOffset = new Date(y, m, 1).getDay();
    var daysInMonth = new Date(y, m + 1, 0).getDate();
    var todayS = todayStr();
    var first = medFirstDate();
    var grid = document.getElementById("medCalGrid");
    grid.innerHTML = "";
    for (var i = 0; i < startOffset; i++) {
      var pad = document.createElement("div");
      pad.className = "cal-day empty";
      grid.appendChild(pad);
    }
    for (var d = 1; d <= daysInMonth; d++) {
      var dateStr = y + "-" + String(m + 1).padStart(2, "0") + "-" + String(d).padStart(2, "0");
      var cell = document.createElement("div");
      cell.className = "cal-day";
      cell.dataset.date = dateStr;
      if (dateStr === todayS) cell.classList.add("today");
      if (dateStr === medPicked) cell.classList.add("picked");
      var num = document.createElement("div");
      num.textContent = d;
      cell.appendChild(num);
      var mark = null;
      if (medOn(dateStr)) {
        cell.classList.add("med-yes");
        mark = ["yes", "💊"];
      } else if (first && dateStr >= first && dateStr < todayS) {
        // 첫 기록 이후 지난 날 중 체크 안 된 날
        cell.classList.add("med-no");
        mark = ["no", "✕"];
      }
      if (mark) {
        var mk = document.createElement("div");
        mk.className = "med-mark " + mark[0];
        mk.textContent = mark[1];
        cell.appendChild(mk);
      }
      cell.addEventListener("click", function () { pickMedDate(this.dataset.date); });
      grid.appendChild(cell);
    }
  }
  function pickMedDate(dateStr) {
    medPicked = dateStr;
    renderMedCalendar();
    var r = medOn(dateStr);
    var btn = document.getElementById("medPickedBtn");
    if (dateStr > todayStr()) {
      showCalInfo("medCalInfo", dateStr, [["아직 안 온 날", ""]]);
      btn.style.display = "none";
      return;
    }
    showCalInfo("medCalInfo", dateStr, [r ? ["💊 복용", r.time ? "(" + r.time + " 체크)" : "(나중에 기록)"] : ["기록 없음", ""]]);
    btn.textContent = r ? "이 날 복용 기록 취소" : "💊 이 날 먹은 걸로 체크";
    btn.classList.toggle("on", !!r);
    btn.style.display = "";
  }
  document.getElementById("medPickedBtn").addEventListener("click", function () {
    if (medPicked) { medToggle(medPicked); pickMedDate(medPicked); }
  });
  document.getElementById("medPrevMonth").addEventListener("click", function () {
    medCalCursor = new Date(medCalCursor.getFullYear(), medCalCursor.getMonth() - 1, 1);
    renderMedCalendar();
  });
  document.getElementById("medNextMonth").addEventListener("click", function () {
    medCalCursor = new Date(medCalCursor.getFullYear(), medCalCursor.getMonth() + 1, 1);
    renderMedCalendar();
  });

  function renderMedAll() {
    renderMedToday();
    renderMedStats();
    renderMedCalendar();
    syncMedState();
  }

  // ---------- 아침 알림 (웹 푸시) ----------
  // 사무실 PC의 med_push/send_med_push.py가 이 공개키에 맞는 비밀키로 매일 08:30에 보낸다.
  var MED_VAPID_PUBLIC = "BNWzt911_V8HK4n06f3hyDh_Q93nK4p0SQ_bAhbmY0e8aEOQ_mpNEgz0VPV8k80qaeP6SazsDHfib0NS403INIc";
  function b64urlToBytes(s) {
    var pad = "=".repeat((4 - s.length % 4) % 4);
    var raw = atob((s + pad).replace(/-/g, "+").replace(/_/g, "/"));
    var out = new Uint8Array(raw.length);
    for (var i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
    return out;
  }
  function pushSupported() {
    return "serviceWorker" in navigator && "PushManager" in window && "Notification" in window;
  }
  function showPushCode(sub) {
    document.getElementById("medPushCode").value = JSON.stringify(sub);
    document.getElementById("medPushCodeWrap").style.display = "";
  }
  function renderPushState() {
    var st = document.getElementById("medPushState");
    var btn = document.getElementById("medPushBtn");
    if (!pushSupported()) { st.textContent = "이 브라우저는 알림을 지원하지 않아요 (크롬으로 설치한 앱에서 열어주세요)"; btn.style.display = "none"; return; }
    if (Notification.permission === "denied") { st.textContent = "알림이 차단돼 있어요 — 폰 설정 > 앱 > 알림에서 허용해주세요"; return; }
    navigator.serviceWorker.ready.then(function (reg) { return reg.pushManager.getSubscription(); }).then(function (sub) {
      if (sub) {
        st.textContent = "✅ 알림 켜짐 — 매일 08:30에 와요 (이미 먹은 날은 조용히 넘어가요)";
        btn.textContent = "코드 다시 보기";
      } else {
        st.textContent = "알림이 꺼져 있어요";
        btn.textContent = "🔔 알림 켜기";
      }
    }).catch(function () {});
  }
  document.getElementById("medPushBtn").addEventListener("click", function () {
    if (!pushSupported()) return;
    Notification.requestPermission().then(function (perm) {
      if (perm !== "granted") { renderPushState(); throw new Error("알림 권한이 허용되지 않았어요"); }
      return navigator.serviceWorker.ready;
    }).then(function (reg) {
      return reg.pushManager.getSubscription().then(function (sub) {
        return sub || reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: b64urlToBytes(MED_VAPID_PUBLIC) });
      });
    }).then(function (sub) {
      showPushCode(sub);
      renderPushState();
    }).catch(function (e) { showToast(e.message || "알림 설정 실패"); });
  });
  document.getElementById("medPushCopy").addEventListener("click", function () {
    var ta = document.getElementById("medPushCode");
    (navigator.clipboard ? navigator.clipboard.writeText(ta.value) : Promise.reject())
      .then(function () { showToast("복사했어요 — 클아한테 붙여넣어 주세요"); })
      .catch(function () { ta.select(); document.execCommand("copy"); showToast("복사했어요"); });
  });
  renderPushState();

  // 알림을 눌러서 열렸을 때: ?tab=med (&med=take 이면 오늘 복용 체크)
  var medQuery = new URLSearchParams(location.search);
  var medOpenTab = medQuery.get("tab") === "med";
  if (medQuery.get("med") === "take" && !medOn(todayStr())) {
    medLog.push({ id: uid(), date: todayStr(), time: nowHM(), createdAt: new Date().toISOString() });
    saveMedLog(medLog);
    setTimeout(function () { showToast("💊 오늘 복용 체크 완료!"); }, 300);
  }
  if (medQuery.has("tab") || medQuery.has("med")) {
    history.replaceState(null, "", location.pathname); // 새로고침 때 다시 체크되지 않게
  }
  // 앱을 켜둔 채 날짜·시간이 바뀌어도 다시 열면 갱신
  document.addEventListener("visibilitychange", function () {
    if (document.visibilityState === "visible") renderMedAll();
  });

  // ========== 걱정 노트 (2026-12-07) ==========
  // 맡기기(30초) -> 걱정 시간에 검토 -> 며칠 뒤 결과 확인. 기록은 이 폰의 localStorage에만 있다.
  var WORRY_KEY = "worryLog_v1";
  var WORRY_TIME_KEY = "worryTime_v1";
  var WORRY_CATS = ["일", "사람", "돈", "건강", "여행", "기타"];
  var WORRY_VERDICTS = ["합리적", "부풀려짐", "극단적"];
  var WORRY_OUTCOMES = [["no", "안 일어남"], ["part", "일부만"], ["yes", "일어남"]];
  function loadWorries() {
    try { var a = JSON.parse(localStorage.getItem(WORRY_KEY) || "[]"); return Array.isArray(a) ? a : []; }
    catch (e) { return []; }
  }
  var worries = loadWorries();
  var worryFilter = "new";
  var worryOpenId = "";
  var worryCat = "일";
  function saveWorries() {
    try { localStorage.setItem(WORRY_KEY, JSON.stringify(worries)); }
    catch (e) { showToast("저장 실패 - 저장 공간을 확인해주세요"); }
  }
  function worryTime() {
    try { return localStorage.getItem(WORRY_TIME_KEY) || "20:00"; } catch (e) { return "20:00"; }
  }
  // 적은 뒤 처음 돌아오는 걱정 시간 (걱정 시간이 지난 뒤에 적으면 다음 날)
  function worryDue(w) {
    var made = new Date(w.createdAt), p = worryTime().split(":");
    var due = new Date(made);
    due.setHours(Number(p[0]), Number(p[1]), 0, 0);
    if (due <= made) due.setDate(due.getDate() + 1);
    return due;
  }
  function worryDueLabel(w) {
    var d = worryDue(w), today = todayStr();
    var ds = d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0") + "-" + String(d.getDate()).padStart(2, "0");
    return (ds === today ? "" : "내일 ") + worryTime();
  }
  function worryStage(w) { return w.outcome ? "done" : (w.reviewedAt ? "wait" : "new"); }

  function wEl(tag, cls, text) {
    var e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text !== undefined) e.textContent = text;
    return e;
  }
  function wChips(options, current, onPick) {
    var box = wEl("div", "seg wr-seg");
    options.forEach(function (o) {
      var v = Array.isArray(o) ? o[0] : o;
      var b = wEl("button", v === current ? "active" : "", Array.isArray(o) ? o[1] : o);
      b.type = "button";
      b.addEventListener("click", function () { onPick(v); });
      box.appendChild(b);
    });
    return box;
  }
  // 입력하는 즉시 저장 (저장 버튼 없음 - 쓰다가 앱을 닫아도 남게)
  function wArea(w, key, label, hint) {
    var f = wEl("div", "field");
    f.appendChild(wEl("label", "", label));
    var t = wEl("textarea");
    t.rows = 2;
    t.placeholder = hint || "";
    t.value = w[key] || "";
    t.addEventListener("input", function () { w[key] = t.value; saveWorries(); });
    f.appendChild(t);
    return f;
  }

  function worryPrompt(w) {
    var lines = [
      "인지행동치료 방식의 걱정 노트야. 이 걱정이 '합리적 / 부풀려짐 / 극단적' 중 뭔지 솔직하게 판정해줘.",
      "무조건 안심시키지 말고, 이유와 내가 놓친 관점 하나, 실제로 일어날 때의 대처를 3줄 이내로 짧게 답해줘.",
      "",
      "걱정(" + w.cat + (w.trip ? " - " + w.trip : "") + "): " + w.text,
      "불안 " + w.anxiety + "/10, 내가 보는 일어날 확률 " + w.prob + "%"
    ];
    [["근거", w.pro], ["아닌 근거", w.con], ["다른 관점", w.view], ["내 판정", w.verdict],
     ["지금 할 수 있는 것", w.action], ["생기면 대처", w.plan]].forEach(function (p) {
      if (p[1]) lines.push(p[0] + ": " + p[1]);
    });
    return lines.join("\n");
  }
  function askClaude(w) {
    if (!w.verdict) { showToast("먼저 내 판정을 골라주세요"); return; }
    var text = worryPrompt(w);
    function copy() {
      (navigator.clipboard ? navigator.clipboard.writeText(text) : Promise.reject())
        .then(function () { showToast("복사했어요 - 클로드에 붙여넣어 주세요"); })
        .catch(function () { window.prompt("아래 내용을 복사하세요", text); });
    }
    if (navigator.share) {
      navigator.share({ text: text }).catch(function (e) { if (e && e.name !== "AbortError") copy(); });
    } else copy();
  }

  function worryDetail(w) {
    var box = wEl("div", "wr-detail");

    box.appendChild(wEl("div", "wr-h", "① 따져보기"));
    box.appendChild(wArea(w, "pro", "그렇게 생각하는 근거", "사실만. 느낌 말고"));
    box.appendChild(wArea(w, "con", "그렇지 않을 근거", "전에 비슷했을 때는?"));
    box.appendChild(wArea(w, "view", "다른 관점", "친구가 이 걱정을 하면 뭐라고 해줄까? 가장 현실적인 결말은?"));

    box.appendChild(wEl("div", "wr-h", "② 내 판정"));
    box.appendChild(wChips(WORRY_VERDICTS, w.verdict, function (v) {
      w.verdict = v; saveWorries(); renderWorry();
    }));

    box.appendChild(wEl("div", "wr-h", "③ 지금 내가 할 수 있는 게 있나"));
    box.appendChild(wChips([["yes", "있다"], ["no", "없다"]], w.can, function (v) {
      w.can = v; saveWorries(); renderWorry();
    }));
    if (w.can === "yes") box.appendChild(wArea(w, "action", "할 일 딱 하나", "언제 무엇을"));
    if (w.can === "no") box.appendChild(wEl("div", "wr-note", "할 수 있는 게 없으면 여기까지. 내려놓기."));
    box.appendChild(wArea(w, "plan", "실제로 생기면 (3줄 이내)", "그때 첫 번째로 할 일"));

    var ask = wEl("button", "secondary wr-wide", "💬 클로드에게 판정 묻기");
    ask.type = "button";
    ask.addEventListener("click", function () { askClaude(w); });
    box.appendChild(ask);
    box.appendChild(wArea(w, "ai", "클로드 의견 (답을 붙여넣기)", ""));

    if (!w.reviewedAt) {
      var done = wEl("button", "primary", "검토 끝 - 결과 기다리기");
      done.type = "button";
      done.addEventListener("click", function () {
        w.reviewedAt = new Date().toISOString();
        worryOpenId = "";
        saveWorries(); renderWorry();
        showToast("검토 끝. 이제 내려놔도 돼요");
      });
      box.appendChild(done);
    }

    box.appendChild(wEl("div", "wr-h", "④ 실제로는? (결과를 알게 됐을 때)"));
    box.appendChild(wChips(WORRY_OUTCOMES, w.outcome, function (v) {
      w.outcome = (w.outcome === v) ? "" : v;
      w.outcomeDate = w.outcome ? todayStr() : "";
      if (w.outcome === "no") w.coped = "";
      if (w.outcome) worryFilter = "done"; else worryFilter = worryStage(w);
      saveWorries(); renderWorry();
    }));
    if (w.outcome === "yes" || w.outcome === "part") {
      box.appendChild(wChips([["ok", "감당됐다"], ["hard", "힘들었다"]], w.coped, function (v) {
        w.coped = v; saveWorries(); renderWorry();
      }));
    }
    if (w.outcome) box.appendChild(wArea(w, "memo", "남길 말", "다음에 비슷한 걱정이 오면"));

    var del = wEl("button", "wr-del", "이 걱정 지우기");
    del.type = "button";
    del.addEventListener("click", function () {
      if (!window.confirm("이 걱정 기록을 지울까요? 되돌릴 수 없어요.")) return;
      worries = worries.filter(function (x) { return x.id !== w.id; });
      worryOpenId = "";
      saveWorries(); renderWorry();
    });
    box.appendChild(del);
    return box;
  }

  function worryItem(w) {
    var item = wEl("div", "wr-item");
    var open = worryOpenId === w.id;
    // 맡겨둔 걱정은 걱정 시간 전에는 내용을 가린다
    var locked = !open && worryStage(w) === "new" && new Date() < worryDue(w);
    var head = wEl("button", "wr-head");
    head.type = "button";
    var meta = w.date.slice(5).replace("-", "/") + " · " + w.cat + (w.trip ? " (" + w.trip + ")" : "") +
      " · 불안 " + w.anxiety + " · 예상 " + w.prob + "%";
    if (w.outcome) {
      meta += " → " + WORRY_OUTCOMES.filter(function (o) { return o[0] === w.outcome; })[0][1];
    }
    head.appendChild(wEl("div", "wr-meta", meta));
    head.appendChild(wEl("div", locked ? "wr-text locked" : "wr-text",
      locked ? "🔒 " + worryDueLabel(w) + "까지 맡아둘게요" : w.text));
    head.addEventListener("click", function () {
      if (locked && !window.confirm("아직 걱정 시간 전이에요. 그래도 열어볼까요?")) return;
      worryOpenId = open ? "" : w.id;
      renderWorry();
    });
    item.appendChild(head);
    if (open) item.appendChild(worryDetail(w));
    return item;
  }

  function renderWorryStats() {
    var done = worries.filter(function (w) { return w.outcome; });
    var box = document.getElementById("worryStats");
    box.textContent = "";
    if (!done.length) {
      box.appendChild(wEl("div", "empty-note", "결과를 확인한 걱정이 쌓이면 여기서 보여드려요"));
      return;
    }
    function summary(list, title) {
      var n = list.length;
      var none = list.filter(function (w) { return w.outcome === "no"; }).length;
      var expect = list.reduce(function (s, w) { return s + Number(w.prob); }, 0) / n;
      var real = list.reduce(function (s, w) { return s + (w.outcome === "yes" ? 100 : w.outcome === "part" ? 50 : 0); }, 0) / n;
      box.appendChild(wEl("div", "summary-title", title + " " + n + "건 중 " + none + "건은 안 일어남"));
      var grid = wEl("div", "stat-grid wr-stats");
      [[Math.round(expect) + "%", "걱정할 때 예상"], [Math.round(real) + "%", "실제 (일부=절반)"]].forEach(function (p) {
        var t = wEl("div", "stat-tile");
        t.appendChild(wEl("div", "v", p[0]));
        t.appendChild(wEl("div", "k", p[1]));
        grid.appendChild(t);
      });
      box.appendChild(grid);
    }
    summary(done, "전체");
    var trip = done.filter(function (w) { return w.cat === "여행"; });
    if (trip.length) summary(trip, "여행");
    var happened = done.filter(function (w) { return w.coped; });
    if (happened.length) {
      var ok = happened.filter(function (w) { return w.coped === "ok"; }).length;
      box.appendChild(wEl("div", "wr-note", "실제로 일어난 " + happened.length + "건 중 " + ok + "건은 감당해냈어요"));
    }
  }

  function renderWorry() {
    var catBox = document.getElementById("worryCats");
    catBox.textContent = "";
    catBox.appendChild(wChips(WORRY_CATS, worryCat, function (v) { worryCat = v; renderWorry(); }));
    document.getElementById("worryTripField").style.display = worryCat === "여행" ? "" : "none";
    document.getElementById("worryTime").value = worryTime();

    var counts = { "new": 0, wait: 0, done: 0 };
    worries.forEach(function (w) { counts[worryStage(w)]++; });
    document.getElementById("worryDueBanner").classList.toggle("show",
      worries.some(function (w) { return worryStage(w) === "new" && new Date() >= worryDue(w); }));

    var filterBox = document.getElementById("worryFilter");
    filterBox.textContent = "";
    filterBox.appendChild(wChips([
      ["new", "맡겨둠 " + counts["new"]], ["wait", "결과 대기 " + counts.wait], ["done", "끝남 " + counts.done]
    ], worryFilter, function (v) { worryFilter = v; worryOpenId = ""; renderWorry(); }));

    var list = document.getElementById("worryList");
    list.textContent = "";
    var items = worries.filter(function (w) { return worryStage(w) === worryFilter || w.id === worryOpenId; })
      .sort(function (a, b) { return a.createdAt < b.createdAt ? 1 : -1; });
    if (!items.length) list.appendChild(wEl("div", "empty-note", "비어 있어요"));
    items.forEach(function (w) { list.appendChild(worryItem(w)); });
    renderWorryStats();
  }

  (function () {
    var anx = document.getElementById("worryAnx");
    var prob = document.getElementById("worryProb");
    function labels() {
      document.getElementById("worryAnxVal").textContent = anx.value;
      document.getElementById("worryProbVal").textContent = prob.value + "%";
    }
    anx.addEventListener("input", labels);
    prob.addEventListener("input", labels);
    labels();
    document.getElementById("worryAddBtn").addEventListener("click", function () {
      var ta = document.getElementById("worryText");
      var text = ta.value.trim();
      if (!text) { showToast("걱정을 한 줄 적어주세요"); return; }
      worries.push({
        id: uid(), date: todayStr(), createdAt: new Date().toISOString(), text: text, cat: worryCat,
        trip: worryCat === "여행" ? document.getElementById("worryTrip").value.trim() : "",
        anxiety: Number(anx.value), prob: Number(prob.value)
      });
      saveWorries();
      ta.value = "";
      anx.value = 5; prob.value = 50; labels();
      worryFilter = "new"; worryOpenId = "";
      renderWorry();
      showToast("💭 맡았어요. " + worryDueLabel(worries[worries.length - 1]) + "까지는 생각 안 해도 돼요");
    });
    document.getElementById("worryTime").addEventListener("change", function (e) {
      if (!e.target.value) return;
      try { localStorage.setItem(WORRY_TIME_KEY, e.target.value); } catch (err) {}
      renderWorry();
    });
  })();
  // 다시 열면 잠금/배너 갱신 (펼쳐서 쓰는 중에는 건드리지 않음)
  document.addEventListener("visibilitychange", function () {
    if (document.visibilityState === "visible" && !worryOpenId) renderWorry();
  });

  // ========== 전체 백업 (세 탭을 한 파일로) ==========
  var LAST_BACKUP_KEY = "lastFullBackupAt_v1";
  var BACKUP_REMIND_DAYS = 7;

  function mergeById(current, imported) {
    var byId = {};
    current.forEach(function (r) { byId[r.id] = r; });
    imported.forEach(function (r) {
      if (!r.id) r.id = uid();
      byId[r.id] = r; // 같은 id면 가져온 쪽으로 덮어씀
    });
    return Object.values(byId);
  }

  function loadLastBackup() {
    try { return localStorage.getItem(LAST_BACKUP_KEY) || null; } catch (e) { return null; }
  }

  // 마지막 전체 백업 후 7일이 지났으면 상단 배너를 띄운다
  function renderBackupStatus() {
    var last = loadLastBackup();
    var banner = document.getElementById("backupBanner");
    var bannerText = document.getElementById("backupBannerText");
    var lastEl = document.getElementById("backupLast");
    if (!last) {
      bannerText.textContent = "아직 전체 백업을 한 적이 없어요";
      lastEl.textContent = "마지막 전체 백업: 없음";
      banner.classList.add("show");
      return;
    }
    var days = Math.floor((Date.now() - new Date(last).getTime()) / 86400000);
    lastEl.textContent = "마지막 전체 백업: " + last.slice(0, 10) + (days > 0 ? " (" + days + "일 전)" : " (오늘)");
    bannerText.textContent = "마지막 백업 " + days + "일 전";
    banner.classList.toggle("show", days >= BACKUP_REMIND_DAYS);
  }

  function exportAll() {
    var data = {
      app: "selfcare",
      version: 1,
      exportedAt: new Date().toISOString(),
      drink: log,
      exercise: { goal: loadExGoal(), goalHist: loadGoalHist(), targetHist: loadTargetHist(), rest: exRest, log: exLog },
      weight: wtLog,
      med: medLog,
      worry: worries,
      worryTime: worryTime()
    };
    var blob = new Blob([JSON.stringify(data, null, 2)], { type: "application/json" });
    var url = URL.createObjectURL(blob);
    var a = document.createElement("a");
    a.href = url;
    a.download = "selfcare_backup_" + todayStr() + ".json";
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
    try { localStorage.setItem(LAST_BACKUP_KEY, data.exportedAt); } catch (e) {}
    renderBackupStatus();
    showToast("전체 백업 파일을 저장했습니다");
  }

  document.getElementById("allExportBtn").addEventListener("click", exportAll);
  document.getElementById("backupBannerBtn").addEventListener("click", exportAll);

  document.getElementById("allImportBtn").addEventListener("click", function () {
    document.getElementById("allImportFile").click();
  });

  document.getElementById("allImportFile").addEventListener("change", function (e) {
    var file = e.target.files[0];
    if (!file) return;
    var reader = new FileReader();
    reader.onload = function () {
      try {
        var d = JSON.parse(reader.result);
        if (!d || d.app !== "selfcare") {
          throw new Error("전체 백업 파일이 아닙니다 (탭별 백업 파일은 각 탭의 가져오기를 쓰세요)");
        }
        log = mergeById(log, d.drink || []);
        saveLog(log);
        if (d.exercise) {
          exLog = mergeById(exLog, d.exercise.log || []);
          saveExLog(exLog);
          if (d.exercise.goalHist) { try { localStorage.setItem(EX_GOAL_HIST_KEY, JSON.stringify(d.exercise.goalHist)); } catch (e2) {} }
          if (d.exercise.goal) saveExGoal(d.exercise.goal);
          if (Array.isArray(d.exercise.rest)) { exRest = d.exercise.rest.slice().sort(); saveRest(exRest); }
          if (Array.isArray(d.exercise.targetHist)) { try { localStorage.setItem(EX_TARGET_HIST_KEY, JSON.stringify(d.exercise.targetHist)); } catch (e3) {} }
        }
        wtLog = mergeById(wtLog, d.weight || []);
        saveWtLog(wtLog);
        if (Array.isArray(d.med)) {
          // 같은 날짜는 하나만 남김 (가져온 쪽 우선)
          var medByDate = {};
          medLog.concat(d.med).forEach(function (r) { if (r && r.date) medByDate[r.date] = r; });
          medLog = Object.values(medByDate);
          saveMedLog(medLog);
        }
        if (Array.isArray(d.worry)) {
          worries = mergeById(worries, d.worry);
          saveWorries();
        }
        if (d.worryTime) { try { localStorage.setItem(WORRY_TIME_KEY, d.worryTime); } catch (e4) {} }
        renderAll();
        renderExAll();
        renderWtAll();
        renderMedAll();
        renderWorry();
        showToast("전체 백업을 가져왔습니다");
      } catch (err) {
        alert("가져오기 실패: " + err.message);
      }
      e.target.value = "";
    };
    reader.readAsText(file);
  });

  renderBackupStatus();

  // ---------- 탭 전환 ----------
  var tabButtons = document.querySelectorAll(".tab-btn");
  var tabPanels = document.querySelectorAll(".tab-panel");
  var VALID_TABS = ["drink", "exercise", "weight", "med", "worry"];
  function switchTab(tab) {
    tabButtons.forEach(function (b) { b.classList.toggle("active", b.dataset.tab === tab); });
    tabPanels.forEach(function (p) { p.classList.toggle("active", p.id === "tab-" + tab); });
    try { localStorage.setItem("activeTab_v1", tab); } catch (e) {}
  }
  tabButtons.forEach(function (b) {
    b.addEventListener("click", function () { switchTab(b.dataset.tab); });
  });

  renderCalendarHeader();
  renderAll();
  renderExCalendarHeader();
  renderExAll();
  renderWtAll();
  renderMedAll();
  renderWorry();

  var savedTab = "drink";
  try {
    var st = localStorage.getItem("activeTab_v1");
    if (VALID_TABS.indexOf(st) !== -1) savedTab = st;
  } catch (e) {}
  if (medOpenTab) savedTab = "med";
  switchTab(savedTab);
  checkSharedImage();

  // ---------- 서비스워커 등록 (오프라인/설치용) ----------
  if ("serviceWorker" in navigator) {
    window.addEventListener("load", function () {
      navigator.serviceWorker.register("service-worker.js").catch(function (e) {
        console.warn("서비스워커 등록 실패", e);
      });
    });
  }
})();
