'use strict';
// يعتمد على common.js

async function init() {
  // لو مسجل دخول من قبل
  if (TOKEN) {
    try {
      const r = await fetch('/api/me', { headers: { Authorization: 'Bearer ' + TOKEN } });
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
      setToken(j.token);
      location.replace(j.user.role === 'owner' ? '/owner' : '/');
    } catch (ex) {
      err.textContent = ex.message === 'Failed to fetch' ? 'تعذر الاتصال بالخادم، تأكد من الإنترنت' : ex.message;
      err.hidden = false;
    } finally { btn.disabled = false; btn.textContent = 'تسجيل الدخول'; }
  };
}
document.addEventListener('DOMContentLoaded', init);
