/* =========================================================
   نبيه – نظام المراقبة الذكي
   التعرف على الوجه يتم بالكامل داخل المتصفح (face-api.js)
   ========================================================= */
'use strict';

const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];

const MODEL_URL = 'https://cdn.jsdelivr.net/npm/@vladmandic/face-api@1/model/';
const DB_KEY = 'nabeeh_db_v1';
const LOCALE = 'ar-SA-u-ca-gregory-nu-latn';
const DAY = 86400000;
const AVATAR = "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 64 64'%3E%3Crect width='64' height='64' fill='%232e1065'/%3E%3Ccircle cx='32' cy='25' r='11' fill='%23a855f7'/%3E%3Cpath d='M12 56c3-11 11-16 20-16s17 5 20 16' fill='%23a855f7'/%3E%3C/svg%3E";
const STRANGER_IMG = "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 64 64'%3E%3Crect width='64' height='64' fill='%234c0519'/%3E%3Ctext x='32' y='42' font-size='30' text-anchor='middle' fill='%23f43f5e'%3E%3F%3C/text%3E%3C/svg%3E";

const DEFAULT_SETTINGS = {
  threshold: 0.5, cooldown: 30, strangerFrames: 4, interval: 400,
  workStart: '08:00', sound: true, notify: false, speak: false,
};

/* ================= قاعدة البيانات (محلية) ================= */
function emptyDB() {
  return { employees: [], logs: [], alerts: [], lastSeen: {}, focusTrack: {}, settings: { ...DEFAULT_SETTINGS } };
}
function loadDB() {
  try {
    const d = JSON.parse(localStorage.getItem(DB_KEY));
    if (d && Array.isArray(d.employees)) {
      return { ...emptyDB(), ...d, settings: { ...DEFAULT_SETTINGS, ...(d.settings || {}) } };
    }
  } catch (e) { console.warn(e); }
  return emptyDB();
}
let db = loadDB();

function save() {
  try {
    localStorage.setItem(DB_KEY, JSON.stringify(db));
  } catch (e) {
    // المساحة ممتلئة: نحذف أقدم صور التنبيهات
    if (db.alerts.length > 10) {
      db.alerts = db.alerts.slice(0, Math.floor(db.alerts.length / 2));
      save();
    } else {
      toast('⚠ مساحة التخزين في المتصفح ممتلئة', 'danger');
    }
  }
}
let saveTimer = null;
function saveSoon() {
  if (saveTimer) return;
  saveTimer = setTimeout(() => { saveTimer = null; save(); }, 2000);
}

/* ================= أدوات ================= */
const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const empById = id => db.employees.find(e => e.id === id);
const roundDesc = d => Array.from(d).map(v => +v.toFixed(4));

function startOfDay(t = Date.now()) { const d = new Date(t); d.setHours(0, 0, 0, 0); return d.getTime(); }
function rangeStart(r) {
  const s = startOfDay();
  return { today: s, yesterday: s - DAY, week: s - 6 * DAY, month: s - 29 * DAY }[r] ?? 0;
}
const rangeEnd = r => (r === 'yesterday' ? startOfDay() : Infinity);
const RANGE_LABEL = { today: 'اليوم', yesterday: 'أمس', week: 'خلال آخر 7 أيام', month: 'خلال آخر 30 يوم', all: 'منذ البداية' };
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
function isOnCamNow(id) { return running && Date.now() - (db.lastSeen[id] || 0) < 6000; }
function minutesOfDay(t) { const d = new Date(t); return d.getHours() * 60 + d.getMinutes(); }
function workStartMin() { const [h, m] = (db.settings.workStart || '08:00').split(':').map(Number); return h * 60 + (m || 0); }
function firstEntryToday(id) { const l = logsIn('today', id); return l.length ? l[0] : null; }

/* ================= تنبيهات منبثقة وأصوات ================= */
function toast(msg, type = '') {
  const el = document.createElement('div');
  el.className = `toast ${type}`;
  el.innerHTML = msg;
  $('#toasts').prepend(el);
  setTimeout(() => { el.classList.add('out'); setTimeout(() => el.remove(), 300); }, type === 'danger' ? 6000 : 3500);
  const all = $$('#toasts .toast'); if (all.length > 5) all.at(-1).remove();
}
let audioCtx = null;
function tone(freq, start, dur, type = 'sine', vol = 0.2) {
  audioCtx ||= new (window.AudioContext || window.webkitAudioContext)();
  const o = audioCtx.createOscillator(), g = audioCtx.createGain();
  o.type = type; o.frequency.value = freq;
  g.gain.setValueAtTime(vol, audioCtx.currentTime + start);
  g.gain.exponentialRampToValueAtTime(0.001, audioCtx.currentTime + start + dur);
  o.connect(g).connect(audioCtx.destination);
  o.start(audioCtx.currentTime + start); o.stop(audioCtx.currentTime + start + dur);
}
function playAlarm() {
  if (!db.settings.sound) return;
  try { for (let i = 0; i < 3; i++) { tone(880, i * 0.36, 0.17, 'square', 0.12); tone(620, i * 0.36 + 0.18, 0.17, 'square', 0.12); } } catch (e) { }
}
function playChime() {
  if (!db.settings.sound) return;
  try { tone(660, 0, 0.25); tone(880, 0.12, 0.25); tone(1320, 0.24, 0.4); } catch (e) { }
}
function playSoft() { if (db.settings.sound) try { tone(990, 0, 0.12, 'sine', 0.08); } catch (e) { } }
function notify(title, body) {
  if (!db.settings.notify || !('Notification' in window) || Notification.permission !== 'granted') return;
  try { new Notification(title, { body, icon: $('link[rel=icon]').href }); } catch (e) { }
}

/* ================= حالة النظام ================= */
function setStatus(kind, state, text) {
  const el = $(`#status-${kind}`);
  el.querySelector('.dot').className = `dot ${state}`;
  el.querySelector('span').textContent = text;
}

/* ================= نماذج الذكاء الاصطناعي ================= */
let modelsReady = false, matcher = null;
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
  } catch (e) {
    console.error(e);
    setStatus('model', 'error', 'فشل تحميل النماذج');
    toast('فشل تحميل نماذج التعرف، تأكد من الاتصال بالإنترنت', 'danger');
  }
}
function buildMatcher() {
  if (!modelsReady) return;
  const labeled = db.employees
    .filter(e => e.descriptors?.length)
    .map(e => new faceapi.LabeledFaceDescriptors(e.id, e.descriptors.map(d => new Float32Array(d))));
  matcher = labeled.length ? new faceapi.FaceMatcher(labeled, db.settings.threshold) : null;
}
async function waitModels() {
  if (modelsReady) return true;
  toast('⏳ انتظر لحظة، يتم تحميل نماذج الذكاء...', 'warn');
  for (let i = 0; i < 60 && !modelsReady; i++) await new Promise(r => setTimeout(r, 500));
  return modelsReady;
}

/* ================= الكاميرا والمراقبة ================= */
const video = $('#video'), overlay = $('#overlay');
let stream = null, running = false, busy = false, loopTimer = null, liveFaces = [], strangerTracks = [];

async function startCamera() {
  if (running) return true;
  if (!navigator.mediaDevices?.getUserMedia) {
    toast('المتصفح لا يدعم الكاميرا – افتح الموقع عبر HTTPS', 'danger'); return false;
  }
  try {
    const id = $('#camSelect').value;
    const size = { width: { ideal: 1280 }, height: { ideal: 720 } };
    stream = await navigator.mediaDevices.getUserMedia({ video: id ? { deviceId: { exact: id }, ...size } : size, audio: false });
    video.srcObject = stream;
    await video.play();
    running = true;
    $('#stage').classList.add('on');
    setStatus('cam', 'ok', 'الكاميرا تعمل');
    updateCamUI();
    populateCams();
    if (!modelsReady) await waitModels();
    loop();
    toast('🎥 بدأت المراقبة', 'success');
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
  overlay.getContext('2d').clearRect(0, 0, overlay.width, overlay.height);
  liveFaces = []; strangerTracks = [];
  renderLiveFaces();
  $('#stage').classList.remove('on');
  $('#stageBanner').hidden = true;
  setStatus('cam', 'off', 'الكاميرا متوقفة');
  updateCamUI();
}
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

async function loop() {
  if (!running) return;
  if (modelsReady && video.readyState >= 2 && !busy) {
    busy = true;
    try {
      const res = await faceapi
        .detectAllFaces(video, new faceapi.TinyFaceDetectorOptions({ inputSize: 416, scoreThreshold: 0.5 }))
        .withFaceLandmarks()
        .withFaceDescriptors();
      if (running) processDetections(res);
    } catch (e) { console.error(e); }
    busy = false;
  }
  loopTimer = setTimeout(loop, db.settings.interval);
}

function processDetections(res) {
  const W = video.videoWidth, H = video.videoHeight;
  if (overlay.width !== W || overlay.height !== H) { overlay.width = W; overlay.height = H; }
  const ctx = overlay.getContext('2d');
  ctx.clearRect(0, 0, W, H);
  const now = Date.now();
  const faces = [];
  for (const r of res) {
    const box = r.detection.box;
    let emp = null, dist = 1;
    if (matcher) {
      const m = matcher.findBestMatch(r.descriptor);
      if (m.label !== 'unknown') { emp = empById(m.label); dist = m.distance; }
    }
    if (emp) {
      const conf = Math.max(0, Math.round((1 - dist) * 100));
      drawBox(ctx, box, emp.focus ? '#fbbf24' : '#c084fc', `${emp.focus ? '⭐ ' : ''}${emp.name} · ${conf}%`, emp.focus, W);
      onEmployeeSeen(emp, now);
      faces.push({ emp, conf });
    } else {
      drawBox(ctx, box, '#f43f5e', '⚠ شخص غريب', true, W);
      handleStranger(r, now);
      faces.push({ emp: null });
    }
  }
  strangerTracks = strangerTracks.filter(t => now - t.last < 8000);
  liveFaces = faces;
  renderLiveFaces();
  $('#faceCount').textContent = res.length;

  const banner = $('#stageBanner');
  const focused = faces.filter(f => f.emp?.focus).map(f => f.emp.name);
  const strangers = faces.filter(f => !f.emp).length;
  if (strangers) { banner.hidden = false; banner.className = 'stage-banner danger'; banner.textContent = `🚨 ${strangers === 1 ? 'شخص غريب' : strangers + ' أشخاص غرباء'} أمام الكاميرا`; }
  else if (focused.length) { banner.hidden = false; banner.className = 'stage-banner'; banner.textContent = `⭐ تحت التركيز: ${focused.join('، ')}`; }
  else banner.hidden = true;
}

function drawBox(ctx, box, color, label, glow, W) {
  const lw = Math.max(2, W / 350), { x, y, width: w, height: h } = box, c = Math.min(w, h) * 0.25;
  ctx.save();
  ctx.strokeStyle = color; ctx.lineWidth = lw;
  if (glow) { ctx.shadowColor = color; ctx.shadowBlur = 18; }
  ctx.globalAlpha = 0.35; ctx.strokeRect(x, y, w, h); ctx.globalAlpha = 1;
  ctx.lineWidth = lw * 2;
  ctx.beginPath();
  [[x, y + c, x, y, x + c, y], [x + w - c, y, x + w, y, x + w, y + c], [x + w, y + h - c, x + w, y + h, x + w - c, y + h], [x + c, y + h, x, y + h, x, y + h - c]]
    .forEach(([a, b, d, e, f, g]) => { ctx.moveTo(a, b); ctx.lineTo(d, e); ctx.lineTo(f, g); });
  ctx.stroke();
  ctx.shadowBlur = 0;
  const fs = Math.max(14, Math.round(W / 42));
  ctx.font = `bold ${fs}px Cairo, sans-serif`;
  ctx.direction = 'rtl';
  const tw = ctx.measureText(label).width + fs;
  const ly = y - fs * 1.6 < 0 ? y + h + 4 : y - fs * 1.6;
  ctx.fillStyle = color; ctx.globalAlpha = 0.9;
  ctx.beginPath(); ctx.roundRect ? ctx.roundRect(x, ly, tw, fs * 1.5, fs / 3) : ctx.rect(x, ly, tw, fs * 1.5); ctx.fill();
  ctx.globalAlpha = 1; ctx.fillStyle = color === '#fbbf24' ? '#2b1600' : '#fff';
  ctx.textAlign = 'right'; ctx.textBaseline = 'middle';
  ctx.fillText(label, x + tw - fs / 2, ly + fs * 0.78);
  ctx.restore();
}

function onEmployeeSeen(emp, now) {
  const last = db.lastSeen[emp.id] || 0;
  if (now - last > db.settings.cooldown * 60000) {
    const first = !firstEntryToday(emp.id);
    const late = first && minutesOfDay(now) > workStartMin();
    db.logs.push({ id: uid(), empId: emp.id, time: now, late });
    if (db.logs.length > 20000) db.logs.splice(0, db.logs.length - 20000);
    db.lastSeen[emp.id] = now;
    save();
    const cnt = logsIn('today', emp.id).length;
    addFeed(`<img src="${emp.photo || AVATAR}"><div class="grow"><b>${esc(emp.name)}</b><small>دخول رقم ${cnt} اليوم${late ? ' · متأخر' : ''}</small></div><small>${fmtTime(now)}</small>`, emp.focus ? 'focus' : '');
    if (emp.focus) {
      playChime();
      toast(`⭐ <b>${esc(emp.name)}</b> (تحت التركيز) ظهر الآن – دخول رقم ${cnt} اليوم`, 'focus');
      notify('⭐ نبيه – موظف تحت التركيز', `${emp.name} ظهر أمام الكاميرا`);
    } else {
      playSoft();
      toast(`✅ تم التعرف على <b>${esc(emp.name)}</b> – دخول رقم ${cnt} اليوم`, 'success');
    }
    renderAll();
  }
  db.lastSeen[emp.id] = now;
  if (emp.focus) trackFocus(emp.id, now);
  saveSoon();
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

function handleStranger(r, now) {
  const d = r.descriptor;
  let t = strangerTracks.find(t => faceapi.euclideanDistance(t.desc, d) < 0.55);
  if (!t) { t = { desc: d, frames: 0, last: now, alerted: false }; strangerTracks.push(t); }
  t.frames++; t.last = now; t.desc = d;
  if (t.alerted || t.frames < db.settings.strangerFrames) return;
  t.alerted = true;

  // نفس الغريب خلال آخر 10 دقائق؟ نحدث التنبيه بدل ما نكرره
  const recent = db.alerts.find(a => now - (a.lastTime || a.time) < 10 * 60000 && a.desc && faceapi.euclideanDistance(new Float32Array(a.desc), d) < 0.5);
  if (recent) { recent.count = (recent.count || 1) + 1; recent.lastTime = now; save(); return; }

  const alert = { id: uid(), time: now, lastTime: now, photo: cropFace(video, r.detection.box), desc: roundDesc(d), seen: false, count: 1 };
  db.alerts.unshift(alert);
  if (db.alerts.length > 80) db.alerts.length = 80;
  save();
  playAlarm();
  toast('🚨 <b>إنذار:</b> شخص غريب غير مسجل أمام الكاميرا!', 'danger');
  notify('🚨 نبيه – شخص غريب', 'تم رصد شخص غير مسجل كموظف');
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
  el.innerHTML = liveFaces.map(f => f.emp
    ? `<div class="item ${f.emp.focus ? 'focus' : ''}"><img src="${f.emp.photo || AVATAR}"><div class="grow"><b>${f.emp.focus ? '⭐ ' : ''}${esc(f.emp.name)}</b><small>${esc(f.emp.job || 'موظف')} · دخل ${countTxt(logsIn('today', f.emp.id).length)} اليوم</small></div><span class="tag ok">${f.conf}%</span></div>`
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
function saveEmployee(e) {
  e.preventDefault();
  const name = $('#empName').value.trim();
  if (!name) return toast('اكتب اسم الموظف', 'warn');
  if (!pending.descriptors.length) return toast('أضف صورة واحدة على الأقل لوجه الموظف', 'warn');
  const data = {
    name, job: $('#empJob').value.trim(), dept: $('#empDept').value.trim(), focus: $('#empFocus').checked,
    descriptors: pending.descriptors.slice(0, 15), photo: pending.photos[0] || AVATAR,
  };
  const editId = $('#editId').value;
  if (editId) Object.assign(empById(editId), data);
  else db.employees.push({ id: uid(), createdAt: Date.now(), ...data });
  if (pendingAlertId) db.alerts = db.alerts.filter(a => a.id !== pendingAlertId);
  save(); buildMatcher(); resetForm(); renderAll();
  toast(`✅ تم ${editId ? 'تحديث' : 'إضافة'} الموظف <b>${esc(name)}</b>`, 'success');
}
function editEmployee(id) {
  const e = empById(id); if (!e) return;
  go('employees');
  $('#editId').value = e.id; $('#empName').value = e.name; $('#empJob').value = e.job || '';
  $('#empDept').value = e.dept || ''; $('#empFocus').checked = !!e.focus;
  pending = { descriptors: [...e.descriptors], photos: e.descriptors.map(() => e.photo) };
  $('#empFormTitle').textContent = `تعديل: ${e.name}`;
  $('#btnCancelEdit').hidden = false;
  renderPending();
  $('#empName').focus();
}
function deleteEmployee(id) {
  const e = empById(id); if (!e) return;
  if (!confirm(`حذف الموظف "${e.name}" وكل سجلاته؟`)) return;
  db.employees = db.employees.filter(x => x.id !== id);
  db.logs = db.logs.filter(l => l.empId !== id);
  delete db.lastSeen[id]; delete db.focusTrack[id];
  save(); buildMatcher(); renderAll(); closeModal();
  toast('تم حذف الموظف');
}
function toggleFocus(id, val) {
  const e = empById(id); if (!e) return;
  e.focus = val ?? !e.focus; save(); renderAll();
  toast(e.focus ? `⭐ صار <b>${esc(e.name)}</b> تحت التركيز` : `تم إلغاء التركيز عن <b>${esc(e.name)}</b>`, e.focus ? 'focus' : '');
}

/* ================= العرض ================= */
const TITLES = { dashboard: 'لوحة التحكم', camera: 'المراقبة المباشرة', employees: 'الموظفين', logs: 'سجل الدخول', alerts: 'التنبيهات', assistant: 'المساعد الذكي', settings: 'الإعدادات' };
let currentView = 'dashboard';
function go(view) {
  currentView = view;
  $$('.view').forEach(v => v.classList.toggle('active', v.id === `view-${view}`));
  $$('.nav-btn').forEach(b => b.classList.toggle('active', b.dataset.view === view));
  $('#viewTitle').textContent = TITLES[view];
  if (view === 'alerts') { db.alerts.forEach(a => a.seen = true); save(); setTimeout(renderAlerts, 1500); updateBadge(); }
  if (view === 'dashboard') requestAnimationFrame(drawChart);
  if (view === 'assistant') $('#chatInput').focus();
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
    if (ev.a) return `<div class="item stranger"><img src="${ev.a.photo}"><div class="grow"><b>شخص غريب ⚠</b><small>${fmtDT(ev.t)}</small></div><span class="tag bad">إنذار</span></div>`;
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
        <button class="icon-btn danger" data-act="del" title="حذف">🗑</button>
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
      <button class="btn ${e.focus ? 'ghost' : 'primary'}" onclick="toggleFocus('${id}');showEmployee('${id}')">${e.focus ? 'إلغاء التركيز' : '⭐ ركّز على هذا الموظف'}</button>
      <button class="btn ghost" onclick="closeModal();editEmployee('${id}')">✏️ تعديل / إضافة صور</button>
      <button class="btn danger" onclick="deleteEmployee('${id}')">🗑 حذف</button>
    </div>`);
}
function openModal(html) { $('#modalBody').innerHTML = html; $('#modal').hidden = false; }
function closeModal() { $('#modal').hidden = true; }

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
      <img src="${a.photo}" alt="">
      <div class="alert-body"><b>🚨 شخص غريب</b><small>${fmtDT(a.time)}</small>
        ${a.count > 1 ? `<small>تكرر ظهوره ${a.count} مرات · آخرها ${fmtAgo(a.lastTime)}</small>` : ''}
        <div class="btn-row"><button class="btn primary" data-act="enroll" data-id="${a.id}">➕ إضافة كموظف</button><button class="btn danger" data-act="del" data-id="${a.id}">حذف</button></div>
      </div></div>`).join('') : '<div class="empty">✅ لا توجد تنبيهات – ما ظهر أي شخص غريب</div>';
}
function updateBadge() {
  const n = db.alerts.filter(a => !a.seen).length;
  ['#alertBadge', '#bellBadge'].forEach(s => { $(s).hidden = !n; $(s).textContent = n; });
  document.title = n ? `(${n}) 🚨 نبيه` : 'نبيه | نظام المراقبة الذكي';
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
    const ab = db.employees.filter(e => !logsIn(r === 'today' ? 'today' : r, e.id).length);
    return ab.length ? `❌ الغائبين ${rl} (${ab.length}):` + namesList(ab.map(e => esc(e.name))) : `✅ كل الموظفين حضروا ${rl}.`;
  }
  if (has(n, 'اكثر', 'اعلى', 'اقل')) {
    const rr = r === 'today' && !has(n, 'اليوم') ? 'week' : r;
    const arr = db.employees.map(e => ({ e, c: logsIn(rr, e.id).length })).sort((a, b) => has(n, 'اقل') ? a.c - b.c : b.c - a.c);
    if (!arr.length) return 'ما فيه موظفين مسجلين بعد.';
    return `${has(n, 'اقل') ? '📉 الأقل' : '🏆 الأكثر'} دخولاً ${RANGE_LABEL[rr]}:` + namesList(arr.slice(0, 5).map(x => `<b>${esc(x.e.name)}</b> – ${countTxt(x.c)}`));
  }
  if (has(n, 'الحين', 'الان', 'قدام', 'امام')) {
    if (!running) return 'الكاميرا متوقفة حالياً. قل "شغل الكاميرا" وأبدأ المراقبة.';
    return liveFaces.length ? '👁️ أمام الكاميرا الآن:' + namesList(liveFaces.map(f => f.emp ? `<b>${esc(f.emp.name)}</b>` : '⚠ شخص غريب')) : 'ما فيه أحد أمام الكاميرا الآن.';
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
      <li>الكاميرا: ${running ? '🟢 تعمل' : '⚪ متوقفة'}</li></ul>`;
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
  if (!db.settings.speak || !('speechSynthesis' in window)) return;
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
function bindSettings() {
  const s = db.settings;
  const th = $('#setThreshold'), iv = $('#setInterval');
  th.value = s.threshold; $('#thVal').textContent = s.threshold;
  iv.value = s.interval; $('#ivVal').textContent = s.interval;
  $('#setFrames').value = s.strangerFrames; $('#setCooldown').value = s.cooldown;
  $('#setWorkStart').value = s.workStart; $('#setSound').checked = s.sound; $('#setNotify').checked = s.notify;
  $('#btnSpeak').textContent = s.speak ? '🔊 الصوت' : '🔇 الصوت';

  th.oninput = () => { s.threshold = +th.value; $('#thVal').textContent = th.value; buildMatcher(); saveSoon(); };
  iv.oninput = () => { s.interval = +iv.value; $('#ivVal').textContent = iv.value; saveSoon(); };
  $('#setFrames').onchange = e => { s.strangerFrames = Math.min(20, Math.max(2, +e.target.value || 4)); save(); };
  $('#setCooldown').onchange = e => { s.cooldown = Math.max(1, +e.target.value || 30); save(); };
  $('#setWorkStart').onchange = e => { s.workStart = e.target.value || '08:00'; save(); };
  $('#setSound').onchange = e => { s.sound = e.target.checked; save(); };
  $('#setNotify').onchange = async e => {
    if (e.target.checked && 'Notification' in window) {
      const p = await Notification.requestPermission();
      if (p !== 'granted') { e.target.checked = false; toast('لم يتم السماح بالإشعارات', 'warn'); }
    }
    s.notify = e.target.checked; save();
  };
  $('#btnSpeak').onclick = () => { s.speak = !s.speak; save(); $('#btnSpeak').textContent = s.speak ? '🔊 الصوت' : '🔇 الصوت'; };
  $('#btnTestSound').onclick = () => { const o = s.sound; s.sound = true; playAlarm(); setTimeout(playChime, 1300); s.sound = o; };

  $('#btnExport').onclick = () => download(new Blob([JSON.stringify(db)], { type: 'application/json' }), `nabeeh-backup-${new Date().toLocaleDateString('en-CA')}.json`);
  $('#importFile').onchange = async e => {
    const f = e.target.files[0]; if (!f) return;
    try {
      const d = JSON.parse(await f.text());
      if (!Array.isArray(d.employees)) throw new Error();
      db = { ...emptyDB(), ...d, settings: { ...DEFAULT_SETTINGS, ...(d.settings || {}) } };
      save(); buildMatcher(); renderAll(); bindSettings();
      toast(`✅ تم استيراد ${db.employees.length} موظف`, 'success');
    } catch (err) { toast('الملف غير صالح', 'danger'); }
    e.target.value = '';
  };
  $('#btnClearLogs').onclick = () => {
    if (!confirm('مسح كل سجلات الدخول؟ (الموظفين يبقون)')) return;
    db.logs = []; db.lastSeen = {}; db.focusTrack = {}; save(); renderAll(); toast('تم مسح السجل');
  };
  $('#btnWipe').onclick = () => {
    if (!confirm('⚠ سيتم حذف كل الموظفين وبصمات الوجه والسجلات نهائياً. متأكد؟')) return;
    localStorage.removeItem(DB_KEY); location.reload();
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
  });
  const toggleCam = () => running ? stopCamera() : startCamera();
  $('#btnCam').onclick = toggleCam; $('#btnCam2').onclick = toggleCam;
  $('#camSelect').onchange = async () => { if (running) { stopCamera(); await startCamera(); } };
  $('#btnFull').onclick = () => document.fullscreenElement ? document.exitFullscreen() : $('#stage').requestFullscreen?.();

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
    if (b.dataset.act === 'del') { db.alerts = db.alerts.filter(x => x !== a); save(); renderAlerts(); updateBadge(); renderDashboard(); }
    else {
      resetForm(); go('employees');
      pending = { descriptors: [a.desc], photos: [a.photo] }; pendingAlertId = a.id;
      renderPending(); $('#empName').focus();
      toast('أكمل بيانات الموظف ثم اضغط حفظ (يفضل إضافة صور أكثر)', 'warn');
    }
  };
  $('#btnClearAlerts').onclick = () => { if (confirm('مسح كل التنبيهات؟')) { db.alerts = []; save(); renderAll(); } };

  $('#chatForm').onsubmit = e => { e.preventDefault(); ask($('#chatInput').value); $('#chatInput').value = ''; };
  $('#chips').onclick = e => { if (e.target.tagName === 'BUTTON') ask(e.target.textContent); };

  $('#modalX').onclick = closeModal;
  $('#modal').onclick = e => { if (e.target.id === 'modal') closeModal(); };
  document.addEventListener('keydown', e => { if (e.key === 'Escape') closeModal(); });
  window.addEventListener('resize', () => currentView === 'dashboard' && drawChart());
  window.addEventListener('beforeunload', save);
}

function tickClock() {
  const now = new Date();
  $('#clock').textContent = now.toLocaleTimeString(LOCALE, { hour: '2-digit', minute: '2-digit', second: '2-digit' });
  $('#today').textContent = fmtDate(now);
}

/* ================= التشغيل ================= */
function init() {
  bindEvents();
  bindSettings();
  setupVoice();
  renderAll();
  renderLiveFaces();
  $('#feed').innerHTML = '<div class="empty">الأحداث بتظهر هنا</div>';
  addMsg('bot', `هلا 👋 أنا <b>نبيه</b>، مساعدك الذكي. اسألني عن حضور أي موظف، أو قل "ركز على فلان"، أو اكتب <b>مساعدة</b> لعرض كل اللي أقدر أسويه.`);
  tickClock(); setInterval(tickClock, 1000);
  setInterval(() => { if (currentView === 'dashboard') renderDashboard(); }, 20000);
  if (location.protocol === 'file:') toast('⚠ للوصول للكاميرا افتح الموقع عبر GitHub Pages أو localhost', 'warn');
  loadModels();
}
document.addEventListener('DOMContentLoaded', init);
