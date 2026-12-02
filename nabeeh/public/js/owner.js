/* لوحة مالك المنصة: إنشاء الشركات، الحسابات، وتجديد الاشتراكات */
'use strict';
let DATA = { companies: [], users: [] };

const PLANS = [
  { days: 7, label: 'تجربة – 7 أيام' },
  { days: 30, label: 'شهر' },
  { days: 90, label: '3 أشهر' },
  { days: 180, label: '6 أشهر' },
  { days: 365, label: 'سنة' },
];

async function load() {
  try { DATA = await api('GET', '/api/owner/companies'); render(); }
  catch (e) { toast(esc(e.message), 'danger'); }
}

function statusOf(c) {
  if (!c.active) return { cls: 'bad', txt: 'موقوف' };
  const d = daysLeft(c.expiresAt);
  if (d <= 0) return { cls: 'bad', txt: 'منتهي' };
  if (d <= 7) return { cls: 'late', txt: `ينتهي بعد ${d} يوم` };
  return { cls: 'ok', txt: `فعال – ${d} يوم` };
}

function render() {
  const cs = DATA.companies;
  $('#stCompanies').textContent = cs.length;
  $('#stActive').textContent = cs.filter(c => c.active && c.expiresAt > Date.now()).length;
  $('#stExpired').textContent = cs.filter(c => !c.active || c.expiresAt <= Date.now()).length;
  $('#stEmployees').textContent = cs.reduce((s, c) => s + (c.employees || 0), 0);
  const qv = $('#search').value.trim().toLowerCase();
  const list = cs.filter(c => !qv || `${c.name} ${c.phone} ${c.notes}`.toLowerCase().includes(qv) ||
    DATA.users.some(u => u.companyId === c.id && u.username.includes(qv)));
  $('#companies').innerHTML = list.length ? list.map(c => {
    const st = statusOf(c), users = DATA.users.filter(u => u.companyId === c.id);
    return `<div class="company glass" data-id="${c.id}">
      <div class="company-head">
        <div class="grow"><b>${esc(c.name)}</b>
          <small class="muted">${c.phone ? '📞 <span dir="ltr">' + esc(c.phone) + '</span> · ' : ''}${users.length} حساب · ${c.employees} موظف · ينتهي ${fmtDay(c.expiresAt)}</small>
          ${c.notes ? `<small class="muted">📝 ${esc(c.notes)}</small>` : ''}</div>
        <span class="tag ${st.cls}">${st.txt}</span>
      </div>
      <div class="company-users">${users.map(u => `
        <div class="user-row ${u.active ? '' : 'off'}">
          <span class="tag ${u.role === 'manager' ? 'late' : 'ok'}">${ROLE_LABEL[u.role]}</span>
          <b dir="ltr">${esc(u.username)}</b><small class="muted">${esc(u.name || '')}${u.active ? '' : ' · موقوف'}</small>
          <span class="grow"></span>
          <button class="btn ghost small" data-act="reset" data-user="${u.id}">🔑 رمز جديد</button>
          <button class="btn ghost small" data-act="toggleUser" data-user="${u.id}">${u.active ? '⏸ إيقاف' : '▶ تفعيل'}</button>
          <button class="btn danger small" data-act="delUser" data-user="${u.id}">🗑</button>
        </div>`).join('') || '<small class="muted">لا توجد حسابات</small>'}
      </div>
      <div class="btn-row">
        <button class="btn primary small" data-act="extend">⏳ تجديد الاشتراك</button>
        <button class="btn ghost small" data-act="addUser">＋ حساب جديد</button>
        <button class="btn ghost small" data-act="edit">✏️ تعديل</button>
        <button class="btn ghost small" data-act="toggle">${c.active ? '⏸ إيقاف الشركة' : '▶ تفعيل الشركة'}</button>
        <button class="btn danger small" data-act="del">🗑 حذف</button>
      </div>
    </div>`;
  }).join('') : `<div class="empty">${cs.length ? 'لا توجد نتائج' : 'لا توجد شركات بعد. اضغط «＋ شركة جديدة» بعد ما يتواصل معك العميل ويدفع.'}</div>`;
}

const planOptions = sel => PLANS.map(p => `<option value="${p.days}" ${p.days === sel ? 'selected' : ''}>${p.label}</option>`).join('');

function newCompany() {
  openModal(`<h2 style="margin-bottom:14px">🏢 شركة جديدة</h2>
    <form id="fNew">
      <label>اسم الشركة<input name="name" required placeholder="مثال: شركة الأفق للتجارة" /></label>
      <div class="row2">
        <label>جوال العميل<input name="phone" dir="ltr" placeholder="05xxxxxxxx" /></label>
        <label>مدة الاشتراك<select name="days">${planOptions(30)}</select></label>
      </div>
      <div class="row2">
        <label>اسم مستخدم المدير<input name="managerUsername" dir="ltr" required placeholder="ofuq" /></label>
        <label>اسم المدير<input name="managerName" placeholder="أحمد" /></label>
      </div>
      <label>ملاحظات (الباقة، طريقة الدفع...)<input name="notes" /></label>
      <p class="muted small">✓ تأكد من استلام الدفع قبل إنشاء الحساب. بيتم إنشاء رمز دخول تلقائي للمدير.</p>
      <div class="form-actions"><button class="btn primary" type="submit">إنشاء الشركة والحساب</button></div>
    </form>`);
  $('#fNew').onsubmit = async e => {
    e.preventDefault();
    const f = Object.fromEntries(new FormData(e.target));
    try {
      const r = await api('POST', '/api/owner/companies', { ...f, days: +f.days });
      openModal(credentialsHtml(r.username, r.code, `تم إنشاء حساب ${f.name}`));
      load();
    } catch (ex) { toast(esc(ex.message), 'danger'); }
  };
}

function extend(c) {
  openModal(`<h2 style="margin-bottom:6px">⏳ تجديد اشتراك ${esc(c.name)}</h2>
    <p class="muted small" style="margin-bottom:14px">ينتهي حالياً: ${fmtDay(c.expiresAt)}. التجديد يُضاف من تاريخ الانتهاء (أو من اليوم لو منتهي).</p>
    <form id="fExt"><label>مدة التجديد<select name="days">${planOptions(30)}</select></label>
    <div class="form-actions"><button class="btn primary" type="submit">تجديد</button></div></form>`);
  $('#fExt').onsubmit = async e => {
    e.preventDefault();
    try {
      await api('PATCH', `/api/owner/companies/${c.id}`, { extendDays: +new FormData(e.target).get('days'), active: true });
      closeModal(); toast('✅ تم تجديد الاشتراك', 'success'); load();
    } catch (ex) { toast(esc(ex.message), 'danger'); }
  };
}

function editCompany(c) {
  openModal(`<h2 style="margin-bottom:14px">✏️ تعديل ${esc(c.name)}</h2>
    <form id="fEdit">
      <label>اسم الشركة<input name="name" required value="${esc(c.name)}" /></label>
      <label>جوال العميل<input name="phone" dir="ltr" value="${esc(c.phone)}" /></label>
      <label>تاريخ انتهاء الاشتراك<input name="expires" type="date" value="${new Date(c.expiresAt).toISOString().slice(0, 10)}" /></label>
      <label>ملاحظات<input name="notes" value="${esc(c.notes)}" /></label>
      <div class="form-actions"><button class="btn primary" type="submit">حفظ</button></div>
    </form>`);
  $('#fEdit').onsubmit = async e => {
    e.preventDefault();
    const f = Object.fromEntries(new FormData(e.target));
    const expiresAt = f.expires ? new Date(f.expires + 'T23:59:59').getTime() : undefined;
    try { await api('PATCH', `/api/owner/companies/${c.id}`, { name: f.name, phone: f.phone, notes: f.notes, expiresAt }); closeModal(); load(); }
    catch (ex) { toast(esc(ex.message), 'danger'); }
  };
}

function addUser(c) {
  openModal(`<h2 style="margin-bottom:14px">＋ حساب جديد في ${esc(c.name)}</h2>
    <form id="fUser">
      <div class="row2">
        <label>اسم المستخدم<input name="username" dir="ltr" required /></label>
        <label>الاسم<input name="name" /></label>
      </div>
      <label>الصلاحية<select name="role"><option value="admin">أدمن – تشغيل المراقبة والموظفين</option><option value="manager">مدير – صلاحيات كاملة</option></select></label>
      <div class="form-actions"><button class="btn primary" type="submit">إنشاء</button></div>
    </form>`);
  $('#fUser').onsubmit = async e => {
    e.preventDefault();
    try {
      const r = await api('POST', `/api/owner/companies/${c.id}/users`, Object.fromEntries(new FormData(e.target)));
      openModal(credentialsHtml(r.username, r.code)); load();
    } catch (ex) { toast(esc(ex.message), 'danger'); }
  };
}

async function onAction(e) {
  const b = e.target.closest('[data-act]'); if (!b) return;
  const card = b.closest('.company'), c = DATA.companies.find(x => x.id === card?.dataset.id);
  const u = DATA.users.find(x => x.id === b.dataset.user);
  try {
    switch (b.dataset.act) {
      case 'extend': return extend(c);
      case 'edit': return editCompany(c);
      case 'addUser': return addUser(c);
      case 'toggle':
        await api('PATCH', `/api/owner/companies/${c.id}`, { active: !c.active });
        toast(c.active ? 'تم إيقاف الشركة' : 'تم تفعيل الشركة'); return load();
      case 'del':
        if (prompt(`لحذف "${c.name}" نهائياً مع كل موظفيها وسجلاتها، اكتب اسم الشركة:`) !== c.name) return toast('تم الإلغاء');
        await api('DELETE', `/api/owner/companies/${c.id}`); toast('تم حذف الشركة'); return load();
      case 'reset': {
        if (!confirm(`إنشاء رمز جديد لـ ${u.username}؟ الرمز القديم بيتوقف.`)) return;
        const r = await api('POST', `/api/owner/users/${u.id}/reset`);
        return openModal(credentialsHtml(r.username, r.code, 'رمز جديد'));
      }
      case 'toggleUser':
        await api('PATCH', `/api/owner/users/${u.id}`, { active: !u.active }); return load();
      case 'delUser':
        if (!confirm(`حذف الحساب ${u.username}؟`)) return;
        await api('DELETE', `/api/owner/users/${u.id}`); return load();
    }
  } catch (ex) { toast(esc(ex.message), 'danger'); }
}

// تغيير شعار المنصة: يظهر في صفحة الدخول ولوحات كل الشركات وأيقونة المتصفح
function resizeToPng(file, max = 256) {
  return new Promise((res, rej) => {
    if (file.type === 'image/svg+xml') { const fr = new FileReader(); fr.onload = () => res(fr.result); fr.onerror = rej; return fr.readAsDataURL(file); }
    const img = new Image();
    img.onload = () => {
      const k = Math.min(1, max / Math.max(img.width, img.height));
      const c = document.createElement('canvas'); c.width = Math.round(img.width * k); c.height = Math.round(img.height * k);
      c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
      URL.revokeObjectURL(img.src); res(c.toDataURL('image/png'));
    };
    img.onerror = rej; img.src = URL.createObjectURL(file);
  });
}
function changeLogo() {
  const current = $('.logo').innerHTML;
  openModal(`<h2 style="margin-bottom:6px">🎨 شعار المنصة</h2>
    <p class="muted small">يظهر في صفحة الدخول، ولوحات كل الشركات، وأيقونة تبويب المتصفح. يفضّل صورة مربعة PNG بخلفية شفافة.</p>
    <div class="logo-preview" id="logoPrev">${current}</div>
    <div class="btn-row" style="justify-content:center">
      <label class="btn primary" for="logoFile">🖼️ اختيار صورة</label>
      <input type="file" id="logoFile" accept="image/png,image/jpeg,image/webp,image/svg+xml" hidden />
      <button class="btn ghost" id="logoSave" disabled>💾 حفظ</button>
      <button class="btn danger" id="logoReset">↩ الشعار الأصلي</button>
    </div>`);
  let data = '';
  $('#logoFile').onchange = async e => {
    const f = e.target.files[0]; if (!f) return;
    try {
      data = await resizeToPng(f);
      if (data.length > 650000) { data = ''; return toast('الصورة كبيرة، اختر صورة أصغر', 'warn'); }
      $('#logoPrev').innerHTML = `<img src="${data}" alt="">`;
      $('#logoSave').disabled = false; $('#logoSave').classList.add('primary');
    } catch (ex) { toast('تعذر قراءة الصورة', 'danger'); }
  };
  $('#logoSave').onclick = async () => {
    try { await api('PUT', '/api/owner/branding', { logo: data }); localStorage.setItem(LOGO_KEY, data); setLogo(data); closeModal(); toast('✅ تم تغيير الشعار لكل المنصة', 'success'); }
    catch (ex) { toast(esc(ex.message), 'danger'); }
  };
  $('#logoReset').onclick = async () => {
    if (!confirm('ترجع لشعار نبيه الأصلي؟')) return;
    try { await api('PUT', '/api/owner/branding', { logo: '' }); localStorage.removeItem(LOGO_KEY); location.reload(); }
    catch (ex) { toast(esc(ex.message), 'danger'); }
  };
}

function changePassword() {
  openModal(`<h2 style="margin-bottom:14px">🔑 تغيير الرمز</h2>
    <form id="fPass">
      <label>الرمز الحالي<input name="current" type="password" required /></label>
      <label>الرمز الجديد (6 أحرف أو أكثر)<input name="next" type="password" required minlength="6" /></label>
      <div class="form-actions"><button class="btn primary" type="submit">حفظ</button></div>
    </form>`);
  $('#fPass').onsubmit = async e => {
    e.preventDefault();
    try { const r = await api('POST', '/api/password', Object.fromEntries(new FormData(e.target))); setToken(r.token); closeModal(); toast('✅ تم تغيير الرمز', 'success'); }
    catch (ex) { toast(esc(ex.message), 'danger'); }
  };
}

async function init() {
  if (!TOKEN) return location.replace('/login');
  try {
    const me = await api('GET', '/api/me');
    if (me.user.role !== 'owner') return location.replace('/');
  } catch (e) { return; }
  $('#btnNew').onclick = newCompany;
  $('#btnLogout').onclick = logout;
  $('#btnPass').onclick = changePassword;
  $('#btnLogo').onclick = changeLogo;
  $('#search').oninput = render;
  $('#companies').onclick = onAction;
  $('#modalX').onclick = closeModal;
  $('#modal').onclick = e => { if (e.target.id === 'modal') closeModal(); };
  load();
  setInterval(load, 60000);
}
document.addEventListener('DOMContentLoaded', init);
