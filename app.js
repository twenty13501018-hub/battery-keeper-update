// 곁에 · 보호자 웹 앱. Firebase 무료 요금제 + 접근 규칙으로 연결된 가족만 볼 수 있다.
import { firebaseConfig } from "./config.js";
import { initializeApp } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-app.js";
import { getAuth, GoogleAuthProvider, signInWithPopup, signInWithRedirect, getRedirectResult, onAuthStateChanged, signOut } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-auth.js";
import { getFirestore, collection, doc, getDoc, setDoc, addDoc, updateDoc, deleteDoc, onSnapshot, query, where, serverTimestamp, arrayRemove, deleteField } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js";

const $app = document.getElementById("app");
const DOW = ["월", "화", "수", "목", "금", "토", "일"];
const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

if (!firebaseConfig.apiKey) {
  $app.innerHTML = `<h1>곁에 · 보호자</h1><p>아직 서버 설정값이 들어가지 않았어요.</p>`;
  throw new Error("config missing");
}

const fb = initializeApp(firebaseConfig);
const auth = getAuth(fb);
const db = getFirestore(fb);

// ---------- 날짜 (어르신 앱과 같은 '1970-01-01부터 날 수' 방식) ----------
const dayOf = d => Math.floor(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()) / 864e5);
const today = () => dayOf(new Date());
const ymd = n => { const d = new Date(n * 864e5); return [d.getUTCFullYear(), d.getUTCMonth() + 1, d.getUTCDate()]; };
const dowOf = n => ((n % 7) + 7 + 3) % 7;
const iso = n => { const [y, m, d] = ymd(n); return `${y}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`; };
const fromIso = s => { const [y, m, d] = s.split("-").map(Number); return Math.floor(Date.UTC(y, m - 1, d) / 864e5); };
const dayName = n => { const [, m, d] = ymd(n); return `${m}/${d} (${DOW[dowOf(n)]})`; };
const timeText = t => { if (!t) return ""; const [h, m] = t.split(":").map(Number); const ap = h < 12 ? "오전" : "오후"; const hh = h % 12 || 12; return `${ap} ${hh}:${String(m).padStart(2, "0")}`; };
const toDate = v => v && typeof v.toDate === "function" ? v.toDate() : null;
const ago = d => { if (!d) return "기록 없음"; const m = Math.round((Date.now() - d.getTime()) / 60000); if (m < 1) return "방금"; if (m < 60) return `${m}분 전`; const h = Math.round(m / 60); if (h < 48) return `${h}시간 전`; return `${Math.round(h / 24)}일 전`; };
const clock = d => d ? timeText(`${d.getHours()}:${d.getMinutes()}`) : "";

let shift = { pat: "", start: 0, over: {} };
let ring = null, ringSent = "";
let me = null, famId = null, famDoc = null, status = {}, events = [], health = {}, unsub = [], view = "home", selDay = today(), calMonth = null, editing = null;

// ---------- 근무 패턴 (어르신 앱 Shift.java 와 같은 계산) ----------
const PRESETS = [["WWO", "이틀 일하고 하루 쉬기"], ["WO", "하루 일하고 하루 쉬기"], ["WWWO", "사흘 일하고 하루 쉬기"]];
const shiftName = p => (PRESETS.find(x => x[0] === p) || [p, `${p.length}일마다 ${[...p].filter(c => c === "W").length}일 근무`])[1];
const baseWork = (sh, d) => { if (!sh.pat) return false; const n = sh.pat.length; return sh.pat[(((d - sh.start) % n) + n) % n] === "W"; };
const isWork = (sh, d) => { const o = (sh.over || {})[String(d)]; if (o === "W") return true; if (o === "O") return false; return baseWork(sh, d); };
const shiftLabel = (sh, d) => !sh.pat ? "" : (sh.over || {})[String(d)] ? (isWork(sh, d) ? "근무" : "휴가") : (isWork(sh, d) ? "근무" : "휴무");
async function saveShift(sh) {
  await setDoc(doc(db, "families", famId, "settings", "shift"), { pat: sh.pat, start: sh.start, over: sh.over || {}, updatedAt: serverTimestamp(), updatedBy: me.uid });
}
async function setRangeOverride(a, b, work) {
  if (b < a) [a, b] = [b, a];
  const over = { ...(shift.over || {}) };
  for (let d = a; d <= b; d++) { delete over[String(d)]; if (work !== null && work !== baseWork(shift, d)) over[String(d)] = work ? "W" : "O"; }
  await saveShift({ ...shift, over });
}
async function setDayOverride(d, work) {
  const over = { ...(shift.over || {}) };
  delete over[String(d)];
  if (work !== null && work !== baseWork(shift, d)) over[String(d)] = work ? "W" : "O";
  await saveShift({ ...shift, over });
}

function stopAll() { unsub.forEach(u => u()); unsub = []; }

// ---------- 로그인 ----------
getRedirectResult(auth).catch(() => {});
onAuthStateChanged(auth, user => {
  stopAll(); me = user; famId = null;
  if (!user) return showLogin();
  findFamily();
});

function showLogin() {
  $app.innerHTML = `
    <div class="hero"><div class="logo">곁</div><h1>곁에 · 보호자</h1><p class="muted">어르신의 일정과 오늘 상태를 함께 보는 화면이에요.</p></div>
    <button class="primary full big" id="login">구글 계정으로 들어가기</button>
    <p class="muted">아이폰은 사파리에서 공유 버튼 → '홈 화면에 추가'를 누르면 앱처럼 열 수 있어요.</p>`;
  document.getElementById("login").onclick = async () => {
    const p = new GoogleAuthProvider();
    try { await signInWithPopup(auth, p); } catch (e) { await signInWithRedirect(auth, p); }
  };
}

function findFamily() {
  const q = query(collection(db, "families"), where("members", "array-contains", me.uid));
  unsub.push(onSnapshot(q, snap => {
    if (snap.empty) { if (!famId) showPair(); return; }
    const d = snap.docs[0];
    const first = famId !== d.id;
    famId = d.id; famDoc = d.data();
    if (first) listen(); else render();
  }, err => { $app.innerHTML = `<h1>곁에 · 보호자</h1><p class="bad">불러오지 못했어요. (${esc(err.code)})</p>`; }));
}

const SOS_ON = false;   // 긴급 기능은 나중에 다시 정하기로 하고 꺼 둠

// ---------- 짝 맺기 ----------
function showPair(msg = "") {
  $app.innerHTML = `
    <div class="hero"><div class="logo">곁</div><h1>어르신과 연결하기</h1></div>
    <p class="muted">어르신 폰의 '가족 연결' → '연결 숫자 만들기'를 누르면 숫자 6개가 나와요.</p>
    <label>어르신 폰의 숫자 6개</label><input id="code" class="codein" inputmode="numeric" maxlength="7" placeholder="123 456">
    <label>어르신 폰에 보일 내 이름</label><input id="name" maxlength="40" placeholder="예: 큰아들">
    <label>문자 받을 내 휴대폰 번호</label><input id="phone" inputmode="tel" maxlength="20" placeholder="010-1234-5678">
    <p class="muted">급한 일(모닝콜을 안 끄심)은 어르신 폰에서 이 번호로 문자가 가요.</p>
    <button class="primary full big" id="go">연결 요청 보내기</button>
    <p id="msg" class="${msg ? "warn" : "muted"}">${esc(msg)}</p>
    <button class="small" id="out">다른 계정으로 들어가기</button>`;
  document.getElementById("out").onclick = () => signOut(auth);
  document.getElementById("go").onclick = async () => {
    const code = document.getElementById("code").value.replace(/\D/g, "");
    const name = document.getElementById("name").value.trim() || (me.displayName || "가족");
    const phone = document.getElementById("phone").value.trim();
    const $m = document.getElementById("msg");
    if (code.length !== 6) { $m.textContent = "숫자 6개를 넣어 주세요."; return; }
    let pc;
    try { pc = await getDoc(doc(db, "pairCodes", code)); }
    catch (e) { $m.textContent = "숫자를 확인하지 못했어요. Firebase 접근 규칙이 최신인지(게시를 눌렀는지) 확인해 주세요. (" + (e.code || e.message) + ")"; return; }
    if (!pc.exists()) { $m.textContent = "이 숫자는 없어요. 어르신 폰에 지금 보이는 숫자인지 확인하시거나, 어르신 폰에서 숫자를 다시 만들어 주세요."; return; }
    const exp = pc.data().expires && pc.data().expires.toMillis ? pc.data().expires.toMillis() : 0;
    if (exp && exp < Date.now()) { $m.textContent = "숫자를 만든 지 10분이 지났어요. 어르신 폰에서 '연결 숫자 만들기'를 다시 눌러 주세요."; return; }
    try {
      await setDoc(doc(db, "families", pc.data().fid, "requests", me.uid), { name: name.slice(0, 40), phone: phone.slice(0, 20), code, at: serverTimestamp() });
      $app.innerHTML = `<div class="hero"><div class="logo">✓</div><h1>요청을 보냈어요</h1></div><p>어르신 폰에서 <b>'허락하기'</b>를 눌러 주시면 바로 연결돼요.</p><p class="muted">어르신 폰은 '가족 연결' 화면을 열어 두면 10초 안에 요청이 떠요.</p>`;
    } catch (e) {
      $m.textContent = "연결 요청을 보내지 못했어요. 숫자 시간이 막 지났을 수 있어요. 어르신 폰에서 숫자를 다시 만들어 주세요. (" + (e.code || e.message) + ")";
    }
  };
}

// ---------- 데이터 듣기 ----------
function listen() {
  unsub.push(onSnapshot(doc(db, "families", famId, "status", "now"), s => { status = s.data() || {}; render(); }));
  // 지금 울리는 알람 (어르신 폰이 울리는 동안 올려요)
  unsub.push(onSnapshot(doc(db, "families", famId, "status", "ring"), s => { ring = s.data() || null; render(); }, () => {}));
  // 오늘 모닝콜 기록 (잘 끄셨는지, 문자·전화·긴급이 있었는지)
  unsub.push(onSnapshot(doc(db, "families", famId, "status", "morning"), s => { morning = s.data() || null; render(); }, () => {}));
  unsub.push(onSnapshot(collection(db, "families", famId, "events"), s => {
    events = s.docs.map(d => ({ id: d.id, ...d.data() })).sort((a, b) => (a.date + (a.time || "")).localeCompare(b.date + (b.time || "")));
    render();
  }));
  unsub.push(onSnapshot(doc(db, "families", famId, "settings", "shift"), s => {
    const v = s.data(); shift = v ? { pat: v.pat || "", start: Number(v.start || 0), over: v.over || {} } : { pat: "", start: 0, over: {} }; render();
  }));
  // AI 말벗은 없앴다: 예전에 넣어 둔 열쇠가 남아 있으면 한 번 지운다 (권한이 없으면 조용히 넘어감)
  getDoc(doc(db, "families", famId, "secret", "ai")).then(s => { if (s.exists()) return deleteDoc(s.ref); }).catch(() => {});
  if (false) unsub.push(onSnapshot(collection(db, "families", famId, "health"), s => {   // 건강 체크는 없앴다
    health = {}; s.docs.forEach(d => { const v = d.data(); health[v.day] = v; }); render();
  }));
}

function render() {
  if (!famId) return;
  if (view === "edit") return renderEdit();
  if (view === "cal") return renderCal();
  if (view === "shift") return renderShift();
  renderHome();
}

function seniorName() { return status.seniorName || famDoc?.seniorName || "어르신"; }

function healthLevel(v) { if (!v) return null; const m = Math.max(v.sleep ?? 0, v.meal ?? 0, v.body ?? 0); return m; }
const LV_TEXT = ["좋음", "보통", "안 좋음"], LV_CLASS = ["good", "warn", "bad"];

// 지금 울리는 알람: 보호자가 끌 수 있어요
// 오늘 모닝콜: 잘 끄셨는지, 문제가 있었는지
let morning = null;
function morningPanel() {
  const t = today();
  const m = morning && Number(morning.date) === t ? morning : null;
  const todays = (status.today === t && Array.isArray(status.todayAlarms)) ? status.todayAlarms : [];
  const nowHm = (() => { const d = new Date(); return String(d.getHours()).padStart(2, "0") + ":" + String(d.getMinutes()).padStart(2, "0"); })();
  if (!m) {
    const missed = todays.filter(a => a < nowHm);
    if (missed.length) return `<div class="mc warn"><div class="mt">오늘 모닝콜 기록이 없어요</div><div class="ms">${missed.join(", ")} 모닝콜이 있었는데 폰에서 기록이 오지 않았어요. 폰이 꺼졌거나 인터넷이 끊겼을 수 있어요.</div></div>`;
    return `<div class="mc"><div class="mt">오늘 모닝콜</div><div class="ms">${todays.length ? "오늘 " + todays.join(", ") + "에 울려요" : "오늘은 모닝콜이 없어요"}</div></div>`;
  }
  const at = k => toDate(m[k]);
  const st = at("startedAt"), en = at("endedAt"), sms = at("smsAt"), call = at("callAt"), callF = at("callFailAt"), sir = at("sirenAt"), sn = at("snoozedAt");
  const problem = !!(sms || call || callF || sir) || m.endedBy === "family" || m.endedBy === "timeout";
  let head, cls;
  if (m.ringing) { head = sir ? "긴급 사이렌이 울리고 있어요" : `${m.alarm} 모닝콜이 울리는 중이에요`; cls = "bad"; }
  else if (m.endedBy === "phone") { head = `${clock(en)}에 잘 끄셨어요`; cls = problem ? "warn" : "good"; }
  else if (m.endedBy === "family") { head = `보호자가 ${clock(en)}에 껐어요`; cls = "warn"; }
  else if (m.endedBy === "snooze") { head = `${clock(sn || en)}에 '다시 울리기'를 누르셨어요`; cls = "good"; }
  else { head = `${m.alarm} 모닝콜이 끝났어요`; cls = "warn"; }
  const steps = [[st, `${m.alarm} 모닝콜 울림`], [sms, "가족 문자 보냄"], [call, "보호자에게 자동 전화"], [callF, "자동 전화를 못 걸었어요 (전화 허용 필요)"], [sir, "긴급 사이렌"],
    [en && !m.ringing ? en : null, m.endedBy === "phone" ? "어르신이 끄심" : m.endedBy === "family" ? "보호자가 끔" : m.endedBy === "snooze" ? "다시 울리기" : "끝남"]]
    .filter(x => x[0]).sort((a, b) => a[0] - b[0]);
  const loc = problem && m.lat != null ? `<a class="maplink" href="https://maps.google.com/?q=${Number(m.lat).toFixed(6)},${Number(m.lng).toFixed(6)}" target="_blank" rel="noopener">📍 어르신 위치 보기${m.locAt ? " (" + clock(toDate(m.locAt)) + " 기준)" : ""}</a>` : "";
  return `<div class="mc ${cls}"><div class="mt">${cls === "good" ? "✓ " : ""}${head}</div>
    ${steps.length > 1 || problem ? `<ol class="steps">${steps.map(x => `<li><b>${clock(x[0])}</b> ${x[1]}</li>`).join("")}</ol>` : ""}${loc}</div>`;
}

function ringBanner() {
  if (!ring || !ring.ringing || !ring.id) return "";
  const st = toDate(ring.startedAt), up = toDate(ring.updatedAt);
  const name = ring.kind === "battery" ? "배터리 알림" : "모닝콜";
  const min = st ? Math.max(0, Math.round((Date.now() - st.getTime()) / 60000)) : null;
  const stale = up && Date.now() - up.getTime() > 13 * 3600e3;
  const sent = ringSent === ring.id;
  return `<div class="banner red" style="text-align:left">
    <div style="font-size:20px;font-weight:800">${ring.siren ? "긴급 사이렌이 울리고 있어요" : `지금 ${name}이 울리고 있어요`}</div>
    <div style="margin:6px 0 10px">${min != null ? `${min < 60 ? min + "분" : Math.floor(min / 60) + "시간 " + (min % 60) + "분"}째 안 끄셨어요` : ""}${stale ? " · 폰과 한동안 연결되지 않았어요" : ""}</div>
    <button class="primary full" id="ringStop" ${sent ? "disabled" : ""} style="background:#fff;color:#E03131;font-size:20px;border:2px solid #F3B9AF">${sent ? "끄라고 보냈어요. 몇 초 안에 꺼져요" : "알람 끄기"}</button>
  </div>`;
}

function renderHome() {
  const t = today();
  const seen = toDate(status.lastSeen);
  const seenH = seen ? (Date.now() - seen.getTime()) / 36e5 : 99;
  const sos = toDate(status.sosAt);
  const mAck = toDate(status.morningAckAt);
  const nextM = toDate(status.nextMorning);
  const h = health[t];
  const lv = healthLevel(h);
  const upcoming = events.filter(e => e.date && fromIso(e.date) >= t).slice(0, 5);
  const week = [...Array(7)].map((_, i) => t - dowOf(t) + i);
  const members = Object.entries(famDoc?.memberNames || {}).filter(([k]) => k !== famId).map(([, v]) => v);

  $app.innerHTML = `
    <div class="brand">곁에 · 보호자</div>
    <div class="row"><h1 class="grow">${esc(seniorName())} 오늘</h1><span class="pill ${seenH < 2 ? "good" : seenH < 6 ? "warn" : "bad"}">마지막 연결 ${ago(seen)}</span></div>
    ${ringBanner()}
    <h2>오늘 모닝콜</h2>
    ${morningPanel()}
    ${SOS_ON && sos && Date.now() - sos.getTime() < 864e5 ? `<div class="banner red">긴급 버튼을 누르셨어요 · ${clock(sos)} (${ago(sos)})</div>` : ""}
    ${seenH >= 6 ? `<div class="banner yellow">${Math.round(seenH)}시간 동안 폰과 연결되지 않았어요. 폰이 꺼졌거나 인터넷이 끊겼을 수 있어요.</div>` : ""}
    <div class="cards">
      <div class="card"><div class="ic">🔋</div><div class="k">배터리</div><div class="v ${status.battery <= 15 ? "bad" : status.battery <= 30 ? "warn" : "good"}">${status.battery ?? "-"}%</div><div class="s">${status.charging ? "충전 중" : "충전 안 함"}</div></div>
      <div class="card"><div class="ic">⏰</div><div class="k">모닝콜</div><div class="v ${mAck && dayOf(mAck) === t ? "good" : "warn"}">${mAck && dayOf(mAck) === t ? clock(mAck) + " 끔" : "오늘 기록 없음"}</div><div class="s">${nextM ? "다음 " + dayName(dayOf(nextM)) + " " + clock(nextM) : "모닝콜 없음"}</div></div>
      <div class="card"><div class="ic">🧩</div><div class="k">두뇌 게임</div><div class="v ${status.gameToday && status.today === t ? "good" : "warn"}">${status.gameToday && status.today === t ? "했어요" : "아직"}</div><div class="s">저녁에 알림이 가요</div></div>
    </div>
    <h2>근무 패턴</h2>
    <div class="ev row"><div class="ic sm">💼</div><div class="grow">${shift.pat ? `${esc(shiftName(shift.pat))} · 오늘은 <b class="${isWork(shift, t) ? "" : "good"}">${isWork(shift, t) ? "근무" : "쉬는 날"}</b>` : `<span class="muted">정하면 '근무하는 날만' 모닝콜이 따라가요</span>`}</div><button class="small" id="shiftBtn">${shift.pat ? "바꾸기" : "정하기"}</button></div>
    <div class="row"><h2 class="grow">다가오는 일정</h2><button class="small primary" id="add">+ 일정 추가</button></div>
    ${upcoming.length ? upcoming.map(evHtml).join("") : `<p class="muted">다가오는 일정이 없어요.</p>`}
    <button class="primary full big" id="cal">📅 달력으로 보기</button>
    <h2>연결된 가족</h2>
    ${members.length ? members.map(n => `<div class="ev row"><div class="ic sm">👤</div><div class="grow t">${esc(n)}</div></div>`).join("") : `<p class="muted">-</p>`}
    <div class="row"><button class="small" id="out">로그아웃</button><button class="small danger" id="leave">연결 끊기</button></div>
    <p class="muted">어르신 앱 버전 ${esc(status.version || "-")}</p>`;
  const rs0 = document.getElementById("ringStop");
  if (rs0) rs0.onclick = async () => {
    if (!confirm("어르신 폰에서 울리는 알람을 끌까요? 어르신이 '일어났어요'를 누른 것과 같아요.")) return;
    try {
      await setDoc(doc(db, "families", famId, "settings", "ring_cmd"), { stopId: ring.id, by: me.uid, at: serverTimestamp() });
      ringSent = ring.id; render();
    } catch (e) { alert("끄지 못했어요. 잠시 뒤 다시 눌러 주세요. (" + (e.code || e.message) + ")"); }
  };
  document.getElementById("add").onclick = () => { editing = null; view = "edit"; render(); };
  document.getElementById("cal").onclick = () => { view = "cal"; render(); };
  document.getElementById("shiftBtn").onclick = () => { shiftDraft = null; view = "shift"; render(); };
  document.getElementById("out").onclick = () => signOut(auth);
  document.getElementById("leave").onclick = async () => {
    if (!confirm("연결을 끊으면 더 이상 일정과 상태를 볼 수 없어요. 끊을까요?")) return;
    await updateDoc(doc(db, "families", famId), { members: arrayRemove(me.uid), [`memberNames.${me.uid}`]: deleteField() });
    location.reload();
  };
  bindEvents();
}

function evHtml(e) {
  return `<div class="ev"><div class="row"><div class="ic sm">📅</div><div class="grow"><div class="when">${dayName(fromIso(e.date))} ${timeText(e.time)}</div><div class="t">${esc(e.title)}</div>
    ${e.place ? `<div class="muted">${esc(e.place)}</div>` : ""}</div>
    <div style="text-align:right"><button class="small" data-edit="${esc(e.id)}">고치기</button></div></div></div>`;
}

function bindEvents() {
  document.querySelectorAll("[data-edit]").forEach(b => b.onclick = () => { editing = events.find(e => e.id === b.dataset.edit) || null; view = "edit"; render(); });
}

let rangeDraft = null;
function renderCal() {
  const t = today();
  if (!calMonth) { const [y, m] = ymd(t); calMonth = [y, m]; }
  const [y, m] = calMonth;
  const first = Math.floor(Date.UTC(y, m - 1, 1) / 864e5), next = Math.floor(Date.UTC(m === 12 ? y + 1 : y, m === 12 ? 0 : m, 1) / 864e5);
  let cells = DOW.map(d => `<div class="h">${d}</div>`).join("") + "<div></div>".repeat(dowOf(first));
  for (let d = first; d < next; d++) {
    const evs = events.filter(e => e.date === iso(d));
    const sl = shiftLabel(shift, d), chg = !!(shift.over || {})[String(d)];
    const bg = shift.pat ? (isWork(shift, d) ? "#EEF4EC" : "#F3EFE3") : (d === t ? "#F3EFE3" : "transparent");
    cells += `<div data-day="${d}" class="${d === selDay ? "sel" : ""}" style="background:${bg};${chg ? "box-shadow:inset 0 0 0 2px #E86A5A" : ""}">${d - first + 1}${chg ? "★" : ""}${sl ? `<span style="display:block;font-size:12px;color:${chg ? "#E86A5A" : isWork(shift, d) ? "#4A7A5E" : "#B0873A"}">${sl}</span>` : ""}${evs.length ? `<span class="tag">${esc(evs[0].title.slice(0, 4))}${evs.length > 1 ? "+" : ""}</span>` : ""}</div>`;
  }
  const dayEvs = events.filter(e => e.date === iso(selDay));
  const chgSel = !!(shift.over || {})[String(selDay)], wkSel = shift.pat ? isWork(shift, selDay) : false, future = selDay >= t;
  const stText = !shift.pat ? "" : chgSel ? (wkSel ? "원래 쉬는 날인데 일하는 날로 바꿨어요" : "원래 일하는 날인데 쉬는 날로 바꿨어요") : (wkSel ? "근무하는 날이에요" : "쉬는 날이에요");
  if (!rangeDraft) rangeDraft = { a: Math.max(selDay, t), b: Math.max(selDay, t) + 2, mode: 0 };
  $app.innerHTML = `
    <button class="back" id="back">‹ 돌아가기</button>
    <div class="row"><h1 class="grow">${y}년 ${m}월</h1><button class="nav" id="prev">‹</button><button class="nav" id="next">›</button></div>
    <div class="row"><button class="primary grow" id="addTop">+ 일정 넣기</button><button class="outline grow" id="shiftTop">근무 패턴</button></div>
    <div class="cal">${cells}</div>
    <p class="muted">날짜를 누르면 그날 쉬기·일하기, 일정 넣기를 바로 할 수 있어요.${shift.pat ? " ★ = 바꾼 날" : ""}</p>
    <div id="dayPanel" class="ev panel">
      <h2 style="margin-top:0">${dayName(selDay)}</h2>
      ${shift.pat ? `<p style="font-weight:700;color:${chgSel ? "#E86A5A" : wkSel ? "#4A7A5E" : "#B0873A"}">${stText}</p>
        ${future ? `<div class="row"><button class="grow ${wkSel ? "primary" : ""}" id="dayW">${wkSel ? "✓ 일하는 날" : "일하는 날로"}</button><button class="grow ${!wkSel ? "ok" : ""}" id="dayO">${!wkSel ? "✓ 쉬는 날" : "쉬는 날로"}</button></div>
        ${chgSel ? `<button class="full" id="dayBack" style="margin-top:8px">원래대로 (${baseWork(shift, selDay) ? "일하는 날" : "쉬는 날"})</button>` : ""}
        <p class="muted">그날만 바뀌어요. 근무 순서는 밀리지 않고, '근무하는 날만' 모닝콜도 따라가요.</p>` : ""}`
        : `<button class="small" id="shiftSet">근무 패턴 정하기 ›</button>`}
      ${future ? `<button class="primary full" id="add" style="margin-top:8px">+ 이날 일정 넣기</button>` : ""}
      ${dayEvs.length ? dayEvs.map(evHtml).join("") : `<p class="muted">이날 일정: 없어요</p>`}
    </div>
    ${shift.pat ? `<h2>여러 날 바꾸기 (휴가)</h2>
      <div class="row"><label class="grow">시작하는 날<input type="date" id="ra" value="${iso(rangeDraft.a)}"></label><label class="grow">끝나는 날<input type="date" id="rb" value="${iso(rangeDraft.b)}"></label></div>
      <div class="row">${["모두 쉬어요 (휴가)", "모두 일해요", "원래대로"].map((n, i) => `<button class="small grow ${rangeDraft.mode === i ? "primary" : ""}" data-rm="${i}">${n}</button>`).join("")}</div>
      <button class="ok full" id="rsave" style="margin-top:8px">${rangeDraft.b - rangeDraft.a + 1}일 저장하기</button>` : ""}`;
  document.getElementById("back").onclick = () => { view = "home"; rangeDraft = null; render(); };
  document.getElementById("prev").onclick = () => { calMonth = m === 1 ? [y - 1, 12] : [y, m - 1]; render(); };
  document.getElementById("next").onclick = () => { calMonth = m === 12 ? [y + 1, 1] : [y, m + 1]; render(); };
  document.getElementById("addTop").onclick = () => { editing = { date: iso(Math.max(selDay, t)) }; view = "edit"; render(); };
  const goShift = () => { shiftDraft = null; view = "shift"; render(); };
  document.getElementById("shiftTop").onclick = goShift;
  const ss = document.getElementById("shiftSet"); if (ss) ss.onclick = goShift;
  const ad = document.getElementById("add"); if (ad) ad.onclick = () => { editing = { date: iso(selDay) }; view = "edit"; render(); };
  const setW = w => setDayOverride(selDay, w === baseWork(shift, selDay) ? null : w);
  const dw = document.getElementById("dayW"), dof = document.getElementById("dayO"), db2 = document.getElementById("dayBack");
  if (dw) dw.onclick = () => setW(true);
  if (dof) dof.onclick = () => setW(false);
  if (db2) db2.onclick = () => setDayOverride(selDay, null);
  const ra = document.getElementById("ra"), rb = document.getElementById("rb");
  if (ra) ra.onchange = e => { if (e.target.value) { rangeDraft.a = fromIso(e.target.value); if (rangeDraft.b < rangeDraft.a) rangeDraft.b = rangeDraft.a; render(); } };
  if (rb) rb.onchange = e => { if (e.target.value) { rangeDraft.b = fromIso(e.target.value); if (rangeDraft.b < rangeDraft.a) rangeDraft.a = rangeDraft.b; render(); } };
  document.querySelectorAll("[data-rm]").forEach(b => b.onclick = () => { rangeDraft.mode = Number(b.dataset.rm); render(); });
  const rs = document.getElementById("rsave");
  if (rs) rs.onclick = async () => {
    if (rangeDraft.b - rangeDraft.a > 61) { alert("두 달까지만 한 번에 바꿀 수 있어요."); return; }
    await setRangeOverride(rangeDraft.a, rangeDraft.b, rangeDraft.mode === 2 ? null : rangeDraft.mode === 1); rangeDraft = null;
  };
  document.querySelectorAll("[data-day]").forEach(c => c.onclick = () => { selDay = Number(c.dataset.day); rangeDraft = null; render();
    const p = document.getElementById("dayPanel"); if (p) p.scrollIntoView({ behavior: "smooth", block: "start" }); });
  bindEvents();
}

function renderEdit() {
  const e = editing || {};
  const isNew = !e.id;
  const ck = (k, def) => (e[k] ?? def) ? "checked" : "";
  $app.innerHTML = `
    <button class="back" id="back0">‹ 돌아가기</button>
    <h1>${isNew ? "일정 넣기" : "일정 고치기"}</h1>
    <label>무엇</label><input id="title" maxlength="40" placeholder="예: 서울내과 정기 검진" value="${esc(e.title)}">
    <label>날짜</label><input id="date" type="date" value="${esc(e.date || iso(today() + 1))}">
    <label>시간 (없으면 비워 두세요)</label><input id="time" type="time" value="${esc(e.time)}">
    <label>장소</label><input id="place" maxlength="60" value="${esc(e.place)}">
    <label>챙길 것</label><input id="bring" maxlength="60" placeholder="예: 신분증, 아침 굶고 가기" value="${esc(e.bring)}">
    <label>같이 가는 사람</label><input id="companion" maxlength="20" placeholder="예: 큰아들" value="${esc(e.companion)}">
    <h2>어르신께 알려 드릴 때</h2>
    <label class="check"><input type="checkbox" id="remEve" ${ck("remEve", true)}>전날 저녁 7시</label>
    <label class="check"><input type="checkbox" id="remMorning" ${ck("remMorning", true)}>당일 아침 8시 (오전 10시 이후 일정)</label>
    <label class="check"><input type="checkbox" id="rem2h" ${ck("rem2h", true)}>2시간 전</label>
    <label class="check"><input type="checkbox" id="famSms" ${ck("famSms", false)}>전날 저녁 가족 모두에게 문자</label>
    <p class="muted">어르신 폰에는 30분 안에 나타나요. 급한 일은 전화가 좋아요.</p>
    <button class="primary full big" id="save">${isNew ? "저장하고 어르신 폰에 보내기" : "고친 내용 저장"}</button>
    <p id="msg" class="bad"></p>
    <div class="row" style="margin-top:12px">${isNew ? "" : `<button class="danger grow" id="del">이 일정 지우기</button>`}<button class="outline grow" id="cancel">취소</button></div>`;
  const v = id => document.getElementById(id).value.trim();
  const c = id => document.getElementById(id).checked;
  document.getElementById("cancel").onclick = () => { view = "home"; render(); };
  document.getElementById("back0").onclick = () => { view = "home"; render(); };
  document.getElementById("save").onclick = async () => {
    const data = { title: v("title"), date: v("date"), time: v("time"), place: v("place"), bring: v("bring"), companion: v("companion"),
      remEve: c("remEve"), remMorning: c("remMorning"), rem2h: c("rem2h"), famSms: c("famSms"), updatedAt: serverTimestamp(), updatedBy: me.uid };
    if (!data.title || !data.date) { document.getElementById("msg").textContent = "무엇과 날짜는 꼭 넣어 주세요."; return; }
    try {
      if (isNew) await addDoc(collection(db, "families", famId, "events"), { ...data, createdBy: me.uid });
      else {
        await updateDoc(doc(db, "families", famId, "events", e.id), data);
      }
      view = "home"; render();
    } catch (err) { document.getElementById("msg").textContent = "저장하지 못했어요. (" + (err.code || err.message) + ")"; }
  };
  if (!isNew) document.getElementById("del").onclick = async () => {
    if (!confirm("이 일정을 지울까요? 어르신 폰에서도 사라져요.")) return;
    await deleteDoc(doc(db, "families", famId, "events", e.id));
    view = "home"; render();
  };
}

// ---------- 근무 패턴 화면 ----------
let shiftDraft = null;
function renderShift() {
  if (!shiftDraft) shiftDraft = { pat: shift.pat || "WWO", start: shift.pat ? shift.start : today(), over: { ...(shift.over || {}) } };
  const d = shiftDraft, t = today();
  const custom = !PRESETS.some(p => p[0] === d.pat);
  const overs = Object.entries(d.over || {}).map(([k, v]) => [Number(k), v]).filter(([k]) => k >= t - 7).sort((a, b) => a[0] - b[0]);
  const preview = [...Array(14)].map((_, i) => { const x = t + i, w = isWork(d, x), chg = !!(d.over || {})[String(x)];
    return `<div style="background:${w ? "#4A7A5E" : "#F3EFE3"};color:${w ? "#fff" : chg ? "#E86A5A" : "#B0873A"};border-radius:12px;padding:6px 0;text-align:center;font-size:13px;font-weight:700">${ymd(x)[2]}<br>${DOW[dowOf(x)]}<br>${shiftLabel(d, x)}</div>`; }).join("");
  $app.innerHTML = `
    <button class="back" id="back">‹ 돌아가기</button>
    <h1>${esc(seniorName())} 근무 패턴</h1>
    <h2>반복</h2>
    <div class="cards">${PRESETS.map(([p, n]) => `<button class="${d.pat === p ? "primary" : ""}" data-p="${p}">${n}</button>`).join("")}<button class="${custom ? "primary" : ""}" data-p="custom">직접 만들기</button></div>
    ${custom ? `<p class="muted">한 바퀴 ${d.pat.length}일 · 칸을 누르면 근무와 휴무가 바뀌어요</p>
      <div style="display:grid;grid-template-columns:repeat(${d.pat.length},1fr);gap:3px">${[...d.pat].map((c, i) => `<button class="small ${c === "W" ? "primary" : ""}" data-i="${i}">${i + 1}<br>${c === "W" ? "근무" : "휴무"}</button>`).join("")}</div>
      <div class="row" style="margin-top:8px"><button class="small" id="minus">하루 빼기</button><button class="small" id="plus">하루 더하기</button></div>` : ""}
    <h2>첫 근무일은 언제예요?</h2>
    <div class="row"><button class="small grow ${d.start === t ? "primary" : ""}" id="sToday">오늘</button><button class="small grow ${d.start === t + 1 ? "primary" : ""}" id="sTom">내일</button><input type="date" id="start" class="grow" style="width:auto" value="${iso(d.start)}"></div>
    <div class="ev panel"><b>${dayName(d.start)}부터</b><br>${[...Array(6)].map((_, i) => { const x = d.start + i; return `${ymd(x)[1]}/${ymd(x)[2]}(${DOW[dowOf(x)]}) ${baseWork(d, x) ? "근무" : "휴무"}`; }).join(" · ")} …</div>
    <h2>바꾼 날 (휴가·대근)</h2>
    ${overs.length ? overs.map(([k, v]) => `<div class="ev row"><div class="grow"><b>${dayName(k)}</b> <span class="warn">${v === "O" ? "근무 → 휴가" : "휴무 → 근무"}</span></div><button class="small danger" data-del="${k}">지우기</button></div>`).join("") : `<p class="muted">없어요</p>`}
    <div class="row"><input type="date" id="odate" class="grow" style="width:auto"><button class="small" id="oadd">이날 바꾸기</button></div>
    <h2>2주 미리 보기</h2>
    <div style="display:grid;grid-template-columns:repeat(7,1fr);gap:4px">${preview}</div>
    <button class="primary full big" id="save" style="margin-top:16px">저장하고 어르신 폰에 보내기</button>
    ${shift.pat ? `<button class="danger full" id="clear" style="margin-top:8px">근무 패턴 지우기</button>` : ""}
    <p class="muted">어르신 폰의 '근무하는 날만' 모닝콜이 이 패턴을 따라요. 폰에는 30분 안에 반영돼요.</p>
    <p id="msg" class="bad"></p>`;
  document.getElementById("back").onclick = () => { shiftDraft = null; view = "home"; render(); };
  document.querySelectorAll("[data-p]").forEach(b => b.onclick = () => { d.pat = b.dataset.p === "custom" ? (custom ? d.pat : "WWOO") : b.dataset.p; render(); });
  document.querySelectorAll("[data-i]").forEach(b => b.onclick = () => { const a = [...d.pat]; const i = Number(b.dataset.i); a[i] = a[i] === "W" ? "O" : "W"; d.pat = a.join(""); render(); });
  const mi = document.getElementById("minus"), pl = document.getElementById("plus");
  if (mi) mi.onclick = () => { if (d.pat.length > 2) { d.pat = d.pat.slice(0, -1); render(); } };
  if (pl) pl.onclick = () => { if (d.pat.length < 14) { d.pat += "O"; render(); } };
  document.getElementById("sToday").onclick = () => { d.start = t; render(); };
  document.getElementById("sTom").onclick = () => { d.start = t + 1; render(); };
  document.getElementById("start").onchange = e => { if (e.target.value) { d.start = fromIso(e.target.value); render(); } };
  document.querySelectorAll("[data-del]").forEach(b => b.onclick = () => { delete d.over[b.dataset.del]; render(); });
  document.getElementById("oadd").onclick = () => {
    const v = document.getElementById("odate").value; if (!v) return;
    const x = fromIso(v); if (d.over[String(x)]) delete d.over[String(x)]; else d.over[String(x)] = baseWork(d, x) ? "O" : "W"; render();
  };
  document.getElementById("save").onclick = async () => {
    if (!d.pat.includes("W")) { document.getElementById("msg").textContent = "근무하는 날을 하루 이상 넣어 주세요."; return; }
    try { await saveShift(d); shiftDraft = null; view = "home"; render(); }
    catch (e) { document.getElementById("msg").textContent = "저장하지 못했어요. (" + (e.code || e.message) + ")"; }
  };
  const cl = document.getElementById("clear");
  if (cl) cl.onclick = async () => { if (!confirm("근무 패턴을 지울까요? '근무하는 날만' 모닝콜이 울리지 않게 돼요.")) return; await saveShift({ pat: "", start: 0, over: {} }); shiftDraft = null; view = "home"; render(); };
}
