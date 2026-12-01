'use strict';
const TOKEN_KEY = 'nabeeh_token';
const $ = s => document.querySelector(s);

// أزرار التواصل مع خدمة العملاء (مستخدمة أيضاً في التطبيق)
function contactButtons(s, text = 'السلام عليكم، أبي أشترك في نظام نبيه للمراقبة الذكية') {
  const msg = encodeURIComponent(text);
  return [
    s.whatsapp && `<a class="btn wa" target="_blank" rel="noopener" href="https://wa.me/${s.whatsapp}?text=${msg}">💬 واتساب</a>`,
    s.phone && `<a class="btn ghost" href="tel:${s.phone.replace(/[^\d+]/g, '')}">📞 <span dir="ltr">${s.phone}</span></a>`,
    s.email && `<a class="btn ghost" href="mailto:${s.email}?subject=${encodeURIComponent('الاشتراك في نبيه')}&body=${msg}">✉️ ${s.email}</a>`,
  ].filter(Boolean).join('');
}

async function init() {
  // لو مسجل دخول من قبل
  const t = localStorage.getItem(TOKEN_KEY);
  if (t) {
    try {
      const r = await fetch('/api/me', { headers: { Authorization: 'Bearer ' + t } });
      if (r.ok) { const j = await r.json(); return location.replace(j.user.role === 'owner' ? '/owner' : '/'); }
    } catch (e) { }
    localStorage.removeItem(TOKEN_KEY);
  }
  try {
    const c = await (await fetch('/api/config')).json();
    $('#contact').innerHTML = contactButtons(c.support);
  } catch (e) { }

  $('#loginForm').onsubmit = async e => {
    e.preventDefault();
    const btn = $('#btnLogin'), err = $('#err');
    err.hidden = true; btn.disabled = true; btn.textContent = 'جاري الدخول...';
    try {
      const r = await fetch('/api/login', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username: $('#username').value, password: $('#password').value }),
      });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(j.error || 'تعذر تسجيل الدخول');
      localStorage.setItem(TOKEN_KEY, j.token);
      location.replace(j.user.role === 'owner' ? '/owner' : '/');
    } catch (ex) {
      err.textContent = ex.message === 'Failed to fetch' ? 'تعذر الاتصال بالخادم، تأكد من الإنترنت' : ex.message;
      err.hidden = false;
    } finally { btn.disabled = false; btn.textContent = 'تسجيل الدخول'; }
  };
}
document.addEventListener('DOMContentLoaded', init);
