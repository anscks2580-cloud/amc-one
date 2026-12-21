import { initializeApp, deleteApp } from "https://www.gstatic.com/firebasejs/10.14.1/firebase-app.js";
import { getAuth, onAuthStateChanged, signInWithEmailAndPassword, signOut, createUserWithEmailAndPassword,
  updatePassword, reauthenticateWithCredential, EmailAuthProvider, initializeAuth, inMemoryPersistence,
  setPersistence, browserLocalPersistence, browserSessionPersistence }
  from "https://www.gstatic.com/firebasejs/10.14.1/firebase-auth.js";
import { getFirestore, collection, doc, onSnapshot, addDoc, updateDoc, getDoc, getDocs, writeBatch, runTransaction,
  query, where, setDoc, deleteDoc, serverTimestamp, deleteField, increment } from "https://www.gstatic.com/firebasejs/10.14.1/firebase-firestore.js";
import { firebaseConfig } from "./firebase-config.js?v=6";

/* ───────── 공통 도구 ───────── */
const LIVE_PROPS = new Set(["value", "checked", "disabled", "selected", "indeterminate"]);
function h(tag, props, ...kids) {
  const el = document.createElement(tag);
  const later = [];
  for (const [k, v] of Object.entries(props || {})) {
    if (v == null || v === false) continue;
    if (LIVE_PROPS.has(k)) later.push([k, v]);
    else if (k === "class") el.className = v;
    else if (k.startsWith("on") && typeof v === "function") el.addEventListener(k.slice(2), v);
    else el.setAttribute(k, v === true ? "" : v);
  }
  for (const c of kids.flat(Infinity)) {
    if (c == null || c === false) continue;
    el.append(c instanceof Node ? c : String(c));
  }
  for (const [k, v] of later) el[k] = v;
  return el;
}
const $app = document.getElementById("app");
new MutationObserver(() => labelTables($app)).observe($app, { childList: true, subtree: true });
const clock = new Intl.DateTimeFormat("ko-KR", { timeZone: "Asia/Seoul", hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23" });
const safeName = s => String(s).replace(/[<>:"/\\|?*]/g, "_");
const compact = t => String(t).normalize("NFKC").replace(/\s+/g, "");
const ROOM_COUNT = 30;
const isTouch = matchMedia("(pointer:coarse)").matches;
let audioCtx;
function beep(kind) {
  try {
    audioCtx ??= new (window.AudioContext || window.webkitAudioContext)();
    if (audioCtx.state === "suspended") audioCtx.resume();
    const tones = { new: [[880, 0, .12], [1320, .13, .12]], duplicate: [[660, 0, .18]], cancelled: [[520, 0, .15]], invalid: [[220, 0, .35]] }[kind] ?? [];
    for (const [freq, at, len] of tones) {
      const o = audioCtx.createOscillator(), g = audioCtx.createGain();
      o.frequency.value = freq; o.type = "sine";
      g.gain.setValueAtTime(.25, audioCtx.currentTime + at);
      g.gain.exponentialRampToValueAtTime(.001, audioCtx.currentTime + at + len);
      o.connect(g).connect(audioCtx.destination);
      o.start(audioCtx.currentTime + at); o.stop(audioCtx.currentTime + at + len + .02);
    }
    if (kind && navigator.vibrate) navigator.vibrate(kind === "invalid" ? [80, 60, 80] : 60);
  } catch { /* 소리 재생 불가 기기 */ }
}
// 휴대폰 화면에서 표를 카드 모양으로 보여 줄 때 쓰는 칸 이름
function labelTables(root) {
  for (const table of root.querySelectorAll("table.tbl")) {
    const heads = Array.from(table.querySelectorAll("thead th"), th => th.textContent.trim());
    for (const tr of table.querySelectorAll("tbody tr"))
      Array.from(tr.children).forEach((td, i) => { if (!td.hasAttribute("data-label")) td.setAttribute("data-label", heads[i] ?? ""); });
  }
}
const DEFAULT_VENUE = "신성중학교";
const USER_DOMAIN = "@amc-one.local";

/* 아이디: 영문 아이디는 그대로, 한글 이름 아이디(AMC 위원)는 이름으로 만든 고정 이메일 */
const normName = s => String(s || "").normalize("NFC").replace(/\s+/g, "");
const isHangulId = id => /[^\x00-\x7f]/.test(id);
async function hexHash(text) {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return Array.from(new Uint8Array(buf), b => b.toString(16).padStart(2, "0")).join("");
}
const staffKey = async name => "s" + (await hexHash("AMC-STAFF|" + normName(name))).slice(0, 24);
async function loginEmail(id) {
  id = String(id || "").trim();
  return isHangulId(id) ? (await staffKey(id)) + USER_DOMAIN : id.toLowerCase() + USER_DOMAIN;
}
/* 짧은 비밀번호(6자 미만, 예: 1234)는 파이어베이스 최소 길이에 맞춰 앞뒤를 덧붙여 씀 (성적·시상 조회 화면과 같은 규칙) */
const authPw = pw => (pw = String(pw || "")).length < 6 ? "amc!" + pw + "#one" : pw;

/* 성적·시상 조회 (안양시학원연합회 AMC 화면, 같은 주소 아래) */
const RESULTS_URL = "../AMC/academy.html?app=1";
const RESULTS_API_KEY = "AIzaSyAfTpiKmQ206792HnbJzaO_S-xhUBrQkFA";
const STAFF_RESULTS_DOMAIN = "@amc-admin.fanmath.co.kr";
let resultsCred = null;   // 이번 로그인 때 입력한 아이디·비밀번호 (메모리에만, 성적 화면 자동 로그인용)
// 성적·시상 조회 쪽 파이어베이스 (학원 원장님 계정이 있는 곳)
const RESULTS_CONFIG = {
  apiKey: RESULTS_API_KEY, authDomain: "fanmath-login.firebaseapp.com", projectId: "fanmath-login",
  appId: "1:100668436841:web:0198e91a89c2588ca0cdf8",
};
// 앱 관리자 → 성적 화면 바로 들어가기 (fanmath-login 서버 함수)
const RESULTS_FN = "https://asia-northeast3-fanmath-login.cloudfunctions.net/appResultsLogin";
// 학원 원장님 계정: 아이디 = 학원 이름 (성적·시상 조회 화면과 같은 규칙)
const academyEmail = async name => "ac" + (await hexHash("AMC-ACADEMY|" + String(name || "").replace(/\s+/g, ""))).slice(0, 24) + "@amc.fanmath.co.kr";
const ACADEMY_KEY_FN = "https://asia-northeast3-fanmath-login.cloudfunctions.net/appAcademyKey";
// 접수 명단의 학원명 ↔ 학원 계정 맞추기: 띄어쓰기·끝의 「학원」을 빼고 비교 (원장계정_앱연결 프로그램과 같은 규칙)
// 이름이 바뀐 학원: 계정·접수 기록은 처음 이름에 그대로 묶어 두고 화면에는 새 이름으로 보임 (성적·시상 조회와 같은 규칙)
const RENAMED = { from: "주선생영수학학원", key: "주선생영수학", to: "지앤탑학원", toKeys: ["지앤탑", "지엔탑"],
  merged: "지엔탑", mergedName: "지엔탑학원" };   // merged: 따로 들어와 있던 같은 학원 (한 학원으로 합침)
const academyKeyOf = s => {
  const k = String(s || "").normalize("NFC").replace(/\s+/g, "").replace(/학원$/, "").toLowerCase();
  return RENAMED.toKeys.includes(k) ? RENAMED.key : k;
};
const academyLabel = s => academyKeyOf(s) === RENAMED.key ? RENAMED.to : s;
const relabelPart = p => p.kind === "학원 접수" && p.location ? { ...p, location: academyLabel(p.location) } : p;
// 로그아웃할 때 성적·시상 화면의 로그인도 같이 지움 (같은 기기를 다른 사람이 쓸 때 대비)
function clearResultsSession() {
  try {
    const req = indexedDB.open("firebaseLocalStorageDb");
    req.onsuccess = () => {
      const idb = req.result;
      try {
        if (idb.objectStoreNames.contains("firebaseLocalStorage"))
          idb.transaction("firebaseLocalStorage", "readwrite").objectStore("firebaseLocalStorage").delete(`firebase:authUser:${RESULTS_API_KEY}:[DEFAULT]`);
      } catch {}
      idb.close();
    };
  } catch {}
}
const AUTO_KEY = "amc.autologin";   // "1" 자동 로그인, "0" 아님 (없으면 예전 버전에서 로그인한 상태)
// 자동 로그인을 고르지 않았으면 앱을 새로 열 때 성적·시상 화면 로그인도 지움
if (localStorage.getItem(AUTO_KEY) !== "1") clearResultsSession();
function logout() { resultsCred = null; clearResultsSession(); return signOut(auth); }


// 안드로이드·아이폰 앱 안에서 열렸는지 (앱에서는 파일을 '공유' 창으로 저장)
const NATIVE = !!window.Capacitor?.isNativePlatform?.();
async function download(blob, filename) {
  if (NATIVE) {
    try {
      const b64 = await new Promise((ok, fail) => {
        const r = new FileReader(); r.onload = () => ok(String(r.result).split(",")[1]); r.onerror = fail; r.readAsDataURL(blob);
      });
      const { uri } = await window.Capacitor.nativePromise("Filesystem", "writeFile", { path: filename, data: b64, directory: "CACHE" });
      await window.Capacitor.nativePromise("Share", "share", { title: filename, files: [uri], dialogTitle: "저장하거나 보낼 곳을 고르세요" });
    } catch (e) {
      if (!/cancel/i.test(String(e?.message ?? e))) { console.error(e); alert("파일을 저장하지 못했습니다. 다시 시도해 주세요."); }
    }
    return;
  }
  const url = URL.createObjectURL(blob);
  const a = h("a", { href: url, download: filename });
  document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60000);
}
let excelPromise;
function loadExcel() {
  excelPromise ??= new Promise((ok, fail) => {
    const s = h("script", { src: "https://cdn.jsdelivr.net/npm/exceljs@4.4.0/dist/exceljs.min.js" });
    s.onload = () => ok(window.ExcelJS); s.onerror = () => { excelPromise = null; fail(Error("엑셀 도구를 불러오지 못했습니다. 인터넷 연결을 확인해 주세요.")); };
    document.head.append(s);
  });
  return excelPromise;
}
async function sha256(buffer) {
  const d = await crypto.subtle.digest("SHA-256", buffer);
  return Array.from(new Uint8Array(d), b => b.toString(16).padStart(2, "0")).join("");
}
function newToken() {
  if (crypto.randomUUID) return crypto.randomUUID();
  const b = crypto.getRandomValues(new Uint8Array(16)); b[6] = b[6] & 15 | 64; b[8] = b[8] & 63 | 128;
  const x = Array.from(b, v => v.toString(16).padStart(2, "0")).join("");
  return `${x.slice(0, 8)}-${x.slice(8, 12)}-${x.slice(12, 16)}-${x.slice(16, 20)}-${x.slice(20)}`;
}
async function commitInChunks(ops) {
  for (let i = 0; i < ops.length; i += 400) {
    const batch = writeBatch(db);
    for (const op of ops.slice(i, i + 400)) op(batch);
    await batch.commit();
  }
}

/* ───────── 학년·엑셀 규칙 (기존 시스템과 동일) ───────── */
function gradeLabel({ school, grade }) {
  const level = String(school).trim().match(/(초등학교|중학교|고등학교|초|중|고)$/)?.[0];
  return level && /^\d+학년$/.test(grade) ? level[0] + " " + grade : grade;
}
function gradeOptions(records) {
  return Array.from(new Set(["초 1학년", ...records.map(gradeLabel)])).sort((a, b) => {
    const levels = ["초", "중", "고"];
    return levels.indexOf(a[0]) - levels.indexOf(b[0]) || a.localeCompare(b, "ko", { numeric: true });
  });
}
function numberPrefix(school, grade, date) {
  const m = /^(초|중) ([1-6])학년$/.exec(gradeLabel({ school, grade }));
  if (!m || (m[1] === "중" && Number(m[2]) > 3)) return null;
  return (m[1] === "초" ? "1" : "2") + m[2].padStart(2, "0") + date.slice(2, 4);
}
function cellText(cell) {
  if (cell.value instanceof Date) return cell.value.toISOString().slice(0, 10);
  if (cell.type === 6 && cell.result != null) return String(cell.result instanceof Date ? cell.result.toISOString().slice(0, 10) : cell.result);
  return String(cell.text ?? "").trim();
}
function birthDate(raw) {
  let digits = String(raw).replace(/[./\-\s]/g, "");
  if (/^\d{5,6}$/.test(digits)) digits = "20" + digits.padStart(6, "0");
  const m = /^(\d{4})(\d{2})(\d{2})$/.exec(digits);
  if (!m) return "";
  const date = m.slice(1).join("-");
  const stamp = Date.parse(date);
  return Number.isFinite(stamp) && new Date(stamp).toISOString().startsWith(date) ? date : "";
}
async function openBook(file) {
  if (!/\.xlsx$/i.test(file.name)) throw Error("엑셀 통합 문서(.xlsx)를 선택해 주세요.");
  const ExcelJS = await loadExcel();
  const book = new ExcelJS.Workbook();
  try { await book.xlsx.load(await file.arrayBuffer()); }
  catch { throw Error("엑셀 파일을 열 수 없습니다. .xlsx 형식으로 다시 저장해 주세요."); }
  return book;
}
const HEADINGS = ["학생이름", "성별", "생년월일", "학교명", "학년", "보호자성함", "보호자연락처"];
async function readRoster(file) {
  const book = await openBook(file);
  const rows = [];
  const counts = { "학원 접수": 0, "개인 접수": 0 };
  for (const sheet of book.worksheets.filter(s => s.state === "visible")) {
    if (!sheet.actualRowCount) continue;
    const columns = new Map();
    let header = 0;
    sheet.eachRow((row, index) => {
      if (header) return;
      const found = new Map();
      row.eachCell((cell, i) => found.set(compact(cellText(cell)).replace(/^\d+[.)]/, ""), i));
      if (!HEADINGS.every(k => found.has(k))) return;
      if (found.has("학원명") === found.has("지정접수처")) return;
      header = index;
      found.forEach((i, k) => columns.set(k, i));
    });
    if (!header) throw Error(sheet.name + " 시트의 열 제목을 확인해 주세요. 기존 접수 양식의 학생·보호자 열과 학원명 또는 지정접수처 열이 필요합니다.");
    const academy = columns.has("학원명");
    const kind = academy ? "학원 접수" : "개인 접수";
    sheet.eachRow((row, line) => {
      if (line <= header) return;
      const get = k => cellText(row.getCell(columns.get(k)));
      const location = get(academy ? "학원명" : "지정접수처");
      if (!HEADINGS.some(k => get(k)) && !location) return;
      const [name, sex, rawBirth, school, rawGrade, guardian, rawPhone] = HEADINGS.map(get);
      const birth = birthDate(rawBirth);
      const gender = ({ 남자: "남", 여자: "여" })[sex] ?? sex;
      const grade = compact(rawGrade).replace(/^(초등학교|중학교|고등학교|초등|중등|고등)(?=\d)/, "").replace(/^(\d)$/, "$1학년");
      let digits = rawPhone.replace(/[\s()-]/g, "");
      if (/^10\d{8}$/.test(digits)) digits = "0" + digits;
      const phone = digits.replace(/^(01\d)(\d{3,4})(\d{4})$/, "$1-$2-$3");
      const problems = [];
      if (!name) problems.push("학생이름 누락");
      if (!["남", "여"].includes(gender)) problems.push("성별 확인");
      if (!birth) problems.push("생년월일 확인");
      if (!school || !grade) problems.push("학교명·학년 확인");
      if (!guardian) problems.push("보호자 성함 누락");
      if (!/^0\d{8,10}$/.test(digits)) problems.push("연락처 확인");
      if (academy && !location) problems.push("학원명 누락");
      rows.push({ source: sheet.id + ":" + line, sheet: sheet.name, line, name, gender, birth: birth || rawBirth,
        school, grade, guardian, phone, location, kind, sequence: ++counts[kind], problems, imported: false, duplicate: false });
    });
  }
  if (!rows.length) throw Error("등록할 학생 행이 없습니다.");
  return rows;
}
async function readScoreLines(file) {
  const book = await openBook(file);
  const lines = [];
  for (const sheet of book.worksheets.filter(s => s.state === "visible" && s.actualRowCount)) {
    let columns;
    sheet.eachRow((row, line) => {
      if (!columns) {
        const found = {};
        row.eachCell((cell, i) => {
          const label = cellText(cell).replace(/\s+/g, "");
          if (["이름", "학생명", "학생이름", "성명"].includes(label)) found.name = i;
          if (label === "수험번호") found.number = i;
          if (label === "생년월일") found.birth = i;
          if (["점수", "총점"].includes(label)) found.points = i;
          if (["시상내역", "수상내역", "시상", "상명"].includes(label)) found.award = i;
        });
        if ((found.name || found.number) && found.points && found.award) columns = found;
        return;
      }
      const get = k => columns[k] ? cellText(row.getCell(columns[k])).trim() : "";
      const points = get("points"), award = get("award");
      if (points || award) lines.push({ sheet: sheet.name, line, number: get("number"), name: get("name"), birth: get("birth"), points, award });
    });
    if (!columns) throw Error(sheet.name + " 시트에 학생이름 또는 수험번호, 점수, 시상내역 열이 필요합니다.");
  }
  if (!lines.length) throw Error("입력된 점수나 시상내역이 없습니다.");
  return lines;
}

/* ───────── 파이어베이스 ───────── */
const configured = firebaseConfig.projectId && !String(firebaseConfig.apiKey).startsWith("여기에");
let fb, auth, db;
if (configured) { fb = initializeApp(firebaseConfig); auth = getAuth(fb); db = getFirestore(fb); }

const S = {
  user: null, role: null, me: null, authReady: false,
  comps: [], compsReady: false, compId: localStorage.getItem("amc.comp") || "",
  parts: [], partsReady: false,
};
let unsubComps = null, unsubParts = null;
const isManager = () => S.role === "admin" || S.role === "demo";
const comp = () => S.comps.find(c => c.id === S.compId) || S.comps[0] || null;
const partsCol = cid => collection(db, "competitions", cid, "participants");

function watchComps() {
  unsubComps?.(); unsubComps = null;
  if (!S.role) return;
  if (isFamily()) {   // 학생·학부모: 자기 대회 하나만
    if (!S.me?.compId) { S.comps = []; S.compsReady = true; return refresh(); }
    unsubComps = onSnapshot(doc(db, "competitions", S.me.compId), d => {
      S.comps = d.exists() ? [{ id: d.id, ...d.data() }] : []; S.compId = S.me.compId; S.compsReady = true;
      watchParts(); refresh();
    }, err => { console.error(err); S.compsReady = true; refresh(); });
    return;
  }
  const compQuery = S.role === "demo" ? query(collection(db, "competitions"), where("demo", "==", true)) : collection(db, "competitions");
  unsubComps = onSnapshot(compQuery, snap => {
    S.comps = snap.docs.map(d => ({ id: d.id, ...d.data() })).filter(c => !isAcademy() || (S.me?.compId ? c.id === S.me.compId : !c.demo))   // 원장님: 실제 대회만 (테스트 계정은 정해 둔 대회만)
      .sort((a, b) => b.date.localeCompare(a.date) || String(b.createdAt?.seconds ?? 0).localeCompare(String(a.createdAt?.seconds ?? 0)));
    S.compsReady = true;
    watchParts();
    refresh();
  }, err => { console.error(err); S.compsReady = true; refresh(); });
}
let watchingFor = null;
// 합쳐진 학원 학생을 한 학원으로 옮김 (관리자가 열 때 한 번, 이미 옮겼으면 아무것도 안 함)
let merging = false;
async function mergeParts(docs) {
  const old = docs.filter(d => d.data().academyKey === RENAMED.merged);
  if (!old.length || merging) return;
  merging = true;
  try {
    const b = writeBatch(db);
    old.slice(0, 400).forEach(d => b.update(d.ref, { academyKey: RENAMED.key }));
    await b.commit();
  } catch (e) { console.warn("학원 합치기 실패", e); }
}
function watchParts() {
  const c = comp();
  if (watchingFor === (c?.id ?? null)) return;
  unsubParts?.(); unsubParts = null; watchingFor = c?.id ?? null;
  S.parts = []; S.partsReady = !c;
  if (!c) return;
  if (isFamily()) {   // 학생·학부모: 자기(자녀) 한 명만
    unsubParts = onSnapshot(doc(partsCol(c.id), S.me.partId), d => {
      S.parts = d.exists() ? [relabelPart({ id: d.id, ...d.data() })] : []; S.partsReady = true; refresh();
    }, err => { console.error(err); S.partsReady = true; refresh(); });
    return;
  }
  const partsQuery = isAcademy() ? query(partsCol(c.id), where("academyKey", "==", S.me?.academyKey ?? "-")) : partsCol(c.id);
  unsubParts = onSnapshot(partsQuery, snap => {
    if (S.role === "admin") mergeParts(snap.docs);
    S.parts = snap.docs.map(d => relabelPart({ id: d.id, ...d.data() }))
      .sort((a, b) => a.name.localeCompare(b.name, "ko") || a.id.localeCompare(b.id));
    S.partsReady = true;
    refresh();
  }, err => { console.error(err); S.partsReady = true; refresh(); });
}
function selectComp(id) {
  S.compId = id; localStorage.setItem("amc.comp", id);
  watchParts(); refresh();
}

/* ───────── 화면 전환 ───────── */
// 공용 메뉴: 학원 원장님도 보는 화면 (원장님은 성적·시상에서 자기 학원 학생만 보임)
const COMMON_MENUS = [["info", "대회 안내"], ["awards", "성적·시상 조회"]];
// 관리부 전용 메뉴: 학원 원장님에게는 보이지 않음
const ADMIN_MENUS = [
  ["", "대시보드"], ["competitions", "대회 관리"], ["participants", "참가자 관리"], ["payments", "재료비 관리"], ["ledger", "지출 기록"],
  ["rooms", "고사실 배정"], ["tickets", "수험표 발급"], ["attendance", "QR 입실 관리"], ["scores", "성적·시상 관리"],
  ["reports", "통계 및 결산"], ["meetings", "회의 자료"], ["inquiries", "문의 답변"], ["settings", "환경 설정"], ["view", "운영위원 조회"],
];
// 운영위원 계정 메뉴 (그 밖의 관리 메뉴는 없음)
const STAFF_MENUS = [["attendance", "QR 입실 관리"], ["meetings", "회의 자료"], ["inquiries", "문의 답변"], ["settings", "환경 설정"]];
// 학생·학부모 계정 메뉴
const FAMILY_MENUS = [["ticket", "수험표 확인"], ["ask", "문의하기"], ["settings", "환경 설정"]];
// 학원 원장님 계정 메뉴 (관리부 메뉴는 아예 없음)
const ACADEMY_MENUS = [["awards", "시상 내역 조회"], ["mytickets", "수험표 조회"], ["students", "우리 학원 참가 학생"], ["entry", "입실 현황"], ["info", "대회 안내"]];
const MENUS = [...COMMON_MENUS, ...ADMIN_MENUS, ...ACADEMY_MENUS, ...FAMILY_MENUS];
const ACADEMY_ROUTES = new Set(COMMON_MENUS.map(([k]) => k));
const isAcademy = () => S.role === "academy";
const isStaff = () => S.role === "staff";
const isFamily = () => S.role === "student" || S.role === "parent";
const isDesk = () => S.role === "admin" || isStaff();   // 문의 답변 담당
// 관리자 계정에만 보이는 메뉴 (체험·조회 계정에는 안 보임)
const ADMIN_ONLY = new Set(["meetings"]);
// 체험(심사용) 계정에는 안 보이는 메뉴 — 실제 학생 성적이 있음
const NO_DEMO = new Set(["awards"]);
const route = () => location.hash.replace(/^#\/?/, "").split("?")[0];
let current = null;      // { route, update }
function refresh() { if (current?.update) current.update(); }

function render() {
  current?.destroy?.();
  current = null;
  if (!configured) return mount(setupNotice());
  if (!S.authReady) { $app.replaceChildren(h("p", { class: "loading" }, "불러오는 중…")); return; }
  let r = route();
  if (!S.user || !S.role) return mount(loginView());
  if (isAcademy()) {
    // 학원 원장님: 원장님 메뉴만 (그 밖의 주소는 대회 안내로)
    const av = { info: infoView, students: academyStudentsView, mytickets: ticketsView, entry: academyEntryView, awards: awardsView };
    if (!av[r]) { location.hash = "#/awards"; return; }
    return mount(layout(r, av[r], { menus: ACADEMY_MENUS }));
  }
  if (isStaff()) {
    // 운영위원: QR 입실 관리·회의 자료·문의 답변·환경 설정만
    const sv = { attendance: attendanceView, meetings: meetingsView, inquiries: inquiriesView, settings: settingsView };
    if (!sv[r]) { location.hash = "#/attendance"; return; }
    return mount(layout(r, sv[r], { menus: STAFF_MENUS }));
  }
  if (isFamily()) {
    // 학생·학부모: 수험표 확인·문의하기·환경 설정만
    const fv = { ticket: ticketsView, ask: askView, settings: settingsView };
    if (!fv[r]) { location.hash = "#/ticket"; return; }
    return mount(layout(r, fv[r], { menus: FAMILY_MENUS, noCompBar: true }));
  }
  if (!isManager() && r !== "view" && !ACADEMY_ROUTES.has(r)) { location.hash = "#/view"; return; }
  if (r === "login") { location.hash = isManager() ? "#/" : "#/view"; return; }
  if ((ADMIN_ONLY.has(r) || r === "inquiries") && S.role !== "admin") { location.hash = "#/"; return; }
  if (NO_DEMO.has(r) && S.role === "demo") { location.hash = "#/"; return; }
  const views = { "": dashboardView, competitions: competitionsView, participants: participantsView, payments: paymentsView,
    rooms: roomsView, tickets: ticketsView, attendance: attendanceView, scores: scoresView, reports: reportsView,
    meetings: meetingsView, settings: settingsView, view: viewerView, awards: awardsView, ledger: ledgerView, info: infoView, inquiries: inquiriesView };
  const view = views[r] ?? dashboardView;
  if (r === "view" || (r === "awards" && !isManager())) return mount(view());
  if (r === "info" && !isManager()) { const v = view(); return mount({ ...v, el: h("main", { class: "viewer" }, h("p", {}, backButton("back-inline")), v.el) }); }
  mount(layout(r, view));
}
function mount(v) {
  current = v;
  $app.replaceChildren(v.el);
  v.update?.();
}
// 메뉴: 「공용」(원장님도 보는 화면)과 「관리부 전용」으로 나눠 보여 줌
function menuItems(r, menus, side) {
  const link = ([k, label]) => h("a", { href: "#/" + k, class: k === r ? "on" : "", onclick: () => side.classList.remove("open") }, label);
  const allowed = ([k]) => (!ADMIN_ONLY.has(k) || S.role === "admin") && !(NO_DEMO.has(k) && S.role === "demo");
  if (menus) return menus.map(link);
  return [
    h("p", { class: "grp" }, "공용 · 원장님도 보는 화면"), ...COMMON_MENUS.filter(allowed).map(link),
    h("p", { class: "grp grp-admin" }, "관리부 전용"), ...ADMIN_MENUS.filter(allowed).map(link),
  ];
}
/* 뒤로 가기 (아이폰은 뒤로 가기 단추가 없어서 화면 안에 둠)
   앱 안에서 지나온 화면이 있으면 그 화면으로, 없으면 첫 화면으로 */
const homeRoute = () => isAcademy() ? "awards" : isStaff() ? "attendance" : isFamily() ? "ticket" : isManager() ? "" : "view";
const navStack = [route()];
window.addEventListener("hashchange", () => {
  const r = route();
  if (navStack.length > 1 && navStack[navStack.length - 2] === r) navStack.pop();
  else if (navStack[navStack.length - 1] !== r) navStack.push(r);
  window.scrollTo(0, 0);
});
function goBack() {
  if (navStack.length > 1) history.back();
  else location.hash = "#/" + homeRoute();
}
const backButton = (cls = "") => h("button", { class: "back " + cls, type: "button", "aria-label": "뒤로 가기", onclick: goBack }, "‹");

function layout(r, view, opts = {}) {
  const inner = view();
  const menus = opts.menus || null;      // 정해진 메뉴만 쓰는 계정 (원장님·운영위원·학생·학부모)
  const familyLabel = S.role === "parent" ? "학부모" : "학생";
  const compBox = h("div", { class: "row" });
  const whoText = isAcademy() ? `${S.me?.username ?? ""} 원장님` : isFamily() ? `${S.me?.studentName ?? ""} ${familyLabel}` : S.role === "demo" ? "체험 계정" : S.me?.title ? `${S.me.username} ${S.me.title}` : "관리자";
  const atHome = r === homeRoute();
  const top = h("header", { class: "top" }, h("div", { class: "row" }, atHome ? "" : backButton("back-top"), compBox), h("div", { class: "who" }, whoText));
  const side = h("aside", { class: "side" });
  const curLabel = (MENUS.find(([k]) => k === r) ?? MENUS[0])[1];
  side.append(
    h("div", { class: "brand" },
      atHome ? "" : backButton("back-brand"),
      h("div", { class: "brand-name" }, h("b", {}, "AMC ONE"), h("small", {}, "Anyang Math Competition"), h("small", {}, "경시대회 통합 관리 시스템")),
      h("span", { class: "cur" }, curLabel),
      h("span", { class: "me" }, isAcademy() ? [h("b", {}, S.me?.username ?? ""), h("small", {}, "원장님")]
        : isFamily() ? [h("b", {}, S.me?.studentName ?? ""), h("small", {}, familyLabel)]
        : S.me?.title ? [h("b", {}, S.me.username), h("small", {}, S.me.title)] : whoText),
      h("button", { class: "burger", type: "button", "aria-label": "메뉴", onclick: () => side.classList.toggle("open") }, "☰")),
    h("nav", { class: "menu", "aria-label": "메뉴" }, ...menuItems(r, menus, side)),
    h("button", { class: "out", onclick: logout }, "로그아웃"));
  const el = h("div", { class: "shell" }, side, h("div", { class: "main" }, top, inner.el));
  const update = () => {
    const c = comp();
    compBox.replaceChildren(
      inner.noCompBar || opts.noCompBar ? "" : S.comps.length
        ? h("label", {}, "대회 ", h("select", { class: "sel", value: c?.id, onchange: e => selectComp(e.target.value) },
            S.comps.map(x => h("option", { value: x.id }, `${x.name} (${x.date})`))))
        : S.compsReady ? h("span", { class: "muted" }, "등록된 대회가 없습니다") : "");
    inner.update?.();
  };
  return { el, update, destroy: () => inner.destroy?.() };
}
function needComp(box) {
  if (!S.compsReady) { box.replaceChildren(h("p", { class: "muted" }, "불러오는 중…")); return null; }
  const c = comp();
  if (!c) { box.replaceChildren(h("a", { href: "#/competitions" }, "먼저 대회를 등록해 주세요 →")); return null; }
  if (!S.partsReady) { box.replaceChildren(h("p", { class: "muted" }, "명단을 불러오는 중…")); return null; }
  return c;
}

/* ───────── 설정 전 안내 ───────── */
function setupNotice() {
  return { el: h("div", { class: "login" }, h("h1", {}, "AMC ONE"),
    h("div", { class: "card" }, h("p", {}, "파이어베이스 연결 설정이 아직 없습니다."),
      h("p", { class: "muted small" }, "firebase-config.js 파일에 새 프로젝트 설정값을 넣으면 바로 사용할 수 있습니다."))) };
}

/* ───────── 로그인 · 최초 관리자 ───────── */
function loginView() {
  const box = h("div", { class: "login" });
  const el = h("div", {}, box);
  (async () => {
    let setup = true;
    try { setup = (await getDoc(doc(db, "meta", "setup"))).exists(); } catch { setup = true; }
    if (setup) return showLogin();
    showFirstAdmin();
  })();
  function showLogin() {
    const msg = h("p", { class: "msg red", role: "alert" });
    const id = h("input", { class: "inp", name: "username", autocomplete: "username", required: true });
    const pw = h("input", { class: "inp", type: "password", autocomplete: "current-password", required: true });
    const btn = h("button", { class: "btn" }, "로그인");
    // 자동 로그인: 체크하면 앱을 다시 열어도 로그인 유지, 안 하면 앱을 닫으면 다시 로그인
    const auto = h("input", { type: "checkbox", checked: localStorage.getItem(AUTO_KEY) === "1" });
    box.replaceChildren(h("h1", {}, "AMC ONE 로그인"), h("form", { onsubmit: async e => {
      e.preventDefault(); btn.disabled = true; msg.textContent = "";
      try {
        localStorage.setItem(AUTO_KEY, auto.checked ? "1" : "0");
        await setPersistence(auth, auto.checked ? browserLocalPersistence : browserSessionPersistence);
        const cred = { id: id.value.trim(), pw: pw.value };
        try {
          await signInWithEmailAndPassword(auth, await loginEmail(cred.id), authPw(cred.pw));
          resultsCred = isHangulId(cred.id) ? cred : null;
        } catch (err) {
          // 앱 계정이 아니면 학원 원장님 계정(아이디 = 학원 이름)으로 확인
          if (!isHangulId(cred.id) || err.code === "auth/too-many-requests") throw err;
          const r = await academySignIn(cred);
          if (!r) throw err;
          if (r.error) { msg.textContent = r.error; btn.disabled = false; return; }
        }
      }
      catch (err) {
        msg.textContent = err.code === "auth/too-many-requests" ? "로그인 실패가 반복되었습니다. 잠시 후 다시 시도해 주세요." : "로그인 정보를 확인해 주세요.";
        btn.disabled = false;
      }
    } }, h("label", {}, "아이디", id), h("label", {}, "비밀번호", pw),
      h("label", { class: "auto-login" }, auto, h("span", {}, "자동 로그인")), btn, msg));
  }
  function showFirstAdmin() {
    const msg = h("p", { class: "msg red", role: "alert" });
    const pw = h("input", { class: "inp", type: "password", minlength: 7, autocomplete: "new-password", required: true });
    const pw2 = h("input", { class: "inp", type: "password", minlength: 7, autocomplete: "new-password", required: true });
    const btn = h("button", { class: "btn" }, "관리자 계정 만들기");
    box.replaceChildren(h("h1", {}, "처음 사용 설정"), h("form", { onsubmit: async e => {
      e.preventDefault(); msg.textContent = "";
      if (pw.value !== pw2.value) { msg.textContent = "비밀번호가 서로 다릅니다."; return; }
      if (pw.value.length < 7) { msg.textContent = "비밀번호는 7자 이상으로 정해 주세요."; return; }
      btn.disabled = true;
      S.settingUp = true;
      try {
        localStorage.setItem(AUTO_KEY, "0");
        const cred = await createUserWithEmailAndPassword(auth, "admin" + USER_DOMAIN, pw.value);
        const batch = writeBatch(db);
        batch.set(doc(db, "users", cred.user.uid), { username: "admin", role: "admin" });
        batch.set(doc(db, "meta", "setup"), { at: serverTimestamp() });
        await batch.commit();
        location.reload();
      } catch (err) {
        console.error(err);
        msg.textContent = err.code === "auth/email-already-in-use" ? "이미 관리자 계정이 있습니다. 새로고침 후 로그인해 주세요."
          : err.code === "auth/operation-not-allowed" ? "파이어베이스에서 이메일/비밀번호 로그인을 먼저 켜 주세요." : "만들지 못했습니다. 규칙 배포 여부를 확인해 주세요.";
        S.settingUp = false;
        if (auth.currentUser) signOut(auth);
        btn.disabled = false;
      }
    } }, h("p", { class: "small muted" }, "관리자 아이디는 admin 입니다. 사용할 비밀번호를 정해 주세요."),
      h("label", {}, "비밀번호 (7자 이상)", pw), h("label", {}, "비밀번호 확인", pw2), btn, msg));
  }
  return { el };
}

/* ───────── 대시보드 ───────── */
function dashboardView() {
  const box = h("div", { class: "page" });
  const update = () => {
    const c = needComp(box); if (!c) return;
    const roster = S.parts, total = roster.length;
    const academies = new Set(roster.filter(r => r.kind === "학원 접수" && r.location?.trim()).map(r => r.location.trim())).size;
    const entered = roster.filter(r => r.entered).length;
    const noAward = new Set(["", "-", "—", "없음", "해당없음", "미수상", "수상없음"]);
    const winners = roster.filter(r => !noAward.has(String(r.award ?? "").replace(/\s/g, ""))).length;
    const stats = [["전체 참가자", total + "명", "participants"], ["참가 학원", academies + "개", "participants"],
      ["입실 완료", entered + "명", "attendance"], ["수상자", winners + "명", "scores"]];
    const tasks = [["재료비 입금 확인", roster.filter(r => r.paid).length, "payments"],
      ["고사실 배정", roster.filter(r => r.room != null).length, "rooms"],
      ["수험번호·수험표 발급", roster.filter(r => r.number).length, "tickets"],
      ["입실 확인", entered, "attendance"], ["성적 처리", roster.filter(r => r.score != null).length, "scores"]];
    box.replaceChildren(
      h("section", { class: "hero" }, h("p", {}, "ANYANG MATH COMPETITION"), h("h2", {}, c.name), h("p", {}, `${c.date} · ${c.venue}`)),
      h("h1", {}, "대시보드"),
      h("section", { class: "stats" }, stats.map(([t, v, k]) => h("a", { class: "stat", href: "#/" + k }, h("p", {}, t), h("b", {}, v)))),
      h("section", { class: "card", style: "margin-top:28px" }, h("h2", {}, "대회 운영 현황"),
        tasks.map(([label, n, k]) => {
          const pct = total ? Math.round(n / total * 100) : 0;
          return h("a", { class: "task", href: "#/" + k }, h("div", { class: "t" }, h("span", {}, label), h("span", { class: "muted" }, `${n} / ${total}명 · ${pct}%`)),
            h("div", { class: "bar" }, h("i", { style: `width:${pct}%` })));
        })),
      h("p", { class: "muted small", style: "text-align:center" }, "AMC ONE | 안양시학원연합회 보습협의회", h("br"), "All-in-One Competition Management System"));
  };
  return { el: box, update };
}

/* ───────── 대회 관리 ───────── */
function validDate(d) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(d) || d.startsWith("0000")) return false;
  const t = Date.parse(d);
  return Number.isFinite(t) && new Date(t).toISOString().slice(0, 10) === d;
}
function competitionsView() {
  const list = h("div");
  const msg = h("p", { class: "msg", role: "status" });
  const name = h("input", { class: "inp", maxlength: 120, required: true });
  const date = h("input", { class: "inp", type: "date", required: true });
  const venue = h("input", { class: "inp", maxlength: 120, required: true, value: DEFAULT_VENUE });
  const btn = h("button", { class: "btn" }, "대회 등록");
  const form = h("form", { class: "card", onsubmit: async e => {
    e.preventDefault(); msg.textContent = "";
    const n = name.value.trim(), d = date.value, v = venue.value.trim();
    if (!n || n.length > 120) return msg.textContent = "대회명을 1~120자로 입력해 주세요.";
    if (!validDate(d)) return msg.textContent = "개최일을 확인해 주세요.";
    if (!v) return msg.textContent = "고사장 이름을 1~120자로 입력해 주세요.";
    if (S.comps.some(c => c.name === n && c.date === d)) return msg.textContent = "같은 이름과 개최일의 대회가 이미 있습니다.";
    btn.disabled = true;
    try {
      const ref = await addDoc(collection(db, "competitions"), { name: n, date: d, venue: v, createdAt: serverTimestamp(), ...(S.role === "demo" ? { demo: true } : {}) });
      name.value = ""; date.value = ""; msg.textContent = "대회를 등록했습니다.";
      selectComp(ref.id);
    } catch { msg.textContent = "저장하지 못했습니다. 다시 시도해 주세요."; }
    btn.disabled = false;
  } }, h("h2", {}, "새 대회 등록"),
    h("div", { class: "grid2" }, h("label", {}, "대회명", name), h("label", {}, "개최일", date), h("label", {}, "고사장", venue)), btn, msg);
  const el = h("div", { class: "page" }, h("h1", {}, "대회 관리"), form, h("section", { class: "card" }, h("h2", {}, "등록된 대회"), list));
  const editor = (label, type, value, save) => {
    const m = h("span", { class: "small", role: "status" });
    const inp = h("input", { class: "inp", type, value, required: true, maxlength: 120 });
    return h("details", {}, h("summary", { class: "blue small", style: "cursor:pointer" }, label + " 수정"),
      h("form", { class: "row", style: "margin-top:8px", onsubmit: async e => {
        e.preventDefault(); m.textContent = "";
        const r = await save(inp.value.trim()); if (r) m.textContent = r;
      } }, inp, h("button", { class: "btn" }, "저장"), m));
  };
  const update = () => {
    if (!S.compsReady) return list.replaceChildren(h("p", { class: "muted" }, "목록을 불러오는 중…"));
    if (!S.comps.length) return list.replaceChildren(h("p", { class: "muted", style: "text-align:center;padding:40px" }, "등록된 대회가 없습니다."));
    list.replaceChildren(h("ul", { style: "list-style:none;padding:0;margin:0" }, S.comps.map(c =>
      h("li", { class: "row", style: "justify-content:space-between;border-bottom:1px solid #e2e8f0;padding:12px 0" },
        h("strong", {}, c.name), h("time", {}, c.date),
        editor("날짜", "date", c.date, async d => {
          if (!validDate(d)) return "개최일을 확인해 주세요.";
          if (S.comps.some(x => x.id !== c.id && x.name === c.name && x.date === d)) return "같은 이름과 날짜의 대회가 있습니다.";
          try { await updateDoc(doc(db, "competitions", c.id), { date: d }); } catch { return "저장하지 못했습니다."; }
        }),
        h("span", {}, "고사장 · " + c.venue),
        editor("고사장", "text", c.venue, async v => {
          if (!v) return "고사장 이름을 입력해 주세요.";
          try { await updateDoc(doc(db, "competitions", c.id), { venue: v }); } catch { return "저장하지 못했습니다."; }
        }),
        // 참가자가 한 명도 없는 대회만 지울 수 있음 (잘못 만든 대회 정리용)
        S.role === "admin" ? h("button", { class: "btn", style: "color:#b91c1c", onclick: async e => {
          const b = e.target; b.disabled = true;
          try {
            const n = (await getDocs(partsCol(c.id))).size;
            if (n) alert(`참가자가 ${n}명 있는 대회는 지울 수 없습니다. 참가자를 먼저 정리해 주세요.`);
            else if (confirm(`「${c.name}」 (${c.date}) 대회를 지울까요?\n참가자가 없는 빈 대회입니다. 지우면 되돌릴 수 없습니다.`)) await deleteDoc(doc(db, "competitions", c.id));
          } catch { alert("지우지 못했습니다."); }
          b.disabled = false;
        } }, "빈 대회 삭제") : ""))));
  };
  return { el, update, noCompBar: true };
}

/* ───────── 참가자 표 (참가자·재료비·성적 공용) ───────── */
const FIELDS = [["name", "학생이름"], ["gender", "성별"], ["birth", "생년월일"], ["school", "학교명"], ["grade", "학년"],
  ["guardian", "보호자 성함"], ["phone", "보호자 연락처"], ["kind", "접수 구분"], ["location", "학원명 / 지정접수처"]];
const cells = row => FIELDS.map(([k]) => h("td", {}, row[k] || (k === "location" && row.kind === "개인 접수" ? "접수처 미기재" : "—")));
function gradeSelect(records, value, onChange) {
  return h("label", {}, "학년 ", h("select", { class: "sel", "aria-label": "학년", onchange: e => onChange(e.target.value), value },
    h("option", { value: "" }, "전체"), gradeOptions(records).map(g => h("option", {}, g))));
}
function filteredRoster(mode) {   // mode: delete | payment | results
  const st = { kind: "", place: "", grade: "" };
  const el = h("div");
  let records = [];
  function draw() {
    const byKind = records.filter(r => !st.kind || r.kind === st.kind);
    const places = Array.from(new Set(byKind.map(r => r.location || "접수처 미기재"))).sort();
    if (st.place && !places.includes(st.place)) st.place = "";
    const rows = byKind.filter(r => (!st.place || (r.location || "접수처 미기재") === st.place) && (!st.grade || gradeLabel(r) === st.grade));
    const lastCol = mode === "results" ? [h("th", {}, "점수"), h("th", {}, "시상내역")] : h("th", { class: mode === "payment" ? "c" : "" }, mode === "payment" ? "입금 확인" : "참가 취소");
    el.replaceChildren(
      h("div", { class: "row", style: "margin:14px 0" },
        h("label", {}, "접수 구분 ", h("select", { class: "sel", value: st.kind, onchange: e => { st.kind = e.target.value; st.place = ""; draw(); } },
          h("option", { value: "" }, "전체"), h("option", {}, "학원 접수"), h("option", {}, "개인 접수"))),
        h("label", {}, "학원 / 지정접수처 ", h("select", { class: "sel", value: st.place, onchange: e => { st.place = e.target.value; draw(); } },
          h("option", { value: "" }, "전체"), places.map(p => h("option", {}, p)))),
        gradeSelect(records, st.grade, g => { st.grade = g; draw(); })),
      rows.length ? h("div", { class: "tbl-wrap" }, h("table", { class: "tbl" },
        h("thead", {}, h("tr", {}, h("th", {}, "순번"), FIELDS.map(([, l]) => h("th", {}, l)), lastCol)),
        h("tbody", {}, rows.map((r, i) => h("tr", {}, h("td", {}, i + 1), cells(r), control(r))))))
        : h("p", { class: "muted" }, records.length ? "조건에 맞는 참가자가 없습니다." : "등록된 참가자가 없습니다."));
  }
  function control(r) {
    if (mode === "results") return [h("td", {}, r.score ?? "—"), h("td", {}, r.award || "—")];
    const c = comp();
    if (mode === "payment") return h("td", { class: "c" }, h("input", { type: "checkbox", "aria-label": r.name + " 입금 확인", checked: !!r.paid,
      style: "width:20px;height:20px;accent-color:#1d4ed8", onchange: async e => {
        e.target.disabled = true;
        try { await updateDoc(doc(partsCol(c.id), r.id), { paid: e.target.checked }); }
        catch { alert("저장하지 못했습니다. 다시 시도해 주세요."); e.target.checked = !e.target.checked; }
        e.target.disabled = false;
      } }));
    return h("td", {}, h("button", { class: "btn-sm red", onclick: async e => {
      if (!confirm(`${r.name} (${r.school}, ${r.birth}) 학생을 이 대회에서 삭제할까요?`)) return;
      e.target.disabled = true;
      try { await deleteDoc(doc(partsCol(c.id), r.id)); } catch { alert("삭제하지 못했습니다."); e.target.disabled = false; }
    } }, "삭제"));
  }
  return { el, set(list) { records = list; draw(); } };
}

/* ───────── 참가자 관리 ───────── */
function templateLink(href, name, label) {
  return h("a", { class: "btn-line", href, download: name, onclick: async e => {
    if (!NATIVE) return;
    e.preventDefault();
    try { await download(await (await fetch(href)).blob(), name); } catch { alert("양식을 내려받지 못했습니다."); }
  } }, label);
}
function participantsView() {
  const st = { file: null, rows: [], hash: "", selected: new Set(), busy: false, msg: "" };
  const roster = filteredRoster("delete");
  const upload = h("section", { class: "card" });
  const listCard = h("section", { class: "card" });
  const body = h("div");
  const el = h("div", { class: "page" }, h("h1", {}, "참가자 관리"),
    h("section", { class: "card" }, h("h2", {}, "엑셀 양식 다운로드"), h("div", { class: "row" },
      templateLink("templates/academy.xlsx", "AMC ONE 학원 접수 양식.xlsx", "학원 접수 양식 다운로드"),
      templateLink("templates/individual.xlsx", "AMC ONE 개인 접수 양식.xlsx", "개인 접수 양식 다운로드"))),
    body);
  const fileInput = h("input", { type: "file", accept: ".xlsx", style: "display:block;margin:12px 0", onchange: e => {
    st.file = e.target.files?.[0] ?? null; st.rows = []; st.msg = ""; drawUpload();
  } });
  const key = r => compact(r.name) + "|" + r.birth;
  function markRows() {
    const saved = new Set(S.parts.filter(p => p.fileHash === st.hash).map(p => p.source));
    const ids = new Set(S.parts.map(key));
    const counts = new Map();
    for (const r of st.rows) counts.set(key(r), (counts.get(key(r)) ?? 0) + 1);
    for (const r of st.rows) { r.imported = saved.has(r.source); r.duplicate = ids.has(key(r)) || counts.get(key(r)) > 1; }
  }
  async function preview() {
    st.busy = true; st.msg = ""; drawUpload();
    try {
      const buf = await st.file.arrayBuffer();
      st.hash = await sha256(buf);
      st.rows = await readRoster(st.file);
      markRows();
      st.selected = new Set(st.rows.filter(r => !r.problems.length && !r.imported && !r.duplicate).map(r => r.source));
    } catch (e) { st.msg = e.message || "파일을 처리하지 못했습니다."; st.rows = []; }
    st.busy = false; drawUpload();
  }
  async function save() {
    const c = comp(); if (!c) return;
    markRows();
    const chosen = st.rows.filter(r => st.selected.has(r.source) && !r.imported);
    if (chosen.some(r => r.problems.length)) { st.msg = "확인이 필요한 행이 있습니다. 미리보기를 다시 확인해 주세요."; return drawUpload(); }
    st.busy = true; drawUpload();
    try {
      await commitInChunks(chosen.map(r => b => b.set(doc(partsCol(c.id)), {
        fileHash: st.hash, source: r.source, name: r.name, gender: r.gender, birth: r.birth, school: r.school, grade: r.grade,
        guardian: r.guardian, phone: r.phone, kind: r.kind, location: r.location, academyKey: academyKeyOf(r.location),
        paid: false, room: null, number: null, token: null, entered: null, method: null, score: null, award: "",
      })));
      st.msg = chosen.length + "명을 등록했습니다."; st.rows = []; st.file = null; fileInput.value = "";
    } catch (e) { console.error(e); st.msg = "저장하지 못했습니다. 다시 시도해 주세요."; }
    st.busy = false; drawUpload();
  }
  function drawUpload() {
    fileInput.disabled = st.busy;
    const kids = [h("h2", {}, "엑셀로 접수"), h("label", { class: "small" }, "학원 또는 개인 접수 명단 (.xlsx)", fileInput),
      h("button", { class: "btn", disabled: !st.file || st.busy, onclick: preview }, "미리보기")];
    if (st.rows.length) kids.push(h("div", { style: "margin-top:20px" },
      h("h3", {}, `접수 미리보기 · ${st.rows.length}명`),
      h("p", { class: "small muted" }, "이름과 생년월일이 같은 학생은 확인 후 선택하세요. 오류가 있는 행은 엑셀을 수정한 뒤 다시 올려 주세요."),
      h("div", { class: "tbl-wrap" }, h("table", { class: "tbl" },
        h("thead", {}, h("tr", {}, h("th", {}, "등록"), h("th", {}, "접수 순번"), h("th", {}, "확인 사항"), FIELDS.map(([, l]) => h("th", {}, l)))),
        h("tbody", {}, st.rows.map(r => h("tr", {},
          h("td", {}, h("input", { type: "checkbox", disabled: st.busy || r.imported || !!r.problems.length, checked: st.selected.has(r.source),
            onchange: e => { e.target.checked ? st.selected.add(r.source) : st.selected.delete(r.source); drawUpload(); } })),
          h("td", { title: `${r.sheet} 시트 ${r.line}행` }, `${r.kind} ${r.sequence}`),
          h("td", {}, r.problems.join(", ") || (r.imported ? "이미 등록한 행" : r.duplicate ? "중복 가능" : "등록 가능")),
          cells(r)))))),
      h("button", { class: "btn", style: "margin-top:14px", disabled: st.busy || !st.selected.size, onclick: save }, `${st.selected.size}명 등록 확정`)));
    kids.push(h("p", { class: "msg", role: "status" }, st.busy ? "처리 중…" : st.msg));
    upload.replaceChildren(...kids);
  }
  drawUpload();
  let lastComp = null;
  const update = () => {
    const c = needComp(body); if (!c) { lastComp = null; return; }
    if (lastComp !== c.id) { lastComp = c.id; st.rows = []; st.msg = ""; drawUpload(); body.replaceChildren(upload, listCard); }
    listCard.replaceChildren(h("h2", {}, `등록된 참가자 · ${S.parts.length}명`), roster.el);
    roster.set(S.parts);
  };
  return { el, update };
}

/* ───────── 재료비 관리 ───────── */
function paymentsView() {
  const roster = filteredRoster("payment");
  const body = h("div"), head = h("h2", { class: "row", "aria-live": "polite" });
  const el = h("div", { class: "page" }, h("h1", {}, "재료비 관리"), body);
  const update = () => {
    const c = needComp(body); if (!c) return;
    if (!body.contains(roster.el)) body.replaceChildren(h("section", { class: "card" }, head, roster.el));
    head.replaceChildren(h("span", {}, `총 입금자 ${S.parts.filter(r => r.paid).length}명`), h("span", { class: "small muted", style: "font-weight:normal" }, `전체 참가자 ${S.parts.length}명`));
    roster.set(S.parts);
  };
  return { el, update };
}

/* ───────── 고사실 배정 ───────── */
function roomsView() {
  const st = { room: 1, grade: "", assigned: false, selected: new Set(), msg: "", busy: false };
  const body = h("div");
  const el = h("div", { class: "page" }, h("h1", {}, "고사실 배정"), body);
  async function exportXlsx(c) {
    try {
      const ExcelJS = await loadExcel();
      const assigned = S.parts.filter(p => p.room != null).sort((a, b) => a.room - b.room || a.name.localeCompare(b.name, "ko", { numeric: true }));
      const wb = new ExcelJS.Workbook();
      const sh = wb.addWorksheet("전체 배정 명단", { views: [{ state: "frozen", ySplit: 3 }] });
      sh.mergeCells("A1:H1");
      sh.getCell("A1").value = c.name + " · 고사실 배정 명단";
      sh.getCell("A1").font = { bold: true, size: 14, color: { argb: "FFFFFFFF" } };
      sh.getCell("A1").fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FF142E4D" } };
      sh.getRow(1).height = 25;
      sh.mergeCells("A2:H2");
      sh.getCell("A2").value = c.date + "  |  배정 인원 " + assigned.length + "명";
      const header = sh.addRow(["순번", "고사실", "학생이름", "학교명", "학년", "생년월일", "접수 구분", "학원 / 지정접수처"]);
      header.font = { bold: true };
      header.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FFE4EFF7" } };
      assigned.forEach((r, i) => sh.addRow([i + 1, r.room, r.name, r.school, r.grade, r.birth, r.kind, r.location]));
      sh.getColumn(2).numFmt = '0"고사실"';
      [9, 13, 16, 26, 12, 17, 16, 30].forEach((w, i) => { sh.getColumn(i + 1).width = w; });
      sh.autoFilter = "A3:H3";
      download(new Blob([await wb.xlsx.writeBuffer()], { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" }),
        safeName(c.name) + "_" + c.date + "_전체배정명단.xlsx");
    } catch (e) { alert(e.message || "다운로드하지 못했습니다."); }
  }
  let lastComp = null;
  const update = () => {
    const c = needComp(body); if (!c) return;
    if (lastComp !== c.id) { lastComp = c.id; st.selected.clear(); st.msg = ""; }
    const students = S.parts;
    const counts = Array(ROOM_COUNT + 1).fill(0);
    for (const r of students) counts[r.room ?? 0]++;
    const visible = students.filter(r => (r.room ?? null) === (st.assigned ? st.room : null) && (!st.grade || gradeLabel(r) === st.grade));
    const chosen = visible.filter(r => st.selected.has(r.id));
    const clear = () => { st.selected.clear(); st.msg = ""; update(); };
    const save = async () => {
      st.busy = true; update();
      try {
        await commitInChunks(chosen.map(r => b => b.update(doc(partsCol(c.id), r.id), { room: st.assigned ? null : st.room })));
        st.msg = st.assigned ? chosen.length + "명의 배정을 해제했습니다." : chosen.length + "명을 " + st.room + "고사실에 배정했습니다.";
        st.selected.clear();
      } catch { st.msg = "저장하지 못했습니다. 다시 시도해 주세요."; }
      st.busy = false; update();
    };
    body.replaceChildren(
      h("button", { class: "btn-line", onclick: () => exportXlsx(c) }, "전체 배정 명단 다운로드 (.xlsx)"),
      h("section", { class: "card", style: "margin-top:20px" },
        h("h2", {}, "고사실별 참가자 배정"),
        h("div", { class: "row" },
          h("label", {}, "고사실 ", h("select", { class: "sel", value: String(st.room), disabled: st.busy, onchange: e => { st.room = Number(e.target.value); clear(); } },
            Array.from({ length: ROOM_COUNT }, (_, i) => h("option", { value: String(i + 1) }, `${i + 1}고사실 · ${counts[i + 1]}명`)))),
          gradeSelect(students, st.grade, g => { st.grade = g; clear(); })),
        h("div", { class: "chips", style: "margin:14px 0" }, [false, true].map(m =>
          h("button", { class: "chip" + (st.assigned === m ? " on" : ""), disabled: st.busy, onclick: () => { st.assigned = m; clear(); } },
            m ? `${st.room}고사실 명단 · ${counts[st.room]}명` : `미배정 참가자 · ${counts[0]}명`))),
        visible.length ? [
          h("div", { class: "tbl-wrap" }, h("table", { class: "tbl" },
            h("thead", {}, h("tr", {}, h("th", {}, h("input", { type: "checkbox", "aria-label": "전체 선택", checked: chosen.length === visible.length,
              onchange: e => { st.selected = new Set(e.target.checked ? visible.map(r => r.id) : []); update(); } })),
              ["순번", "학생이름", "학교명", "학년", "생년월일", "학원 / 지정접수처"].map(t => h("th", {}, t)))),
            h("tbody", {}, visible.map((r, i) => h("tr", {},
              h("td", {}, h("input", { type: "checkbox", checked: st.selected.has(r.id), onchange: e => { e.target.checked ? st.selected.add(r.id) : st.selected.delete(r.id); update(); } })),
              h("td", {}, i + 1), h("td", {}, r.name), h("td", {}, r.school), h("td", {}, r.grade), h("td", {}, r.birth), h("td", {}, r.location || "접수처 미기재")))))),
          h("button", { class: "btn", style: "margin-top:14px", disabled: !chosen.length || st.busy, onclick: save },
            st.assigned ? `선택 ${chosen.length}명 배정 해제` : `선택 ${chosen.length}명 ${st.room}고사실에 배정`)]
          : h("p", { class: "muted" }, "조건에 맞는 참가자가 없습니다."),
        h("p", { class: "msg", role: "status" }, st.busy ? "저장 중…" : st.msg)));
  };
  return { el, update };
}

/* ───────── 수험표 발급 ───────── */
let QR;
const qrCache = new Map();
async function qrData(token) {
  if (!qrCache.has(token)) {
    QR ??= (await import("https://esm.sh/qrcode@1.5.4")).default;
    qrCache.set(token, await QR.toDataURL("AMCONE:" + token, { margin: 4, width: 240, errorCorrectionLevel: "M" }));
  }
  return qrCache.get(token);
}
function ticketsView() {
  const body = h("div");
  const limited = isAcademy() || isFamily();   // 발급 단추 없이 보기·저장만
  const el = h("div", { class: "page" }, h("h1", { class: "no-print" }, isAcademy() ? "우리 학원 수험표" : isFamily() ? "수험표" : "수험표 발급"), body);
  const st = { busy: false, msg: "", progress: "" };
  document.body.classList.add("printing");
  async function issue(c) {
    st.busy = true; st.msg = ""; update();
    try {
      await runTransaction(db, async tx => {
        const fresh = [];
        for (const p of S.parts) fresh.push({ ref: doc(partsCol(c.id), p.id), snap: await tx.get(doc(partsCol(c.id), p.id)) });
        const counters = new Map();
        for (const { snap } of fresh) {
          const n = snap.exists() && snap.data().number;
          if (!n) continue;
          const prefix = n.slice(0, -3), seq = Number(n.slice(-3));
          counters.set(prefix, Math.max(counters.get(prefix) ?? 0, seq));
        }
        const todo = fresh.filter(f => f.snap.exists() && !f.snap.data().number)
          .sort((a, b) => (a.snap.data().source > b.snap.data().source ? 1 : -1));
        for (const { ref, snap } of todo) {
          const d = snap.data();
          const prefix = numberPrefix(d.school, d.grade, c.date);
          if (!prefix) continue;
          const next = (counters.get(prefix) ?? 0) + 1;
          if (next > 999) throw Error("학년별 수험번호는 999번까지 발급할 수 있습니다.");
          counters.set(prefix, next);
          tx.update(ref, { number: prefix + String(next).padStart(3, "0"), token: newToken() });
        }
      });
    } catch (e) { console.error(e); st.msg = e.message?.includes("999") ? e.message : "발급하지 못했습니다. 다시 시도해 주세요."; }
    st.busy = false; update();
  }
  async function saveImages(cards, archive) {
    st.progress = "준비 중…"; update();
    try {
      const { toBlob } = await import("https://esm.sh/html-to-image@1.11.13");
      const zip = archive ? new (await import("https://esm.sh/jszip@3.10.1")).default() : null;
      let file = null, filename = "";
      for (const [i, card] of cards.entries()) {
        st.progress = `${i + 1} / ${cards.length}장 준비 중…`; drawProgress();
        await Promise.all(Array.from(card.querySelectorAll("img")).map(img => img.decode().catch(() => {})));
        file = await toBlob(card, { pixelRatio: 3, backgroundColor: "white", skipFonts: true });
        if (!file) throw Error();
        filename = card.dataset.ticketFile;
        if (zip) zip.file(filename, await file.arrayBuffer());
      }
      if (zip) { file = await zip.generateAsync({ type: "blob" }); filename = safeName(archive) + "_수험표.zip"; }
      download(file, filename);
    } catch (e) { console.error(e); alert("이미지를 저장하지 못했습니다. 다시 시도해 주세요."); }
    st.progress = ""; update();
  }
  let progressEl = null;
  const drawProgress = () => { if (progressEl) progressEl.textContent = st.progress; };
  let drawId = 0;
  async function update() {
    const c = needComp(body); if (!c) return;
    const id = ++drawId;
    const students = [...S.parts].sort((a, b) => (a.number ?? "~").localeCompare(b.number ?? "~") || a.id.localeCompare(b.id));
    const ready = students.filter(s => s.number && s.token);
    const unsupported = students.filter(s => !s.number && !numberPrefix(s.school, s.grade, c.date));
    const pending = students.length - ready.length - unsupported.length;
    const cards = await Promise.all(ready.map(async s => {
      const fields = [["수험번호", s.number], ["응시학년", gradeLabel(s)], ["고사실", s.room ? s.room + "고사실" : "미배정"],
        ["이름", s.name], ["생년월일", s.birth], ["학교 / 학년", s.school + " · " + s.grade],
        [s.kind === "학원 접수" ? "학원" : "지정접수처", s.location || "—"], ["보호자 연락처", s.phone]];
      const card = h("article", { class: "exam-card", id: "ticket-" + s.number, "data-ticket-file": s.number + "_" + safeName(s.name) + ".png" },
        h("header", {}, c.name), h("h2", {}, "[ 수 험 표 ]"),
        h("dl", {}, fields.map(([l, v]) => h("div", {}, h("dt", {}, l), h("dd", {}, v)))),
        h("p", { class: "exam-date" }, "▶ 시험 일자　" + c.date, h("br"), "▶ 고사장　" + c.venue),
        h("p", { class: "exam-cert" }, "위 학생은 AMC 안양시 수학경시대회", h("br"), "응시자임을 증명합니다."),
        h("div", { class: "exam-issuer" }, h("div", {}, h("strong", {}, "사단법인 안양시 학원연합회"), h("br"), "보습분과협의회"),
          h("img", { src: "ticket-seal.png", alt: "직인" })),
        h("figure", {}, h("img", { src: await qrData(s.token), alt: s.number + " 입실 확인 QR코드" }), h("figcaption", {}, "입실 확인 QR")));
      return h("div", {}, card, h("div", { class: "ticket-one no-print" },
        h("button", { class: "btn2", disabled: !!st.progress, onclick: () => saveImages([card]) }, "이 수험표 이미지 저장 (PNG)")));
    }));
    if (id !== drawId) return;
    progressEl = h("span", { class: "small" }, st.progress);
    const sheets = [];
    for (let i = 0; i < cards.length; i += 2) sheets.push(h("div", { class: "exam-sheet" }, cards.slice(i, i + 2)));
    body.replaceChildren(
      h("div", { class: "no-print" },
        h("div", { class: "row", style: "margin:4px 0 14px" },
          limited ? (pending ? h("span", { class: "muted" }, isFamily() ? "아직 수험표가 발급되지 않았습니다. 발급되면 이 화면에 바로 나옵니다." : `아직 수험표가 발급되지 않은 학생 ${pending}명`) : "")
            : h("button", { class: "btn", disabled: !pending || st.busy, onclick: () => issue(c) }, st.busy ? "발급 중…" : `미발급 ${pending}명 수험표 발급`),
          NATIVE ? "" : h("button", { class: "btn2", disabled: !ready.length || st.busy, onclick: () => window.print() }, `발급된 ${ready.length}명 인쇄`),
          ready.length ? h("button", { class: "btn2", disabled: !!st.progress, onclick: () => saveImages(Array.from(body.querySelectorAll(".exam-card")), c.name + "_" + c.date) },
            st.progress ? "" : "전체 수험표 이미지 다운로드 (ZIP)", progressEl) : "",
          h("span", { role: "status", class: "red" }, st.msg)),
        NATIVE && ready.length ? h("p", { class: "small muted" }, "인쇄는 컴퓨터에서 해 주세요. 앱에서는 수험표를 이미지로 저장해 카카오톡 등으로 바로 보낼 수 있습니다.") : "",
        unsupported.length && !limited ? h("p", {}, "학교·학년 확인 필요 · " + unsupported.map(s => `${s.name} (${s.school} ${s.grade})`).join(", ")) : "",
        !students.length ? h("p", { class: "muted" }, isAcademy() ? "이 대회에 접수된 우리 학원 학생이 없습니다." : isFamily() ? "수험표 정보를 찾지 못했습니다. 문의하기로 알려 주세요." : "등록된 참가자가 없습니다.") : ""),
      ...sheets);
  }
  return { el, update, destroy: () => document.body.classList.remove("printing") };
}

/* ───────── QR 입실 관리 ───────── */
function attendanceView() {
  const st = { waiting: 0, result: null, query: "", filter: "" };
  let queue = Promise.resolve();
  const body = h("div");
  const el = h("div", { class: "page" }, h("h1", {}, "QR 입실 관리"), body);
  const banner = h("div", { class: "banner", "aria-live": "polite" });
  const resultBox = h("div", { role: "status" });
  const scanner = h("input", { class: "inp", style: "flex:1;min-width:0", "aria-label": "QR 스캔 입력", autocomplete: "off", spellcheck: "false",
    placeholder: "여기를 선택하고 QR코드를 스캔하세요" });
  const tableBox = h("div");
  const video = h("video", { class: "scan-video", playsinline: true, muted: true, style: "display:none" });
  video.muted = true;
  const CAM_ON = "📷 카메라로 QR 스캔";
  const camBtn = h("button", { class: isTouch ? "btn btn-big" : "btn2", type: "button" }, CAM_ON);
  const focusScanner = () => { if (!isTouch) scanner.focus(); };
  let stream = null, rafId = 0, lastCode = "", lastAt = 0;

  async function checkIn(req) {
    const c = comp();
    let target;
    if ("qr" in req) {
      const m = /^AMCONE:([a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12})$/i.exec(req.qr.trim());
      target = m && S.parts.find(p => p.token === m[1].toLowerCase());
      if (!target && m) {
        const snap = await getDocs(query(partsCol(c.id), where("token", "==", m[1].toLowerCase())));
        if (!snap.empty) target = { id: snap.docs[0].id };
      }
    } else target = S.parts.find(p => p.id === req.id);
    if (!target) return { status: "invalid", message: "선택한 대회의 참가자 정보를 확인해 주세요." };
    const ref = doc(partsCol(c.id), target.id);
    return runTransaction(db, async tx => {
      const snap = await tx.get(ref);
      if (!snap.exists()) return { status: "invalid", message: "선택한 대회의 참가자 정보를 확인해 주세요." };
      const row = snap.data();
      if ("cancelEntered" in req) {
        if (!row.entered || row.entered !== req.cancelEntered) return { status: "invalid", message: "입실 기록이 변경되었습니다. 명단에서 현재 상태를 확인해 주세요." };
        tx.update(ref, { entered: null, method: null });
        return { status: "cancelled", name: row.name };
      }
      if (row.entered) return { status: "duplicate", name: row.name, room: row.room, entered: row.entered };
      const entered = new Date().toISOString();
      tx.update(ref, { entered, method: "qr" in req ? "QR" : "수동" });
      return { status: "new", name: row.name, room: row.room, entered };
    });
  }
  function enqueue(req) {
    st.waiting++; drawResult(); drawTable();
    queue = queue.then(async () => {
      try { st.result = await checkIn(req); }
      catch (e) { console.error(e); st.result = { status: "invalid", message: "저장 결과를 확인할 수 없습니다. 같은 수험표를 다시 확인해 주세요." }; }
      finally { st.waiting--; beep(st.result?.status); drawResult(); drawTable(); }
    });
  }
  function drawResult() {
    const r = st.result;
    const room = x => x.room ? x.room + "고사실" : "고사실 미배정";
    resultBox.replaceChildren(
      r ? h("div", { class: "result " + ({ new: "r-new", duplicate: "r-dup", cancelled: "r-cancel" }[r.status] ?? "r-bad") },
        r.status === "invalid" ? [h("b", {}, "수험표 확인 필요"), h("p", { style: "margin:4px 0 0" }, r.message)]
        : r.status === "cancelled" ? h("b", {}, `입실 취소 · ${r.name} · 미입실`)
        : [h("b", { style: "font-size:26px" }, `${r.status === "new" ? "입실 완료" : "이미 입실"} · ${r.name} · ${room(r)}`),
           h("p", { style: "margin:4px 0 0" }, "최초 입실 " + clock.format(new Date(r.entered)))]) : "",
      st.waiting > 0 ? h("p", { class: "small" }, `처리 중 · ${st.waiting}건`) : "");
  }
  function drawTable() {
    const rows = S.parts;
    const arrived = rows.filter(r => r.entered).length;
    banner.replaceChildren(h("span", {}, `전체 ${rows.length}명`), h("span", {}, `입실 ${arrived}명`), h("span", {}, `미입실 ${rows.length - arrived}명`));
    const q = st.query.trim();
    const visible = rows.filter(r => (r.name.includes(q) || (r.number ?? "").includes(q)) && (!st.filter || (st.filter === "입실" ? r.entered : !r.entered)));
    tableBox.replaceChildren(visible.length ? h("div", { class: "tbl-wrap" }, h("table", { class: "tbl" },
      h("thead", {}, h("tr", {}, ["이름", "수험번호", "학교", "생년월일", "고사실", "입실 상태"].map(t => h("th", {}, t)))),
      h("tbody", {}, visible.map(r => h("tr", {}, h("td", {}, r.name), h("td", {}, r.number ?? "미발급"), h("td", {}, r.school), h("td", {}, r.birth),
        h("td", {}, r.room ? r.room + "고사실" : "미배정"),
        h("td", {}, r.entered ? ["입실 · " + clock.format(new Date(r.entered)), " ",
          h("button", { class: "btn-sm red", disabled: st.waiting > 0, onclick: () => {
            if (!confirm(`${r.name} (${r.school}, ${r.birth}) 학생의 입실을 취소하고 미입실로 되돌릴까요?`)) return;
            enqueue({ id: r.id, cancelEntered: r.entered }); focusScanner();
          } }, "입실 취소")]
          : h("button", { class: "btn-sm blue", disabled: st.waiting > 0, onclick: () => {
            if (!confirm(`${r.name} (${r.school}, ${r.birth}) 학생을 수동 입실 처리할까요?`)) return;
            enqueue({ id: r.id }); focusScanner();
          } }, "수동 입실"))))))) : h("p", { class: "muted" }, "조건에 맞는 참가자가 없습니다."));
  }
  async function startCamera() {
    if (stream) return stopCamera();
    try {
      beep(""); // 아이폰은 버튼을 누를 때 소리 장치를 깨워 둬야 이후 효과음이 납니다
      let detector = null, jsQR = null;
      if ("BarcodeDetector" in window) {
        try { if ((await BarcodeDetector.getSupportedFormats()).includes("qr_code")) detector = new BarcodeDetector({ formats: ["qr_code"] }); } catch { detector = null; }
      }
      if (!detector) jsQR = (await import("https://esm.sh/jsqr@1.4.0")).default;
      if (!navigator.mediaDevices?.getUserMedia) throw Error("카메라 미지원");
      stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: "environment" }, width: { ideal: 1280 }, height: { ideal: 720 } }, audio: false });
      video.srcObject = stream; video.style.display = "block"; await video.play();
      camBtn.textContent = "카메라 끄기";
      video.scrollIntoView({ behavior: "smooth", block: "center" });
      const canvas = document.createElement("canvas"), ctx = canvas.getContext("2d", { willReadFrequently: true });
      let busy = false;
      const found = data => {
        const now = Date.now();
        if (data && (data !== lastCode || now - lastAt > 3000)) { lastCode = data; lastAt = now; enqueue({ qr: data }); }
      };
      const tick = async () => {
        if (!stream) return;
        if (video.readyState >= 2 && !busy) {
          busy = true;
          try {
            if (detector) {
              const codes = await detector.detect(video);
              found(codes[0]?.rawValue);
            } else {
              const w = video.videoWidth, hh = video.videoHeight, scale = Math.min(1, 640 / w);
              canvas.width = w * scale; canvas.height = hh * scale;
              ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
              const img = ctx.getImageData(0, 0, canvas.width, canvas.height);
              found(jsQR(img.data, img.width, img.height, { inversionAttempts: "dontInvert" })?.data);
            }
          } catch { /* 한 장면 인식 실패는 무시 */ }
          busy = false;
        }
        if (stream) rafId = requestAnimationFrame(tick);
      };
      tick();
    } catch (e) {
      console.error(e); stopCamera();
      alert(/iPhone|iPad/.test(navigator.userAgent)
        ? "카메라를 열 수 없습니다. 설정 → Safari(또는 사용 중인 앱) → 카메라를 '허용'으로 바꾼 뒤 다시 눌러 주세요."
        : "카메라를 열 수 없습니다. 주소창 왼쪽 자물쇠 → 권한 → 카메라를 '허용'으로 바꾼 뒤 다시 눌러 주세요.");
    }
  }
  function stopCamera() {
    cancelAnimationFrame(rafId);
    stream?.getTracks().forEach(t => t.stop()); stream = null;
    video.style.display = "none"; camBtn.textContent = CAM_ON;
  }
  camBtn.onclick = startCamera;
  const desk = h("div", {}, banner,
    h("section", { class: "card", style: "margin-top:20px" }, h("h2", {}, "수험표 스캔"),
      isTouch ? [camBtn, video, resultBox] : "",
      h("form", { class: "row" + (isTouch ? " scan-form" : ""), onsubmit: e => {
        e.preventDefault();
        if (!scanner.value.trim()) return;
        enqueue({ qr: scanner.value }); scanner.value = ""; scanner.focus();
      } }, scanner, h("button", { class: "btn" }, "입실 확인")),
      h("p", { class: "small muted" }, isTouch ? "카메라 버튼을 누르고 수험표 QR을 화면 가운데에 비추면 바로 입실 처리됩니다. 스캐너를 연결했다면 위 칸에 찍어도 됩니다."
        : "USB 스캐너는 키보드 모드로 연결하고 스캔 후 Enter를 보내도록 설정하세요. 휴대폰에서는 카메라 버튼을 쓰면 됩니다."),
      isTouch ? "" : [camBtn, video, resultBox]),
    h("section", { class: "card" }, h("h2", {}, "참가자 조회 · 수동 입실"),
      h("div", { class: "row", style: "margin-bottom:12px" },
        h("input", { class: "inp", type: "search", placeholder: "이름 또는 수험번호", oninput: e => { st.query = e.target.value; drawTable(); } }),
        h("select", { class: "sel", onchange: e => { st.filter = e.target.value; drawTable(); } },
          h("option", { value: "" }, "전체"), h("option", {}, "입실"), h("option", {}, "미입실"))),
      tableBox));
  let lastComp = null;
  const update = () => {
    const c = needComp(body); if (!c) { lastComp = null; return; }
    if (lastComp !== c.id) { lastComp = c.id; st.result = null; body.replaceChildren(desk); drawResult(); setTimeout(focusScanner, 0); }
    drawTable();
  };
  return { el, update, destroy: stopCamera };
}

/* ───────── 성적·시상 관리 ───────── */
function scoresView() {
  const st = { file: null, preview: null, msg: "", busy: false };
  const roster = filteredRoster("results");
  const body = h("div"), uploadCard = h("section", { class: "card" }), listCard = h("section", { class: "card" });
  const el = h("div", { class: "page" }, h("h1", {}, "성적·시상 관리"), body);
  const fileInput = h("input", { type: "file", accept: ".xlsx", "aria-label": "성적·시상 엑셀 파일", style: "display:block;margin-bottom:12px",
    onchange: e => { st.file = e.target.files?.[0] ?? null; st.preview = null; st.msg = ""; drawUpload(); } });
  const clean = v => String(v).normalize("NFKC").replace(/\s/g, "");
  function match(lines) {
    const numbers = new Map(S.parts.filter(s => s.number).map(s => [s.number, s]));
    const names = new Map();
    for (const s of S.parts) { const n = clean(s.name); if (!names.has(n)) names.set(n, []); names.get(n).push(s); }
    const counts = new Map();
    const rows = lines.map(line => {
      const birth = birthDate(line.birth);
      const cands = line.number ? [numbers.get(line.number)].filter(Boolean) : names.get(clean(line.name)) ?? [];
      const hits = cands.filter(s => (!line.name || clean(s.name) === clean(line.name)) && (!line.birth || s.birth === birth));
      const student = hits.length === 1 ? hits[0] : undefined;
      let error = "";
      if (!student) error = hits.length > 1 ? "동명이인입니다. 수험번호나 생년월일을 추가하세요." : "참가자 정보가 일치하지 않습니다.";
      if (line.points && (!/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)$/.test(line.points) || !Number.isFinite(Number(line.points)))) error = "점수를 숫자로 입력하세요.";
      if (student) counts.set(student.id, (counts.get(student.id) ?? 0) + 1);
      return { line, student, error, score: line.points ? Number(line.points) : student?.score ?? null, award: line.award || student?.award || "" };
    });
    for (const r of rows) if (r.student && counts.get(r.student.id) > 1) r.error = "한 학생이 파일에 여러 번 있습니다.";
    return rows;
  }
  async function doPreview() {
    st.busy = true; st.msg = ""; drawUpload();
    try { st.preview = match(await readScoreLines(st.file)); } catch (e) { st.preview = null; st.msg = e.message || "다시 시도해 주세요."; }
    st.busy = false; drawUpload();
  }
  async function doSave() {
    const c = comp();
    st.busy = true; drawUpload();
    try {
      const rows = match(st.preview.map(r => r.line));
      if (rows.some(r => r.error)) throw Error("명단이나 결과가 변경됐습니다. 미리보기를 다시 확인하세요.");
      await commitInChunks(rows.map(r => b => b.update(doc(partsCol(c.id), r.student.id), { score: r.score, award: r.award })));
      st.msg = rows.length + "명의 점수·시상내역을 저장했습니다."; st.preview = null;
    } catch (e) { st.msg = e.message || "저장하지 못했습니다."; }
    st.busy = false; drawUpload();
  }
  function drawUpload() {
    fileInput.disabled = st.busy;
    const p = st.preview;
    uploadCard.replaceChildren(h("h2", {}, "성적·시상 엑셀 업로드"),
      h("p", { class: "small" }, "수험번호 또는 학생이름, 점수, 시상내역 열이 필요합니다. 동명이인은 수험번호나 생년월일로 구분하세요. 빈 점수·시상내역 칸은 기존 값을 유지합니다."),
      fileInput, h("button", { class: "btn", disabled: !st.file || st.busy, onclick: doPreview }, "미리보기"),
      p ? h("div", { style: "margin-top:16px" }, h("h3", {}, `반영할 결과 · ${p.length}행`),
        h("div", { class: "tbl-wrap" }, h("table", { class: "tbl" },
          h("thead", {}, h("tr", {}, ["엑셀 행", "학생이름", "수험번호", "점수", "시상내역", "확인 사항"].map(t => h("th", {}, t)))),
          h("tbody", {}, p.map(r => h("tr", {}, h("td", {}, `${r.line.sheet} · ${r.line.line}`), h("td", {}, r.student?.name || r.line.name),
            h("td", {}, r.student?.number || r.line.number || "—"), h("td", {}, r.score ?? "—"), h("td", {}, r.award || "—"), h("td", {}, r.error || "반영 가능")))))),
        h("button", { class: "btn", style: "margin-top:12px", disabled: st.busy || p.some(r => r.error), onclick: doSave }, "결과 저장")) : "",
      h("p", { class: "msg", role: "status" }, st.busy ? "처리 중…" : st.msg));
  }
  drawUpload();
  let lastComp = null;
  const update = () => {
    const c = needComp(body); if (!c) { lastComp = null; return; }
    if (lastComp !== c.id) { lastComp = c.id; st.preview = null; st.msg = ""; drawUpload(); body.replaceChildren(uploadCard, listCard); }
    listCard.replaceChildren(h("h2", {}, `등록된 참가자 · ${S.parts.length}명`), roster.el);
    roster.set(S.parts);
  };
  return { el, update };
}

/* ───────── 통계 및 결산 ───────── */
function reportsView() {
  return { el: h("div", { class: "page" }, h("h1", {}, "통계 및 결산"), h("p", { class: "muted" }, "기능을 준비 중입니다.")) };
}

/* ───────── 환경 설정 ───────── */
const ROLE_LABEL = { admin: "관리자", viewer: "조회 전용", demo: "체험(심사용)" };
const DEMO_LAST = ["김", "이", "박", "최", "정", "강", "조", "윤", "장", "임", "한", "오"];
const DEMO_FIRST = ["하늘", "바다", "가람", "나래", "다온", "라온", "보람", "새봄", "솔빛", "아름", "예솔", "한결"];
function demoParticipants() {
  const schools = [["체험초등학교", 4], ["체험초등학교", 5], ["체험초등학교", 6], ["체험중학교", 1], ["체험중학교", 2], ["체험중학교", 3]];
  return Array.from({ length: 12 }, (_, i) => {
    const [school, g] = schools[i % schools.length];
    const year = school.includes("초") ? 2026 - (g + 6) : 2026 - (g + 12);
    return {
      fileHash: "demo", source: "demo:" + (i + 1), name: DEMO_LAST[i] + DEMO_FIRST[i], gender: i % 2 ? "여" : "남",
      birth: `${year}-${String((i % 12) + 1).padStart(2, "0")}-${String(10 + i).padStart(2, "0")}`,
      school, grade: g + "학년", guardian: DEMO_LAST[i] + "보호자", phone: "010-0000-" + String(1001 + i),
      kind: i % 3 ? "학원 접수" : "개인 접수", location: i % 3 ? "체험수학학원" : "체험 접수처",
      paid: i % 4 !== 0, room: null, number: null, token: null, entered: null, method: null, score: null, award: "",
    };
  });
}
/* ───────── 회의 자료 (관리자 전용) ─────────
   PDF를 올려 저장해 두고, 앱·웹에서 바로 미리보기 · 내려받기
   파일은 Firestore meetingDocs/{id} (정보) + meetingDocs/{id}/chunks/{번호} (조각, 약 700KB씩)에 저장 */
const MEET_MAX = 20 * 1024 * 1024;        // 한 파일 최대 20MB
const MEET_CHUNK = 900000;                // 조각 하나 (글자 수, 약 675KB)
const meetCol = () => collection(db, "meetingDocs");
const fmtSize = n => n >= 1048576 ? (n / 1048576).toFixed(1) + "MB" : Math.max(1, Math.round(n / 1024)) + "KB";
const fmtWhen = t => { try { const d = t?.toDate ? t.toDate() : null; return d ? new Intl.DateTimeFormat("ko-KR", { timeZone: "Asia/Seoul", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(d) : ""; } catch { return ""; } };
const blobToB64 = blob => new Promise((ok, fail) => { const r = new FileReader(); r.onload = () => ok(String(r.result).split(",")[1] || ""); r.onerror = fail; r.readAsDataURL(blob); });
async function meetLoadBlob(m, onProgress) {
  const snap = await getDocs(collection(db, "meetingDocs", m.id, "chunks"));
  const parts = new Array(m.chunks);
  snap.forEach(d => { parts[+d.id] = d.data().d; });
  if (parts.some(x => typeof x !== "string")) throw new Error("파일 조각이 빠져 있습니다.");
  onProgress?.(1);
  const bin = atob(parts.join(""));
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return new Blob([bytes], { type: "application/pdf" });
}
let pdfjsLib = null;
async function loadPdfJs() {
  if (pdfjsLib) return pdfjsLib;
  const srcs = [["https://cdnjs.cloudflare.com/ajax/libs/pdf.js/4.10.38/pdf.min.mjs", "https://cdnjs.cloudflare.com/ajax/libs/pdf.js/4.10.38/pdf.worker.min.mjs"],
    ["https://cdn.jsdelivr.net/npm/pdfjs-dist@4.10.38/build/pdf.min.mjs", "https://cdn.jsdelivr.net/npm/pdfjs-dist@4.10.38/build/pdf.worker.min.mjs"]];
  let last;
  for (const [lib, worker] of srcs) {
    try { const m = await import(lib); m.GlobalWorkerOptions.workerSrc = worker; pdfjsLib = m; return m; } catch (e) { last = e; }
  }
  throw last;
}
// 미리보기 창 — 휴대폰(안드로이드 포함)에서도 보이도록 페이지를 그림으로 그림
async function meetPreview(m) {
  const body = h("div", { class: "pdfv-body" }, h("p", { class: "muted", style: "color:#cbd5e1;text-align:center;padding:40px" }, "불러오는 중…"));
  let closed = false;
  const close = () => { closed = true; ov.remove(); document.removeEventListener("keydown", onKey); };
  const onKey = e => { if (e.key === "Escape") close(); };
  const dl = h("button", { class: "btn-sm", type: "button" }, "내려받기");
  const ov = h("div", { class: "pdfv", role: "dialog", "aria-label": m.title },
    h("div", { class: "pdfv-top" }, h("b", {}, m.title), h("span", { style: "flex:1" }), dl,
      h("button", { class: "btn-sm", type: "button", onclick: close }, "닫기")), body);
  document.body.append(ov); document.addEventListener("keydown", onKey);
  try {
    const blob = await meetLoadBlob(m);
    dl.onclick = () => download(blob, m.fileName || (m.title + ".pdf"));
    const lib = await loadPdfJs();
    const pdf = await lib.getDocument({ data: new Uint8Array(await blob.arrayBuffer()) }).promise;
    if (closed) return;
    body.replaceChildren();
    const width = Math.min(body.clientWidth - 16, 1000);
    for (let n = 1; n <= pdf.numPages && !closed; n++) {
      const page = await pdf.getPage(n);
      const base = page.getViewport({ scale: 1 });
      const scale = width / base.width, ratio = window.devicePixelRatio || 1;
      const vp = page.getViewport({ scale: scale * ratio });
      const cv = h("canvas", { class: "pdfv-page" });
      cv.width = vp.width; cv.height = vp.height; cv.style.width = Math.floor(vp.width / ratio) + "px";
      body.append(cv);
      await page.render({ canvasContext: cv.getContext("2d"), viewport: vp }).promise;
    }
  } catch (e) {
    console.error(e);
    if (!closed) body.replaceChildren(h("p", { style: "color:#fecaca;text-align:center;padding:40px" }, "미리보기를 열지 못했습니다. 「내려받기」로 열어 보세요."));
  }
}
function meetingsView() {
  const list = h("div", {});
  const msg = h("p", { class: "msg", role: "status" });
  const title = h("input", { class: "inp", type: "text", placeholder: "예: 12월 운영위원 회의", maxlength: 80 });
  const file = h("input", { class: "inp", type: "file", accept: "application/pdf,.pdf" });
  const btn = h("button", { class: "btn", type: "submit" }, "올리기");
  const form = h("form", { class: "card", onsubmit: async e => {
    e.preventDefault(); msg.textContent = "";
    const f = file.files?.[0];
    if (!f) return msg.textContent = "PDF 파일을 골라 주세요.";
    if (!/\.pdf$/i.test(f.name) && f.type !== "application/pdf") return msg.textContent = "PDF 파일만 올릴 수 있습니다.";
    if (f.size > MEET_MAX) return msg.textContent = `파일이 너무 큽니다 (${fmtSize(f.size)}). 20MB 이하로 올려 주세요.`;
    const t = (title.value.trim() || f.name.replace(/\.pdf$/i, "")).slice(0, 80);
    btn.disabled = true;
    let ref = null;
    try {
      const b64 = await blobToB64(f);
      const parts = [];
      for (let i = 0; i < b64.length; i += MEET_CHUNK) parts.push(b64.slice(i, i + MEET_CHUNK));
      ref = doc(meetCol());
      for (let i = 0; i < parts.length; i++) {
        msg.textContent = `올리는 중… ${Math.round(i / parts.length * 100)}%`;
        await setDoc(doc(db, "meetingDocs", ref.id, "chunks", String(i)), { d: parts[i] });
      }
      await setDoc(ref, { title: t, fileName: f.name, size: f.size, chunks: parts.length, createdAt: serverTimestamp(), by: S.user?.email?.replace(USER_DOMAIN, "") || "" });
      msg.textContent = "저장했습니다.";
      title.value = ""; file.value = "";
      load();
    } catch (err) {
      console.error(err); msg.textContent = "올리지 못했습니다. 보안 규칙이 최신인지 확인해 주세요.";
      if (ref) { try { for (const d of (await getDocs(collection(db, "meetingDocs", ref.id, "chunks"))).docs) await deleteDoc(d.ref); } catch {} }
    }
    btn.disabled = false;
  } }, h("h2", {}, "회의 자료 올리기"),
    h("div", { class: "grid2" }, h("label", {}, "제목", title), h("label", {}, "PDF 파일 (20MB 이하)", file)),
    h("div", { style: "margin-top:12px" }, btn), msg);
  async function load() {
    list.replaceChildren(h("p", { class: "muted" }, "불러오는 중…"));
    try {
      const snap = await getDocs(meetCol());
      const rows = snap.docs.map(d => ({ id: d.id, ...d.data() })).filter(m => m.chunks)
        .sort((a, b) => (b.createdAt?.seconds || 0) - (a.createdAt?.seconds || 0));
      if (!rows.length) return list.replaceChildren(h("p", { class: "muted", style: "text-align:center;padding:30px" }, "올린 회의 자료가 없습니다."));
      list.replaceChildren(h("ul", { style: "list-style:none;padding:0;margin:0" }, rows.map(m =>
        h("li", { class: "row", style: "justify-content:space-between;border-bottom:1px solid #e2e8f0;padding:12px 0;gap:8px;flex-wrap:wrap" },
          h("div", { style: "min-width:0;flex:1 1 220px" }, h("strong", { style: "word-break:keep-all" }, "📄 " + m.title),
            h("div", { class: "small muted" }, [fmtWhen(m.createdAt), fmtSize(m.size || 0), m.by].filter(Boolean).join(" · "))),
          h("div", { class: "row", style: "gap:6px" },
            h("button", { class: "btn-line", type: "button", onclick: () => meetPreview(m) }, "미리보기"),
            h("button", { class: "btn-line", type: "button", onclick: async e => {
              const b = e.target; b.disabled = true; const old = b.textContent; b.textContent = "준비 중…";
              try { await download(await meetLoadBlob(m), m.fileName || (m.title + ".pdf")); } catch (err) { console.error(err); alert("내려받지 못했습니다."); }
              b.disabled = false; b.textContent = old;
            } }, "내려받기"),
            S.role !== "admin" ? "" : h("button", { class: "btn-sm", type: "button", style: "color:#b91c1c", onclick: async e => {
              if (!confirm(`「${m.title}」 회의 자료를 지울까요? 지우면 되돌릴 수 없습니다.`)) return;
              e.target.disabled = true;
              try {
                for (const d of (await getDocs(collection(db, "meetingDocs", m.id, "chunks"))).docs) await deleteDoc(d.ref);
                await deleteDoc(doc(db, "meetingDocs", m.id)); load();
              } catch (err) { console.error(err); alert("지우지 못했습니다."); e.target.disabled = false; }
            } }, "삭제"))))));
    } catch (e) { console.error(e); list.replaceChildren(h("p", { class: "msg" }, "목록을 불러오지 못했습니다. 보안 규칙이 최신인지 확인해 주세요.")); }
  }
  load();
  const el = h("div", { class: "page" }, h("h1", {}, "회의 자료"),
    h("p", { class: "muted small", style: "margin:-8px 0 16px" }, S.role === "admin" ? "관리자·운영위원에게만 보입니다. PDF를 올려 두면 앱·웹 어디서든 미리보기와 내려받기를 할 수 있습니다." : "올라온 회의 자료를 미리보기하거나 내려받을 수 있습니다."),
    S.role === "admin" ? form : "", h("section", { class: "card" }, h("h2", {}, "올린 자료"), list));
  return { el, noCompBar: true };
}
function settingsView() {
  const page = h("div", { class: "page" }, h("h1", {}, "환경 설정"));
  const card = (title, ...kids) => h("section", { class: "card" }, h("h2", {}, title), ...kids);

  // 내 비밀번호 바꾸기 (관리자·조회 계정)
  const cur = h("input", { class: "inp", type: "password", autocomplete: "current-password", required: true, style: "display:block;margin-top:4px" });
  const nw = h("input", { class: "inp", type: "password", autocomplete: "new-password", required: true, minlength: 10, style: "display:block;margin-top:4px" });
  const nw2 = h("input", { class: "inp", type: "password", autocomplete: "new-password", required: true, minlength: 10, style: "display:block;margin-top:4px" });
  const pwMsg = h("p", { class: "msg", role: "status" });
  const pwBtn = h("button", { class: "btn" }, "비밀번호 바꾸기");
  const pwForm = h("form", { class: "row", style: "align-items:flex-end", onsubmit: async e => {
    e.preventDefault(); pwMsg.textContent = "";
    if (nw.value !== nw2.value) return pwMsg.textContent = "새 비밀번호가 서로 다릅니다.";
    if (nw.value.length < 10 || !/[A-Za-z]/.test(nw.value) || !/\d/.test(nw.value)) return pwMsg.textContent = "새 비밀번호는 영문과 숫자를 섞어 10자 이상으로 정해 주세요.";
    pwBtn.disabled = true;
    try {
      const user = auth.currentUser;
      await reauthenticateWithCredential(user, EmailAuthProvider.credential(user.email, authPw(cur.value)));
      await updatePassword(user, nw.value);
      cur.value = nw.value = nw2.value = "";
      pwMsg.textContent = "비밀번호를 바꿨습니다. 다음 로그인부터 새 비밀번호를 쓰세요.";
    } catch (err) {
      console.error(err);
      pwMsg.textContent = /wrong-password|invalid-credential/.test(err.code) ? "지금 비밀번호가 맞지 않습니다." : "바꾸지 못했습니다. 다시 시도해 주세요.";
    }
    pwBtn.disabled = false;
  } }, h("label", {}, "지금 비밀번호", cur), h("label", {}, "새 비밀번호 (영문+숫자 10자 이상)", nw), h("label", {}, "새 비밀번호 확인", nw2), pwBtn);

  if (isStaff() || isFamily()) {
    page.append(card("내 비밀번호 바꾸기", pwForm, pwMsg));
    return { el: page, noCompBar: true };
  }
  if (S.role === "demo") {
    page.append(card("체험 계정 안내",
      h("p", {}, "이 계정은 앱 심사·체험용 계정입니다. 실제 대회 정보는 보이지 않고, 「체험용」 대회 안에서 모든 관리 기능(참가자 엑셀 접수, 재료비, 고사실 배정, 수험표 발급, QR 입실, 성적 등록)을 자유롭게 써 볼 수 있습니다."),
      h("p", { class: "small muted" }, "This is a demo/reviewer account. Real competition data is hidden; every admin feature can be tried inside the demo competition.")));
    return { el: page, noCompBar: true };
  }

  // 계정 관리 (관리자)
  const listBox = h("ul", { style: "list-style:none;padding:0;margin:16px 0 0" });
  const msg = h("p", { class: "msg", role: "status" });
  const id = h("input", { class: "inp", required: true, pattern: "[A-Za-z0-9_\\-]{3,32}", style: "display:block;margin-top:4px" });
  const pw = h("input", { class: "inp", type: "password", required: true, minlength: 10, maxlength: 128, autocomplete: "new-password", style: "display:block;margin-top:4px" });
  const roleSel = h("select", { class: "sel", style: "display:block;margin-top:4px" },
    h("option", { value: "viewer" }, "조회 전용 (운영위원)"), h("option", { value: "demo" }, "체험 계정 (앱 심사용)"));
  const btn = h("button", { class: "btn" }, "계정 추가");
  async function loadAccounts() {
    try {
      const snap = await getDocs(query(collection(db, "users"), where("role", "in", ["admin", "viewer", "demo"])));
      const order = { admin: 0, viewer: 1, demo: 2 };
      const list = snap.docs.map(d => ({ uid: d.id, ...d.data() }))
        .sort((a, b) => (order[a.role] ?? 9) - (order[b.role] ?? 9) || (a.order ?? 99) - (b.order ?? 99) || a.username.localeCompare(b.username, "ko"));
      listBox.replaceChildren(...list.map(v => h("li", { class: "row", style: "justify-content:space-between;border-bottom:1px solid #e2e8f0;padding:8px 0" },
        h("span", {}, v.username, v.title ? " " + v.title : "", " ", h("span", { class: "small muted" }, "· " + (ROLE_LABEL[v.role] ?? v.role))),
        v.role === "admin" ? "" : h("button", { class: "btn-sm red", onclick: async () => {
          if (!confirm(v.username + " 계정의 접속 권한을 해제할까요?")) return;
          try { await deleteDoc(doc(db, "users", v.uid)); loadAccounts(); } catch { alert("해제하지 못했습니다."); }
        } }, "권한 해제"))));
      if (!list.length) listBox.replaceChildren(h("li", { class: "muted" }, "등록된 계정이 없습니다."));
    } catch (e) { console.error(e); listBox.replaceChildren(h("li", { class: "red" }, "목록을 불러오지 못했습니다.")); }
  }
  const form = h("form", { class: "row", style: "align-items:flex-end", onsubmit: async e => {
    e.preventDefault(); msg.textContent = "";
    const username = id.value.trim().toLowerCase();
    if (!/^[a-z0-9_-]{3,32}$/.test(username)) return msg.textContent = "아이디 형식을 확인해 주세요.";
    if (pw.value.length < 10 || !/[A-Za-z]/.test(pw.value) || !/\d/.test(pw.value)) return msg.textContent = "비밀번호는 영문과 숫자를 섞어 10자 이상으로 정해 주세요.";
    btn.disabled = true;
    const second = initializeApp(firebaseConfig, "acct-" + Date.now());
    try {
      const cred = await createUserWithEmailAndPassword(getAuth(second), username + USER_DOMAIN, pw.value);
      await setDoc(doc(db, "users", cred.user.uid), { username, role: roleSel.value });
      await signOut(getAuth(second));
      msg.textContent = `${username} 계정(${ROLE_LABEL[roleSel.value]})을 만들었습니다.`; id.value = ""; pw.value = ""; loadAccounts();
    } catch (err) {
      console.error(err);
      msg.textContent = err.code === "auth/email-already-in-use" ? "이미 있는 아이디입니다. 권한을 해제한 아이디는 다른 이름으로 만들어 주세요." : "만들지 못했습니다. 다시 시도해 주세요.";
    } finally { deleteApp(second); btn.disabled = false; }
  } }, h("label", {}, "아이디 (영문·숫자 3~32자)", id), h("label", {}, "비밀번호 (영문+숫자 10자 이상)", pw), h("label", {}, "계정 종류", roleSel), btn);

  // 체험용 대회 데이터
  const demoMsg = h("p", { class: "msg", role: "status" });
  const demoBtn = h("button", { class: "btn" }, "체험용 대회 만들기");
  demoBtn.onclick = async () => {
    const have = S.comps.find(c => c.demo);
    if (have) {
      // 체험용 대회는 있는데 학생이 한 명도 없으면 가짜 학생 12명만 채움
      demoBtn.disabled = true; demoMsg.textContent = "확인 중…";
      try {
        const cur = await getDocs(partsCol(have.id));
        if (cur.size) demoMsg.textContent = `체험용 대회가 이미 있습니다(학생 ${cur.size}명). 대회 선택에서 체험용 대회를 고르면 됩니다.`;
        else {
          await commitInChunks(demoParticipants().map(p => b => b.set(doc(partsCol(have.id)), p)));
          demoMsg.textContent = "비어 있던 체험용 대회에 가짜 학생 12명을 넣었습니다.";
        }
      } catch (e) { console.error(e); demoMsg.textContent = "넣지 못했습니다. 보안 규칙이 최신인지 확인해 주세요."; }
      demoBtn.disabled = false; return;
    }
    demoBtn.disabled = true; demoMsg.textContent = "만드는 중…";
    try {
      const ref = await addDoc(collection(db, "competitions"), { name: "[체험용] AMC 체험 대회", date: "2027-11-14", venue: "체험중학교", demo: true, createdAt: serverTimestamp() });
      await commitInChunks(demoParticipants().map(p => b => b.set(doc(partsCol(ref.id)), p)));
      demoMsg.textContent = "체험용 대회와 가짜 학생 12명을 만들었습니다. 체험 계정은 이 대회만 볼 수 있습니다.";
    } catch (e) { console.error(e); demoMsg.textContent = "만들지 못했습니다. 보안 규칙이 최신인지 확인해 주세요."; }
    demoBtn.disabled = false;
  };

  // 기존 데이터 가져오기
  const impMsg = h("p", { class: "msg", role: "status" });
  const impFile = h("input", { type: "file", accept: ".json", style: "display:block;margin:10px 0" });
  const impBtn = h("button", { class: "btn" }, "가져오기");
  impBtn.onclick = async () => {
    const f = impFile.files?.[0]; if (!f) return impMsg.textContent = "파일을 선택해 주세요.";
    impBtn.disabled = true; impMsg.textContent = "가져오는 중…";
    try {
      const data = JSON.parse(await f.text());
      let added = 0;
      for (const c of data.competitions) {
        if (S.comps.some(x => x.name === c.name && x.date === c.date)) { impMsg.textContent = `「${c.name}」 대회는 이미 있어서 건너뜁니다.`; continue; }
        const ref = await addDoc(collection(db, "competitions"), { name: c.name, date: c.date, venue: c.venue, createdAt: serverTimestamp() });
        await commitInChunks(c.participants.map(p => b => b.set(doc(partsCol(ref.id)), p)));
        added += c.participants.length;
        selectComp(ref.id);
      }
      impMsg.textContent = `기존 데이터를 가져왔습니다. 참가자 ${added}명.`;
    } catch (e) { console.error(e); impMsg.textContent = "가져오지 못했습니다. 파일을 확인해 주세요."; }
    impBtn.disabled = false;
  };
  loadAccounts();
  page.append(
    card("내 비밀번호 바꾸기", pwForm, pwMsg),
    card("계정 관리", h("p", { class: "small muted" }, "조회 전용: 명단·입실 현황만 봅니다. 체험 계정: 「체험용」 대회 안에서만 모든 관리 기능을 쓸 수 있고 실제 대회 정보는 보이지 않습니다 (앱스토어·플레이스토어 심사용)."), form, msg, listBox),
    card("체험용 대회 (심사용 가짜 데이터)", h("p", { class: "small muted" }, "체험 계정이 쓸 가짜 대회와 학생 12명을 만듭니다. 실제 학생 정보는 들어가지 않습니다."), demoBtn, demoMsg),
    card("기존 데이터 가져오기",
      h("p", { class: "small muted" }, "예전 프로그램(amc-one)에서 옮긴 데이터 파일(.json)을 한 번만 올리면 됩니다. 이미 뽑아 둔 수험표 QR도 그대로 쓸 수 있습니다."),
      impFile, impBtn, impMsg));
  return { el: page, noCompBar: true };
}

/* ───────── 운영위원 조회 ───────── */
function viewerView() {
  const st = { query: "" };
  const box = h("div");
  const el = h("main", { class: "viewer" },
    h("header", { class: "row", style: "justify-content:space-between;margin-bottom:18px" },
      h("h1", { style: "font-size:24px" }, "AMC ONE 운영위원 조회"),
      h("div", { class: "row" }, isManager() ? h("a", { href: "#/" }, "관리자 화면") : "",
        h("a", { href: "#/awards" }, "성적·시상 조회"),
        h("button", { class: "btn-sm", onclick: logout }, "로그아웃"))), box);
  const list = h("div");
  const nav = h("nav", { class: "chips", style: "margin-bottom:14px" });
  const info = h("p");
  const banner = h("div", { class: "banner", style: "font-size:16px" });
  const search = h("input", { class: "inp", type: "search", style: "width:100%;margin-bottom:14px", placeholder: "이름·수험번호·학교·접수처 검색",
    oninput: e => { st.query = e.target.value; drawList(); } });
  function drawList() {
    const rows = S.parts, q = st.query.trim();
    const found = rows.filter(r => [r.name, r.number ?? "", r.school, r.location ?? ""].some(v => v.includes(q)));
    banner.textContent = `참가 ${rows.length}명 · 입실 ${rows.filter(r => r.entered).length}명`;
    list.replaceChildren(
      found.length ? h("ul", { class: "vlist" }, found.map(r => h("li", {},
        h("div", { class: "row", style: "justify-content:space-between" }, h("strong", {}, r.name), h("span", {}, r.room ? r.room + "고사실" : "고사실 미배정")),
        h("p", {}, `${r.school} ${r.grade} · ${r.number || "수험번호 미발급"}`),
        h("p", {}, `${r.kind} · ${r.location || "접수처 미기재"}`),
        h("p", {}, `${r.paid ? "입금 확인" : "입금 미확인"} · ${r.entered ? "입실 완료" : "미입실"}`),
        h("p", {}, `점수 ${r.score ?? "—"} · 시상 ${r.award || "—"}`)))) : h("p", { class: "muted" }, "조회된 학생이 없습니다."));
  }
  const update = () => {
    if (!S.compsReady) return box.replaceChildren(h("p", { class: "muted" }, "명단을 불러오는 중…"));
    const c = comp();
    if (!c) return box.replaceChildren(h("p", {}, "등록된 대회가 없습니다."));
    nav.replaceChildren(...S.comps.map(x => h("button", { class: "chip" + (x.id === c.id ? " on" : ""), onclick: () => selectComp(x.id) }, x.name)));
    info.textContent = `${c.date} · ${c.venue}`;
    if (!box.contains(list)) box.replaceChildren(nav, info, banner, search, list);
    drawList();
  };
  return { el, update };
}

/* ───────── 성적·시상 조회 ─────────
   안양시학원연합회 AMC 성적·시상 화면을 앱 안에 그대로 띄움 (같은 주소 아래라 로그인을 이어 줄 수 있음)
   - 앱 관리자: 서버에서 일회용 비밀번호를 받아 바로 관리자 화면으로 들어감 (로그인 화면 없음)
   - 학원 원장님: 앱 로그인 때 입력한 학원 계정으로 바로 우리 학원 화면
   - AMC 위원 계정은 서버 연결이 안 될 때 이름·비밀번호로 한 번 더 시도 */

// 학원 원장님 계정: 성적 쪽 학원 계정(아이디 = 학원 이름)으로 확인한 뒤, 서버에서 받은 앱 원장 계정으로 로그인
// 반환: null = 학원 계정 아님(비밀번호 틀림 포함), { error } = 학원 계정은 맞지만 앱 연결 안 됨, { ok }
let freshAcademy = false;   // 방금 학원 계정으로 로그인했는지
async function academySignIn(cred) {
  const tmp = initializeApp(RESULTS_CONFIG, "acad-" + Date.now());
  try {
    const ta = initializeAuth(tmp, { persistence: inMemoryPersistence });
    let u;
    for (const name of academyKeyOf(cred.id) === RENAMED.key ? [RENAMED.from, RENAMED.mergedName] : [cred.id]) {
      try { u = await signInWithEmailAndPassword(ta, await academyEmail(name), authPw(cred.pw)); break; } catch { /* 다음 계정 */ }
    }
    if (!u) return null;
    const res = await fetch(ACADEMY_KEY_FN, { method: "POST",
      headers: { "Content-Type": "application/json", Authorization: "Bearer " + (await u.user.getIdToken()) }, body: JSON.stringify({ data: {} }) });
    const j = await res.json().catch(() => ({}));
    if (!j.result?.email) return { error: j.error?.message || "학원 계정을 앱에 연결하지 못했습니다. AMC 위원회에 문의해 주세요." };
    freshAcademy = true;
    clearResultsSession();       // 앞사람 성적 화면 로그인이 남아 있지 않게
    location.hash = "#/awards";
    await signInWithEmailAndPassword(auth, j.result.email, j.result.password);
    return { ok: true };
  } catch (e) {
    console.error(e);
    return { error: "로그인하지 못했습니다. 잠시 후 다시 시도해 주세요." };
  } finally { deleteApp(tmp).catch(() => {}); }
}

async function resultsLoginFor() {
  if ((S.role === "admin" || isAcademy()) && auth.currentUser) {
    try {
      const idToken = await auth.currentUser.getIdToken();
      const res = await fetch(RESULTS_FN, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ data: { idToken } }) });
      const j = await res.json();
      if (j.result?.email) return { email: j.result.email, pw: j.result.password };
      console.warn("성적 화면 바로 들어가기 실패", j.error);
    } catch (e) { console.warn("성적 화면 바로 들어가기 실패", e); }
  }
  if (resultsCred) return { email: "s" + (await hexHash("AMC-STAFF|" + normName(resultsCred.id))).slice(0, 24) + STAFF_RESULTS_DOMAIN, pw: authPw(resultsCred.pw) };
  return null;
}

function resultsFrame() {
  const frame = h("iframe", { class: "awards-frame", src: RESULTS_URL, title: "성적·시상 조회" });
  const cover = h("div", { class: "awards-cover" }, h("p", {}, "성적·시상 화면에 연결하는 중…"));
  const wrap = h("div", { class: "awards-wrap" }, frame, cover);
  const reveal = () => cover.remove();
  frame.addEventListener("load", () => {
    if (!wrap.contains(cover)) wrap.append(cover);
    let fa;
    try { fa = frame.contentWindow.firebase?.auth?.(); } catch { fa = null; }
    if (!fa) return reveal();
    const off = fa.onAuthStateChanged(async u => {
      off();
      if (u) return setTimeout(reveal, 300);
      const c = await resultsLoginFor();
      if (!c) return reveal();
      try { await fa.signInWithEmailAndPassword(c.email, c.pw); }
      catch (e) { console.warn("성적 화면 자동 로그인 실패 — 화면에서 직접 로그인", e); }
      setTimeout(reveal, 400);
    });
  });
  setTimeout(reveal, 12000);   // 무슨 일이 있어도 12초 뒤에는 화면을 보여 줌
  return { wrap, reload: () => { frame.src = RESULTS_URL; } };
}

function awardsView() {
  const f = resultsFrame();
  const body = h("div", { class: "awards" },
    h("div", { class: "row", style: "justify-content:space-between;margin-bottom:8px" },
      h("div", { class: "row" }, !isManager() && !isAcademy() ? backButton("back-inline") : "", h("h1", { style: "margin:0" }, "성적·시상 조회")),
      h("div", { class: "row" },
        !isManager() && !isAcademy() ? h("a", { href: "#/view" }, "운영위원 조회") : "",
        h("button", { class: "btn-sm", type: "button", onclick: f.reload }, "새로고침"))),
    f.wrap);
  if (!isManager() && !isAcademy()) return { el: h("main", { class: "viewer" }, body) };
  return { el: body, noCompBar: true };
}

/* 대회 안내 (공용) — 성적·시상 조회 쪽 설정(누구나 읽기)에서 가져옴 */
const INFO_DEFAULT = {
  round: "AMC 안양시 수학경시대회", examDate: "", checkIn: "", place: "", tel: "031-444-6780", bring: "", notes: [],
  host: "(사)안양시학원연합회 보습분과 협의회",
};
function fsValue(v) {
  if (!v) return null;
  if ("stringValue" in v) return v.stringValue;
  if ("integerValue" in v) return Number(v.integerValue);
  if ("doubleValue" in v) return v.doubleValue;
  if ("booleanValue" in v) return v.booleanValue;
  if ("arrayValue" in v) return (v.arrayValue.values || []).map(fsValue);
  return null;
}
async function readResultsSetting(name) {
  const res = await fetch(`https://firestore.googleapis.com/v1/projects/fanmath-login/databases/(default)/documents/settings/${name}?key=${RESULTS_API_KEY}`);
  if (!res.ok) return {};
  const o = {};
  Object.entries((await res.json()).fields || {}).forEach(([k, v]) => { o[k] = fsValue(v); });
  return o;
}
function infoView() {
  const box = h("div", {}, h("p", { class: "muted" }, "불러오는 중…"));
  const el = h("div", { class: "page" }, h("h1", {}, "대회 안내"), box);
  (async () => {
    let cur = {}, res = {};
    try { [cur, res] = await Promise.all([readResultsSetting("current"), readResultsSetting("results")]); } catch {}
    const c = { ...INFO_DEFAULT, ...cur };
    const row = (k, v) => v ? h("tr", {}, h("th", {}, k), h("td", {}, v)) : "";
    box.replaceChildren(
      h("section", { class: "card" }, h("h2", {}, c.round),
        h("div", { class: "tbl-wrap" }, h("table", { class: "tbl info-tbl" }, h("tbody", {},
          row("시험 일시", c.examDate), row("입실", c.checkIn), row("시험 장소", c.place), row("준비물", c.bring), row("문의", c.tel), row("주관", c.host))))),
      (c.notes || []).length ? h("section", { class: "card" }, h("h2", {}, "유의 사항"), h("ul", { class: "info-notes" }, c.notes.map(n => h("li", {}, n)))) : "",
      h("section", { class: "card" }, h("h2", {}, "성적·시상"),
        h("p", {}, res.resultsOpen ? "성적·시상 조회가 열려 있습니다." : "아직 성적·시상 조회 기간이 아닙니다."),
        res.notice ? h("p", { class: "small muted", style: "white-space:pre-line" }, res.notice) : "",
        h("a", { class: "btn", href: "#/awards" }, "성적·시상 조회로 가기")));
  })();
  return { el, noCompBar: true };
}

/* ───────── 문의하기 · 문의 답변 ─────────
   학생·학부모가 문의를 남기면 운영위원(과 관리자)의 「문의 답변」에 뜨고, 게시판 댓글처럼 주고받음 */
const fmtAt = ts => { const d = ts?.toDate?.(); return d ? clockKo.format(d) : "방금"; };
function inquiryThread(q, onChange) {
  const box = h("div", { class: "q-thread" });
  const input = h("textarea", { class: "inp q-input", rows: 3, maxlength: 3000, placeholder: isDesk() ? "답변을 입력하세요" : "추가로 남길 내용을 입력하세요" });
  const btn = h("button", { class: "btn", type: "button" }, isDesk() ? "답변 달기" : "댓글 달기");
  const msg = h("p", { class: "msg", role: "status" });
  let unsub = onSnapshot(collection(db, "inquiries", q.id, "replies"), snap => {
    const list = snap.docs.map(d => ({ id: d.id, ...d.data() })).sort((a, b) => (a.createdAt?.seconds ?? 9e9) - (b.createdAt?.seconds ?? 9e9));
    box.replaceChildren(...list.map(r => h("div", { class: "q-reply" + (r.desk ? " desk" : "") },
      h("div", { class: "q-meta" }, h("b", {}, r.author), r.desk ? h("span", { class: "tag-ok" }, "운영위원") : "", h("span", { class: "muted small" }, fmtAt(r.createdAt))),
      h("p", {}, r.body))));
  }, err => { console.error(err); box.replaceChildren(h("p", { class: "red" }, "댓글을 불러오지 못했습니다.")); });
  btn.onclick = async () => {
    const body = input.value.trim();
    if (!body) return;
    btn.disabled = true; msg.textContent = "";
    const author = isDesk() ? (S.me?.title ? `${S.me.username} ${S.me.title}` : (S.me?.username || "관리자")) : (S.me?.username || "");
    try {
      const b = writeBatch(db);
      b.set(doc(collection(db, "inquiries", q.id, "replies")), { uid: auth.currentUser.uid, author, desk: isDesk(), body, createdAt: serverTimestamp() });
      b.update(doc(db, "inquiries", q.id), { lastAt: serverTimestamp(), lastBy: isDesk() ? "desk" : "family", lastName: author, n: increment(1) });
      await b.commit();
      input.value = ""; onChange?.();
    } catch (e) { console.error(e); msg.textContent = "올리지 못했습니다. 다시 시도해 주세요."; }
    btn.disabled = false;
  };
  const el = h("div", { class: "q-open" }, box, input, h("div", { class: "row", style: "margin-top:8px" }, btn, msg));
  return { el, stop: () => { unsub?.(); unsub = null; } };
}
function inquiryCard(q, open, toggle) {
  const done = q.lastBy === "desk";
  return h("article", { class: "card q-card" + (open ? " on" : "") },
    h("button", { class: "q-head", type: "button", onclick: toggle },
      h("div", { class: "q-meta" }, h("span", { class: done ? "tag-ok" : "tag-wait" }, done ? "답변 완료" : "답변 대기"),
        isDesk() ? h("b", {}, `${q.studentName} ${q.role === "parent" ? "학부모" : "학생"}`) : "",
        h("span", { class: "muted small" }, fmtAt(q.createdAt) + (q.n ? ` · 댓글 ${q.n}` : "")),
        isDesk() && q.compName ? h("span", { class: "muted small" }, q.compName) : ""),
      h("p", { class: "q-body" }, q.body)));
}
function inquiryBoard(mode) {   // mode: ask(학생·학부모) | desk(운영위원)
  const listBox = h("div");
  const st = { items: [], open: null, filter: mode === "desk" ? "wait" : "" };
  let thread = null, unsub = null;
  const chips = h("nav", { class: "chips", style: "margin-bottom:12px" });
  function draw() {
    if (mode === "desk") chips.replaceChildren(...[["wait", "답변 대기"], ["", "전체"]].map(([k, t]) =>
      h("button", { class: "chip" + (st.filter === k ? " on" : ""), onclick: () => { st.filter = k; draw(); } },
        t + (k === "wait" ? ` ${st.items.filter(q => q.lastBy !== "desk").length}` : ""))));
    const items = st.items.filter(q => st.filter !== "wait" || q.lastBy !== "desk");
    if (thread && !items.some(q => q.id === st.open)) { thread.stop(); thread = null; st.open = null; }
    listBox.replaceChildren(...(items.length ? items.map(q => {
      const open = st.open === q.id;
      const card = inquiryCard(q, open, () => {
        thread?.stop(); thread = null;
        st.open = open ? null : q.id; draw();
      });
      if (open) { thread ??= inquiryThread(q); card.append(thread.el); }
      return card;
    }) : [h("p", { class: "muted", style: "padding:20px 0;text-align:center" }, mode === "desk" ? (st.filter === "wait" ? "답변을 기다리는 문의가 없습니다." : "들어온 문의가 없습니다.") : "남긴 문의가 없습니다.")]));
  }
  const src = mode === "desk" ? collection(db, "inquiries") : query(collection(db, "inquiries"), where("uid", "==", auth.currentUser?.uid ?? "-"));
  unsub = onSnapshot(src, snap => {
    st.items = snap.docs.map(d => ({ id: d.id, ...d.data() }))
      .sort((a, b) => (b.lastAt?.seconds ?? 9e9) - (a.lastAt?.seconds ?? 9e9));
    draw();
  }, err => { console.error(err); listBox.replaceChildren(h("p", { class: "red" }, "문의를 불러오지 못했습니다. 보안 규칙이 최신인지 확인해 주세요.")); });
  return { chips, listBox, destroy: () => { unsub?.(); thread?.stop(); } };
}
function askView() {
  const board = inquiryBoard("ask");
  const input = h("textarea", { class: "inp q-input", rows: 4, maxlength: 3000, placeholder: "궁금한 점을 적어 주세요. 운영위원이 확인 후 답변드립니다." });
  const btn = h("button", { class: "btn", type: "button" }, "문의 남기기");
  const msg = h("p", { class: "msg", role: "status" });
  btn.onclick = async () => {
    const body = input.value.trim();
    if (!body) return msg.textContent = "내용을 적어 주세요.";
    btn.disabled = true; msg.textContent = "";
    try {
      await addDoc(collection(db, "inquiries"), { uid: auth.currentUser.uid, author: S.me?.username || "", role: S.role,
        studentName: S.me?.studentName || "", compId: S.me?.compId || "", compName: comp()?.name || "", body,
        createdAt: serverTimestamp(), lastAt: serverTimestamp(), lastBy: "family", lastName: S.me?.username || "", n: 0 });
      input.value = ""; msg.textContent = "문의를 남겼습니다. 답변이 달리면 아래 목록에 「답변 완료」로 표시됩니다.";
    } catch (e) { console.error(e); msg.textContent = "남기지 못했습니다. 다시 시도해 주세요."; }
    btn.disabled = false;
  };
  const el = h("div", { class: "page" }, h("h1", {}, "문의하기"),
    h("section", { class: "card" }, h("h2", {}, "새 문의"), input, h("div", { class: "row", style: "margin-top:10px" }, btn, msg)),
    h("h2", { style: "margin:24px 0 10px" }, "내 문의"), board.listBox);
  return { el, noCompBar: true, destroy: board.destroy };
}
function inquiriesView() {
  const board = inquiryBoard("desk");
  const el = h("div", { class: "page" }, h("h1", {}, "문의 답변"),
    h("p", { class: "muted small", style: "margin:-8px 0 14px" }, "학생·학부모가 남긴 문의입니다. 눌러서 열고 답변을 달면 문의한 사람 화면에 바로 보입니다."),
    board.chips, board.listBox);
  return { el, noCompBar: true, destroy: board.destroy };
}

/* ───────── 학원 원장님 화면 ─────────
   우리 학원(접수 명단의 학원명이 학원 계정과 같은 학생)만 보임 — 파이어베이스 규칙에서도 막혀 있음 */
const clockKo = new Intl.DateTimeFormat("ko-KR", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" });
function academyStudentsView() {
  const body = h("div");
  const el = h("div", { class: "page" }, h("h1", {}, "우리 학원 참가 학생"), body);
  const st = { q: "" };
  const search = h("input", { class: "inp", type: "search", placeholder: "이름·학교·수험번호 검색", style: "width:100%;max-width:360px;margin-bottom:12px",
    oninput: e => { st.q = e.target.value.trim(); draw(); } });
  const banner = h("div", { class: "banner" }), tbl = h("div");
  function draw() {
    const rows = [...S.parts].sort((a, b) => gradeLabel(a).localeCompare(gradeLabel(b), "ko") || a.name.localeCompare(b.name, "ko", { numeric: true }));
    banner.replaceChildren(h("span", {}, `참가 ${rows.length}명`), h("span", {}, `재료비 입금 ${rows.filter(r => r.paid).length}명`),
      h("span", {}, `수험번호 발급 ${rows.filter(r => r.number).length}명`));
    const shown = rows.filter(r => !st.q || [r.name, r.school, r.number ?? ""].some(v => String(v).includes(st.q)));
    tbl.replaceChildren(shown.length ? h("div", { class: "tbl-wrap" }, h("table", { class: "tbl" },
      h("thead", {}, h("tr", {}, ["이름", "학교", "학년", "응시학년", "수험번호", "고사실", "재료비"].map(t => h("th", {}, t)))),
      h("tbody", {}, shown.map(r => h("tr", {}, h("td", {}, h("b", {}, r.name)), h("td", {}, r.school), h("td", {}, r.grade), h("td", {}, gradeLabel(r)),
        h("td", {}, r.number || "미발급"), h("td", {}, r.room ? r.room + "고사실" : "미배정"),
        h("td", {}, r.paid ? h("span", { class: "tag-ok" }, "입금 확인") : h("span", { class: "red" }, "미확인"))))))) : h("p", { class: "muted" }, rows.length ? "검색 결과가 없습니다." : "이 대회에 접수된 우리 학원 학생이 없습니다."));
  }
  const update = () => {
    const c = needComp(body); if (!c) return;
    if (!body.contains(tbl)) body.replaceChildren(h("p", { class: "muted", style: "margin-top:-8px" }, `${c.name} · ${c.date} · ${c.venue}`), banner, search, tbl);
    draw();
  };
  return { el, update };
}
function academyEntryView() {
  const body = h("div");
  const el = h("div", { class: "page" }, h("h1", {}, "입실 현황"), body);
  const st = { filter: "" };
  const banner = h("div", { class: "banner" }), chips = h("nav", { class: "chips", style: "margin-bottom:12px" }), tbl = h("div");
  function draw() {
    const rows = [...S.parts].sort((a, b) => (Number(a.room) || 9999) - (Number(b.room) || 9999) || a.name.localeCompare(b.name, "ko", { numeric: true }));
    const inN = rows.filter(r => r.entered).length;
    banner.replaceChildren(h("span", {}, `입실 ${inN}명`), h("span", {}, `미입실 ${rows.length - inN}명`), h("span", {}, `전체 ${rows.length}명`));
    chips.replaceChildren(...[["", "전체"], ["in", "입실"], ["out", "미입실"]].map(([k, t]) =>
      h("button", { class: "chip" + (st.filter === k ? " on" : ""), onclick: () => { st.filter = k; draw(); } }, t)));
    const shown = rows.filter(r => !st.filter || (st.filter === "in" ? r.entered : !r.entered));
    tbl.replaceChildren(shown.length ? h("div", { class: "tbl-wrap" }, h("table", { class: "tbl" },
      h("thead", {}, h("tr", {}, ["이름", "학교·학년", "수험번호", "고사실", "입실"].map(t => h("th", {}, t)))),
      h("tbody", {}, shown.map(r => h("tr", {}, h("td", {}, h("b", {}, r.name)), h("td", {}, `${r.school} ${r.grade}`), h("td", {}, r.number || "—"),
        h("td", {}, r.room ? r.room + "고사실" : "미배정"),
        h("td", {}, r.entered ? h("span", { class: "tag-ok" }, "입실 " + clockKo.format(new Date(r.entered))) : h("span", { class: "muted" }, "미입실"))))))) : h("p", { class: "muted" }, "해당하는 학생이 없습니다."));
  }
  const update = () => {
    const c = needComp(body); if (!c) return;
    if (!body.contains(tbl)) body.replaceChildren(h("p", { class: "muted", style: "margin-top:-8px" }, "시험 당일 QR 입실이 처리되면 바로 반영됩니다."), banner, chips, tbl);
    draw();
  };
  return { el, update };
}

/* ───────── 지출 기록 (가안) ─────────
   대회별로 이월금액 + 대회수익(재료비 입금 × 1인 재료비 + 기타 수입) − 지출 = 잔액
   관리부 전용 칸(competitions/{대회}/admin/ledger)에 저장 — 원장님·조회 계정은 읽을 수 없음 */
const LEDGER_DRAFT = () => ({
  carry: 0, fee: 0,
  income: [{ name: "후원·협찬금", amount: 0 }],
  expenses: ["문제 출제·검토비", "시험지 인쇄비", "상장·트로피·메달", "시상품", "장소 사용료",
    "감독관 수고비", "운영진 식대·간식", "현수막·홍보물", "소모품·택배비"].map(name => ({ date: "", name, amount: 0, memo: "" })),
});
const won = n => (Number(n) || 0).toLocaleString("ko-KR") + "원";
const toNum = v => Number(String(v ?? "").replace(/[^\d-]/g, "")) || 0;

function ledgerView() {
  const body = h("div");
  const el = h("div", { class: "page" }, h("h1", {}, "지출 기록"), body);
  let builtFor = null, L = null, dirty = false;
  const msg = h("p", { class: "msg", role: "status" });
  const stats = h("section", { class: "stats ledger-stats" });
  const incomeBox = h("div"), expBox = h("div");

  const paidCount = () => S.parts.filter(r => r.paid).length;
  const totals = () => {
    const fees = paidCount() * toNum(L.fee);
    const income = fees + L.income.reduce((a, x) => a + toNum(x.amount), 0);
    const spent = L.expenses.reduce((a, x) => a + toNum(x.amount), 0);
    return { fees, income, spent, balance: toNum(L.carry) + income - spent };
  };
  function drawStats() {
    const t = totals();
    stats.replaceChildren(...[["이월금액", toNum(L.carry)], ["대회수익", t.income], ["지출금액", t.spent], ["잔액", t.balance]].map(([k, v], i) =>
      h("div", { class: "stat" + (i === 3 ? " ledger-balance" : "") }, h("p", {}, k), h("b", { class: v < 0 ? "red" : "" }, won(v)))));
    feeAuto.textContent = `재료비 입금 ${paidCount()}명 × ${won(toNum(L.fee))} = ${won(t.fees)}`;
  }
  const touch = () => { dirty = true; msg.textContent = "저장하지 않은 변경이 있습니다."; drawStats(); };
  const money = (obj, key) => {
    const inp = h("input", { class: "inp money", inputmode: "numeric", value: toNum(obj[key]) ? toNum(obj[key]).toLocaleString("ko-KR") : "", placeholder: "0",
      oninput: e => { obj[key] = toNum(e.target.value); touch(); },
      onblur: e => { e.target.value = toNum(obj[key]) ? toNum(obj[key]).toLocaleString("ko-KR") : ""; } });
    return inp;
  };
  const text = (obj, key, ph, type = "text") => h("input", { class: "inp", type, value: obj[key] ?? "", placeholder: ph, oninput: e => { obj[key] = e.target.value; touch(); } });
  const delBtn = (list, i, redraw) => h("button", { class: "btn-sm red", type: "button", onclick: () => { list.splice(i, 1); touch(); redraw(); } }, "삭제");

  function drawIncome() {
    incomeBox.replaceChildren(
      h("div", { class: "tbl-wrap" }, h("table", { class: "tbl ledger-tbl" },
        h("thead", {}, h("tr", {}, h("th", {}, "수입 항목"), h("th", {}, "금액"), h("th", {}, ""))),
        h("tbody", {}, L.income.map((x, i) => h("tr", {}, h("td", {}, text(x, "name", "예: 후원금")), h("td", {}, money(x, "amount")), h("td", {}, delBtn(L.income, i, drawIncome))))))),
      h("button", { class: "btn-line", type: "button", style: "margin-top:10px", onclick: () => { L.income.push({ name: "", amount: 0 }); touch(); drawIncome(); } }, "+ 수입 항목 추가"));
    labelTables(incomeBox);
  }
  function drawExpenses() {
    expBox.replaceChildren(
      h("div", { class: "tbl-wrap" }, h("table", { class: "tbl ledger-tbl" },
        h("thead", {}, h("tr", {}, h("th", {}, "날짜"), h("th", {}, "지출 항목"), h("th", {}, "금액"), h("th", {}, "비고"), h("th", {}, ""))),
        h("tbody", {}, L.expenses.map((x, i) => h("tr", {},
          h("td", {}, text(x, "date", "", "date")), h("td", {}, text(x, "name", "예: 시험지 인쇄비")), h("td", {}, money(x, "amount")),
          h("td", {}, text(x, "memo", "업체·영수증 등")), h("td", {}, delBtn(L.expenses, i, drawExpenses))))))),
      h("button", { class: "btn-line", type: "button", style: "margin-top:10px", onclick: () => { L.expenses.push({ date: new Date().toISOString().slice(0, 10), name: "", amount: 0, memo: "" }); touch(); drawExpenses(); } }, "+ 지출 항목 추가"));
    labelTables(expBox);
  }
  const feeAuto = h("p", { class: "small muted", style: "margin:6px 0 0" });
  const saveBtn = h("button", { class: "btn", type: "button", onclick: save }, "저장");
  async function save() {
    const c = comp(); if (!c) return;
    saveBtn.disabled = true; msg.textContent = "저장 중…";
    const clean = {
      carry: toNum(L.carry), fee: toNum(L.fee),
      income: L.income.filter(x => x.name || toNum(x.amount)).map(x => ({ name: String(x.name || "").trim(), amount: toNum(x.amount) })),
      expenses: L.expenses.filter(x => x.name || toNum(x.amount)).map(x => ({ date: x.date || "", name: String(x.name || "").trim(), amount: toNum(x.amount), memo: String(x.memo || "").trim() })),
      updatedAt: serverTimestamp(), updatedBy: S.me?.username || "",
    };
    try {
      await setDoc(doc(db, "competitions", c.id, "admin", "ledger"), clean);
      if (c.ledger) await updateDoc(doc(db, "competitions", c.id), { ledger: deleteField() });   // 예전 위치에 있던 것 정리
      dirty = false; savedAt = { at: new Date(), by: clean.updatedBy }; msg.textContent = "저장했습니다.";
    }
    catch (e) { console.error(e); msg.textContent = "저장하지 못했습니다. 다시 시도해 주세요."; }
    saveBtn.disabled = false;
  }
  async function exportXlsx() {
    const c = comp(); if (!c) return;
    try {
      const ExcelJS = await loadExcel(), wb = new ExcelJS.Workbook(), ws = wb.addWorksheet("지출 기록");
      const t = totals();
      ws.columns = [{ width: 14 }, { width: 28 }, { width: 16 }, { width: 30 }];
      ws.addRow([c.name + " 지출 기록"]).font = { bold: true, size: 14 };
      ws.addRow([]);
      [["이월금액", toNum(L.carry)], ["대회수익", t.income], ["지출금액", t.spent], ["잔액", t.balance]].forEach(([k, v]) => { const r = ws.addRow(["", k, v]); r.getCell(3).numFmt = "#,##0"; r.font = { bold: k === "잔액" }; });
      ws.addRow([]); ws.addRow(["", "수입 항목", "금액"]).font = { bold: true };
      ws.addRow(["", `재료비 (${paidCount()}명 × ${toNum(L.fee).toLocaleString("ko-KR")}원)`, t.fees]).getCell(3).numFmt = "#,##0";
      L.income.forEach(x => { ws.addRow(["", x.name, toNum(x.amount)]).getCell(3).numFmt = "#,##0"; });
      ws.addRow([]); ws.addRow(["날짜", "지출 항목", "금액", "비고"]).font = { bold: true };
      L.expenses.forEach(x => { ws.addRow([x.date, x.name, toNum(x.amount), x.memo]).getCell(3).numFmt = "#,##0"; });
      const buf = await wb.xlsx.writeBuffer();
      await download(new Blob([buf], { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" }), `${c.name}_지출기록.xlsx`);
    } catch (e) { alert(e.message || "엑셀을 만들지 못했습니다."); }
  }

  let savedAt = null;
  async function build(c) {
    builtFor = c.id; dirty = false; msg.textContent = "";
    body.replaceChildren(h("p", { class: "muted" }, "불러오는 중…"));
    let saved = null;
    try { const d = await getDoc(doc(db, "competitions", c.id, "admin", "ledger")); saved = d.exists() ? d.data() : null; } catch (e) { console.error(e); }
    saved ??= c.ledger ?? null;   // 예전 위치
    if (builtFor !== c.id) return;
    L = saved ? JSON.parse(JSON.stringify({ carry: saved.carry ?? 0, fee: saved.fee ?? 0, income: saved.income ?? [], expenses: saved.expenses ?? [] })) : LEDGER_DRAFT();
    body.replaceChildren(
      saved ? "" : h("p", { class: "ledger-note" }, "가안 항목이 채워져 있습니다. 금액을 넣고 필요 없는 항목은 지운 뒤 저장해 주세요."),
      stats,
      h("section", { class: "card", style: "margin-top:20px" }, h("h2", {}, "이월금액"),
        h("label", {}, "지난 대회에서 넘어온 금액", money(L, "carry"))),
      h("section", { class: "card" }, h("h2", {}, "대회수익"),
        h("label", {}, "1인 재료비", money(L, "fee")), feeAuto,
        h("p", { class: "small muted" }, "재료비는 「재료비 관리」에서 입금 확인한 인원으로 자동 계산됩니다."),
        h("div", { style: "margin-top:14px" }, incomeBox)),
      h("section", { class: "card" }, h("h2", {}, "지출금액"), expBox),
      h("div", { class: "row ledger-actions" }, saveBtn, h("button", { class: "btn-line", type: "button", onclick: exportXlsx }, "엑셀 내려받기"), msg),
      saved?.updatedAt ? h("p", { class: "small muted" }, `마지막 저장: ${saved.updatedAt.toDate?.().toLocaleString("ko-KR") ?? ""}${saved.updatedBy ? " · " + saved.updatedBy : ""}`) : "");
    drawIncome(); drawExpenses(); drawStats();
  }
  const update = () => {
    const c = needComp(body); if (!c) { builtFor = null; return; }
    if (builtFor !== c.id) {
      if (dirty && builtFor && !confirm("저장하지 않은 지출 기록이 있습니다. 버리고 다른 대회로 바꿀까요?")) { selectComp(builtFor); return; }
      build(c);
    } else drawStats();
  };
  return { el, update };
}

/* ───────── 시작 ───────── */
window.addEventListener("hashchange", render);
if (configured) {
  onAuthStateChanged(auth, async user => {
    if (S.settingUp) return;
    // 자동 로그인 상자가 생기기 전에 저장된 로그인은 한 번 풀어서 다시 고르게 함
    if (user && localStorage.getItem(AUTO_KEY) === null) { await signOut(auth); return; }
    S.user = user; S.role = null;
    if (user) {
      try { S.me = (await getDoc(doc(db, "users", user.uid))).data() ?? null; S.role = S.me?.role ?? null; if (S.role === "academy" && S.me.username) S.me.username = academyLabel(S.me.username); } catch { S.me = null; S.role = null; }
      if (!S.role) { await signOut(auth); alert("접속 권한이 없는 계정입니다. 관리자에게 문의해 주세요."); return; }
    }
    // 합쳐지기 전 계정으로 자동 로그인된 원장님: 한 번 다시 로그인하면 합쳐진 학원으로 들어감
    if (S.role === "academy" && S.me.academyKey === RENAMED.merged && !freshAcademy) { clearResultsSession(); await signOut(auth); return; }
    S.authReady = true;
    if (S.role) watchComps(); else { unsubComps?.(); unsubParts?.(); unsubComps = unsubParts = null; watchingFor = null; S.comps = []; S.parts = []; S.compsReady = false; }
    render();
  });
} else render();
