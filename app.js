/* 온통지도: 온통대전 가맹점을 네이버 지도 위에 표시 */
(() => {
  "use strict";

  const DAEJEON = { lat: 36.3504, lng: 127.3845 };          // 대전시청
  const DJ_BOX = { s: 36.18, n: 36.50, w: 127.24, e: 127.56 }; // 대전 대략 범위
  const COLORS = {
    "음식점": "#f0553f", "카페·디저트": "#9a6b4f", "마트·식품": "#1fa35b", "병원·약국": "#e0399b",
    "미용·뷰티": "#9b51e0", "교육·학원": "#f2a20c", "자동차·주유": "#4a5568", "여가·숙박": "#0ea5c6",
    "생활·쇼핑": "#2457f5",
  };
  const LIST_MAX = 60;
  const $ = (id) => document.getElementById(id);
  const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const norm = (s) => s.toLowerCase().replace(/\s+/g, "");

  const S = {
    map: null, items: [], groups: [], cats: [], lat: null, lng: null, grp: null, key: [],
    active: new Set(), query: "", matches: null, me: null, meMarker: null, selected: -1,
    markers: [], selMarker: null, visible: [], view: "area", groupIdxs: null,
  };

  /* ---------- 시작 ---------- */
  function notice(html) { const n = $("notice"); n.innerHTML = html; n.hidden = !html; }
  function toast(msg) {
    const t = document.createElement("div"); t.className = "toast"; t.textContent = msg;
    document.body.appendChild(t); setTimeout(() => t.remove(), 2600);
  }

  function loadNaver(keyId) {
    return new Promise((resolve, reject) => {
      window.navermap_authFailure = () => notice(
        "<b>네이버 지도 인증에 실패했습니다.</b><br>config.js 의 Client ID와,<br>NCP 콘솔에 등록한 <b>Web 서비스 URL</b>이<br>지금 주소(" + esc(location.origin) + ")와 같은지 확인해 주세요.");
      const s = document.createElement("script");
      s.src = "https://oapi.map.naver.com/openapi/v3/maps.js?ncpKeyId=" + encodeURIComponent(keyId);
      s.onload = resolve; s.onerror = () => reject(new Error("네이버 지도 스크립트를 불러오지 못했습니다."));
      document.head.appendChild(s);
    });
  }

  async function loadData() {
    const r = await fetch("data/merchants.json");
    if (!r.ok) throw new Error("가맹점 데이터(data/merchants.json)를 찾을 수 없습니다.");
    const d = await r.json();
    const n = d.items.length;
    S.items = d.items; S.groups = d.groups; S.cats = d.cats; S.updated = d.updated; S.source = d.source;
    S.lat = new Float64Array(n); S.lng = new Float64Array(n); S.grp = new Uint8Array(n); S.key = new Array(n);
    for (let i = 0; i < n; i++) {
      const it = d.items[i];
      S.lat[i] = it[4] / 1e5; S.lng[i] = it[5] / 1e5; S.grp[i] = it[3];
      S.key[i] = norm(it[0]) + "|" + norm(d.cats[it[2]]) + "|" + norm(it[1]);
    }
  }

  async function start() {
    const keyId = (window.APP_CONFIG || {}).naverKeyId;
    if (!keyId) { notice("<b>설정이 필요합니다.</b><br>config.js 에 네이버 지도 Client ID를 넣어 주세요."); return; }
    notice("가맹점 정보를 불러오는 중…");
    try { await Promise.all([loadNaver(keyId), loadData()]); }
    catch (e) { notice(esc(e.message)); return; }
    notice("");
    buildChips(); initMap(); initSheet(); initSearch(); initLocation();
  }

  /* ---------- 지도 ---------- */
  function initMap() {
    S.map = new naver.maps.Map("map", {
      center: new naver.maps.LatLng(DAEJEON.lat, DAEJEON.lng), zoom: 15, minZoom: 10,
      scaleControl: false, mapDataControl: false, zoomControl: false,
      logoControlOptions: { position: naver.maps.Position.BOTTOM_LEFT },
    });
    naver.maps.Event.addListener(S.map, "idle", render);
    naver.maps.Event.addListener(S.map, "click", () => { if (S.view === "detail" || S.view === "group") backToList(); });
    render();
  }

  function bounds() {
    const b = S.map.getBounds();
    const sw = b.getSW ? b.getSW() : b.getMin(), ne = b.getNE ? b.getNE() : b.getMax();
    const s = sw.lat(), w = sw.lng(), n = ne.lat(), e = ne.lng();
    const pl = (n - s) * 0.15, pg = (e - w) * 0.15;
    return { s: s - pl, n: n + pl, w: w - pg, e: e + pg, rs: s, rn: n, rw: w, re: e };
  }

  function passes(i) {
    if (S.active.size && !S.active.has(S.grp[i])) return false;
    if (S.query) { const k = S.key[i]; for (const w of S.query) if (!k.includes(w)) return false; }
    return true;
  }

  function project(lat, lng, world) {
    const s = Math.sin(lat * Math.PI / 180);
    return [(lng + 180) / 360 * world, (0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI)) * world];
  }

  function render() {
    if (!S.map) return;
    const z = S.map.getZoom(), B = bounds(), world = 256 * Math.pow(2, z);
    const cell = z >= 18 ? 0 : z >= 16 ? 48 : 60;
    const cells = new Map(), visible = [];
    for (let i = 0, n = S.items.length; i < n; i++) {
      const la = S.lat[i], lo = S.lng[i];
      if (la < B.s || la > B.n || lo < B.w || lo > B.e || !passes(i)) continue;
      if (la >= B.rs && la <= B.rn && lo >= B.rw && lo <= B.re) visible.push(i);
      let k;
      if (cell) { const p = project(la, lo, world); k = Math.floor(p[0] / cell) + ":" + Math.floor(p[1] / cell); }
      else k = S.items[i][4] + ":" + S.items[i][5];
      let c = cells.get(k);
      if (!c) { c = { la: 0, lo: 0, idx: [], same: true }; cells.set(k, c); }
      if (c.idx.length && (S.lat[c.idx[0]] !== la || S.lng[c.idx[0]] !== lo)) c.same = false;
      c.la += la; c.lo += lo; c.idx.push(i);
    }
    S.visible = visible;

    S.markers.forEach((m) => m.setMap(null));
    S.markers = [];
    cells.forEach((c) => {
      const n = c.idx.length;
      if (n === 1 || c.same) S.markers.push(pinMarker(c.idx, n));
      else S.markers.push(clusterMarker(c, n));
    });
    drawSelected();
    if (S.view === "area") showArea();
  }

  function pinSvg(color) {
    return '<svg viewBox="0 0 26 34"><path d="M13 1C6.4 1 1 6.3 1 12.9 1 21.6 13 33 13 33s12-11.4 12-20.1C25 6.3 19.6 1 13 1z" fill="' +
      color + '" stroke="#fff" stroke-width="2"/><circle cx="13" cy="13" r="4.5" fill="#fff"/></svg>';
  }
  function colorOf(i) { return COLORS[S.groups[S.grp[i]]] || "#2457f5"; }

  function pinMarker(idx, n, selected) {
    const i = idx[0];
    const m = new naver.maps.Marker({
      map: S.map, position: new naver.maps.LatLng(S.lat[i], S.lng[i]), zIndex: selected ? 1000 : 10,
      icon: {
        content: '<div class="pin' + (selected ? " sel" : "") + '">' + pinSvg(colorOf(i)) + (n > 1 ? "<b>" + n + "</b>" : "") + "</div>",
        anchor: new naver.maps.Point(13, 34),
      },
    });
    naver.maps.Event.addListener(m, "click", () => (n > 1 ? showGroup(idx) : select(i, false)));
    return m;
  }

  function clusterMarker(c, n) {
    const size = n < 10 ? 34 : n < 100 ? 42 : n < 1000 ? 50 : 58;
    const lat = c.la / n, lng = c.lo / n;
    const m = new naver.maps.Marker({
      map: S.map, position: new naver.maps.LatLng(lat, lng), zIndex: 5,
      icon: {
        content: '<div class="cluster" style="width:' + size + "px;height:" + size + 'px">' + (n >= 1000 ? (n / 1000).toFixed(1) + "천" : n) + "</div>",
        anchor: new naver.maps.Point(size / 2, size / 2),
      },
    });
    naver.maps.Event.addListener(m, "click", () => {
      S.map.morph(new naver.maps.LatLng(lat, lng), Math.min(S.map.getZoom() + 2, 18));
    });
    return m;
  }

  function drawSelected() {
    if (S.selMarker) { S.selMarker.setMap(null); S.selMarker = null; }
    if (S.selected >= 0) S.selMarker = pinMarker([S.selected], 1, true);
  }

  /* ---------- 거리 ---------- */
  function origin() {
    if (S.me) return S.me;
    const c = S.map.getCenter(); return { lat: c.lat(), lng: c.lng() };
  }
  function dist(i, o) {
    const R = 6371000, r = Math.PI / 180;
    const dLa = (S.lat[i] - o.lat) * r, dLo = (S.lng[i] - o.lng) * r;
    const a = Math.sin(dLa / 2) ** 2 + Math.cos(o.lat * r) * Math.cos(S.lat[i] * r) * Math.sin(dLo / 2) ** 2;
    return 2 * R * Math.asin(Math.sqrt(a));
  }
  const fmtDist = (m) => (m < 1000 ? Math.round(m / 10) * 10 + "m" : (m / 1000).toFixed(m < 10000 ? 1 : 0) + "km");
  function nearest(idxs, max) {
    const o = origin();
    return idxs.map((i) => [i, dist(i, o)]).sort((a, b) => a[1] - b[1]).slice(0, max);
  }

  /* ---------- 하단 시트 ---------- */
  function setSheet(state) {
    $("sheet").dataset.state = state; document.body.dataset.sheet = state;
  }
  function initSheet() {
    setSheet("peek");
    const order = ["peek", "half", "full"];
    const step = (d) => {
      const i = order.indexOf($("sheet").dataset.state);
      setSheet(order[Math.max(0, Math.min(2, i + d))]);
    };
    $("grip").addEventListener("click", () => setSheet($("sheet").dataset.state === "peek" ? "half" : "peek"));
    let y0 = null;
    ["grip", "sheetHead"].forEach((id) => {
      $(id).addEventListener("touchstart", (e) => { y0 = e.touches[0].clientY; }, { passive: true });
      $(id).addEventListener("touchend", (e) => {
        if (y0 === null) return;
        const dy = e.changedTouches[0].clientY - y0; y0 = null;
        if (dy < -30) step(1); else if (dy > 30) step(-1);
      });
    });
  }

  function listHtml(rows) {
    if (!rows.length) return '<div class="empty">이 조건에 맞는 가맹점이 없습니다.</div>';
    return '<ul class="list">' + rows.map(([i, d]) => {
      const it = S.items[i];
      return '<li data-i="' + i + '"><span class="dot" style="--c:' + colorOf(i) + '"></span><div class="li-main"><div class="li-name">' +
        esc(it[0]) + '</div><div class="li-meta">' + esc(S.cats[it[2]]) + " · " + esc(it[1]) + '</div></div><span class="li-dist">' + fmtDist(d) + "</span></li>";
    }).join("") + "</ul>";
  }
  function bindList(body) {
    body.querySelectorAll("li[data-i]").forEach((li) => li.addEventListener("click", () => select(+li.dataset.i, true)));
  }
  function foot() {
    return '<div class="foot">' + (S.me ? "내 위치" : "지도 중심") + "에서 가까운 순 · 자료: " + esc(S.source) +
      (S.updated ? " (" + esc(S.updated) + " 기준)" : "") + "<br>실제 결제 가능 여부는 매장에서 확인해 주세요.</div>";
  }

  function showArea() {
    S.view = "area";
    const head = $("sheetHead"), body = $("sheetBody");
    if (S.query) {
      const all = S.matches || [];
      head.innerHTML = "<h2>‘" + esc($("q").value.trim()) + "’ 검색 결과<span class='sub'>" + all.length.toLocaleString() + "곳</span></h2>";
      body.innerHTML = listHtml(nearest(all, LIST_MAX)) + foot();
    } else {
      const n = S.visible.length;
      head.innerHTML = "<h2>이 지역 가맹점<span class='sub'>" + n.toLocaleString() + "곳</span></h2>" +
        '<button class="link" id="toggleList">' + ($("sheet").dataset.state === "peek" ? "가까운 순 보기" : "접기") + "</button>";
      body.innerHTML = listHtml(nearest(S.visible, LIST_MAX)) + (n > LIST_MAX ? '<div class="foot">가까운 ' + LIST_MAX + "곳만 표시합니다. 지도를 확대하면 더 정확해집니다.</div>" : "") + foot();
      $("toggleList").addEventListener("click", () => { setSheet($("sheet").dataset.state === "peek" ? "half" : "peek"); showArea(); });
    }
    bindList(body);
  }

  function showGroup(idx) {
    S.view = "group"; S.selected = -1; drawSelected();
    $("sheetHead").innerHTML = "<h2>같은 건물의 가맹점<span class='sub'>" + idx.length + "곳</span></h2><button class='link' id='back'>목록</button>";
    $("sheetBody").innerHTML = listHtml(nearest(idx, 500));
    $("back").addEventListener("click", backToList);
    bindList($("sheetBody"));
    setSheet("half");
  }

  function select(i, move) {
    S.selected = i; S.view = "detail";
    const it = S.items[i], d = S.me ? dist(i, S.me) : 0;
    const gu = (it[1].split(" ")[1] || "");
    const appname = encodeURIComponent(location.hostname || "ontong-map");
    const q = encodeURIComponent(it[0] + " " + (it[6] || gu));
    const nm = encodeURIComponent(it[0]);
    $("sheetHead").innerHTML = "<h2>가맹점 정보</h2><button class='link' id='back'>목록</button>";
    $("sheetBody").innerHTML =
      '<div class="detail"><span class="cat"><span class="dot" style="--c:' + colorOf(i) + '"></span>' + esc(S.groups[it[3]]) + " · " + esc(S.cats[it[2]]) +
      "</span><h3>" + esc(it[0]) + '</h3><div class="addr">' + esc(it[1]) + '</div>' + (S.me ? '<div class="dist">내 위치에서 ' + fmtDist(d) + "</div>" : "") +
      '<div class="actions">' +
      '<a class="btn primary" href="nmap://search?query=' + q + "&appname=" + appname + '">네이버지도에서 정보 보기</a>' +
      '<a class="btn ghost" href="nmap://route/walk?dlat=' + S.lat[i] + "&dlng=" + S.lng[i] + "&dname=" + nm + "&appname=" + appname + '">길찾기</a>' +
      '<a class="btn ghost" target="_blank" rel="noopener" href="https://map.naver.com/p/search/' + q + '">웹으로 보기</a>' +
      '</div><div class="hint">리뷰·사진·영업시간·전화번호는 네이버지도에서 볼 수 있습니다. 공공데이터의 상호가 간판과 다르면(법인명 등) 검색 결과가 다르게 나올 수 있어요.</div></div>';
    $("back").addEventListener("click", backToList);
    setSheet("half");
    if (move) {
      const ll = new naver.maps.LatLng(S.lat[i], S.lng[i]);
      if (S.map.getZoom() < 17) S.map.morph(ll, 17); else S.map.panTo(ll);
    }
    drawSelected();
  }

  function backToList() {
    S.selected = -1; drawSelected(); showArea();
  }

  /* ---------- 업종 필터 ---------- */
  function buildChips() {
    const nav = $("chips");
    const counts = new Array(S.groups.length).fill(0);
    for (let i = 0; i < S.grp.length; i++) counts[S.grp[i]]++;
    const order = S.groups.map((g, i) => i).sort((a, b) => counts[b] - counts[a]);
    nav.innerHTML = '<button class="chip" data-g="all" aria-pressed="true">전체</button>' +
      order.map((i) => '<button class="chip" data-g="' + i + '" aria-pressed="false" style="--c:' + (COLORS[S.groups[i]] || "#2457f5") + '"><i></i>' + esc(S.groups[i]) + "</button>").join("");
    nav.addEventListener("click", (e) => {
      const b = e.target.closest(".chip"); if (!b) return;
      if (b.dataset.g === "all") S.active.clear();
      else { const g = +b.dataset.g; S.active.has(g) ? S.active.delete(g) : S.active.add(g); }
      nav.querySelectorAll(".chip").forEach((c) => {
        c.setAttribute("aria-pressed", c.dataset.g === "all" ? String(!S.active.size) : String(S.active.has(+c.dataset.g)));
      });
      refreshMatches(); S.selected = -1; S.view = "area"; render();
    });
  }

  /* ---------- 검색 ---------- */
  function refreshMatches() {
    if (!S.query) { S.matches = null; return; }
    const out = [];
    for (let i = 0; i < S.items.length; i++) if (passes(i)) out.push(i);
    S.matches = out;
  }
  function initSearch() {
    const q = $("q"); let t = null;
    const apply = () => {
      const words = q.value.toLowerCase().split(/\s+/).filter(Boolean);
      S.query = words.length ? words : ""; $("clearQ").hidden = !q.value;
      refreshMatches(); S.selected = -1; S.view = "area";
      if (S.query) setSheet("half");
      render();
    };
    q.addEventListener("input", () => { clearTimeout(t); t = setTimeout(apply, 220); });
    $("searchForm").addEventListener("submit", (e) => {
      e.preventDefault(); clearTimeout(t); apply(); q.blur();
      if (S.matches && S.matches.length) {
        const seen = new Set(S.visible);
        const vis = S.matches.some((i) => seen.has(i));
        if (!vis) select(nearest(S.matches, 1)[0][0], true);
      } else if (S.query) toast("검색 결과가 없습니다.");
    });
    $("clearQ").addEventListener("click", () => { q.value = ""; apply(); setSheet("peek"); showArea(); });
  }

  /* ---------- 내 위치 ---------- */
  function inDaejeon(p) { return p.lat > DJ_BOX.s && p.lat < DJ_BOX.n && p.lng > DJ_BOX.w && p.lng < DJ_BOX.e; }
  function initLocation() {
    const btn = $("locBtn");
    let first = true;
    const onPos = (pos) => {
      S.me = { lat: pos.coords.latitude, lng: pos.coords.longitude };
      btn.classList.add("on");
      const ll = new naver.maps.LatLng(S.me.lat, S.me.lng);
      if (!S.meMarker) {
        S.meMarker = new naver.maps.Marker({ map: S.map, position: ll, zIndex: 2000, clickable: false,
          icon: { content: '<div class="me"></div>', anchor: new naver.maps.Point(9, 9) } });
      } else S.meMarker.setPosition(ll);
      if (first) {
        first = false;
        if (inDaejeon(S.me)) S.map.morph(ll, 16);
        else toast("대전 밖에 계셔서 대전시청 주변을 보여 드립니다.");
      }
    };
    const onErr = (e) => {
      btn.classList.remove("on");
      if (e.code === 1) toast("위치 권한이 꺼져 있습니다. 설정 > 개인정보 보호 > 위치 서비스에서 허용해 주세요.");
    };
    if (!("geolocation" in navigator)) return;
    navigator.geolocation.watchPosition(onPos, onErr, { enableHighAccuracy: true, maximumAge: 15000, timeout: 20000 });
    btn.addEventListener("click", () => {
      if (S.me) S.map.morph(new naver.maps.LatLng(S.me.lat, S.me.lng), Math.max(S.map.getZoom(), 16));
      else navigator.geolocation.getCurrentPosition((p) => { first = true; onPos(p); }, onErr, { enableHighAccuracy: true, timeout: 20000 });
    });
  }

  start();
})();
