/* =========================================================
   نبيه – نظام المراقبة الذكي (واجهة الشركة)
   التعرف على الوجه داخل المتصفح (face-api.js)
   البيانات تُحفظ على الخادم وتتزامن بين أجهزة الشركة
   ========================================================= */
'use strict';

const MODEL_URL = 'https://cdn.jsdelivr.net/npm/@vladmandic/face-api@1/model/';
const PREFS_KEY = 'nabeeh_prefs';
const LOCALE = 'ar-SA-u-ca-gregory-nu-latn';
const DAY = 86400000;
const AVATAR = "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 64 64'%3E%3Crect width='64' height='64' fill='%232e1065'/%3E%3Ccircle cx='32' cy='25' r='11' fill='%23a855f7'/%3E%3Cpath d='M12 56c3-11 11-16 20-16s17 5 20 16' fill='%23a855f7'/%3E%3C/svg%3E";
const STRANGER_IMG = "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 64 64'%3E%3Crect width='64' height='64' fill='%234c0519'/%3E%3Ctext x='32' y='42' font-size='30' text-anchor='middle' fill='%23f43f5e'%3E%3F%3C/text%3E%3C/svg%3E";

const COMPANY_DEFAULTS = { threshold: 0.5, cooldown: 30, strangerFrames: 3, interval: 200, workStart: '08:00' };
const PREF_DEFAULTS = { sound: true, notify: true, speak: false, voice: true, mirror: true };
const VISION_CDN = 'https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10';
const BODY_MODEL = 'https://storage.googleapis.com/mediapipe-models/object_detector/efficientdet_lite0/float16/1/efficientdet_lite0.tflite';
const C_EMP = '#22c55e', C_STRANGER = '#f43f5e', C_UNKNOWN = '#fbbf24';

/* ================= الحالة ================= */
let ME = null;              // { user, company, support }
let IS_MANAGER = false;
const prefs = { ...PREF_DEFAULTS, ...JSON.parse(localStorage.getItem(PREFS_KEY) || '{}') };
const savePrefs = () => localStorage.setItem(PREFS_KEY, JSON.stringify(prefs));
let db = { employees: [], logs: [], alerts: [], lastSeen: {}, focusTrack: {}, settings: { ...COMPANY_DEFAULTS, ...prefs } };
let logIds = new Set(), empVersion = '', lastSync = 0;
const dirtyPresence = new Set();

function loadData(d) {
  db.employees = d.employees.map(e => ({ id: e.id, name: e.name, job: e.job, dept: e.dept, focus: e.focus, photo: e.photo, descriptors: e.descriptors, createdAt: e.createdAt }));
  db.lastSeen = {}; db.focusTrack = {};
  d.employees.forEach(e => { db.lastSeen[e.id] = Math.max(db.lastSeen[e.id] || 0, e.lastSeen || 0); db.focusTrack[e.id] = e.focusTrack || []; });
  db.logs = d.logs; logIds = new Set(d.logs.map(l => l.id));
  db.alerts = d.alerts;
  applyCompanySettings(d.settings);
  empVersion = d.empVersion; lastSync = d.now;
}
function applyCompanySettings(s) {
  Object.assign(db.settings, COMPANY_DEFAULTS, s || {}, prefs);
}

/* ================= المزامنة مع الخادم ================= */
const OUTBOX_KEY = () => `nabeeh_outbox_${ME?.user.id || ''}`;
let outbox = [];
function enqueue(method, url, body) {
  outbox.push({ method, url, body });
  try { localStorage.setItem(OUTBOX_KEY(), JSON.stringify(outbox)); } catch (e) { }
  flush();
}
let flushing = false;
async function flush() {
  if (flushing || !outbox.length) return;
  flushing = true;
  try {
    while (outbox.length) {
      const it = outbox[0];
      try { await api(it.method, it.url, it.body); }
      catch (e) {
        // انقطاع الشبكة أو الخادم: نعيد المحاولة لاحقاً. أخطاء البيانات نتجاهلها
        if (e.network || !e.status || e.status >= 500 || [401, 402, 408, 429].includes(e.status)) { setNet('pending'); break; }
      }
      outbox.shift();
      try { localStorage.setItem(OUTBOX_KEY(), JSON.stringify(outbox)); } catch (e) { }
    }
    if (!outbox.length) setNet('ok');
  } finally { flushing = false; }
}
function setNet(state) {
  const map = { ok: ['ok', 'متصل بالخادم'], pending: ['loading', `بانتظار الإرسال (${outbox.length})`], error: ['error', 'غير متصل بالخادم'] };
  setStatus('net', ...map[state]);
}

async function pushPresence() {
  if (!dirtyPresence.size) return;
  const items = [...dirtyPresence].map(id => ({ id, lastSeen: db.lastSeen[id] || 0, focusTrack: db.focusTrack[id] || [] }));
  dirtyPresence.clear();
  try { await api('POST', '/api/presence', { items }); }
  catch (e) { items.forEach(i => dirtyPresence.add(i.id)); }
}

// استقبال الأحداث من أجهزة الشركة الثانية (إشعارات للمدير وهو في مكتبه)
async function poll() {
  try {
    const c = await api('GET', `/api/changes?since=${lastSync - 30000}`);
    lastSync = c.now;
    setNet(outbox.length ? 'pending' : 'ok');
    let changed = false;
    if (c.empVersion !== empVersion) { await reloadEmployees(); changed = true; }
    for (const l of c.logs) {
      if (logIds.has(l.id)) continue;
      logIds.add(l.id); db.logs.push(l); changed = true;
      const emp = empById(l.empId);
      if (emp && Date.now() - l.time < 5 * 60000) {
        if (emp.focus) { playChime(); toast(`⭐ <b>${esc(emp.name)}</b> (تحت التركيز) دخل الآن`, 'focus'); notify('⭐ نبيه – موظف تحت التركيز', `${emp.name} دخل الآن`); }
        else toast(`✅ دخل <b>${esc(emp.name)}</b>`, 'success');
      }
    }
    db.logs.sort((a, b) => a.time - b.time);
    for (const a of c.alerts) {
      const ex = db.alerts.find(x => x.id === a.id);
      if (ex) { ex.count = Math.max(ex.count, a.count); ex.lastTime = Math.max(ex.lastTime, a.lastTime); continue; }
      db.alerts.unshift(a); changed = true;
      if (Date.now() - a.time < 5 * 60000) {
        playAlarm(); toast('🚨 <b>إنذار:</b> تم رصد شخص غريب!', 'danger'); notify('🚨 نبيه – شخص غريب', 'تم رصد شخص غير مسجل أمام الكاميرا');
      }
    }
    db.alerts.sort((a, b) => b.time - a.time);
    for (const p of c.presence) if (p.lastSeen > (db.lastSeen[p.id] || 0)) db.lastSeen[p.id] = p.lastSeen;
    const before = JSON.stringify([db.settings.threshold, db.settings.cooldown, db.settings.workStart, db.settings.interval, db.settings.strangerFrames]);
    applyCompanySettings(c.settings);
    if (JSON.stringify([db.settings.threshold, db.settings.cooldown, db.settings.workStart, db.settings.interval, db.settings.strangerFrames]) !== before) { buildMatcher(); fillSettings(); }
    if (c.company) { ME.company = c.company; renderAccount(); }
    if (changed) renderAll();
  } catch (e) { if (e.network) setNet('error'); }
}
async function reloadEmployees() {
  const r = await api('GET', '/api/employees');
  db.employees = r.employees.map(e => ({ id: e.id, name: e.name, job: e.job, dept: e.dept, focus: e.focus, photo: e.photo, descriptors: e.descriptors, createdAt: e.createdAt }));
  r.employees.forEach(e => {
    if ((e.lastSeen || 0) > (db.lastSeen[e.id] || 0)) db.lastSeen[e.id] = e.lastSeen;
    if (!db.focusTrack[e.id]) db.focusTrack[e.id] = e.focusTrack || [];
  });
  empVersion = r.empVersion;
  buildMatcher();
}

/* ================= أدوات ================= */
const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 9);
const empById = id => db.employees.find(e => e.id === id);
const roundDesc = d => Array.from(d).map(v => +v.toFixed(4));

function startOfDay(t = Date.now()) { const d = new Date(t); d.setHours(0, 0, 0, 0); return d.getTime(); }
function rangeStart(r) {
  const s = startOfDay();
  return { today: s, yesterday: s - DAY, week: s - 6 * DAY, month: s - 29 * DAY }[r] ?? 0;
}
const rangeEnd = r => (r === 'yesterday' ? startOfDay() : Infinity);
const RANGE_LABEL = { today: 'اليوم', yesterday: 'أمس', week: 'خلال آخر 7 أيام', month: 'خلال آخر 30 يوم', all: 'خلال آخر 60 يوم' };
function logsIn(r, empId) {
  const a = rangeStart(r), b = rangeEnd(r);
  return db.logs.filter(l => l.time >= a && l.time < b && (!empId || l.empId === empId));
}
function alertsIn(r) {
  const a = rangeStart(r), b = rangeEnd(r);
  return db.alerts.filter(x => x.time >= a && x.time < b);
}
const fmtTime = t => new Date(t).toLocaleTimeString(LOCALE, { hour: '2-digit', minute: '2-digit' });
const fmtDate = t => new Date(t).toLocaleDateString(LOCALE, { weekday: 'long', day: 'numeric', month: 'long' });
const fmtDT = t => `${new Date(t).toLocaleDateString(LOCALE, { day: 'numeric', month: 'short' })} – ${fmtTime(t)}`;
function fmtAgo(t) {
  const s = Math.floor((Date.now() - t) / 1000);
  if (s < 15) return 'الآن';
  if (s < 60) return `منذ ${s} ثانية`;
  const m = Math.floor(s / 60); if (m < 60) return `منذ ${m} دقيقة`;
  const h = Math.floor(m / 60); if (h < 24) return `منذ ${h} ساعة`;
  return `منذ ${Math.floor(h / 24)} يوم`;
}
function fmtDur(ms) {
  const m = Math.round(ms / 60000);
  if (m < 1) return 'أقل من دقيقة';
  if (m < 60) return `${m} دقيقة`;
  return `${Math.floor(m / 60)} س ${m % 60} د`;
}
function countTxt(c) {
  if (c === 0) return 'ولا مرة';
  if (c === 1) return 'مرة واحدة';
  if (c === 2) return 'مرتين';
  if (c <= 10) return `${c} مرات`;
  return `${c} مرة`;
}
function isOnCamNow(id) { return Date.now() - (db.lastSeen[id] || 0) < 20000; }
function minutesOfDay(t) { const d = new Date(t); return d.getHours() * 60 + d.getMinutes(); }
function workStartMin() { const [h, m] = (db.settings.workStart || '08:00').split(':').map(Number); return h * 60 + (m || 0); }
function firstEntryToday(id) { const l = logsIn('today', id); return l.length ? l[0] : null; }

/* ================= الأصوات والإشعارات ================= */
let audioCtx = null;
function tone(freq, start, dur, type = 'sine', vol = 0.2) {
  audioCtx ||= new (window.AudioContext || window.webkitAudioContext)();
  if (audioCtx.state === 'suspended') audioCtx.resume();
  const o = audioCtx.createOscillator(), g = audioCtx.createGain();
  o.type = type; o.frequency.value = freq;
  g.gain.setValueAtTime(vol, audioCtx.currentTime + start);
  g.gain.exponentialRampToValueAtTime(0.001, audioCtx.currentTime + start + dur);
  o.connect(g).connect(audioCtx.destination);
  o.start(audioCtx.currentTime + start); o.stop(audioCtx.currentTime + start + dur);
}
function playAlarm() {
  if (!prefs.sound) return;
  try { for (let i = 0; i < 3; i++) { tone(880, i * 0.36, 0.17, 'square', 0.12); tone(620, i * 0.36 + 0.18, 0.17, 'square', 0.12); } } catch (e) { }
}
function playChime() { if (prefs.sound) try { tone(660, 0, 0.25); tone(880, 0.12, 0.25); tone(1320, 0.24, 0.4); } catch (e) { } }
function playSoft() { if (prefs.sound) try { tone(990, 0, 0.12, 'sine', 0.08); } catch (e) { } }

async function askNotifyPermission() {
  if (!('Notification' in window)) return false;
  if (Notification.permission === 'granted') return true;
  if (Notification.permission === 'denied') return false;
  return (await Notification.requestPermission()) === 'granted';
}
function notify(title, body) {
  if (!prefs.notify || !('Notification' in window) || Notification.permission !== 'granted') return;
  try {
    const n = new Notification(title, { body, icon: $('link[rel=icon]').href, tag: title + body, requireInteraction: title.includes('غريب') });
    n.onclick = () => { window.focus(); n.close(); };
  } catch (e) {
    // بعض الجوالات تتطلب Service Worker
    navigator.serviceWorker?.getRegistration().then(r => r?.showNotification(title, { body }));
  }
}
let titleFlash = null;
function flashTitle(msg) {
  if (!document.hidden) return;
  clearInterval(titleFlash);
  let on = false;
  titleFlash = setInterval(() => { document.title = (on = !on) ? msg : 'نبيه'; }, 1000);
}
document.addEventListener('visibilitychange', () => { if (!document.hidden) { clearInterval(titleFlash); updateBadge(); } });

/* ================= حالة النظام ================= */
function setStatus(kind, state, text) {
  const el = $(`#status-${kind}`); if (!el) return;
  el.querySelector('.dot').className = `dot ${state}`;
  el.querySelector('span').textContent = text;
}

/* ================= نماذج الذكاء الاصطناعي ================= */
let modelsReady = false;
async function loadModels() {
  setStatus('model', 'loading', 'جاري تحميل نماذج الذكاء...');
  if (typeof faceapi === 'undefined') { setStatus('model', 'error', 'تعذر تحميل مكتبة التعرف'); return; }
  try {
    try { await faceapi.tf.setBackend('webgl'); } catch (e) { }
    await faceapi.tf.ready();
    await Promise.all([
      faceapi.nets.tinyFaceDetector.loadFromUri(MODEL_URL),
      faceapi.nets.ssdMobilenetv1.loadFromUri(MODEL_URL),
      faceapi.nets.faceLandmark68Net.loadFromUri(MODEL_URL),
      faceapi.nets.faceRecognitionNet.loadFromUri(MODEL_URL),
    ]);
    modelsReady = true;
    buildMatcher();
    setStatus('model', 'ok', 'نماذج الذكاء جاهزة');
    loadBodyModel();
  } catch (e) {
    console.error(e);
    setStatus('model', 'error', 'فشل تحميل النماذج');
    toast('فشل تحميل نماذج التعرف، تأكد من الاتصال بالإنترنت', 'danger');
  }
}
// كشف جسم الشخص كامل (MediaPipe) لرسم حدود حوله
let bodyDetector = null;
async function loadBodyModel() {
  try {
    const v = await import(`${VISION_CDN}/vision_bundle.mjs`);
    const fs = await v.FilesetResolver.forVisionTasks(`${VISION_CDN}/wasm`);
    const opts = delegate => ({ baseOptions: { modelAssetPath: BODY_MODEL, delegate }, runningMode: 'VIDEO', categoryAllowlist: ['person'], scoreThreshold: 0.45, maxResults: 6 });
    try { bodyDetector = await v.ObjectDetector.createFromOptions(fs, opts('GPU')); }
    catch (e) { bodyDetector = await v.ObjectDetector.createFromOptions(fs, opts('CPU')); }
  } catch (e) { console.warn('تعذر تحميل نموذج كشف الجسم', e); }
}
let lastBodyTs = 0, emptyFrames = 0, detectErrors = 0;
function detectBodies() {
  if (!bodyDetector) return [];
  try {
    const ts = Math.max(performance.now(), lastBodyTs + 1); lastBodyTs = ts;
    return bodyDetector.detectForVideo(video, ts).detections.map(d => d.boundingBox).map(b => ({ x: b.originX, y: b.originY, width: b.width, height: b.height }));
  } catch (e) { return []; }
}

// الإعلان الصوتي بالعربي – نفضّل الصوت المثبت على الجهاز لأنه فوري (أصوات الإنترنت تتأخر)
let arVoice = null;
function pickVoice() {
  const vs = speechSynthesis.getVoices().filter(v => v.lang?.toLowerCase().startsWith('ar'));
  arVoice = vs.find(v => v.localService && /sa/i.test(v.lang)) || vs.find(v => v.localService) || vs[0] || null;
}
if ('speechSynthesis' in window) { pickVoice(); speechSynthesis.onvoiceschanged = pickVoice; }
const lastSaid = new Map();
function announce(text, key = text, gap = 30000, urgent = false) {
  if (!prefs.voice || !('speechSynthesis' in window)) return;
  if (Date.now() - (lastSaid.get(key) || 0) < gap) return;
  lastSaid.set(key, Date.now());
  if (urgent || speechSynthesis.pending) speechSynthesis.cancel(); // الإنذار يقطع أي كلام قبله
  speechSynthesis.resume(); // يعالج تعليق Chrome
  const u = new SpeechSynthesisUtterance(text);
  u.lang = arVoice?.lang || 'ar-SA'; if (arVoice) u.voice = arVoice; u.rate = 1.1;
  speechSynthesis.speak(u);
}

// مطابقة الوجه: أقرب صورة لكل موظف (أدق من المتوسط) مع شرط فرق واضح عن ثاني أقرب موظف
let gallery = [];
const fdist = (a, b) => { let s = 0; for (let i = 0; i < 128; i++) { const d = a[i] - b[i]; s += d * d; } return Math.sqrt(s); };
function buildMatcher() {
  gallery = db.employees.filter(e => e.descriptors?.length).map(e => ({ id: e.id, descs: e.descriptors.map(d => Float32Array.from(d)) }));
}
function identify(desc) {
  let best = null, bd = 9, second = 9;
  for (const g of gallery) {
    let m = 9;
    for (const d of g.descs) { const x = fdist(d, desc); if (x < m) m = x; }
    if (m < bd) { second = bd; bd = m; best = g.id; } else if (m < second) second = m;
  }
  const th = db.settings.threshold;
  const ok = bd < th && (second - bd > 0.04 || bd < th - 0.1);
  return { id: ok ? best : null, dist: bd, strong: bd < th - 0.08 };
}
async function waitModels() {
  if (modelsReady) return true;
  toast('⏳ انتظر لحظة، يتم تحميل نماذج الذكاء...', 'warn');
  for (let i = 0; i < 60 && !modelsReady; i++) await new Promise(r => setTimeout(r, 500));
  return modelsReady;
}

/* ================= الكاميرا والمراقبة ================= */
const video = $('#video'), overlay = $('#overlay');
let stream = null, running = false, busy = false, loopTimer = null, liveFaces = [], tracks = [], wakeLock = null;

async function startCamera() {
  if (running) return true;
  if (!navigator.mediaDevices?.getUserMedia) {
    toast('المتصفح لا يدعم الكاميرا – افتح الموقع عبر HTTPS', 'danger'); return false;
  }
  if (prefs.notify) askNotifyPermission();
  try {
    const id = $('#camSelect').value || prefs.camera || '';
    const size = { width: { ideal: 1280 }, height: { ideal: 720 } };
    try {
      stream = await navigator.mediaDevices.getUserMedia({ video: id ? { deviceId: { exact: id }, ...size } : size, audio: false });
    } catch (e) {
      if (!id) throw e;
      stream = await navigator.mediaDevices.getUserMedia({ video: size, audio: false }); // الكاميرا المحفوظة غير موجودة
    }
    video.srcObject = stream;
    await video.play();
    running = true;
    $('#stage').classList.add('on');
    setStatus('cam', 'ok', 'الكاميرا تعمل');
    updateCamUI();
    populateCams();
    try { wakeLock = await navigator.wakeLock?.request('screen'); } catch (e) { } // يمنع الشاشة تطفي
    if (!modelsReady) await waitModels();
    loop();
    toast('🎥 بدأت المراقبة', 'success');
    pickVoice();
    announce('تم تشغيل المراقبة', 'start', 0);
    if (prefs.voice && 'speechSynthesis' in window && !arVoice) toast('⚠ ما فيه صوت عربي في جهازك، الإعلان الصوتي ممكن ما يشتغل. شوف الإعدادات ← تجربة الإعلان الصوتي', 'warn');
    return true;
  } catch (e) {
    console.error(e);
    toast('تعذر تشغيل الكاميرا: ' + esc(e.message), 'danger');
    return false;
  }
}
function stopCamera() {
  running = false;
  clearTimeout(loopTimer);
  stream?.getTracks().forEach(t => t.stop());
  stream = null; video.srcObject = null;
  wakeLock?.release?.(); wakeLock = null;
  overlay.getContext('2d').clearRect(0, 0, overlay.width, overlay.height);
  liveFaces = []; tracks = []; bodyTracks = [];
  renderLiveFaces();
  $('#stage').classList.remove('on');
  $('#stageBanner').hidden = true;
  setStatus('cam', 'off', 'الكاميرا متوقفة');
  updateCamUI();
  pushPresence();
}
document.addEventListener('visibilitychange', async () => {
  if (!document.hidden && running && !wakeLock) try { wakeLock = await navigator.wakeLock?.request('screen'); } catch (e) { }
});
function updateCamUI() {
  $('#btnCam').textContent = running ? '⏹ إيقاف الكاميرا' : '▶ تشغيل الكاميرا';
  $('#btnCam').classList.toggle('danger', running);
  $('#btnCam').classList.toggle('primary', !running);
  $('#stageEmpty').hidden = running;
  $('#livePill').classList.toggle('on', running);
  $('#livePill').innerHTML = `<i></i> ${running ? 'مراقبة مباشرة' : 'متوقف'}`;
}
async function populateCams() {
  try {
    const devs = (await navigator.mediaDevices.enumerateDevices()).filter(d => d.kind === 'videoinput');
    const sel = $('#camSelect');
    const cur = stream?.getVideoTracks()[0]?.getSettings().deviceId || sel.value;
    sel.innerHTML = '<option value="">الكاميرا الافتراضية</option>' +
      devs.map((d, i) => `<option value="${esc(d.deviceId)}">${esc(d.label || 'كاميرا ' + (i + 1))}</option>`).join('');
    sel.value = cur; if (sel.value !== cur) sel.value = '';
  } catch (e) { }
}

/* ---------- حلقة الكشف (تحدث الأهداف) + حلقة الرسم (سلسة 60 إطار) ---------- */
let lastDetectMs = 0;
async function loop() {
  if (!running) return;
  const t0 = performance.now();
  if (modelsReady && video.readyState >= 2 && !busy) {
    busy = true;
    try {
      const bodies = detectBodies();
      let res = await faceapi
        .detectAllFaces(video, new faceapi.TinyFaceDetectorOptions({ inputSize: 416, scoreThreshold: 0.4 }))
        .withFaceLandmarks()
        .withFaceDescriptors();
      // لو الكاشف السريع ما لقى وجه (إضاءة ضعيفة / وجه بعيد) نجرب الكاشف الأدق
      if (!res.length && (bodies.length || ++emptyFrames % 4 === 0)) {
        res = await faceapi.detectAllFaces(video, new faceapi.SsdMobilenetv1Options({ minConfidence: 0.4 })).withFaceLandmarks().withFaceDescriptors();
      }
      if (running) processDetections(res, bodies);
      detectErrors = 0;
    } catch (e) {
      console.error(e);
      if (++detectErrors === 5) toast('⚠ في مشكلة بتحليل الصورة. جرب متصفح Chrome محدّث أو حدّث الصفحة.', 'danger');
    }
    busy = false;
  }
  lastDetectMs = Math.round(performance.now() - t0);
  loopTimer = setTimeout(loop, Math.max(15, db.settings.interval - lastDetectMs));
}

const iou = (a, b) => {
  const x1 = Math.max(a.x, b.x), y1 = Math.max(a.y, b.y), x2 = Math.min(a.x + a.width, b.x + b.width), y2 = Math.min(a.y + a.height, b.y + b.height);
  const i = Math.max(0, x2 - x1) * Math.max(0, y2 - y1);
  return i / (a.width * a.height + b.width * b.height - i || 1);
};
let bodyTracks = [];

function processDetections(res, bodies = []) {
  const W = video.videoWidth, now = Date.now(), used = new Set(), minFace = Math.max(36, W * 0.035);
  for (const r of res) {
    const bx = r.detection.box, b = { x: bx.x, y: bx.y, width: bx.width, height: bx.height };
    // ربط الوجه بنفس الشخص من الإطارات السابقة
    let t = null, bi = 0.15;
    for (const tr of tracks) { if (used.has(tr)) continue; const v = iou(tr.box, b); if (v > bi) { bi = v; t = tr; } }
    if (!t) t = tracks.find(tr => !used.has(tr) && now - tr.last < 1500 && fdist(tr.desc, r.descriptor) < 0.45) || null;
    if (!t) { t = { key: uid(), votes: [], alerted: false, born: now, state: 'pending', disp: { ...b }, lockAt: 0 }; tracks.push(t); }
    used.add(t);
    Object.assign(t, { box: b, last: now, desc: r.descriptor, det: r, pts: r.landmarks.positions.map(p => ({ x: p.x, y: p.y })) });
    t.small = b.width < minFace;
    const m = t.small ? { id: null, dist: 9 } : identify(r.descriptor);
    t.votes.push(t.small ? '?' : (m.id || 'x')); if (t.votes.length > 7) t.votes.shift();
    if (m.id) t.dist = m.dist;
    decide(t, m, now);
  }
  tracks = tracks.filter(t => now - t.last < 2500);
  // الأجسام: نربطها بالإطارات السابقة عشان الحركة تكون ناعمة
  const usedB = new Set();
  for (const b of bodies) {
    let bt = null, bi = 0.2;
    for (const x of bodyTracks) { if (usedB.has(x)) continue; const v = iou(x.box, b); if (v > bi) { bi = v; bt = x; } }
    if (!bt) { bt = { disp: { ...b }, born: now }; bodyTracks.push(bt); }
    usedB.add(bt); bt.box = b; bt.last = now;
  }
  bodyTracks = bodyTracks.filter(b => now - b.last < 800);

  const visible = tracks.filter(t => now - t.last < 600);
  liveFaces = visible.map(t => ({ state: t.state, emp: t.state === 'emp' ? empById(t.empId) : null, conf: confOf(t) }));
  renderLiveFaces();
  $('#faceCount').textContent = visible.length;
  $('#speedVal').textContent = lastDetectMs || '—';

  const banner = $('#stageBanner');
  const focused = liveFaces.filter(f => f.emp?.focus).map(f => f.emp.name);
  const strangers = liveFaces.filter(f => f.state === 'stranger').length;
  if (strangers) { banner.hidden = false; banner.className = 'stage-banner danger'; banner.textContent = `🚨 ${strangers === 1 ? 'شخص غريب' : strangers + ' أشخاص غرباء'} أمام الكاميرا`; }
  else if (focused.length) { banner.hidden = false; banner.className = 'stage-banner'; banner.textContent = `⭐ تحت التركيز: ${focused.join('، ')}`; }
  else banner.hidden = true;
}
const confOf = t => t.state === 'emp' && t.dist != null ? Math.max(1, Math.min(99, Math.round((1 - t.dist) * 100))) : 0;

// قرار الهوية بالتصويت على آخر 7 إطارات = دقة أعلى وبدون إنذارات كاذبة
function decide(t, m, now) {
  const cnt = {}; t.votes.forEach(v => cnt[v] = (cnt[v] || 0) + 1);
  const top = Object.entries(cnt).filter(([k]) => k !== 'x' && k !== '?').sort((a, b) => b[1] - a[1])[0];
  const prev = t.state;
  if ((m.id && m.strong) || (top && top[1] >= 2)) {
    t.state = 'emp'; t.empId = (m.id && m.strong) ? m.id : top[0];
    if (prev !== 'emp') t.lockAt = now;
    const emp = empById(t.empId); if (emp) onEmployeeSeen(emp, now);
    return;
  }
  if (prev === 'emp' && top) return;
  const unknown = cnt.x || 0;
  if (unknown >= db.settings.strangerFrames && !(top && top[1] >= 1 && unknown < 5)) {
    t.state = 'stranger';
    if (prev !== 'stranger') t.lockAt = now;
    if (!t.alerted) { t.alerted = true; raiseStranger(t, now); }
    else announce('تنبيه، شخص غريب أمام الكاميرا', 'stranger', 20000, true);
    return;
  }
  if (prev !== 'stranger') t.state = 'pending';
}

/* ---------- الرسم: واجهة رؤية حاسوبية متحركة ---------- */
const photoCache = new Map();
function empImg(emp) {
  if (!emp?.photo) return null;
  let im = photoCache.get(emp.id);
  if (!im || im.src !== emp.photo) { im = new Image(); im.src = emp.photo; photoCache.set(emp.id, im); }
  return im.complete ? im : null;
}
const lerp = (a, b, k) => a + (b - a) * k;
function ease(d, b, k = 0.35) { d.x = lerp(d.x, b.x, k); d.y = lerp(d.y, b.y, k); d.width = lerp(d.width, b.width, k); d.height = lerp(d.height, b.height, k); }

function renderFrame() {
  requestAnimationFrame(renderFrame);
  if (!running || !video.videoWidth) return;
  const W = video.videoWidth, H = video.videoHeight;
  if (overlay.width !== W || overlay.height !== H) { overlay.width = W; overlay.height = H; }
  const ctx = overlay.getContext('2d'), now = Date.now(), T = performance.now() / 1000;
  ctx.clearRect(0, 0, W, H);
  const M = b => prefs.mirror ? { x: W - b.x - b.width, y: b.y, width: b.width, height: b.height } : b;
  const MP = p => prefs.mirror ? { x: W - p.x, y: p.y } : p;
  const S = W / 1000; // مقياس الخطوط والسماكة
  const visible = tracks.filter(t => now - t.last < 600);

  // 1) الأجسام
  for (const bt of bodyTracks) {
    ease(bt.disp, bt.box, 0.3);
    const inside = visible.filter(t => { const cx = t.box.x + t.box.width / 2, cy = t.box.y + t.box.height / 2; return cx >= bt.box.x && cx <= bt.box.x + bt.box.width && cy >= bt.box.y && cy <= bt.box.y + bt.box.height; });
    const st = inside.find(t => t.state === 'stranger') ? 'stranger' : inside.find(t => t.state === 'emp') ? 'emp' : 'pending';
    const emp = st === 'emp' ? empById(inside.find(t => t.state === 'emp').empId) : null;
    drawBodyHUD(ctx, M(bt.disp), st, emp, S, T);
  }
  // 2) الوجوه
  for (const t of visible) {
    ease(t.disp, t.box, 0.45);
    const emp = t.state === 'emp' ? empById(t.empId) : null;
    drawFaceHUD(ctx, M(t.disp), t, emp, S, T, now, MP);
  }
  // 3) شريط المعلومات
  ctx.save();
  ctx.font = `bold ${Math.round(15 * S)}px Cairo, monospace`; ctx.direction = 'ltr'; ctx.textAlign = 'left';
  ctx.fillStyle = 'rgba(10,4,24,.55)'; ctx.fillRect(14 * S, H - 40 * S, 330 * S, 28 * S);
  ctx.fillStyle = '#e9d5ff';
  ctx.fillText(`NABEEH AI VISION  ●  ${visible.length} FACE  ●  ${lastDetectMs}ms`, 22 * S, H - 20 * S);
  ctx.restore();
}

function colorOf(st) { return st === 'emp' ? C_EMP : st === 'stranger' ? C_STRANGER : C_UNKNOWN; }

function brackets(ctx, x, y, w, h, c) {
  ctx.beginPath();
  [[x, y + c, x, y, x + c, y], [x + w - c, y, x + w, y, x + w, y + c], [x + w, y + h - c, x + w, y + h, x + w - c, y + h], [x + c, y + h, x, y + h, x, y + h - c]]
    .forEach(([a, b, d, e, f, g]) => { ctx.moveTo(a, b); ctx.lineTo(d, e); ctx.lineTo(f, g); });
  ctx.stroke();
}
function tag(ctx, text, x, y, color, S, align = 'right', dark = false) {
  const fs = Math.round(16 * S);
  ctx.font = `bold ${fs}px Cairo, sans-serif`; ctx.direction = 'rtl';
  const tw = ctx.measureText(text).width + fs * 1.2, th = fs * 1.7;
  const lx = align === 'right' ? x - tw : x;
  ctx.fillStyle = color; ctx.globalAlpha = 0.92;
  ctx.beginPath(); ctx.roundRect ? ctx.roundRect(lx, y, tw, th, th / 2) : ctx.rect(lx, y, tw, th); ctx.fill();
  ctx.globalAlpha = 1; ctx.fillStyle = dark ? '#2b1600' : '#fff'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
  ctx.fillText(text, lx + tw / 2, y + th / 2 + 1);
  return th;
}

function drawBodyHUD(ctx, b, st, emp, S, T) {
  const color = colorOf(st), { x, y, width: w, height: h } = b;
  ctx.save();
  ctx.shadowColor = color; ctx.shadowBlur = 20 * S;
  // تعبئة متدرجة خفيفة
  const g = ctx.createLinearGradient(0, y, 0, y + h);
  g.addColorStop(0, color + '22'); g.addColorStop(1, color + '05');
  ctx.fillStyle = g; ctx.fillRect(x, y, w, h);
  // إطار متقطع متحرك
  ctx.strokeStyle = color; ctx.lineWidth = 2 * S; ctx.globalAlpha = 0.7;
  ctx.setLineDash([10 * S, 8 * S]); ctx.lineDashOffset = -T * 40 * S;
  ctx.strokeRect(x, y, w, h);
  ctx.setLineDash([]); ctx.globalAlpha = 1;
  // زوايا سميكة
  ctx.lineWidth = 5 * S; brackets(ctx, x, y, w, h, Math.min(w, h) * 0.14);
  // خط مسح يتحرك على الجسم
  const sy = y + ((T * 0.6) % 1) * h;
  const sg = ctx.createLinearGradient(0, sy - 30 * S, 0, sy);
  sg.addColorStop(0, color + '00'); sg.addColorStop(1, color + '66');
  ctx.shadowBlur = 0; ctx.fillStyle = sg; ctx.fillRect(x, sy - 30 * S, w, 30 * S);
  ctx.fillStyle = color; ctx.fillRect(x, sy, w, 2 * S);
  // الشارة أسفل الجسم
  const label = st === 'emp' ? `✓ موظف: ${emp?.name || ''}` : st === 'stranger' ? '⚠ شخص غريب – غير مسجل' : '◌ جاري التعرف…';
  tag(ctx, label, x + w, y + h - 34 * S, color, S, 'right', st === 'pending');
  ctx.restore();
}

function drawFaceHUD(ctx, b, t, emp, S, T, now, MP) {
  const st = t.state, color = colorOf(st), { x, y, width: w, height: h } = b;
  const cx = x + w / 2, cy = y + h / 2, R = Math.max(w, h) * 0.72;
  // تأثير "القفل": الإطار يضيق من كبير لحجمه الطبيعي عند التعرف
  const k = t.lockAt ? Math.min(1, (now - t.lockAt) / 450) : 1;
  const grow = 1 + (1 - k) * 0.6;
  const gw = w * grow, gh = h * grow, gx = cx - gw / 2, gy = cy - gh / 2;
  ctx.save();
  ctx.strokeStyle = color; ctx.shadowColor = color; ctx.shadowBlur = 18 * S;

  // حلقة دوارة حول الوجه
  ctx.lineWidth = 2.5 * S;
  ctx.beginPath(); ctx.arc(cx, cy, R, T * 1.8, T * 1.8 + Math.PI * 0.6); ctx.stroke();
  ctx.beginPath(); ctx.arc(cx, cy, R, T * 1.8 + Math.PI, T * 1.8 + Math.PI * 1.6); ctx.stroke();
  ctx.globalAlpha = 0.35; ctx.lineWidth = 1 * S;
  ctx.beginPath(); ctx.arc(cx, cy, R * 1.08, -T, -T + Math.PI * 1.3); ctx.stroke();
  ctx.globalAlpha = 1;

  // نبض أحمر للغريب
  if (st === 'stranger') {
    const p = (T * 1.2) % 1;
    ctx.globalAlpha = 1 - p; ctx.lineWidth = 3 * S;
    ctx.beginPath(); ctx.arc(cx, cy, R * (1 + p * 0.6), 0, Math.PI * 2); ctx.stroke();
    ctx.globalAlpha = 1;
  }
  // زوايا الوجه
  ctx.lineWidth = 4 * S; brackets(ctx, gx, gy, gw, gh, Math.min(gw, gh) * 0.25);
  // علامة التصويب
  ctx.lineWidth = 1.5 * S; ctx.globalAlpha = 0.8;
  [[cx, gy - 10 * S, cx, gy + 6 * S], [cx, gy + gh - 6 * S, cx, gy + gh + 10 * S], [gx - 10 * S, cy, gx + 6 * S, cy], [gx + gw - 6 * S, cy, gx + gw + 10 * S, cy]]
    .forEach(([a, b2, c, d]) => { ctx.beginPath(); ctx.moveTo(a, b2); ctx.lineTo(c, d); ctx.stroke(); });
  ctx.globalAlpha = 1;

  // نقاط ملامح الوجه (68 نقطة)
  if (t.pts && now - t.last < 400) {
    ctx.shadowBlur = 6 * S; ctx.fillStyle = color;
    const dx = b.x - (prefs.mirror ? (video.videoWidth - t.box.x - t.box.width) : t.box.x), dy = b.y - t.box.y;
    for (let i = 0; i < t.pts.length; i += 2) {
      const p = MP(t.pts[i]);
      ctx.globalAlpha = 0.55 + 0.45 * Math.sin(T * 4 + i);
      ctx.beginPath(); ctx.arc(p.x + dx, p.y + dy, 1.6 * S, 0, Math.PI * 2); ctx.fill();
    }
    ctx.globalAlpha = 1;
  }
  // مسح الوجه أثناء التعرف
  if (st === 'pending') {
    const sy = gy + ((T * 1.4) % 1) * gh;
    ctx.shadowBlur = 12 * S; ctx.fillStyle = color; ctx.fillRect(gx, sy, gw, 2 * S);
  }
  ctx.shadowBlur = 0;

  // بطاقة الهوية بجانب الوجه
  const fs = Math.round(16 * S), cardW = 230 * S, cardH = st === 'emp' ? 78 * S : 58 * S;
  // البطاقة فوق الوجه مباشرة (وتحته لو ما فيه مكان) عشان ما تختلط مع شخص ثاني
  const cardX = Math.min(Math.max(4 * S, cx - cardW / 2), overlay.width - cardW - 4 * S);
  let cardY = cy - R - 14 * S - cardH, below = false;
  if (cardY < 4 * S) { cardY = cy + R + 14 * S; below = true; }
  // خط يربط الوجه بالبطاقة
  ctx.strokeStyle = color; ctx.lineWidth = 1.5 * S;
  ctx.beginPath(); ctx.moveTo(cx, below ? cy + R : cy - R); ctx.lineTo(cx, below ? cardY : cardY + cardH); ctx.stroke();
  ctx.fillStyle = 'rgba(12,5,28,.82)'; ctx.strokeStyle = color; ctx.lineWidth = 1.5 * S;
  ctx.beginPath(); ctx.roundRect ? ctx.roundRect(cardX, cardY, cardW, cardH, 10 * S) : ctx.rect(cardX, cardY, cardW, cardH); ctx.fill(); ctx.stroke();
  ctx.fillStyle = color; ctx.fillRect(cardX + cardW - 4 * S, cardY + 8 * S, 4 * S, cardH - 16 * S);
  ctx.direction = 'rtl'; ctx.textAlign = 'right'; ctx.textBaseline = 'top';
  const tx = cardX + cardW - 14 * S;
  if (st === 'emp' && emp) {
    const im = empImg(emp), ph = cardH - 16 * S;
    if (im) { ctx.save(); ctx.beginPath(); ctx.roundRect ? ctx.roundRect(cardX + 8 * S, cardY + 8 * S, ph, ph, 8 * S) : ctx.rect(cardX + 8 * S, cardY + 8 * S, ph, ph); ctx.clip(); ctx.drawImage(im, cardX + 8 * S, cardY + 8 * S, ph, ph); ctx.restore(); }
    ctx.fillStyle = '#fff'; ctx.font = `bold ${fs}px Cairo, sans-serif`;
    ctx.fillText(`${emp.focus ? '⭐ ' : ''}${emp.name}`, tx, cardY + 8 * S);
    ctx.fillStyle = '#b9a7da'; ctx.font = `${Math.round(fs * 0.8)}px Cairo, sans-serif`;
    ctx.fillText(emp.job || 'موظف', tx, cardY + 32 * S);
    // شريط نسبة التطابق
    const conf = confOf(t), barW = cardW - ph - 36 * S, bx2 = tx - barW;
    ctx.fillStyle = 'rgba(255,255,255,.12)'; ctx.fillRect(bx2, cardY + 58 * S, barW, 6 * S);
    ctx.fillStyle = color; ctx.fillRect(tx - barW * conf / 100, cardY + 58 * S, barW * conf / 100, 6 * S);
    ctx.fillStyle = '#e9d5ff'; ctx.font = `bold ${Math.round(fs * 0.7)}px Cairo, sans-serif`; ctx.textAlign = 'left';
    ctx.fillText(`${conf}%`, cardX + ph + 14 * S, cardY + 52 * S);
  } else {
    ctx.fillStyle = st === 'stranger' ? '#fecdd3' : '#fde68a'; ctx.font = `bold ${fs}px Cairo, sans-serif`;
    ctx.fillText(st === 'stranger' ? '⚠ شخص غريب' : t.small ? '↔ اقترب من الكاميرا' : '◌ جاري التحليل…', tx, cardY + 8 * S);
    ctx.fillStyle = '#b9a7da'; ctx.font = `${Math.round(fs * 0.78)}px Cairo, sans-serif`;
    ctx.fillText(st === 'stranger' ? 'غير مسجل في النظام · تم الحفظ' : 'مطابقة البصمة مع الموظفين', tx, cardY + 32 * S);
  }
  ctx.restore();
}

function onEmployeeSeen(emp, now) {
  const last = db.lastSeen[emp.id] || 0;
  if (now - last > db.settings.cooldown * 60000) {
    const first = !firstEntryToday(emp.id);
    const late = first && minutesOfDay(now) > workStartMin();
    const log = { id: uid(), empId: emp.id, time: now, late };
    db.logs.push(log); logIds.add(log.id);
    db.lastSeen[emp.id] = now;
    enqueue('POST', '/api/logs', { logs: [log] });
    const cnt = logsIn('today', emp.id).length;
    addFeed(`<img src="${emp.photo || AVATAR}"><div class="grow"><b>${esc(emp.name)}</b><small>دخول رقم ${cnt} اليوم${late ? ' · متأخر' : ''}</small></div><small>${fmtTime(now)}</small>`, emp.focus ? 'focus' : '');
    if (emp.focus) {
      playChime();
      toast(`⭐ <b>${esc(emp.name)}</b> (تحت التركيز) ظهر الآن – دخول رقم ${cnt} اليوم`, 'focus');
      notify('⭐ نبيه – موظف تحت التركيز', `${emp.name} ظهر أمام الكاميرا (دخول رقم ${cnt} اليوم)`);
      flashTitle(`⭐ ${emp.name}`);
      announce(`تنبيه، ${emp.name} وصل، وهو تحت التركيز`, 'emp' + emp.id, 60000);
    } else {
      playSoft();
      announce(late ? `أهلاً ${emp.name}، تم تسجيل دخولك متأخر` : `أهلاً ${emp.name}`, 'emp' + emp.id, 60000);
      toast(`✅ تم التعرف على <b>${esc(emp.name)}</b> – دخول رقم ${cnt} اليوم`, 'success');
      if (document.hidden) notify('✅ نبيه – دخول موظف', `${emp.name} – دخول رقم ${cnt} اليوم`);
    }
    renderAll();
  }
  db.lastSeen[emp.id] = now;
  if (emp.focus) trackFocus(emp.id, now);
  dirtyPresence.add(emp.id);
}

function trackFocus(id, now) {
  const arr = (db.focusTrack[id] ||= []);
  const last = arr.at(-1);
  if (last && now - last.end < 60000) last.end = now;
  else arr.push({ start: now, end: now });
  if (arr.length > 500) arr.splice(0, arr.length - 500);
}
function focusDuration(id, r) {
  const a = rangeStart(r), b = rangeEnd(r);
  return (db.focusTrack[id] || []).reduce((s, x) => s + Math.max(0, Math.min(x.end, b) - Math.max(x.start, a)), 0);
}

function raiseStranger(t, now) {
  const d = t.desc;
  playAlarm();
  announce('تنبيه، شخص غريب أمام الكاميرا', 'stranger', 20000, true);
  // نفس الغريب خلال آخر 10 دقائق؟ نحدث التنبيه بدل ما نكرره
  const recent = db.alerts.find(a => now - (a.lastTime || a.time) < 10 * 60000 && a.desc && fdist(a.desc, d) < 0.5);
  if (recent) {
    recent.count = (recent.count || 1) + 1; recent.lastTime = now;
    enqueue('POST', '/api/alerts', recent);
    toast('🚨 نفس الشخص الغريب ظهر مرة ثانية', 'danger');
    return;
  }
  const alert = { id: uid(), time: now, lastTime: now, photo: cropFace(video, t.det.detection.box), desc: roundDesc(d), seen: false, count: 1 };
  db.alerts.unshift(alert);
  if (db.alerts.length > 100) db.alerts.length = 100;
  enqueue('POST', '/api/alerts', alert);
  toast('🚨 <b>إنذار:</b> شخص غريب غير مسجل أمام الكاميرا!', 'danger');
  notify('🚨 نبيه – شخص غريب', 'تم رصد شخص غير مسجل كموظف أمام الكاميرا');
  flashTitle('🚨 شخص غريب!');
  addFeed(`<img src="${alert.photo}"><div class="grow"><b>شخص غريب ⚠</b><small>تم حفظ صورة في التنبيهات</small></div><small>${fmtTime(now)}</small>`, 'stranger');
  renderAll();
}

function cropFace(src, box, size = 200) {
  const sw = src.videoWidth || src.naturalWidth || src.width, sh = src.videoHeight || src.naturalHeight || src.height;
  const pad = 0.35;
  let x = box.x - box.width * pad, y = box.y - box.height * pad, w = box.width * (1 + 2 * pad), h = box.height * (1 + 2 * pad);
  const s = Math.max(w, h); x -= (s - w) / 2; y -= (s - h) / 2;
  x = Math.max(0, x); y = Math.max(0, y);
  const side = Math.min(s, sw - x, sh - y);
  const c = document.createElement('canvas'); c.width = c.height = size;
  c.getContext('2d').drawImage(src, x, y, side, side, 0, 0, size, size);
  return c.toDataURL('image/jpeg', 0.75);
}

function addFeed(html, cls = '') {
  const feed = $('#feed');
  feed.querySelector('.empty')?.remove();
  const el = document.createElement('div');
  el.className = `item ${cls}`; el.innerHTML = html;
  feed.prepend(el);
  while (feed.children.length > 40) feed.lastChild.remove();
}
function renderLiveFaces() {
  const el = $('#liveFaces');
  if (!liveFaces.length) { el.innerHTML = `<div class="empty">${running ? 'لا توجد وجوه حالياً' : 'شغّل الكاميرا لبدء المراقبة'}</div>`; return; }
  el.innerHTML = liveFaces.map(f => f.state === 'pending'
    ? `<div class="item"><img src="${AVATAR}"><div class="grow"><b>◌ جاري التعرف…</b><small>تحليل بصمة الوجه</small></div><span class="tag late">…</span></div>`
    : f.emp
    ?`<div class="item ${f.emp.focus ? 'focus' : ''}"><img src="${f.emp.photo || AVATAR}"><div class="grow"><b>${f.emp.focus ? '⭐ ' : ''}${esc(f.emp.name)}</b><small>${esc(f.emp.job || 'موظف')} · دخل ${countTxt(logsIn('today', f.emp.id).length)} اليوم</small></div><span class="tag ok">${f.conf}%</span></div>`
    : `<div class="item stranger"><img src="${STRANGER_IMG}"><div class="grow"><b>شخص غريب</b><small>غير مسجل في النظام</small></div><span class="tag bad">⚠</span></div>`
  ).join('');
}

/* ================= تسجيل الموظفين ================= */
let pending = { descriptors: [], photos: [] }, pendingAlertId = null;

function loadImage(file) {
  return new Promise((res, rej) => {
    const img = new Image();
    img.onload = () => res(img); img.onerror = rej;
    img.src = URL.createObjectURL(file);
  });
}
async function addFiles(files) {
  if (!(await waitModels())) return;
  for (const f of files) {
    if (!f.type.startsWith('image/')) continue;
    try {
      const img = await loadImage(f);
      const det = await faceapi.detectSingleFace(img, new faceapi.SsdMobilenetv1Options({ minConfidence: 0.5 })).withFaceLandmarks().withFaceDescriptor();
      URL.revokeObjectURL(img.src);
      if (!det) { toast(`لم يتم العثور على وجه في الصورة ${esc(f.name)}`, 'warn'); continue; }
      pending.descriptors.push(roundDesc(det.descriptor));
      pending.photos.push(cropFace(img, det.detection.box, 160));
    } catch (e) { toast(`تعذر قراءة ${esc(f.name)}`, 'warn'); }
  }
  renderPending();
}
async function captureFromCam() {
  if (!(await waitModels())) return;
  if (!running) { if (!(await startCamera())) return; await new Promise(r => setTimeout(r, 900)); }
  const det = await faceapi.detectSingleFace(video, new faceapi.SsdMobilenetv1Options({ minConfidence: 0.5 })).withFaceLandmarks().withFaceDescriptor();
  if (!det) { toast('لم يتم رصد وجه واضح، قرّب الوجه من الكاميرا وحاول مرة ثانية', 'warn'); return; }
  pending.descriptors.push(roundDesc(det.descriptor));
  pending.photos.push(cropFace(video, det.detection.box, 160));
  renderPending();
  toast('📸 تم التقاط بصمة الوجه', 'success');
}
function renderPending() {
  $('#pendingThumbs').innerHTML = pending.photos.map((p, i) => `<div class="thumb"><img src="${p}"><button type="button" data-i="${i}">✕</button></div>`).join('');
  const n = pending.descriptors.length;
  $('#pendingInfo').textContent = n ? `✓ ${n} بصمة وجه جاهزة ${n < 3 ? '(يفضل 3 صور أو أكثر للدقة)' : ''}` : 'لم تتم إضافة أي صورة بعد';
}
function resetForm() {
  $('#empForm').reset(); $('#editId').value = '';
  pending = { descriptors: [], photos: [] }; pendingAlertId = null;
  $('#empFormTitle').textContent = 'إضافة موظف جديد';
  $('#btnCancelEdit').hidden = true;
  renderPending();
}
async function saveEmployee(e) {
  e.preventDefault();
  const name = $('#empName').value.trim();
  if (!name) return toast('اكتب اسم الموظف', 'warn');
  if (!pending.descriptors.length) return toast('أضف صورة واحدة على الأقل لوجه الموظف', 'warn');
  const editId = $('#editId').value, id = editId || uid();
  const data = {
    name, job: $('#empJob').value.trim(), dept: $('#empDept').value.trim(), focus: $('#empFocus').checked,
    descriptors: pending.descriptors.slice(0, 15), photo: pending.photos[0] || '',
  };
  const btn = $('#empForm button[type=submit]'); btn.disabled = true;
  try {
    await api('PUT', `/api/employees/${id}`, data);
    if (editId) Object.assign(empById(editId), data);
    else db.employees.push({ id, createdAt: Date.now(), ...data });
    if (pendingAlertId) { db.alerts = db.alerts.filter(a => a.id !== pendingAlertId); enqueue('DELETE', `/api/alerts/${pendingAlertId}`); }
    buildMatcher(); resetForm(); renderAll();
    toast(`✅ تم ${editId ? 'تحديث' : 'إضافة'} الموظف <b>${esc(name)}</b>`, 'success');
  } catch (ex) { toast(esc(ex.message), 'danger'); }
  finally { btn.disabled = false; }
}
function editEmployee(id) {
  const e = empById(id); if (!e) return;
  go('employees');
  $('#editId').value = e.id; $('#empName').value = e.name; $('#empJob').value = e.job || '';
  $('#empDept').value = e.dept || ''; $('#empFocus').checked = !!e.focus;
  pending = { descriptors: [...e.descriptors], photos: e.descriptors.map(() => e.photo || AVATAR) };
  $('#empFormTitle').textContent = `تعديل: ${e.name}`;
  $('#btnCancelEdit').hidden = false;
  renderPending();
  $('#empName').focus();
}
async function deleteEmployee(id) {
  const e = empById(id); if (!e) return;
  if (!IS_MANAGER) return toast('حذف الموظفين من صلاحية المدير فقط', 'warn');
  if (!confirm(`حذف الموظف "${e.name}" وكل سجلاته؟`)) return;
  try {
    await api('DELETE', `/api/employees/${id}`);
    db.employees = db.employees.filter(x => x.id !== id);
    db.logs = db.logs.filter(l => l.empId !== id);
    delete db.lastSeen[id]; delete db.focusTrack[id];
    buildMatcher(); renderAll(); closeModal();
    toast('تم حذف الموظف');
  } catch (ex) { toast(esc(ex.message), 'danger'); }
}
function toggleFocus(id, val) {
  const e = empById(id); if (!e) return;
  e.focus = val ?? !e.focus;
  enqueue('PATCH', `/api/employees/${id}/focus`, { focus: e.focus });
  renderAll();
  toast(e.focus ? `⭐ صار <b>${esc(e.name)}</b> تحت التركيز` : `تم إلغاء التركيز عن <b>${esc(e.name)}</b>`, e.focus ? 'focus' : '');
}

/* ================= العرض ================= */
const TITLES = { dashboard: 'لوحة التحكم', camera: 'المراقبة المباشرة', employees: 'الموظفين', logs: 'سجل الدخول', alerts: 'التنبيهات', assistant: 'المساعد الذكي', users: 'المستخدمين', settings: 'الإعدادات' };
let currentView = 'dashboard';
function go(view) {
  if (view === 'users' && !IS_MANAGER) view = 'dashboard';
  currentView = view;
  $$('.view').forEach(v => v.classList.toggle('active', v.id === `view-${view}`));
  $$('.nav-btn').forEach(b => b.classList.toggle('active', b.dataset.view === view));
  $('#viewTitle').textContent = TITLES[view];
  if (view === 'alerts' && db.alerts.some(a => !a.seen)) {
    db.alerts.forEach(a => a.seen = true); enqueue('POST', '/api/alerts/seen');
    setTimeout(renderAlerts, 1500); updateBadge();
  }
  if (view === 'dashboard') requestAnimationFrame(drawChart);
  if (view === 'assistant') $('#chatInput').focus();
  if (view === 'users') loadUsers();
  window.scrollTo({ top: 0, behavior: 'smooth' });
}

function renderAll() {
  renderDashboard(); renderEmployees(); renderLogs(); renderAlerts(); updateBadge();
}

function renderDashboard() {
  const today = logsIn('today');
  $('#statPresent').textContent = new Set(today.map(l => l.empId)).size;
  $('#statEntries').textContent = today.length;
  $('#statStrangers').textContent = alertsIn('today').length;
  $('#statEmployees').textContent = db.employees.length;
  drawChart();

  const focused = db.employees.filter(e => e.focus);
  $('#focusList').innerHTML = focused.length ? focused.map(e => {
    const last = db.lastSeen[e.id];
    return `<div class="item focus" data-emp="${e.id}" style="cursor:pointer"><img src="${e.photo || AVATAR}"><div class="grow"><b>${esc(e.name)} ${isOnCamNow(e.id) ? '<span class="tag live">أمام الكاميرا</span>' : ''}</b><small>اليوم: ${countTxt(logsIn('today', e.id).length)} · التواجد: ${fmtDur(focusDuration(e.id, 'today'))} · ${last ? 'آخر ظهور ' + fmtAgo(last) : 'لم يظهر'}</small></div><span class="num">${logsIn('week', e.id).length}</span></div>`;
  }).join('') : '<div class="empty">ما فيه موظف تحت التركيز.<br>اضغط ⭐ على أي موظف أو قل للمساعد: "ركز على فلان"</div>';

  const events = [
    ...db.logs.slice(-15).map(l => ({ t: l.time, l })),
    ...db.alerts.slice(0, 10).map(a => ({ t: a.time, a })),
  ].sort((x, y) => y.t - x.t).slice(0, 10);
  $('#recentList').innerHTML = events.length ? events.map(ev => {
    if (ev.a) return `<div class="item stranger"><img src="${ev.a.photo || STRANGER_IMG}"><div class="grow"><b>شخص غريب ⚠</b><small>${fmtDT(ev.t)}</small></div><span class="tag bad">إنذار</span></div>`;
    const e = empById(ev.l.empId);
    return `<div class="item"><img src="${e?.photo || AVATAR}"><div class="grow"><b>${esc(e?.name || 'محذوف')}</b><small>${fmtDT(ev.t)}</small></div><span class="tag ${ev.l.late ? 'late' : 'ok'}">${ev.l.late ? 'متأخر' : 'دخول'}</span></div>`;
  }).join('') : '<div class="empty">لا يوجد نشاط بعد</div>';

  const top = db.employees.map(e => ({ e, n: logsIn('week', e.id).length })).filter(x => x.n).sort((a, b) => b.n - a.n).slice(0, 6);
  $('#topList').innerHTML = top.length ? top.map((x, i) =>
    `<div class="item" data-emp="${x.e.id}" style="cursor:pointer"><span class="num">${['🥇', '🥈', '🥉'][i] || i + 1}</span><img src="${x.e.photo || AVATAR}"><div class="grow"><b>${esc(x.e.name)}</b><small>${esc(x.e.dept || x.e.job || '')}</small></div><span class="num">${x.n}</span></div>`
  ).join('') : '<div class="empty">لا توجد بيانات هذا الأسبوع</div>';
}

function drawChart() {
  const c = $('#weekChart'); const w = c.clientWidth, h = 230;
  if (!w) return;
  const dpr = window.devicePixelRatio || 1;
  c.width = w * dpr; c.height = h * dpr;
  const ctx = c.getContext('2d'); ctx.scale(dpr, dpr); ctx.clearRect(0, 0, w, h);
  const s = startOfDay(), days = [];
  for (let i = 6; i >= 0; i--) {
    const a = s - i * DAY;
    days.push({
      n: db.logs.filter(l => l.time >= a && l.time < a + DAY).length,
      st: db.alerts.filter(x => x.time >= a && x.time < a + DAY).length,
      label: i === 0 ? 'اليوم' : new Date(a).toLocaleDateString(LOCALE, { weekday: 'short' }),
    });
  }
  const max = Math.max(4, ...days.map(d => Math.max(d.n, d.st)));
  const top = 24, bottom = 30, ch = h - top - bottom, bw = w / 7;
  ctx.strokeStyle = 'rgba(168,85,247,.1)'; ctx.lineWidth = 1;
  for (let g = 0; g <= 4; g++) { const y = top + ch * g / 4; ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(w, y); ctx.stroke(); }
  ctx.font = '600 12px Cairo, sans-serif'; ctx.textAlign = 'center';
  days.forEach((d, i) => {
    const cx = w - (i + 0.5) * bw; // الأقدم يمين
    const barW = Math.min(30, bw * 0.34);
    const bh = ch * d.n / max, sh = ch * d.st / max;
    const grad = ctx.createLinearGradient(0, top + ch - bh, 0, top + ch);
    grad.addColorStop(0, '#e879f9'); grad.addColorStop(1, '#6d28d9');
    ctx.fillStyle = grad; ctx.shadowColor = 'rgba(168,85,247,.6)'; ctx.shadowBlur = 12;
    roundBar(ctx, cx - barW - 2, top + ch - bh, barW, bh);
    ctx.fillStyle = '#f43f5e'; ctx.shadowColor = 'rgba(244,63,94,.6)';
    roundBar(ctx, cx + 2, top + ch - sh, barW * 0.6, sh);
    ctx.shadowBlur = 0;
    ctx.fillStyle = '#f5f0ff'; if (d.n) ctx.fillText(d.n, cx - barW / 2 - 2, top + ch - bh - 6);
    ctx.fillStyle = i === 6 ? '#e879f9' : '#b9a7da'; ctx.fillText(d.label, cx, h - 8);
  });
}
function roundBar(ctx, x, y, w, h) {
  if (h <= 0) return;
  const r = Math.min(6, w / 2, h);
  ctx.beginPath(); ctx.moveTo(x, y + h); ctx.lineTo(x, y + r); ctx.quadraticCurveTo(x, y, x + r, y);
  ctx.lineTo(x + w - r, y); ctx.quadraticCurveTo(x + w, y, x + w, y + r); ctx.lineTo(x + w, y + h); ctx.fill();
}

function renderEmployees() {
  const q = $('#empSearch').value.trim().toLowerCase();
  const list = db.employees.filter(e => !q || `${e.name} ${e.job} ${e.dept}`.toLowerCase().includes(q))
    .sort((a, b) => (b.focus - a.focus) || a.name.localeCompare(b.name, 'ar'));
  $('#empCount').textContent = db.employees.length;
  $('#empGrid').innerHTML = list.length ? list.map(e => {
    const last = db.lastSeen[e.id];
    return `<div class="emp-card ${e.focus ? 'focus' : ''}" data-id="${e.id}">
      ${e.focus ? '<span class="focus-ribbon">⭐ تحت التركيز</span>' : ''}
      <img src="${e.photo || AVATAR}" alt="">
      <div class="emp-info"><b>${esc(e.name)} ${isOnCamNow(e.id) ? '<span class="tag live">الآن</span>' : ''}</b>
        <small>${esc(e.job || '—')} · ${esc(e.dept || '—')}</small>
        <div class="emp-stats"><span>اليوم <b>${logsIn('today', e.id).length}</b></span><span>الأسبوع <b>${logsIn('week', e.id).length}</b></span></div>
        <small>${last ? 'آخر ظهور ' + fmtAgo(last) : 'لم يظهر بعد'}</small></div>
      <div class="emp-actions">
        <button class="icon-btn star" data-act="focus" title="تركيز">⭐</button>
        <button class="icon-btn" data-act="view" title="التفاصيل">👁</button>
        <button class="icon-btn" data-act="edit" title="تعديل">✏️</button>
        <button class="icon-btn danger mgr-only" data-act="del" title="حذف">🗑</button>
      </div></div>`;
  }).join('') : `<div class="empty">${db.employees.length ? 'لا توجد نتائج' : 'لا يوجد موظفين بعد – أضف أول موظف من النموذج'}</div>`;

  const sel = $('#logEmp'), cur = sel.value;
  sel.innerHTML = '<option value="">كل الموظفين</option>' + db.employees.map(e => `<option value="${e.id}">${esc(e.name)}</option>`).join('');
  sel.value = cur;
}

function showEmployee(id) {
  const e = empById(id); if (!e) return;
  const s = startOfDay();
  const days = Array.from({ length: 7 }, (_, k) => { const a = s - (6 - k) * DAY; return { n: db.logs.filter(l => l.empId === id && l.time >= a && l.time < a + DAY).length, l: k === 6 ? 'اليوم' : new Date(a).toLocaleDateString(LOCALE, { weekday: 'short' }) }; });
  const max = Math.max(1, ...days.map(d => d.n));
  const first = firstEntryToday(id), last = db.lastSeen[id];
  const lates = logsIn('month', id).filter(l => l.late).length;
  const recent = db.logs.filter(l => l.empId === id).slice(-15).reverse();
  openModal(`
    <div class="profile"><img src="${e.photo || AVATAR}"><div>
      <h2>${e.focus ? '⭐ ' : ''}${esc(e.name)}</h2>
      <p class="muted">${esc(e.job || '—')} · ${esc(e.dept || '—')}</p>
      <p class="muted small">${isOnCamNow(id) ? '<span class="tag live">أمام الكاميرا الآن</span>' : last ? 'آخر ظهور ' + fmtAgo(last) : 'لم يظهر بعد'}</p>
    </div></div>
    <div class="mini-stats">
      <div><b>${logsIn('today', id).length}</b><small>دخول اليوم</small></div>
      <div><b>${logsIn('week', id).length}</b><small>هذا الأسبوع</small></div>
      <div><b>${logsIn('month', id).length}</b><small>آخر 30 يوم</small></div>
      <div><b>${lates}</b><small>تأخير (30 يوم)</small></div>
    </div>
    <p class="small">🕗 أول دخول اليوم: <b>${first ? fmtTime(first.time) : '—'}</b>
    ${e.focus ? ` · ⏱ مدة التواجد أمام الكاميرا اليوم: <b>${fmtDur(focusDuration(id, 'today'))}</b>` : ''}</p>
    <div class="bars">${days.map(d => `<div><span>${d.n}</span><i style="height:${(d.n / max) * 80}%"></i><span>${d.l}</span></div>`).join('')}</div>
    <h3 style="margin-bottom:10px">آخر مرات الدخول</h3>
    <div class="list">${recent.length ? recent.map(l => `<div class="item"><div class="grow"><b>${fmtDate(l.time)}</b></div><span>${fmtTime(l.time)}</span>${l.late ? '<span class="tag late">متأخر</span>' : ''}</div>`).join('') : '<div class="empty">لا توجد سجلات</div>'}</div>
    <div class="btn-row">
      <button class="btn ${e.focus ? 'ghost' : 'primary'}" data-modal-act="focus" data-id="${id}">${e.focus ? 'إلغاء التركيز' : '⭐ ركّز على هذا الموظف'}</button>
      <button class="btn ghost" data-modal-act="edit" data-id="${id}">✏️ تعديل / إضافة صور</button>
      <button class="btn danger mgr-only" data-modal-act="del" data-id="${id}">🗑 حذف</button>
    </div>`);
}

function renderLogs() {
  const emp = $('#logEmp').value, r = $('#logRange').value;
  const logs = logsIn(r, emp).slice().reverse();
  const people = new Set(logs.map(l => l.empId)).size;
  $('#logSummary').innerHTML = `<span class="chip">إجمالي الدخول: ${logs.length}</span><span class="chip">عدد الأشخاص: ${people}</span><span class="chip">تأخير: ${logs.filter(l => l.late).length}</span><span class="chip">غرباء: ${alertsIn(r).length}</span>`;
  $('#logBody').innerHTML = logs.length ? logs.slice(0, 500).map(l => {
    const e = empById(l.empId);
    return `<tr><td><div class="td-emp"><img src="${e?.photo || AVATAR}">${esc(e?.name || 'محذوف')}${e?.focus ? ' ⭐' : ''}</div></td><td>${esc(e?.dept || '—')}</td><td>${fmtDate(l.time)}</td><td>${fmtTime(l.time)}</td><td><span class="tag ${l.late ? 'late' : 'ok'}">${l.late ? 'متأخر' : 'دخول'}</span></td></tr>`;
  }).join('') : '<tr><td colspan="5"><div class="empty">لا توجد سجلات في هذه الفترة</div></td></tr>';
}
function exportCSV() {
  const logs = logsIn($('#logRange').value, $('#logEmp').value);
  const rows = [['الموظف', 'الوظيفة', 'القسم', 'التاريخ', 'الوقت', 'الحالة']];
  logs.forEach(l => { const e = empById(l.empId); const d = new Date(l.time); rows.push([e?.name || 'محذوف', e?.job || '', e?.dept || '', d.toLocaleDateString('en-CA'), d.toLocaleTimeString('en-GB'), l.late ? 'متأخر' : 'دخول']); });
  const csv = '﻿' + rows.map(r => r.map(v => `"${String(v).replace(/"/g, '""')}"`).join(',')).join('\n');
  download(new Blob([csv], { type: 'text/csv;charset=utf-8' }), `nabeeh-log-${new Date().toLocaleDateString('en-CA')}.csv`);
}
function download(blob, name) {
  const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = name; a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

function renderAlerts() {
  $('#alertGrid').innerHTML = db.alerts.length ? db.alerts.map(a => `
    <div class="alert-card ${a.seen ? '' : 'new'}">
      <img src="${a.photo || STRANGER_IMG}" alt="">
      <div class="alert-body"><b>🚨 شخص غريب</b><small>${fmtDT(a.time)}</small>
        ${a.count > 1 ? `<small>تكرر ظهوره ${a.count} مرات · آخرها ${fmtAgo(a.lastTime)}</small>` : ''}
        <div class="btn-row">${a.desc ? `<button class="btn primary" data-act="enroll" data-id="${a.id}">➕ إضافة كموظف</button>` : ''}<button class="btn danger" data-act="del" data-id="${a.id}">حذف</button></div>
      </div></div>`).join('') : '<div class="empty">✅ لا توجد تنبيهات – ما ظهر أي شخص غريب</div>';
}
function updateBadge() {
  const n = db.alerts.filter(a => !a.seen).length;
  ['#alertBadge', '#bellBadge'].forEach(s => { $(s).hidden = !n; $(s).textContent = n; });
  if (!titleFlash || !document.hidden) document.title = n ? `(${n}) 🚨 نبيه` : 'نبيه | نظام المراقبة الذكي';
}

/* ================= الحساب والمستخدمين ================= */
function renderAccount() {
  const c = ME.company, u = ME.user, d = daysLeft(c.expiresAt);
  $('#accCompany').textContent = c.name;
  $('#accUser').textContent = `${u.name || u.username} · ${ROLE_LABEL[u.role]}`;
  const sub = $('#accSub');
  sub.textContent = d > 0 ? `الاشتراك: باقي ${d} يوم` : 'الاشتراك منتهي';
  sub.className = `tag ${d > 7 ? 'ok' : d > 0 ? 'late' : 'bad'}`;
  $('#accInfo').innerHTML = `الشركة: <b>${esc(c.name)}</b><br>المستخدم: <b dir="ltr">${esc(u.username)}</b> (${ROLE_LABEL[u.role]})<br>ينتهي الاشتراك: <b>${fmtDay(c.expiresAt)}</b>`;
  if (d > 0 && d <= 5 && !renderAccount.warned) {
    renderAccount.warned = true;
    toast(`⏳ اشتراك شركتك ينتهي بعد ${d} يوم. تواصل مع خدمة العملاء للتجديد.`, 'warn');
  }
}
function showBlocked(j) {
  stopCamera?.();
  $('#loadingScreen').classList.add('done');
  $('#blockedTitle').textContent = j?.code === 'suspended' ? 'تم إيقاف الحساب' : 'انتهى الاشتراك';
  $('#blockedMsg').textContent = j?.error || 'تواصل مع خدمة العملاء.';
  $('#blockedContact').innerHTML = contactButtons(ME?.support, `السلام عليكم، أبي أجدد اشتراك نبيه لشركة ${ME?.company?.name || ''}`);
  $('#blocked').hidden = false;
}

let USERS = [];
async function loadUsers() {
  if (!IS_MANAGER) return;
  try { USERS = (await api('GET', '/api/users')).users; renderUsers(); }
  catch (e) { toast(esc(e.message), 'danger'); }
}
function renderUsers() {
  $('#usersBody').innerHTML = USERS.map(u => `<tr>
    <td>${esc(u.name || '—')}${u.id === ME.user.id ? ' <span class="chip">أنت</span>' : ''}</td>
    <td dir="ltr" style="text-align:right">${esc(u.username)}</td>
    <td><span class="tag ${u.role === 'manager' ? 'late' : 'ok'}">${ROLE_LABEL[u.role]}</span></td>
    <td>${u.lastLogin ? fmtDT(u.lastLogin) : 'لم يدخل بعد'}</td>
    <td><span class="tag ${u.active ? 'ok' : 'bad'}">${u.active ? 'فعال' : 'موقوف'}</span></td>
    <td>${u.id === ME.user.id ? '' : `<div class="btn-row" style="margin:0">
      <button class="btn ghost small" data-uact="reset" data-id="${u.id}">🔑 رمز جديد</button>
      <button class="btn ghost small" data-uact="toggle" data-id="${u.id}">${u.active ? '⏸ إيقاف' : '▶ تفعيل'}</button>
      <button class="btn danger small" data-uact="del" data-id="${u.id}">🗑</button></div>`}</td>
  </tr>`).join('');
}
async function onUserAction(e) {
  const b = e.target.closest('[data-uact]'); if (!b) return;
  const u = USERS.find(x => x.id === b.dataset.id); if (!u) return;
  try {
    if (b.dataset.uact === 'reset') {
      if (!confirm(`إنشاء رمز جديد لـ ${u.username}؟ الرمز القديم بيتوقف.`)) return;
      const r = await api('PATCH', `/api/users/${u.id}`, { reset: true });
      openModal(credentialsHtml(r.username, r.code, 'رمز جديد'));
    } else if (b.dataset.uact === 'toggle') {
      await api('PATCH', `/api/users/${u.id}`, { active: !u.active });
    } else if (b.dataset.uact === 'del') {
      if (!confirm(`حذف الحساب ${u.username} نهائياً؟`)) return;
      await api('DELETE', `/api/users/${u.id}`);
    }
    loadUsers();
  } catch (ex) { toast(esc(ex.message), 'danger'); }
}
function changePassword() {
  openModal(`<h2 style="margin-bottom:14px">🔑 تغيير الرمز</h2>
    <form id="fPass">
      <label>الرمز الحالي<input name="current" type="password" required autocomplete="current-password" /></label>
      <label>الرمز الجديد (6 أحرف أو أكثر)<input name="next" type="password" required minlength="6" autocomplete="new-password" /></label>
      <div class="form-actions"><button class="btn primary" type="submit">حفظ</button></div>
    </form>`);
  $('#fPass').onsubmit = async e => {
    e.preventDefault();
    try { const r = await api('POST', '/api/password', Object.fromEntries(new FormData(e.target))); setToken(r.token); closeModal(); toast('✅ تم تغيير الرمز', 'success'); }
    catch (ex) { toast(esc(ex.message), 'danger'); }
  };
}

/* ================= المساعد الذكي ================= */
function norm(s) {
  return (s || '').replace(/[أإآٱ]/g, 'ا').replace(/ة/g, 'ه').replace(/ى/g, 'ي').replace(/[ً-ْـ؟?!.,،]/g, ' ').replace(/\s+/g, ' ').toLowerCase().trim();
}
const has = (n, ...w) => w.some(x => n.includes(x));
function findEmp(n) {
  let best = null, bl = 0;
  for (const e of db.employees) {
    const full = norm(e.name);
    for (const c of [full, ...full.split(' ').filter(p => p.length >= 3)]) {
      if (c && n.includes(c) && c.length > bl) { best = e; bl = c.length; }
    }
  }
  return best;
}
function detectRange(n) {
  if (has(n, 'امس')) return 'yesterday';
  if (has(n, 'اسبوع', '7 ايام', 'سبع ايام')) return 'week';
  if (has(n, 'شهر', '30 يوم')) return 'month';
  if (has(n, ' كل ', 'من البدايه', 'اجمالي')) return 'all';
  return 'today';
}
const HELP = `أنا <b>نبيه</b> 👁️ مساعدك الذكي. أقدر:
<ul>
<li>"كم مرة دخل <b>محمد</b> اليوم / هالأسبوع / هالشهر؟"</li>
<li>"وش وضع <b>سارة</b>؟" – ملخص كامل عن الموظف</li>
<li>"ركز على <b>خالد</b>" / "الغ التركيز عن خالد"</li>
<li>"مين حضر اليوم؟" · "مين غاب؟" · "مين تأخر؟"</li>
<li>"كم غريب دخل هالأسبوع؟"</li>
<li>"مين أكثر واحد دخل هالأسبوع؟"</li>
<li>"ملخص اليوم" · "مين قدام الكاميرا الحين؟"</li>
<li>"شغل الكاميرا" / "وقف الكاميرا"</li>
</ul>`;

function empSummary(e) {
  const first = firstEntryToday(e.id), last = db.lastSeen[e.id];
  return `📇 <b>${esc(e.name)}</b> ${e.focus ? '⭐ (تحت التركيز)' : ''}<ul>
  <li>دخل اليوم: <b>${countTxt(logsIn('today', e.id).length)}</b>${first ? ` – أول دخول ${fmtTime(first.time)}${first.late ? ' (متأخر)' : ''}` : ''}</li>
  <li>هذا الأسبوع: <b>${countTxt(logsIn('week', e.id).length)}</b> · آخر 30 يوم: <b>${logsIn('month', e.id).length}</b></li>
  <li>${isOnCamNow(e.id) ? '🟢 موجود أمام الكاميرا الآن' : last ? 'آخر ظهور: ' + fmtAgo(last) : 'لم يظهر أمام الكاميرا بعد'}</li>
  ${e.focus ? `<li>مدة تواجده أمام الكاميرا اليوم: <b>${fmtDur(focusDuration(e.id, 'today'))}</b></li>` : ''}
  </ul>`;
}
function namesList(arr) { return arr.length ? '<ul>' + arr.map(x => `<li>${x}</li>`).join('') + '</ul>' : ''; }

function answer(q) {
  const n = ' ' + norm(q) + ' ';
  const emp = findEmp(n), r = detectRange(n), rl = RANGE_LABEL[r];

  if (has(n, 'مساعده', 'ساعدني', 'وش تقدر', 'ماذا تستطيع', 'تقدر تسوي', 'help', 'الاوامر', 'وش تسوي')) return HELP;
  if (has(n, 'كامير', 'المراقبه') && has(n, 'شغل', 'افتح', 'ابدا', 'تشغيل', 'ابدء')) { go('camera'); startCamera(); return 'تمام 🎥 جاري تشغيل الكاميرا وبدء المراقبة.'; }
  if (has(n, 'كامير', 'المراقبه') && has(n, 'وقف', 'طفي', 'اقفل', 'سكر', 'ايقاف', 'اطفي')) { stopCamera(); return '⏹ تم إيقاف الكاميرا.'; }

  if (emp && has(n, 'ركز', 'راقب', 'تركيز', 'مراقبه')) {
    const off = has(n, 'الغ', 'شيل', 'وقف', 'بطل', 'ازل', 'لا تركز', 'فك', 'خلاص');
    toggleFocus(emp.id, !off);
    return off ? `تم إلغاء التركيز عن <b>${esc(emp.name)}</b> ✅`
      : `تمام ⭐ صرت أركز على <b>${esc(emp.name)}</b> – بنبهك بصوت خاص كل ما يظهر، وأحسب مدة تواجده أمام الكاميرا.`;
  }
  if (emp) {
    if (has(n, 'كم', 'عدد')) {
      const c = logsIn(r, emp.id).length, last = db.lastSeen[emp.id];
      return `<b>${esc(emp.name)}</b> دخل <b>${countTxt(c)}</b> ${rl}.${last ? `<br>آخر ظهور: ${fmtAgo(last)}.` : ''}`;
    }
    if (has(n, 'وين', 'موجود', 'حاضر', 'جا', 'دخل')) {
      const c = logsIn('today', emp.id).length;
      return isOnCamNow(emp.id) ? `🟢 <b>${esc(emp.name)}</b> موجود أمام الكاميرا الآن.` : c ? `✅ <b>${esc(emp.name)}</b> حضر اليوم (${countTxt(c)}) وآخر ظهور له ${fmtAgo(db.lastSeen[emp.id])}.` : `❌ <b>${esc(emp.name)}</b> ما حضر اليوم.`;
    }
    return empSummary(emp);
  }
  if (has(n, 'كم موظف', 'عدد الموظفين', 'كم عدد الموظف')) return `عندك <b>${db.employees.length}</b> موظف مسجل، منهم <b>${db.employees.filter(e => e.focus).length}</b> تحت التركيز.`;

  if (has(n, 'غريب', 'غرباء', 'مجهول', 'دخيل', 'غير مسجل')) {
    const a = alertsIn(r);
    return a.length ? `🚨 تم رصد <b>${a.length}</b> ${a.length === 1 ? 'شخص غريب' : 'حالة لأشخاص غرباء'} ${rl}. آخرها ${fmtAgo(a[0].time)}.<br><small>تقدر تشوف صورهم في صفحة التنبيهات.</small>`
      : `✅ ما تم رصد أي شخص غريب ${rl}.`;
  }
  if (has(n, 'تاخر', 'متاخر', 'تاخير')) {
    const lates = db.employees.map(e => ({ e, f: firstEntryToday(e.id) })).filter(x => x.f?.late);
    return lates.length ? `⏰ المتأخرين اليوم (الدوام يبدأ ${db.settings.workStart}):` + namesList(lates.map(x => `<b>${esc(x.e.name)}</b> – ${fmtTime(x.f.time)}`)) : '✅ ما فيه أحد متأخر اليوم.';
  }
  if (has(n, 'غاب', 'غايب', 'غياب', 'ما حضر', 'ماحضر', 'ما جا', 'ماجا', 'ماداوم', 'ما داوم')) {
    const ab = db.employees.filter(e => !logsIn(r, e.id).length);
    return ab.length ? `❌ الغائبين ${rl} (${ab.length}):` + namesList(ab.map(e => esc(e.name))) : `✅ كل الموظفين حضروا ${rl}.`;
  }
  if (has(n, 'اكثر', 'اعلى', 'اقل')) {
    const rr = r === 'today' && !has(n, 'اليوم') ? 'week' : r;
    const arr = db.employees.map(e => ({ e, c: logsIn(rr, e.id).length })).sort((a, b) => has(n, 'اقل') ? a.c - b.c : b.c - a.c);
    if (!arr.length) return 'ما فيه موظفين مسجلين بعد.';
    return `${has(n, 'اقل') ? '📉 الأقل' : '🏆 الأكثر'} دخولاً ${RANGE_LABEL[rr]}:` + namesList(arr.slice(0, 5).map(x => `<b>${esc(x.e.name)}</b> – ${countTxt(x.c)}`));
  }
  if (has(n, 'الحين', 'الان', 'قدام', 'امام')) {
    if (running) return liveFaces.length ? '👁️ أمام الكاميرا الآن:' + namesList(liveFaces.map(f => f.emp ? `<b>${esc(f.emp.name)}</b>` : '⚠ شخص غريب')) : 'ما فيه أحد أمام الكاميرا الآن.';
    const now = db.employees.filter(e => isOnCamNow(e.id));
    return now.length ? '👁️ أمام كاميرات الشركة الآن:' + namesList(now.map(e => `<b>${esc(e.name)}</b>`)) : 'ما فيه أحد أمام الكاميرات الآن (أو الكاميرا متوقفة). قل "شغل الكاميرا" لبدء المراقبة من هذا الجهاز.';
  }
  if (has(n, 'موجود', 'حاضر', 'حضر', 'دخل', 'داوم')) {
    const pr = db.employees.map(e => ({ e, c: logsIn(r, e.id).length })).filter(x => x.c);
    return pr.length ? `✅ حضروا ${rl} (${pr.length} من ${db.employees.length}):` + namesList(pr.map(x => `<b>${esc(x.e.name)}</b> – ${countTxt(x.c)}${isOnCamNow(x.e.id) ? ' 🟢' : ''}`)) : `ما حضر أحد ${rl} حتى الآن.`;
  }
  if (has(n, 'ملخص', 'تقرير', 'الوضع', 'احصائ', 'وش صار', 'ايش صار')) {
    const L = logsIn(r), people = new Set(L.map(l => l.empId)).size;
    const lates = L.filter(l => l.late).length, st = alertsIn(r).length;
    const focused = db.employees.filter(e => e.focus);
    return `📊 <b>ملخص ${rl}</b><ul>
      <li>حضر <b>${people}</b> من أصل ${db.employees.length} موظف</li>
      <li>إجمالي مرات الدخول: <b>${L.length}</b></li>
      <li>حالات التأخير: <b>${lates}</b></li>
      <li>الأشخاص الغرباء: <b>${st}</b> ${st ? '🚨' : '✅'}</li>
      ${focused.length ? `<li>تحت التركيز: ${focused.map(e => `${esc(e.name)} (${logsIn(r, e.id).length})`).join('، ')}</li>` : ''}
      <li>الكاميرا في هذا الجهاز: ${running ? '🟢 تعمل' : '⚪ متوقفة'}</li></ul>`;
  }
  if (has(n, 'اشتراك', 'ينتهي', 'تجديد')) {
    const d = daysLeft(ME.company.expiresAt);
    return `📅 اشتراك <b>${esc(ME.company.name)}</b> ينتهي ${fmtDay(ME.company.expiresAt)} (باقي <b>${Math.max(0, d)}</b> يوم).<br>للتجديد تواصل مع خدمة العملاء:<div class="contact">${contactButtons(ME.support, 'السلام عليكم، أبي أجدد اشتراك نبيه')}</div>`;
  }
  if (has(n, 'السلام', 'مرحبا', 'هلا', 'اهلا', 'صباح', 'مساء', 'هاي')) return 'هلا والله 👋 أنا نبيه، عينك على الشركة. وش تبي تعرف؟';
  if (has(n, 'شكرا', 'يعطيك', 'مشكور', 'تسلم')) return 'العفو، بالخدمة دايماً 💜';
  if (has(n, 'مين انت', 'من انت', 'وش اسمك')) return 'أنا <b>نبيه</b> 👁️ – نظام مراقبة ذكي يتعرف على الوجوه ويتابع حضور الموظفين وينبهك من الغرباء.';
  return `ما فهمت عليك 🤔 جرب تكتب اسم الموظف أو اسأل مثل:<br>"كم مرة دخل ${esc(db.employees[0]?.name || 'محمد')} هالأسبوع؟" أو "ملخص اليوم". اكتب "مساعدة" لعرض كل الأوامر.`;
}

function addMsg(role, html) {
  const el = document.createElement('div');
  el.className = `msg ${role}`;
  el.innerHTML = (role === 'bot' ? '<span class="who">🤖 نبيه</span>' : '') + html;
  $('#chat').append(el);
  $('#chat').scrollTop = $('#chat').scrollHeight;
  return el;
}
function ask(q) {
  q = q.trim(); if (!q) return;
  addMsg('user', esc(q));
  const t = addMsg('bot', '<span class="typing"><span></span><span></span><span></span></span>');
  setTimeout(() => {
    let a; try { a = answer(q); } catch (e) { console.error(e); a = 'صار خطأ بسيط، حاول مرة ثانية.'; }
    t.innerHTML = '<span class="who">🤖 نبيه</span>' + a;
    $('#chat').scrollTop = $('#chat').scrollHeight;
    speak(t.textContent.replace('🤖 نبيه', ''));
  }, 450);
}
function speak(text) {
  if (!prefs.speak || !('speechSynthesis' in window)) return;
  speechSynthesis.cancel();
  const u = new SpeechSynthesisUtterance(text); u.lang = 'ar-SA'; u.rate = 1;
  speechSynthesis.speak(u);
}
function setupVoice() {
  const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
  const btn = $('#btnMic');
  if (!SR) { btn.hidden = true; return; }
  const rec = new SR(); rec.lang = 'ar-SA'; rec.interimResults = false;
  rec.onresult = e => { const t = e.results[0][0].transcript; $('#chatInput').value = ''; ask(t); };
  rec.onend = () => btn.classList.remove('rec');
  rec.onerror = () => { btn.classList.remove('rec'); toast('تعذر التعرف على الصوت', 'warn'); };
  btn.onclick = () => { if (btn.classList.contains('rec')) return rec.stop(); btn.classList.add('rec'); rec.start(); };
}

/* ================= الإعدادات ================= */
function fillSettings() {
  const s = db.settings;
  $('#setThreshold').value = s.threshold; $('#thVal').textContent = s.threshold;
  $('#setInterval').value = s.interval; $('#ivVal').textContent = s.interval;
  $('#setFrames').value = s.strangerFrames; $('#setCooldown').value = s.cooldown;
  $('#setWorkStart').value = s.workStart;
  $('#setSound').checked = prefs.sound; $('#setVoice').checked = prefs.voice;$('#setNotify').checked = prefs.notify && ('Notification' in window) && Notification.permission !== 'denied';
  $('#btnSpeak').textContent = prefs.speak ? '🔊 الصوت' : '🔇 الصوت';
}
let settingsTimer = null;
function saveCompanySettings() {
  if (!IS_MANAGER) return;
  clearTimeout(settingsTimer);
  settingsTimer = setTimeout(async () => {
    const s = db.settings;
    try { await api('PUT', '/api/settings', { threshold: s.threshold, cooldown: s.cooldown, strangerFrames: s.strangerFrames, interval: s.interval, workStart: s.workStart }); toast('✅ تم حفظ إعدادات الشركة', 'success'); }
    catch (e) { toast(esc(e.message), 'danger'); }
  }, 800);
}
function bindSettings() {
  const s = db.settings, th = $('#setThreshold'), iv = $('#setInterval');
  fillSettings();
  th.oninput = () => { s.threshold = +th.value; $('#thVal').textContent = th.value; buildMatcher(); saveCompanySettings(); };
  iv.oninput = () => { s.interval = +iv.value; $('#ivVal').textContent = iv.value; saveCompanySettings(); };
  $('#setFrames').onchange = e => { s.strangerFrames = Math.min(20, Math.max(2, +e.target.value || 4)); saveCompanySettings(); };
  $('#setCooldown').onchange = e => { s.cooldown = Math.max(1, +e.target.value || 30); saveCompanySettings(); };
  $('#setWorkStart').onchange = e => { s.workStart = e.target.value || '08:00'; saveCompanySettings(); };
  $('#setSound').onchange = e => { prefs.sound = e.target.checked; savePrefs(); };
  $('#setVoice').onchange = e => { prefs.voice = e.target.checked; savePrefs(); if (prefs.voice) announce('تم تفعيل الإعلان الصوتي', 'test', 0); };
  $('#setNotify').onchange = async e => {
    if (e.target.checked && !(await askNotifyPermission())) {
      e.target.checked = false;
      toast('المتصفح رافض الإشعارات. اضغط على 🔒 بجانب رابط الموقع وفعّل "الإشعارات"', 'warn');
    }
    prefs.notify = e.target.checked; savePrefs();
  };
  $('#btnSpeak').onclick = () => { prefs.speak = !prefs.speak; savePrefs(); fillSettings(); };
  $('#btnTestSound').onclick = () => { const o = prefs.sound; prefs.sound = true; playAlarm(); setTimeout(playChime, 1300); prefs.sound = o; };
  $('#btnTestVoice').onclick = () => {
    if (!('speechSynthesis' in window)) return toast('هذا المتصفح لا يدعم النطق', 'warn');
    pickVoice();
    const was = prefs.voice; prefs.voice = true;
    announce('أهلاً، أنا نبيه. تنبيه، شخص غريب أمام الكاميرا', 'test', 0, true);
    prefs.voice = was;
    if (arVoice) toast(`🗣️ الصوت المستخدم: ${esc(arVoice.name)}${arVoice.localService ? ' (على الجهاز – سريع)' : ' (من الإنترنت – قد يتأخر)'}`, 'success');
    else toast('⚠ ما لقيت صوت عربي في جهازك. ثبّته من إعدادات ويندوز: الوقت واللغة ← الكلام ← إضافة أصوات ← العربية، أو استخدم متصفح Edge.', 'warn');
  };
  $('#btnTestNotify').onclick = async () => {
    if (!('Notification' in window)) return toast('هذا المتصفح لا يدعم الإشعارات', 'warn');
    if (!(await askNotifyPermission())) return toast('الإشعارات مرفوضة. اضغط على 🔒 بجانب رابط الموقع وفعّل "الإشعارات" ثم حدّث الصفحة', 'warn');
    prefs.notify = true; savePrefs(); fillSettings();
    notify('🔔 نبيه – تجربة', 'الإشعارات تعمل بنجاح ✅');
    toast('🔔 تم إرسال إشعار تجريبي', 'success');
  };
  $('#btnPass').onclick = changePassword;
  $('#btnExport').onclick = () => download(new Blob([JSON.stringify({ company: ME.company, ...db })], { type: 'application/json' }), `nabeeh-backup-${new Date().toLocaleDateString('en-CA')}.json`);
  $('#btnClearLogs').onclick = async () => {
    if (!confirm('مسح كل سجلات الدخول للشركة؟ (الموظفين يبقون)')) return;
    try { await api('DELETE', '/api/logs'); db.logs = []; logIds.clear(); db.lastSeen = {}; db.focusTrack = {}; renderAll(); toast('تم مسح السجل'); }
    catch (e) { toast(esc(e.message), 'danger'); }
  };
}

/* ================= ربط الأحداث ================= */
function bindEvents() {
  $$('.nav-btn').forEach(b => b.onclick = () => go(b.dataset.view));
  document.addEventListener('click', e => {
    const g = e.target.closest('[data-go]');
    if (g) { go(g.dataset.go); if (g.dataset.start) startCamera(); }
    const it = e.target.closest('[data-emp]');
    if (it) showEmployee(it.dataset.emp);
    const m = e.target.closest('[data-modal-act]');
    if (m) {
      const id = m.dataset.id;
      if (m.dataset.modalAct === 'focus') { toggleFocus(id); showEmployee(id); }
      if (m.dataset.modalAct === 'edit') { closeModal(); editEmployee(id); }
      if (m.dataset.modalAct === 'del') deleteEmployee(id);
    }
    // أول ضغطة في الصفحة تفعّل الصوت (سياسة المتصفحات)
    if (!audioCtx) try { audioCtx = new (window.AudioContext || window.webkitAudioContext)(); } catch (er) { }
  });
  const toggleCam = () => running ? stopCamera() : startCamera();
  $('#btnCam').onclick = toggleCam; $('#btnCam2').onclick = toggleCam;
  $('#camSelect').onchange = async () => { prefs.camera = $('#camSelect').value; savePrefs(); if (running) { stopCamera(); await startCamera(); } };
  const applyMirror = () => { $('#stage').classList.toggle('mirror', !!prefs.mirror); $('#btnMirror').classList.toggle('primary', !!prefs.mirror); };
  applyMirror();
  $('#btnMirror').onclick = () => { prefs.mirror = !prefs.mirror; savePrefs(); applyMirror(); toast(prefs.mirror ? '↔️ وضع المرآة مفعّل' : '↔️ وضع المرآة مطفي'); };
  $('#btnFull').onclick =() => document.fullscreenElement ? document.exitFullscreen() : $('#stage').requestFullscreen?.();
  $('#btnLogout').onclick = () => { if (!running || confirm('الكاميرا تعمل، متأكد تبي تسجل خروج؟')) { stopCamera(); logout(); } };

  $('#empForm').onsubmit = saveEmployee;
  $('#empFiles').onchange = e => { addFiles([...e.target.files]); e.target.value = ''; };
  const drop = $('.drop');
  ['dragover', 'dragenter'].forEach(ev => drop.addEventListener(ev, e => { e.preventDefault(); drop.classList.add('over'); }));
  ['dragleave', 'drop'].forEach(ev => drop.addEventListener(ev, e => { e.preventDefault(); drop.classList.remove('over'); }));
  drop.addEventListener('drop', e => addFiles([...e.dataTransfer.files]));
  $('#btnCapture').onclick = captureFromCam;
  $('#btnCancelEdit').onclick = resetForm;
  $('#pendingThumbs').onclick = e => {
    const b = e.target.closest('button[data-i]'); if (!b) return;
    const i = +b.dataset.i; pending.descriptors.splice(i, 1); pending.photos.splice(i, 1); renderPending();
  };
  $('#empSearch').oninput = renderEmployees;
  $('#empGrid').onclick = e => {
    const b = e.target.closest('[data-act]'), card = e.target.closest('.emp-card');
    if (!card) return;
    const id = card.dataset.id, act = b?.dataset.act || 'view';
    ({ focus: () => toggleFocus(id), view: () => showEmployee(id), edit: () => editEmployee(id), del: () => deleteEmployee(id) })[act]();
  };

  $('#logEmp').onchange = renderLogs; $('#logRange').onchange = renderLogs;
  $('#btnCsv').onclick = exportCSV;

  $('#alertGrid').onclick = e => {
    const b = e.target.closest('[data-act]'); if (!b) return;
    const a = db.alerts.find(x => x.id === b.dataset.id); if (!a) return;
    if (b.dataset.act === 'del') { db.alerts = db.alerts.filter(x => x !== a); enqueue('DELETE', `/api/alerts/${a.id}`); renderAlerts(); updateBadge(); renderDashboard(); }
    else {
      resetForm(); go('employees');
      pending = { descriptors: [a.desc], photos: [a.photo] }; pendingAlertId = a.id;
      renderPending(); $('#empName').focus();
      toast('أكمل بيانات الموظف ثم اضغط حفظ (يفضل إضافة صور أكثر)', 'warn');
    }
  };
  $('#btnClearAlerts').onclick = async () => {
    if (!confirm('مسح كل التنبيهات؟')) return;
    try { await api('DELETE', '/api/alerts'); db.alerts = []; renderAll(); } catch (e) { toast(esc(e.message), 'danger'); }
  };

  $('#userForm').onsubmit = async e => {
    e.preventDefault();
    try {
      const r = await api('POST', '/api/users', { name: $('#uName').value, username: $('#uUsername').value, role: $('#uRole').value });
      e.target.reset(); openModal(credentialsHtml(r.username, r.code, 'تم إنشاء الحساب')); loadUsers();
    } catch (ex) { toast(esc(ex.message), 'danger'); }
  };
  $('#usersBody').onclick = onUserAction;

  $('#chatForm').onsubmit = e => { e.preventDefault(); ask($('#chatInput').value); $('#chatInput').value = ''; };
  $('#chips').onclick = e => { if (e.target.tagName === 'BUTTON') ask(e.target.textContent); };

  $('#modalX').onclick = closeModal;
  $('#modal').onclick = e => { if (e.target.id === 'modal') closeModal(); };
  document.addEventListener('keydown', e => { if (e.key === 'Escape') closeModal(); });
  window.addEventListener('resize', () => currentView === 'dashboard' && drawChart());
  window.addEventListener('beforeunload', e => {
    pushPresence();
    if (outbox.length) { e.preventDefault(); e.returnValue = ''; }
  });
  window.addEventListener('online', flush);
}

function tickClock() {
  const now = new Date();
  $('#clock').textContent = now.toLocaleTimeString(LOCALE, { hour: '2-digit', minute: '2-digit', second: '2-digit' });
  $('#today').textContent = fmtDate(now);
}

/* ================= التشغيل ================= */
async function init() {
  if (!TOKEN) return location.replace('/login');
  onBlocked = showBlocked;
  tickClock(); setInterval(tickClock, 1000);
  try {
    ME = await api('GET', '/api/me');
    if (ME.user.role === 'owner') return location.replace('/owner');
    IS_MANAGER = ME.user.role === 'manager';
    document.body.classList.add(`role-${ME.user.role}`);
    renderAccount();
    if (ME.blocked) return showBlocked({ code: ME.blocked, error: ME.blocked === 'suspended' ? 'تم إيقاف حساب الشركة. تواصل مع خدمة العملاء.' : 'انتهى اشتراك الشركة. تواصل مع خدمة العملاء للتجديد.' });
    loadData(await api('GET', '/api/data'));
  } catch (e) {
    if (e.status === 402 || e.status === 401) return;
    $('#loadingScreen').innerHTML = `<div class="big-eye">⚠️</div><p>تعذر الاتصال بالخادم</p><button class="btn primary" onclick="location.reload()">إعادة المحاولة</button>`;
    return;
  }
  try { outbox = JSON.parse(localStorage.getItem(OUTBOX_KEY()) || '[]'); } catch (e) { outbox = []; }

  bindEvents();
  bindSettings();
  setupVoice();
  renderAll();
  renderLiveFaces();
  $('#feed').innerHTML = '<div class="empty">الأحداث بتظهر هنا</div>';
  addMsg('bot', `هلا ${esc(ME.user.name || '')} 👋 أنا <b>نبيه</b>، مساعدك الذكي. اسألني عن حضور أي موظف، أو قل "ركز على فلان"، أو اكتب <b>مساعدة</b> لعرض كل اللي أقدر أسويه.`);
  $('#loadingScreen').classList.add('done');
  setNet(outbox.length ? 'pending' : 'ok');
  flush();

  setInterval(() => { if (currentView === 'dashboard') renderDashboard(); }, 20000);
  requestAnimationFrame(renderFrame);
  setInterval(poll, 10000);
  setInterval(pushPresence, 10000);
  setInterval(flush, 15000);
  if (prefs.notify && 'Notification' in window && Notification.permission === 'default') {
    toast('🔔 فعّل الإشعارات عشان يوصلك تنبيه الغرباء حتى لو الصفحة بالخلفية – من الإعدادات أو بتشغيل الكاميرا', 'warn');
  }
  loadModels();
}
document.addEventListener('DOMContentLoaded', init);
