/* أدوات مشتركة بين التطبيق ولوحة المالك */
'use strict';
const TOKEN_KEY = 'nabeeh_token';
let TOKEN = localStorage.getItem(TOKEN_KEY);
const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const ROLE_LABEL = { owner: 'خدمة العملاء', manager: 'مدير', admin: 'أدمن' };

function setToken(t) { TOKEN = t; localStorage.setItem(TOKEN_KEY, t); }
function logout() { localStorage.removeItem(TOKEN_KEY); location.replace('/login'); }

let onBlocked = null; // يحدده التطبيق لعرض شاشة انتهاء الاشتراك
async function api(method, url, body) {
  let r;
  try {
    r = await fetch(url, {
      method,
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + TOKEN },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch (e) {
    const err = new Error('تعذر الاتصال بالخادم'); err.network = true; throw err;
  }
  const j = await r.json().catch(() => ({}));
  if (r.status === 401) { logout(); }
  if (r.status === 402 && onBlocked) onBlocked(j);
  if (!r.ok) { const e = new Error(j.error || 'حدث خطأ'); e.status = r.status; throw e; }
  return j;
}

function toast(msg, type = '') {
  const box = $('#toasts'); if (!box) return;
  const el = document.createElement('div');
  el.className = `toast ${type}`;
  el.innerHTML = msg;
  box.prepend(el);
  setTimeout(() => { el.classList.add('out'); setTimeout(() => el.remove(), 300); }, type === 'danger' ? 6000 : 3500);
  const all = $$('.toast', box); if (all.length > 5) all.at(-1).remove();
}
function openModal(html) { $('#modalBody').innerHTML = html; $('#modal').hidden = false; }
function closeModal() { $('#modal').hidden = true; }

function contactButtons(s, text = 'السلام عليكم، أبي أشترك في نظام نبيه للمراقبة الذكية') {
  if (!s) return '';
  const msg = encodeURIComponent(text);
  return [
    s.whatsapp && `<a class="btn wa" target="_blank" rel="noopener" href="https://wa.me/${s.whatsapp}?text=${msg}">💬 واتساب</a>`,
    s.phone && `<a class="btn ghost" href="tel:${s.phone.replace(/[^\d+]/g, '')}">📞 <span dir="ltr">${esc(s.phone)}</span></a>`,
    s.email && `<a class="btn ghost" href="mailto:${s.email}?subject=${encodeURIComponent('نظام نبيه')}&body=${msg}">✉️ ${esc(s.email)}</a>`,
  ].filter(Boolean).join('');
}
async function copyText(t) {
  try { await navigator.clipboard.writeText(t); toast('📋 تم النسخ', 'success'); }
  catch (e) { prompt('انسخ النص:', t); }
}
// بطاقة عرض بيانات الدخول بعد إنشاء حساب أو إعادة تعيين الرمز
function credentialsHtml(username, code, title = 'بيانات الدخول') {
  const msg = `بيانات الدخول لنظام نبيه 👁️\nالرابط: ${location.origin}/login\nاسم المستخدم: ${username}\nالرمز: ${code}\n\nتقدر تغير الرمز بعد الدخول من الإعدادات.`;
  return `<h2 style="margin-bottom:14px">✅ ${esc(title)}</h2>
    <div class="cred">
      <div><small>الرابط</small><b dir="ltr">${esc(location.origin)}/login</b></div>
      <div><small>اسم المستخدم</small><b dir="ltr">${esc(username)}</b></div>
      <div><small>الرمز</small><b dir="ltr" class="code">${esc(code)}</b></div>
    </div>
    <p class="muted small" style="margin:10px 0">⚠ احفظ الرمز الحين، ما راح يظهر مرة ثانية.</p>
    <div class="btn-row"><button class="btn primary" data-copy="${esc(msg)}">📋 نسخ رسالة للعميل</button></div>`;
}
document.addEventListener('click', e => {
  const c = e.target.closest('[data-copy]');
  if (c) copyText(c.dataset.copy);
});
// شعار المنصة: يظهر فوراً من الذاكرة ثم يتحدث من الخادم
const LOGO_KEY = 'nabeeh_logo';
function setLogo(logo) {
  if (!logo) return;
  $$('.logo').forEach(el => { el.innerHTML = `<img src="${logo}" alt="الشعار">`; });
  const l = $('link[rel=icon]'); if (l) l.href = logo;
}
function applyBranding() {
  setLogo(localStorage.getItem(LOGO_KEY));
  fetch('/api/branding').then(r => r.json()).then(b => {
    if (b.logo) { localStorage.setItem(LOGO_KEY, b.logo); setLogo(b.logo); }
    else if (localStorage.getItem(LOGO_KEY)) { localStorage.removeItem(LOGO_KEY); location.reload(); }
  }).catch(() => { });
}
document.addEventListener('DOMContentLoaded', applyBranding);

const fmtDay = t => t ? new Date(t).toLocaleDateString('ar-SA-u-ca-gregory-nu-latn', { day: 'numeric', month: 'short', year: 'numeric' }) : '—';
const daysLeft = t => Math.ceil((t - Date.now()) / 86400000);
