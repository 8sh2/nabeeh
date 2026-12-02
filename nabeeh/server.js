/* =========================================================
   نبيه – الخادم: الحسابات، الشركات، الصلاحيات، والبيانات
   ========================================================= */
import express from 'express';
import crypto from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PORT = process.env.PORT || 3000;
const DAY = 86400000;
const SESSION_DAYS = 30;
const SUPPORT = {
  whatsapp: (process.env.SUPPORT_WHATSAPP || '966506523055').replace(/[^\d]/g, ''),
  phone: process.env.SUPPORT_PHONE || '+966506523055',
  email: process.env.SUPPORT_EMAIL || 'onyxteam.sa@gmail.com',
};
let SECRET = process.env.SECRET;
if (!SECRET) {
  SECRET = crypto.randomBytes(32).toString('hex');
  console.warn('⚠ SECRET غير محدد – سيتم تسجيل خروج الجميع عند إعادة تشغيل الخادم. حدد متغير SECRET.');
}

/* ================= قاعدة البيانات ================= */
let q; // q(sql, params) => rows
const SCHEMA = [
  `CREATE TABLE IF NOT EXISTS companies (
     id text PRIMARY KEY, name text NOT NULL, phone text DEFAULT '', notes text DEFAULT '',
     active boolean DEFAULT true, expires_at double precision NOT NULL, created_at double precision NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS users (
     id text PRIMARY KEY, company_id text REFERENCES companies(id) ON DELETE CASCADE,
     username text UNIQUE NOT NULL, name text DEFAULT '', role text NOT NULL, pass_hash text NOT NULL,
     active boolean DEFAULT true, created_at double precision NOT NULL, last_login double precision)`,
  `CREATE TABLE IF NOT EXISTS employees (
     id text PRIMARY KEY, company_id text NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
     name text NOT NULL, job text DEFAULT '', dept text DEFAULT '', focus boolean DEFAULT false,
     photo text DEFAULT '', descriptors jsonb DEFAULT '[]', last_seen double precision DEFAULT 0,
     focus_track jsonb DEFAULT '[]', created_at double precision NOT NULL, updated_at double precision NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS logs (
     id text PRIMARY KEY, company_id text NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
     emp_id text NOT NULL, time double precision NOT NULL, late boolean DEFAULT false, created_at double precision NOT NULL)`,
  `CREATE INDEX IF NOT EXISTS logs_company_time ON logs(company_id, time)`,
  `CREATE INDEX IF NOT EXISTS logs_company_created ON logs(company_id, created_at)`,
  `CREATE TABLE IF NOT EXISTS alerts (
     id text PRIMARY KEY, company_id text NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
     time double precision NOT NULL, last_time double precision NOT NULL, photo text DEFAULT '',
     descriptor jsonb, count integer DEFAULT 1, seen boolean DEFAULT false, updated_at double precision NOT NULL)`,
  `CREATE INDEX IF NOT EXISTS alerts_company ON alerts(company_id, updated_at)`,
  `CREATE TABLE IF NOT EXISTS platform (key text PRIMARY KEY, value text)`,
  `CREATE TABLE IF NOT EXISTS settings (
     company_id text PRIMARY KEY REFERENCES companies(id) ON DELETE CASCADE, data jsonb NOT NULL DEFAULT '{}')`,
];

async function initDB() {
  const url = process.env.DATABASE_URL;
  if (url) {
    const pg = (await import('pg')).default;
    const local = /localhost|127\.0\.0\.1/.test(url);
    const pool = new pg.Pool({ connectionString: url, ssl: local ? false : { rejectUnauthorized: false }, max: 5 });
    q = async (sql, params = []) => (await pool.query(sql, params)).rows;
    console.log('🗄  قاعدة البيانات: PostgreSQL');
  } else {
    const { PGlite } = await import('@electric-sql/pglite');
    const dir = process.env.DATA_DIR || path.join(__dirname, 'data');
    const db = new PGlite(dir);
    await db.waitReady;
    q = async (sql, params = []) => (await db.query(sql, params)).rows;
    console.log('🗄  قاعدة البيانات: محلية في', dir);
    if (process.env.RENDER) console.warn('⚠⚠ تنبيه: لم يتم تحديد DATABASE_URL – البيانات ستُحذف عند كل إعادة تشغيل على Render! أضف قاعدة بيانات PostgreSQL.');
  }
  for (const s of SCHEMA) await q(s);
}

/* ================= أدوات الأمان ================= */
const uuid = () => crypto.randomUUID();
function hashPass(p) {
  const salt = crypto.randomBytes(16).toString('hex');
  return `${salt}:${crypto.scryptSync(String(p), salt, 64).toString('hex')}`;
}
function checkPass(p, stored) {
  const [salt, h] = String(stored).split(':');
  if (!salt || !h) return false;
  const a = crypto.scryptSync(String(p), salt, 64), b = Buffer.from(h, 'hex');
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}
function genCode() {
  const A = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789', b = crypto.randomBytes(8);
  let s = ''; for (let i = 0; i < 8; i++) s += A[b[i] % A.length];
  return `${s.slice(0, 4)}-${s.slice(4)}`;
}
function sign(payload) {
  const b = Buffer.from(JSON.stringify(payload)).toString('base64url');
  return `${b}.${crypto.createHmac('sha256', SECRET).update(b).digest('base64url')}`;
}
function verify(t) {
  try {
    const [b, s] = String(t || '').split('.');
    if (!b || !s) return null;
    const e = crypto.createHmac('sha256', SECRET).update(b).digest('base64url');
    if (s.length !== e.length || !crypto.timingSafeEqual(Buffer.from(s), Buffer.from(e))) return null;
    const p = JSON.parse(Buffer.from(b, 'base64url').toString());
    return p.exp > Date.now() ? p : null;
  } catch { return null; }
}
const passTag = h => h.slice(-12); // يتغير عند تغيير الرمز => تنتهي الجلسات القديمة
const cleanUser = s => String(s || '').trim().toLowerCase();
const validUsername = s => /^[^\s]{3,30}$/.test(s);
const publicUser = u => ({ id: u.id, username: u.username, name: u.name, role: u.role, active: u.active, companyId: u.company_id, lastLogin: u.last_login, createdAt: u.created_at });
const publicCompany = c => c && ({ id: c.id, name: c.name, phone: c.phone, notes: c.notes, active: c.active, expiresAt: c.expires_at, createdAt: c.created_at });

class HttpError extends Error { constructor(status, msg) { super(msg); this.status = status; } }
const bad = msg => new HttpError(400, msg);

// حماية تسجيل الدخول من التخمين
const attempts = new Map();
function isLimited(key) {
  const now = Date.now(), a = (attempts.get(key) || []).filter(t => now - t < 15 * 60000);
  attempts.set(key, a);
  return a.length >= 8;
}
const addFail = key => attempts.get(key)?.push(Date.now());

/* ================= التطبيق ================= */
const app = express();
app.disable('x-powered-by');
app.set('trust proxy', 1);
app.use(express.json({ limit: '4mb' }));
app.use((req, res, next) => {
  res.set({
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'DENY',
    'Referrer-Policy': 'same-origin',
    'Permissions-Policy': 'camera=(self), microphone=(self), geolocation=()',
  });
  next();
});

// التحقق من الحساب والصلاحية والاشتراك
function auth(roles = [], { allowBlocked = false } = {}) {
  return async (req, res, next) => {
    const p = verify((req.headers.authorization || '').replace(/^Bearer\s+/i, ''));
    if (!p) return res.status(401).json({ error: 'سجل الدخول من جديد' });
    const [u] = await q('SELECT * FROM users WHERE id=$1', [p.uid]);
    if (!u || !u.active || passTag(u.pass_hash) !== p.ph) return res.status(401).json({ error: 'انتهت الجلسة، سجل الدخول من جديد' });
    if (roles.length && !roles.includes(u.role)) return res.status(403).json({ error: 'ما عندك صلاحية لهذا الإجراء' });
    req.user = u;
    if (u.role !== 'owner') {
      const [c] = await q('SELECT * FROM companies WHERE id=$1', [u.company_id]);
      if (!c) return res.status(401).json({ error: 'الحساب غير مرتبط بشركة' });
      req.company = c;
      req.blocked = !c.active ? 'suspended' : c.expires_at < Date.now() ? 'expired' : null;
      if (req.blocked && !allowBlocked) {
        return res.status(402).json({
          code: req.blocked,
          error: req.blocked === 'suspended' ? 'تم إيقاف حساب الشركة. تواصل مع خدمة العملاء.' : 'انتهى اشتراك الشركة. تواصل مع خدمة العملاء للتجديد.',
        });
      }
    }
    next();
  };
}
const staff = auth(['manager', 'admin']);
const manager = auth(['manager']);
const owner = auth(['owner']);
const cid = req => req.company.id;

/* ---------- عام ---------- */
app.get('/api/health', (req, res) => res.json({ ok: true, time: Date.now() }));
app.get('/api/config', (req, res) => res.json({ support: SUPPORT }));

// شعار المنصة (يغيره مالك المنصة)
app.get('/api/branding', async (req, res) => {
  const [r] = await q(`SELECT value FROM platform WHERE key='logo'`);
  res.set('Cache-Control', 'no-cache').json({ logo: r?.value || '' });
});
app.put('/api/owner/branding', owner, async (req, res) => {
  const logo = String(req.body?.logo || '');
  if (logo && (!/^data:image\/(png|jpeg|webp|gif|svg\+xml);base64,/.test(logo) || logo.length > 700000))
    throw bad('الصورة لازم تكون PNG أو JPG أو SVG وحجمها أقل من 500 كيلوبايت');
  if (logo) await q(`INSERT INTO platform (key,value) VALUES ('logo',$1) ON CONFLICT (key) DO UPDATE SET value=EXCLUDED.value`, [logo]);
  else await q(`DELETE FROM platform WHERE key='logo'`);
  res.json({ ok: true });
});

app.post('/api/login', async (req, res) => {
  const username = cleanUser(req.body?.username), password = String(req.body?.password || '').trim();
  const key = `${req.ip}|${username}`;
  if (isLimited(key)) return res.status(429).json({ error: 'محاولات كثيرة، حاول بعد 15 دقيقة' });
  const [u] = username ? await q('SELECT * FROM users WHERE username=$1', [username]) : [];
  // نقبل الرمز بأحرف صغيرة أو كبيرة
  const ok = u && (checkPass(password, u.pass_hash) || checkPass(password.toUpperCase(), u.pass_hash));
  if (!ok) { addFail(key); return res.status(401).json({ error: 'اسم المستخدم أو الرمز غير صحيح' }); }
  if (!u.active) return res.status(403).json({ error: 'هذا الحساب موقوف. تواصل مع مدير الشركة أو خدمة العملاء.' });
  await q('UPDATE users SET last_login=$1 WHERE id=$2', [Date.now(), u.id]);
  const token = sign({ uid: u.id, ph: passTag(u.pass_hash), exp: Date.now() + SESSION_DAYS * DAY });
  res.json({ token, user: publicUser(u) });
});

app.get('/api/me', auth([], { allowBlocked: true }), (req, res) => {
  res.json({ user: publicUser(req.user), company: publicCompany(req.company), blocked: req.blocked || null, support: SUPPORT });
});

app.post('/api/password', auth([], { allowBlocked: true }), async (req, res) => {
  const { current, next } = req.body || {};
  if (!checkPass(String(current || ''), req.user.pass_hash)) throw bad('الرمز الحالي غير صحيح');
  if (String(next || '').length < 6) throw bad('الرمز الجديد لازم يكون 6 أحرف أو أكثر');
  const h = hashPass(String(next));
  await q('UPDATE users SET pass_hash=$1 WHERE id=$2', [h, req.user.id]);
  res.json({ token: sign({ uid: req.user.id, ph: passTag(h), exp: Date.now() + SESSION_DAYS * DAY }) });
});

/* ---------- بيانات الشركة ---------- */
const mapEmp = e => ({ id: e.id, name: e.name, job: e.job, dept: e.dept, focus: e.focus, photo: e.photo, descriptors: e.descriptors || [], lastSeen: e.last_seen || 0, focusTrack: e.focus_track || [], createdAt: e.created_at, updatedAt: e.updated_at });
const mapLog = l => ({ id: l.id, empId: l.emp_id, time: l.time, late: l.late });
const mapAlert = a => ({ id: a.id, time: a.time, lastTime: a.last_time, photo: a.photo, desc: a.descriptor, count: a.count, seen: a.seen });
const EMP_COLS = 'id,name,job,dept,focus,photo,descriptors,last_seen,focus_track,created_at,updated_at';

async function empVersion(c) {
  const [r] = await q('SELECT count(*)::int AS n, coalesce(max(updated_at),0) AS m FROM employees WHERE company_id=$1', [c]);
  return `${r.n}:${r.m}`;
}

app.get('/api/data', staff, async (req, res) => {
  const c = cid(req), now = Date.now();
  const [employees, logs, alerts, st] = await Promise.all([
    q(`SELECT ${EMP_COLS} FROM employees WHERE company_id=$1`, [c]),
    q('SELECT id,emp_id,time,late FROM logs WHERE company_id=$1 AND time>$2 ORDER BY time', [c, now - 62 * DAY]),
    q('SELECT id,time,last_time,photo,descriptor,count,seen FROM alerts WHERE company_id=$1 ORDER BY time DESC LIMIT 100', [c]),
    q('SELECT data FROM settings WHERE company_id=$1', [c]),
  ]);
  res.json({
    now, employees: employees.map(mapEmp), logs: logs.map(mapLog), alerts: alerts.map(mapAlert),
    settings: st[0]?.data || {}, empVersion: await empVersion(c),
  });
});

app.get('/api/employees', staff, async (req, res) => {
  const rows = await q(`SELECT ${EMP_COLS} FROM employees WHERE company_id=$1`, [cid(req)]);
  res.json({ employees: rows.map(mapEmp), empVersion: await empVersion(cid(req)) });
});

app.put('/api/employees/:id', staff, async (req, res) => {
  const b = req.body || {}, now = Date.now(), id = String(req.params.id).slice(0, 64);
  const name = String(b.name || '').trim().slice(0, 80);
  if (!name) throw bad('اسم الموظف مطلوب');
  const descriptors = Array.isArray(b.descriptors) ? b.descriptors.slice(0, 20) : [];
  if (!descriptors.length || descriptors.some(d => !Array.isArray(d) || d.length !== 128 || d.some(v => typeof v !== 'number')))
    throw bad('بصمات الوجه غير صالحة');
  const photo = typeof b.photo === 'string' && b.photo.startsWith('data:image/') && b.photo.length < 400000 ? b.photo : '';
  const [exists] = await q('SELECT company_id FROM employees WHERE id=$1', [id]);
  if (exists && exists.company_id !== cid(req)) throw new HttpError(403, 'غير مسموح');
  await q(`INSERT INTO employees (id,company_id,name,job,dept,focus,photo,descriptors,created_at,updated_at)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8::jsonb,$9,$9)
           ON CONFLICT (id) DO UPDATE SET name=EXCLUDED.name, job=EXCLUDED.job, dept=EXCLUDED.dept, focus=EXCLUDED.focus,
             photo=EXCLUDED.photo, descriptors=EXCLUDED.descriptors, updated_at=EXCLUDED.updated_at`,
    [id, cid(req), name, String(b.job || '').slice(0, 80), String(b.dept || '').slice(0, 80), !!b.focus, photo, JSON.stringify(descriptors), now]);
  res.json({ ok: true });
});

app.patch('/api/employees/:id/focus', staff, async (req, res) => {
  await q('UPDATE employees SET focus=$1, updated_at=$2 WHERE id=$3 AND company_id=$4', [!!req.body?.focus, Date.now(), req.params.id, cid(req)]);
  res.json({ ok: true });
});

app.delete('/api/employees/:id', manager, async (req, res) => {
  await q('DELETE FROM logs WHERE emp_id=$1 AND company_id=$2', [req.params.id, cid(req)]);
  await q('DELETE FROM employees WHERE id=$1 AND company_id=$2', [req.params.id, cid(req)]);
  res.json({ ok: true });
});

app.post('/api/presence', staff, async (req, res) => {
  const items = Array.isArray(req.body?.items) ? req.body.items.slice(0, 200) : [];
  for (const it of items) {
    const track = Array.isArray(it.focusTrack) ? it.focusTrack.slice(-500) : [];
    await q('UPDATE employees SET last_seen=GREATEST(last_seen,$1), focus_track=$2::jsonb WHERE id=$3 AND company_id=$4',
      [+it.lastSeen || 0, JSON.stringify(track), String(it.id), cid(req)]);
  }
  res.json({ ok: true });
});

app.post('/api/logs', staff, async (req, res) => {
  const logs = Array.isArray(req.body?.logs) ? req.body.logs.slice(0, 200) : [];
  const now = Date.now();
  for (const l of logs) {
    const t = +l.time;
    if (!l.id || !l.empId || !t || t > now + 5 * 60000) continue;
    await q(`INSERT INTO logs (id,company_id,emp_id,time,late,created_at)
             SELECT $1,$2,$3,$4,$5,$6 WHERE EXISTS (SELECT 1 FROM employees WHERE id=$3 AND company_id=$2)
             ON CONFLICT (id) DO NOTHING`, [String(l.id).slice(0, 64), cid(req), String(l.empId), t, !!l.late, now]);
  }
  res.json({ ok: true });
});

app.delete('/api/logs', manager, async (req, res) => {
  await q('DELETE FROM logs WHERE company_id=$1', [cid(req)]);
  await q(`UPDATE employees SET last_seen=0, focus_track='[]'::jsonb WHERE company_id=$1`, [cid(req)]);
  res.json({ ok: true });
});

app.post('/api/alerts', staff, async (req, res) => {
  const a = req.body || {}, now = Date.now(), id = String(a.id || '').slice(0, 64);
  if (!id) throw bad('بيانات غير صالحة');
  const photo = typeof a.photo === 'string' && a.photo.startsWith('data:image/') && a.photo.length < 400000 ? a.photo : '';
  const desc = Array.isArray(a.desc) && a.desc.length === 128 ? JSON.stringify(a.desc) : null;
  const [exists] = await q('SELECT company_id FROM alerts WHERE id=$1', [id]);
  if (exists && exists.company_id !== cid(req)) throw new HttpError(403, 'غير مسموح');
  await q(`INSERT INTO alerts (id,company_id,time,last_time,photo,descriptor,count,seen,updated_at)
           VALUES ($1,$2,$3,$4,$5,$6::jsonb,$7,false,$8)
           ON CONFLICT (id) DO UPDATE SET last_time=GREATEST(alerts.last_time,EXCLUDED.last_time),
             count=GREATEST(alerts.count,EXCLUDED.count), updated_at=EXCLUDED.updated_at`,
    [id, cid(req), +a.time || now, +a.lastTime || +a.time || now, photo, desc, Math.max(1, +a.count || 1), now]);
  await q(`DELETE FROM alerts WHERE company_id=$1 AND id NOT IN (SELECT id FROM alerts WHERE company_id=$1 ORDER BY time DESC LIMIT 200)`, [cid(req)]);
  res.json({ ok: true });
});
app.post('/api/alerts/seen', staff, async (req, res) => {
  await q('UPDATE alerts SET seen=true WHERE company_id=$1 AND seen=false', [cid(req)]);
  res.json({ ok: true });
});
app.delete('/api/alerts/:id', staff, async (req, res) => {
  await q('DELETE FROM alerts WHERE id=$1 AND company_id=$2', [req.params.id, cid(req)]);
  res.json({ ok: true });
});
app.delete('/api/alerts', manager, async (req, res) => {
  await q('DELETE FROM alerts WHERE company_id=$1', [cid(req)]);
  res.json({ ok: true });
});

app.put('/api/settings', manager, async (req, res) => {
  const b = req.body || {}, n = (v, a, z, d) => Math.min(z, Math.max(a, Number.isFinite(+v) ? +v : d));
  const data = {
    threshold: n(b.threshold, 0.3, 0.7, 0.5), cooldown: n(b.cooldown, 1, 600, 30),
    strangerFrames: Math.round(n(b.strangerFrames, 2, 20, 4)), interval: Math.round(n(b.interval, 150, 2000, 400)),
    workStart: /^\d{2}:\d{2}$/.test(b.workStart) ? b.workStart : '08:00',
  };
  await q(`INSERT INTO settings (company_id,data) VALUES ($1,$2::jsonb) ON CONFLICT (company_id) DO UPDATE SET data=EXCLUDED.data`, [cid(req), JSON.stringify(data)]);
  res.json({ ok: true, settings: data });
});

// التغييرات من الأجهزة الثانية (للإشعارات المباشرة)
app.get('/api/changes', staff, async (req, res) => {
  const c = cid(req), since = Math.max(0, +req.query.since || 0), now = Date.now();
  const [logs, alerts, presence, st] = await Promise.all([
    q('SELECT id,emp_id,time,late FROM logs WHERE company_id=$1 AND created_at>$2 ORDER BY time LIMIT 500', [c, since]),
    q('SELECT id,time,last_time,photo,descriptor,count,seen FROM alerts WHERE company_id=$1 AND updated_at>$2 ORDER BY time LIMIT 100', [c, since]),
    q('SELECT id,last_seen FROM employees WHERE company_id=$1 AND last_seen>$2', [c, since]),
    q('SELECT data FROM settings WHERE company_id=$1', [c]),
  ]);
  res.json({
    now, logs: logs.map(mapLog), alerts: alerts.map(mapAlert), presence: presence.map(p => ({ id: p.id, lastSeen: p.last_seen })),
    empVersion: await empVersion(c), settings: st[0]?.data || {},
    company: publicCompany(req.company),
  });
});

/* ---------- مستخدمي الشركة (للمدير) ---------- */
app.get('/api/users', manager, async (req, res) => {
  const rows = await q('SELECT * FROM users WHERE company_id=$1 ORDER BY created_at', [cid(req)]);
  res.json({ users: rows.map(publicUser) });
});

async function createUser(companyId, { username, name, role }) {
  username = cleanUser(username);
  if (!validUsername(username)) throw bad('اسم المستخدم لازم يكون من 3 إلى 30 حرف بدون مسافات');
  if (!['manager', 'admin'].includes(role)) throw bad('الصلاحية غير صحيحة');
  const [ex] = await q('SELECT id FROM users WHERE username=$1', [username]);
  if (ex) throw new HttpError(409, 'اسم المستخدم مستخدم من قبل، اختر اسم ثاني');
  const code = genCode(), id = uuid();
  await q('INSERT INTO users (id,company_id,username,name,role,pass_hash,created_at) VALUES ($1,$2,$3,$4,$5,$6,$7)',
    [id, companyId, username, String(name || '').trim().slice(0, 80), role, hashPass(code), Date.now()]);
  return { id, username, code };
}
async function companyUser(req) {
  const [u] = await q('SELECT * FROM users WHERE id=$1 AND company_id=$2', [req.params.id, cid(req)]);
  if (!u) throw new HttpError(404, 'المستخدم غير موجود');
  return u;
}
async function managersLeft(companyId, exceptId) {
  const [r] = await q(`SELECT count(*)::int AS n FROM users WHERE company_id=$1 AND role='manager' AND active=true AND id<>$2`, [companyId, exceptId]);
  return r.n;
}

app.post('/api/users', manager, async (req, res) => res.json(await createUser(cid(req), req.body || {})));

app.patch('/api/users/:id', manager, async (req, res) => {
  const u = await companyUser(req), b = req.body || {};
  if (u.id === req.user.id && (b.active === false || (b.role && b.role !== u.role))) throw bad('ما تقدر توقف حسابك أو تغير صلاحيتك');
  if (typeof b.active === 'boolean') await q('UPDATE users SET active=$1 WHERE id=$2', [b.active, u.id]);
  if (['manager', 'admin'].includes(b.role)) await q('UPDATE users SET role=$1 WHERE id=$2', [b.role, u.id]);
  if (typeof b.name === 'string') await q('UPDATE users SET name=$1 WHERE id=$2', [b.name.trim().slice(0, 80), u.id]);
  let code;
  if (b.reset) { code = genCode(); await q('UPDATE users SET pass_hash=$1 WHERE id=$2', [hashPass(code), u.id]); }
  res.json({ ok: true, code, username: u.username });
});

app.delete('/api/users/:id', manager, async (req, res) => {
  const u = await companyUser(req);
  if (u.id === req.user.id) throw bad('ما تقدر تحذف حسابك');
  await q('DELETE FROM users WHERE id=$1', [u.id]);
  res.json({ ok: true });
});

/* ---------- لوحة مالك المنصة (خدمة العملاء) ---------- */
app.get('/api/owner/companies', owner, async (req, res) => {
  const [companies, users] = await Promise.all([
    q(`SELECT c.*, (SELECT count(*)::int FROM employees e WHERE e.company_id=c.id) AS employees,
              (SELECT max(time) FROM logs l WHERE l.company_id=c.id) AS last_activity
       FROM companies c ORDER BY c.created_at DESC`),
    q(`SELECT * FROM users WHERE role<>'owner' ORDER BY created_at`),
  ]);
  res.json({
    now: Date.now(),
    companies: companies.map(c => ({ ...publicCompany(c), employees: c.employees, lastActivity: c.last_activity })),
    users: users.map(publicUser),
  });
});

app.post('/api/owner/companies', owner, async (req, res) => {
  const b = req.body || {}, now = Date.now();
  const name = String(b.name || '').trim().slice(0, 100);
  if (!name) throw bad('اسم الشركة مطلوب');
  const days = Math.min(3650, Math.max(1, Math.round(+b.days || 30)));
  const username = cleanUser(b.managerUsername);
  if (!validUsername(username)) throw bad('اسم مستخدم المدير لازم يكون من 3 إلى 30 حرف بدون مسافات');
  const [ex] = await q('SELECT id FROM users WHERE username=$1', [username]);
  if (ex) throw new HttpError(409, 'اسم المستخدم مستخدم من قبل');
  const id = uuid();
  await q('INSERT INTO companies (id,name,phone,notes,active,expires_at,created_at) VALUES ($1,$2,$3,$4,true,$5,$6)',
    [id, name, String(b.phone || '').slice(0, 40), String(b.notes || '').slice(0, 500), now + days * DAY, now]);
  const mgr = await createUser(id, { username, name: b.managerName, role: 'manager' });
  res.json({ companyId: id, ...mgr });
});

app.patch('/api/owner/companies/:id', owner, async (req, res) => {
  const b = req.body || {};
  const [c] = await q('SELECT * FROM companies WHERE id=$1', [req.params.id]);
  if (!c) throw new HttpError(404, 'الشركة غير موجودة');
  if (typeof b.name === 'string' && b.name.trim()) await q('UPDATE companies SET name=$1 WHERE id=$2', [b.name.trim().slice(0, 100), c.id]);
  if (typeof b.phone === 'string') await q('UPDATE companies SET phone=$1 WHERE id=$2', [b.phone.slice(0, 40), c.id]);
  if (typeof b.notes === 'string') await q('UPDATE companies SET notes=$1 WHERE id=$2', [b.notes.slice(0, 500), c.id]);
  if (typeof b.active === 'boolean') await q('UPDATE companies SET active=$1 WHERE id=$2', [b.active, c.id]);
  if (+b.extendDays) {
    const base = Math.max(Date.now(), c.expires_at);
    await q('UPDATE companies SET expires_at=$1 WHERE id=$2', [base + Math.round(+b.extendDays) * DAY, c.id]);
  }
  if (+b.expiresAt) await q('UPDATE companies SET expires_at=$1 WHERE id=$2', [+b.expiresAt, c.id]);
  res.json({ ok: true });
});

app.delete('/api/owner/companies/:id', owner, async (req, res) => {
  await q('DELETE FROM companies WHERE id=$1', [req.params.id]);
  res.json({ ok: true });
});

app.post('/api/owner/companies/:id/users', owner, async (req, res) => {
  const [c] = await q('SELECT id FROM companies WHERE id=$1', [req.params.id]);
  if (!c) throw new HttpError(404, 'الشركة غير موجودة');
  res.json(await createUser(c.id, req.body || {}));
});

async function anyUser(id) {
  const [u] = await q(`SELECT * FROM users WHERE id=$1 AND role<>'owner'`, [id]);
  if (!u) throw new HttpError(404, 'المستخدم غير موجود');
  return u;
}
app.post('/api/owner/users/:id/reset', owner, async (req, res) => {
  const u = await anyUser(req.params.id), code = genCode();
  await q('UPDATE users SET pass_hash=$1 WHERE id=$2', [hashPass(code), u.id]);
  res.json({ username: u.username, code });
});
app.patch('/api/owner/users/:id', owner, async (req, res) => {
  const u = await anyUser(req.params.id), b = req.body || {};
  if (typeof b.active === 'boolean') await q('UPDATE users SET active=$1 WHERE id=$2', [b.active, u.id]);
  if (['manager', 'admin'].includes(b.role)) await q('UPDATE users SET role=$1 WHERE id=$2', [b.role, u.id]);
  res.json({ ok: true });
});
app.delete('/api/owner/users/:id', owner, async (req, res) => {
  const u = await anyUser(req.params.id);
  await q('DELETE FROM users WHERE id=$1', [u.id]);
  res.json({ ok: true });
});

/* ---------- الصفحات ---------- */
app.use('/api', (req, res) => res.status(404).json({ error: 'غير موجود' }));
app.get('/login', (req, res) => res.sendFile(path.join(__dirname, 'public', 'login.html')));
app.get('/owner', (req, res) => res.sendFile(path.join(__dirname, 'public', 'owner.html')));
app.use(express.static(path.join(__dirname, 'public'), { extensions: ['html'] }));

app.use((err, req, res, next) => {
  if (err.type === 'entity.too.large') return res.status(413).json({ error: 'حجم البيانات كبير جداً' });
  if (err instanceof HttpError) return res.status(err.status).json({ error: err.message });
  console.error(err);
  res.status(500).json({ error: 'خطأ في الخادم، حاول مرة ثانية' });
});

/* ================= التشغيل ================= */
async function ensureOwner() {
  const username = cleanUser(process.env.OWNER_USERNAME || 'owner');
  const envPass = process.env.OWNER_PASSWORD;
  const [o] = await q(`SELECT * FROM users WHERE role='owner' LIMIT 1`);
  if (!o) {
    const pass = envPass || genCode();
    await q('INSERT INTO users (id,company_id,username,name,role,pass_hash,created_at) VALUES ($1,NULL,$2,$3,$4,$5,$6)',
      [uuid(), username, 'خدمة العملاء', 'owner', hashPass(pass), Date.now()]);
    console.log('👑 تم إنشاء حساب مالك المنصة:');
    console.log(`   اسم المستخدم: ${username}`);
    console.log(`   الرمز: ${envPass ? '(نفس OWNER_PASSWORD)' : pass}`);
  } else if (envPass && !checkPass(envPass, o.pass_hash)) {
    await q('UPDATE users SET pass_hash=$1, username=$2 WHERE id=$3', [hashPass(envPass), username, o.id]);
    console.log('👑 تم تحديث رمز مالك المنصة من OWNER_PASSWORD');
  }
}

await initDB();
await ensureOwner();
app.listen(PORT, () => console.log(`👁️  نبيه يعمل على المنفذ ${PORT}`));
