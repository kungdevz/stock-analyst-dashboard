// Admin page, Users section: invite form and user table (moved from src/auth.js).
// Talks only to /api/admin/users*. Everything typed by users (emails) is rendered with textContent.

const el = (tag, props = {}, ...children) => {
  const n = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (k === 'class') n.className = v;
    else if (k === 'text') n.textContent = v;
    else if (k.startsWith('on')) n.addEventListener(k.slice(2), v);
    else if (v !== undefined && v !== null && v !== false) n.setAttribute(k, v === true ? '' : v);
  }
  for (const c of children) if (c != null) n.append(c);
  return n;
};

async function call(method, path, body) {
  const r = await fetch(path, {
    method,
    headers: body === undefined ? {} : { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
    credentials: 'same-origin'
  });
  let data = null;
  try { data = await r.json(); } catch { /* empty body */ }
  return { status: r.status, ok: r.ok, data: data || {} };
}

export async function mount(container) {
  let selfEmail = null;
  const me = await call('GET', '/api/me').catch(() => null);
  if (me && me.ok) selfEmail = me.data.email;

  const msg = el('p', { id: 'users-msg', class: 'panel-msg', 'aria-live': 'polite' });
  const usersMsg = (text, good = false) => { msg.textContent = text; msg.classList.toggle('panel-msg-ok', good); };
  const tbody = el('tbody', { id: 'users-body' });
  const emailInput = el('input', { id: 'invite-email', type: 'email', autocomplete: 'off' });
  const form = el('form', { id: 'invite-form', class: 'panel-form invite-form', novalidate: true },
    el('label', { class: 'auth-field', for: 'invite-email' }, el('span', { text: 'Invite by email' }), emailInput),
    el('button', { type: 'submit', class: 'btn-primary', text: 'Send invitation' }));

  async function loadUsers(clear = false) {
    if (clear) tbody.replaceChildren(el('tr', {}, el('td', { colspan: 4, class: 'panel-muted', text: 'Loading…' })));
    const r = await call('GET', '/api/admin/users');
    if (!r.ok) return usersMsg(r.data.error || 'Could not load users.');
    const status = (u) => (!u.enabled ? 'Disabled' : u.status === 'FORCE_CHANGE_PASSWORD' ? 'Invited' : u.status === 'CONFIRMED' ? 'Active' : u.status);
    const act = (label, cls, fn) => el('button', { type: 'button', class: `btn-secondary btn-small ${cls}`, text: label, onclick: fn });
    const rows = r.data.users.map((u) => {
      const self = u.email === selfEmail;
      const actions = el('td', { class: 'user-actions' });
      if (!self) {
        if (u.status === 'FORCE_CHANGE_PASSWORD' && u.enabled) actions.append(act('Resend', 'act-resend', () => userAction('POST', '/api/admin/users/resend', u.email, `New invitation sent to ${u.email}.`)));
        actions.append(u.enabled
          ? act('Disable', 'act-disable', () => userAction('POST', '/api/admin/users/disable', u.email, `${u.email} is disabled and signed out.`))
          : act('Enable', 'act-enable', () => userAction('POST', '/api/admin/users/enable', u.email, `${u.email} can sign in again.`)));
        actions.append(act('Delete', 'act-delete btn-danger', () => {
          if (window.confirm(`Delete ${u.email}? This removes the account and its watchlist.`)) userAction('DELETE', '/api/admin/users', u.email, `${u.email} was deleted.`);
        }));
      } else actions.append(el('span', { class: 'panel-muted', text: 'You' }));
      return el('tr', { 'data-email': u.email },
        el('td', { text: u.email + (u.isAdmin ? ' (admin)' : '') }),
        el('td', { class: `user-status status-${status(u).toLowerCase()}`, text: status(u) }),
        el('td', { text: u.createdAt ? new Date(u.createdAt).toLocaleDateString() : '' }),
        actions);
    });
    tbody.replaceChildren(...rows);
  }

  async function userAction(method, path, email, done) {
    const r = await call(method, path, { email });
    usersMsg(r.ok ? done : (r.data.error || 'That did not work.'), r.ok);
    await loadUsers();
  }

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const email = emailInput.value.trim();
    const r = await call('POST', '/api/admin/users', { email });
    usersMsg(r.ok ? `Invitation sent to ${r.data.email}.` : (r.data.error || 'Invitation failed.'), r.ok);
    if (r.ok) { emailInput.value = ''; loadUsers(); }
  });

  container.replaceChildren(form, msg,
    el('table', { id: 'users-table', class: 'users-table' },
      el('thead', {}, el('tr', {}, ...['Email', 'Status', 'Invited', ''].map((h) => el('th', { text: h })))),
      tbody));
  await loadUsers(true);
}
