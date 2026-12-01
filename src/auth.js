// Sign-in screen, account menu, watchlist and the admin Users page.
// Talks only to /api/auth/*, /api/me and /api/admin/* (lib/auth.js). The session lives in an
// HttpOnly cookie set by the server; this file never sees a token.
// Everything typed by users (emails, names) is rendered with textContent, never innerHTML.

const $ = (id) => document.getElementById(id);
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
const PASSWORD_HINT = 'At least 12 characters with upper case, lower case, a number and a symbol.';

// fetch wrapper for the account API. Same-origin, so the browser sends the cookie and Origin.
async function call(method, path, body) {
  const r = await nativeFetch(path, {
    method,
    headers: body === undefined ? {} : { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
    credentials: 'same-origin'
  });
  let data = null;
  try { data = await r.json(); } catch { /* empty body */ }
  return { status: r.status, ok: r.ok, data: data || {} };
}

// Any 401 from a data route means the session ended: show the sign-in screen.
const nativeFetch = window.fetch.bind(window);
window.fetch = async (input, init) => {
  const r = await nativeFetch(input, init);
  const url = typeof input === 'string' ? input : input.url;
  if (r.status === 401 && /\/api\//.test(url) && !/\/api\/auth\//.test(url)) auth.signedOut('Your session ended. Please sign in again.');
  return r;
};

const auth = {
  me: null,
  pendingEmail: '',

  async start() {
    this.buildScreen();
    this.wire();
    const r = await call('GET', '/api/auth/session').catch(() => null);
    if (r?.data?.signedIn) await this.signedIn();
    else this.signedOut(r && r.status === 503 ? 'Sign-in is not available on this server.' : '');
  },

  // ---------------------------------------------------------------- sign-in screen
  buildScreen() {
    const field = (id, label, type, extra = {}) => el('label', { class: 'auth-field', for: id }, el('span', { text: label }),
      el('input', { id, type, required: true, ...extra }));
    const form = (id, title, intro, fields, submit, links) => el('form', { id, class: 'auth-view hidden', novalidate: true },
      el('h2', { class: 'auth-title', text: title }),
      intro ? el('p', { class: 'auth-intro', text: intro }) : null,
      ...fields,
      el('button', { type: 'submit', class: 'btn-primary auth-submit', text: submit }),
      links ? el('div', { class: 'auth-links' }, ...links) : null);
    const link = (text, view) => el('button', { type: 'button', class: 'auth-link', 'data-view': view, text });

    const screen = el('section', { id: 'auth-screen', class: 'auth-screen hidden', 'aria-labelledby': 'auth-heading' },
      el('div', { class: 'auth-card' },
        el('h1', { id: 'auth-heading', class: 'auth-brand', text: 'Stock Analyst Dashboard' }),
        el('p', { id: 'auth-message', class: 'auth-message hidden', role: 'alert', 'aria-live': 'polite' }),
        form('auth-signin', 'Sign in', 'Accounts are by invitation. Use the email and temporary password from your invitation the first time.', [
          field('signin-email', 'Email', 'email', { autocomplete: 'username' }),
          field('signin-password', 'Password', 'password', { autocomplete: 'current-password' })
        ], 'Sign in', [link('Forgot password?', 'forgot')]),
        form('auth-new-password', 'Set a new password', `Your temporary password worked. Choose your own password. ${PASSWORD_HINT}`, [
          field('new-password', 'New password', 'password', { autocomplete: 'new-password', minlength: 12 }),
          field('new-password-confirm', 'Repeat new password', 'password', { autocomplete: 'new-password' })
        ], 'Save password', [link('Back to sign in', 'signin')]),
        form('auth-otp', 'Check your email', 'We sent a sign-in code to your email. It is valid for 3 minutes.', [
          field('otp-code', 'Code', 'text', { inputmode: 'numeric', autocomplete: 'one-time-code', maxlength: 8, pattern: '[0-9]*' })
        ], 'Verify', [link('Back to sign in', 'signin')]),
        form('auth-forgot', 'Reset your password', 'Enter your email. If it has an account, we send a code to reset the password.', [
          field('forgot-email', 'Email', 'email', { autocomplete: 'username' })
        ], 'Send code', [link('Back to sign in', 'signin')]),
        form('auth-reset', 'Choose a new password', `Enter the code from the email and a new password. ${PASSWORD_HINT}`, [
          field('reset-email', 'Email', 'email', { autocomplete: 'username' }),
          field('reset-code', 'Code', 'text', { inputmode: 'numeric', autocomplete: 'one-time-code', maxlength: 8 }),
          field('reset-password', 'New password', 'password', { autocomplete: 'new-password', minlength: 12 })
        ], 'Reset password', [link('Back to sign in', 'signin')])));
    document.body.prepend(screen);

    // Account bar in the header (shown when signed in)
    const bar = el('div', { id: 'account-bar', class: 'account-bar hidden' },
      el('span', { id: 'account-name', class: 'account-name' }),
      el('button', { id: 'account-btn', class: 'btn-secondary', type: 'button', text: 'Account' }),
      el('button', { id: 'users-btn', class: 'btn-secondary hidden', type: 'button', text: 'Users' }),
      el('button', { id: 'signout-btn', class: 'btn-secondary', type: 'button', text: 'Sign out' }));
    document.querySelector('.header-content').append(bar);

    // Watchlist row under the header
    const wl = el('nav', { id: 'watchlist-bar', class: 'watchlist-bar hidden', 'aria-label': 'Watchlist' },
      el('span', { class: 'watchlist-label', text: 'Watchlist' }), el('div', { id: 'watchlist-items', class: 'watchlist-items' }));
    document.querySelector('.dashboard-header').after(wl);

    // Panels (account, users)
    document.body.append(
      el('div', { id: 'panel-backdrop', class: 'panel-backdrop hidden' }),
      el('section', { id: 'account-panel', class: 'side-panel hidden', role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': 'account-title' },
        el('div', { class: 'panel-head' }, el('h2', { id: 'account-title', text: 'Account' }), el('button', { class: 'panel-close', type: 'button', 'aria-label': 'Close', text: '×' })),
        el('p', { id: 'account-email', class: 'panel-muted' }),
        el('form', { id: 'profile-form', class: 'panel-form', novalidate: true },
          el('label', { class: 'auth-field', for: 'profile-name' }, el('span', { text: 'Display name' }), el('input', { id: 'profile-name', type: 'text', maxlength: 60 })),
          el('button', { type: 'submit', class: 'btn-primary', text: 'Save name' }),
          el('p', { id: 'profile-msg', class: 'panel-msg', 'aria-live': 'polite' })),
        el('form', { id: 'password-form', class: 'panel-form', novalidate: true },
          el('h3', { text: 'Change password' }),
          el('label', { class: 'auth-field', for: 'pw-old' }, el('span', { text: 'Current password' }), el('input', { id: 'pw-old', type: 'password', autocomplete: 'current-password' })),
          el('label', { class: 'auth-field', for: 'pw-new' }, el('span', { text: 'New password' }), el('input', { id: 'pw-new', type: 'password', autocomplete: 'new-password' })),
          el('p', { class: 'panel-muted', text: PASSWORD_HINT }),
          el('button', { type: 'submit', class: 'btn-primary', text: 'Change password' }),
          el('p', { id: 'password-msg', class: 'panel-msg', 'aria-live': 'polite' })),
        el('div', { class: 'panel-form' },
          el('h3', { text: 'Sessions' }),
          el('p', { class: 'panel-muted', text: 'Sign out on every device and browser, including this one.' }),
          el('button', { id: 'signout-all-btn', type: 'button', class: 'btn-secondary', text: 'Sign out everywhere' }))),
      el('section', { id: 'users-panel', class: 'side-panel side-panel-wide hidden', role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': 'users-title' },
        el('div', { class: 'panel-head' }, el('h2', { id: 'users-title', text: 'Users' }), el('button', { class: 'panel-close', type: 'button', 'aria-label': 'Close', text: '×' })),
        el('form', { id: 'invite-form', class: 'panel-form invite-form', novalidate: true },
          el('label', { class: 'auth-field', for: 'invite-email' }, el('span', { text: 'Invite by email' }), el('input', { id: 'invite-email', type: 'email', autocomplete: 'off' })),
          el('button', { type: 'submit', class: 'btn-primary', text: 'Send invitation' })),
        el('p', { id: 'users-msg', class: 'panel-msg', 'aria-live': 'polite' }),
        el('table', { id: 'users-table', class: 'users-table' },
          el('thead', {}, el('tr', {}, ...['Email', 'Status', 'Invited', ''].map((h) => el('th', { text: h })))),
          el('tbody', { id: 'users-body' }))));
  },

  show(view) {
    document.querySelectorAll('.auth-view').forEach((f) => f.classList.toggle('hidden', f.id !== `auth-${view}`));
    const first = $(`auth-${view}`)?.querySelector('input');
    if (first) setTimeout(() => first.focus(), 0);
  },
  message(text, kind = 'error') {
    const m = $('auth-message');
    m.textContent = text || '';
    m.className = `auth-message ${kind}${text ? '' : ' hidden'}`;
  },
  busy(form, on) { form.querySelectorAll('button, input').forEach((x) => { x.disabled = on; }); },

  wire() {
    document.querySelectorAll('.auth-link').forEach((b) => b.addEventListener('click', () => { this.message(''); this.show(b.dataset.view); }));
    const submit = (id, fn) => $(id).addEventListener('submit', async (e) => {
      e.preventDefault();
      const form = e.currentTarget;
      this.busy(form, true);
      try { await fn(); } catch { this.message('Network error, please retry.'); } finally { this.busy(form, false); }
    });

    submit('auth-signin', async () => {
      const email = $('signin-email').value.trim();
      const r = await call('POST', '/api/auth/signin', { email, password: $('signin-password').value });
      $('signin-password').value = '';
      if (!r.ok) return this.message(r.data.error || 'Sign-in failed.');
      this.pendingEmail = email;
      this.message('');
      this.show(r.data.next === 'new-password' ? 'new-password' : 'otp');
    });
    submit('auth-new-password', async () => {
      const pw = $('new-password').value;
      if (pw !== $('new-password-confirm').value) return this.message('The two passwords do not match.');
      const r = await call('POST', '/api/auth/new-password', { newPassword: pw });
      $('new-password').value = ''; $('new-password-confirm').value = '';
      if (!r.ok) { if (r.data.next === 'signin') this.show('signin'); return this.message(r.data.error || 'Could not set the password.'); }
      this.message('Password saved. Now enter the code from your email.', 'info');
      this.show('otp');
    });
    submit('auth-otp', async () => {
      const r = await call('POST', '/api/auth/otp', { code: $('otp-code').value.trim() });
      $('otp-code').value = '';
      if (!r.ok) { if (r.data.next === 'signin') this.show('signin'); return this.message(r.data.error || 'Incorrect code.'); }
      this.message('');
      await this.signedIn();
    });
    submit('auth-forgot', async () => {
      const email = $('forgot-email').value.trim();
      const r = await call('POST', '/api/auth/forgot', { email });
      if (!r.ok) return this.message(r.data.error || 'Could not send the code.');
      $('reset-email').value = email;
      this.message('If this email has an account, a code is on its way.', 'info');
      this.show('reset');
    });
    submit('auth-reset', async () => {
      const r = await call('POST', '/api/auth/reset', { email: $('reset-email').value.trim(), code: $('reset-code').value.trim(), password: $('reset-password').value });
      $('reset-password').value = '';
      if (!r.ok) return this.message(r.data.error || 'Could not reset the password.');
      $('signin-email').value = $('reset-email').value;
      this.message('Password changed. Sign in with the new password.', 'info');
      this.show('signin');
    });

    $('signout-btn').addEventListener('click', async () => { await call('POST', '/api/auth/signout'); this.signedOut('You are signed out.', 'info'); });
    $('signout-all-btn').addEventListener('click', async () => { await call('POST', '/api/auth/signout-all'); this.signedOut('You are signed out on every device.', 'info'); });
    $('account-btn').addEventListener('click', () => this.openPanel('account-panel'));
    $('users-btn').addEventListener('click', () => { this.openPanel('users-panel'); this.loadUsers(true); });
    document.querySelectorAll('.panel-close').forEach((b) => b.addEventListener('click', () => this.closePanels()));
    $('panel-backdrop').addEventListener('click', () => this.closePanels());
    document.addEventListener('keydown', (e) => { if (e.key === 'Escape') this.closePanels(); });

    $('profile-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      const r = await call('PUT', '/api/me', { displayName: $('profile-name').value });
      $('profile-msg').textContent = r.ok ? 'Saved.' : (r.data.error || 'Could not save.');
      if (r.ok) { this.me = r.data; this.renderAccount(); }
    });
    $('password-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      const r = await call('POST', '/api/me/password', { old: $('pw-old').value, new: $('pw-new').value });
      $('pw-old').value = ''; $('pw-new').value = '';
      $('password-msg').textContent = r.ok ? 'Password changed.' : (r.data.error || 'Could not change the password.');
    });
    $('invite-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      const email = $('invite-email').value.trim();
      const r = await call('POST', '/api/admin/users', { email });
      this.usersMsg(r.ok ? `Invitation sent to ${r.data.email}.` : (r.data.error || 'Invitation failed.'), r.ok);
      if (r.ok) { $('invite-email').value = ''; this.loadUsers(); }
    });

    // Watchlist: star next to the symbol, and the list under the header
    const star = $('watch-star');
    star?.addEventListener('click', () => this.toggleWatch());
    document.addEventListener('stock:loaded', (e) => { this.current = e.detail.symbol; this.renderStar(); });
  },

  // ---------------------------------------------------------------- states
  async signedIn() {
    const r = await call('GET', '/api/me');
    if (!r.ok) return this.signedOut();
    this.me = r.data;
    document.body.classList.remove('signed-out', 'auth-pending');
    document.body.classList.add('signed-in');
    $('auth-screen').classList.add('hidden');
    $('account-bar').classList.remove('hidden');
    $('users-btn').classList.toggle('hidden', !this.me.isAdmin);
    this.renderAccount();
    this.renderWatchlist();
    $('symbol-input')?.focus();
  },
  signedOut(text = '', kind = 'error') {
    this.me = null;
    this.closePanels();
    document.body.classList.remove('signed-in', 'auth-pending');
    document.body.classList.add('signed-out');
    $('auth-screen').classList.remove('hidden');
    $('account-bar').classList.add('hidden');
    $('watchlist-bar').classList.add('hidden');
    this.message(text, kind);
    this.show('signin');
  },

  renderAccount() {
    $('account-name').textContent = this.me.displayName || this.me.email;
    $('account-email').textContent = `Signed in as ${this.me.email}${this.me.isAdmin ? ' (administrator)' : ''}`;
    $('profile-name').value = this.me.displayName || '';
  },

  // ---------------------------------------------------------------- watchlist
  renderWatchlist() {
    const list = this.me?.watchlist || [];
    const box = $('watchlist-items');
    box.replaceChildren(...list.map((sym) => el('button', { type: 'button', class: 'watch-item', text: sym,
      onclick: () => { $('symbol-input').value = sym; window.dashboard?.loadStockData(sym); } })));
    if (!list.length) box.append(el('span', { class: 'watchlist-empty', text: 'Star a stock to add it here.' }));
    $('watchlist-bar').classList.toggle('hidden', !this.me);
    this.renderStar();
  },
  renderStar() {
    const star = $('watch-star');
    if (!star) return;
    const on = Boolean(this.current && this.me?.watchlist?.includes(this.current));
    star.classList.toggle('on', on);
    star.textContent = on ? '★' : '☆';
    star.setAttribute('aria-pressed', String(on));
    star.setAttribute('aria-label', on ? `Remove ${this.current} from watchlist` : `Add ${this.current || 'stock'} to watchlist`);
    star.title = on ? 'Remove from watchlist' : 'Add to watchlist';
  },
  async toggleWatch() {
    if (!this.me || !this.current) return;
    const list = this.me.watchlist || [];
    const next = list.includes(this.current) ? list.filter((s) => s !== this.current) : [...list, this.current];
    const r = await call('PUT', '/api/me', { watchlist: next });
    if (r.ok) { this.me = r.data; this.renderWatchlist(); }
    else window.dashboard?.showError(r.data.error || 'Could not update the watchlist.');
  },

  // ---------------------------------------------------------------- panels
  openPanel(id) {
    this.closePanels();
    $(id).classList.remove('hidden');
    $('panel-backdrop').classList.remove('hidden');
    $('profile-msg').textContent = ''; $('password-msg').textContent = ''; this.usersMsg('');
    $(id).querySelector('input')?.focus();
  },
  closePanels() {
    document.querySelectorAll('.side-panel').forEach((p) => p.classList.add('hidden'));
    $('panel-backdrop')?.classList.add('hidden');
  },
  usersMsg(text, good = false) { const m = $('users-msg'); m.textContent = text; m.classList.toggle('panel-msg-ok', good); },

  // clear = true when the panel opens, so rows from an earlier visit are never shown as current
  async loadUsers(clear = false) {
    if (clear) $('users-body').replaceChildren(el('tr', {}, el('td', { colspan: 4, class: 'panel-muted', text: 'Loading…' })));
    const r = await call('GET', '/api/admin/users');
    if (!r.ok) return this.usersMsg(r.data.error || 'Could not load users.');
    const status = (u) => (!u.enabled ? 'Disabled' : u.status === 'FORCE_CHANGE_PASSWORD' ? 'Invited' : u.status === 'CONFIRMED' ? 'Active' : u.status);
    const act = (label, cls, fn) => el('button', { type: 'button', class: `btn-secondary btn-small ${cls}`, text: label, onclick: fn });
    const rows = r.data.users.map((u) => {
      const self = u.email === this.me.email;
      const actions = el('td', { class: 'user-actions' });
      if (!self) {
        if (u.status === 'FORCE_CHANGE_PASSWORD' && u.enabled) actions.append(act('Resend', 'act-resend', () => this.userAction('POST', '/api/admin/users/resend', u.email, `New invitation sent to ${u.email}.`)));
        actions.append(u.enabled
          ? act('Disable', 'act-disable', () => this.userAction('POST', '/api/admin/users/disable', u.email, `${u.email} is disabled and signed out.`))
          : act('Enable', 'act-enable', () => this.userAction('POST', '/api/admin/users/enable', u.email, `${u.email} can sign in again.`)));
        actions.append(act('Delete', 'act-delete btn-danger', () => {
          if (window.confirm(`Delete ${u.email}? This removes the account and its watchlist.`)) this.userAction('DELETE', '/api/admin/users', u.email, `${u.email} was deleted.`);
        }));
      } else actions.append(el('span', { class: 'panel-muted', text: 'You' }));
      return el('tr', { 'data-email': u.email },
        el('td', { text: u.email + (u.isAdmin ? ' (admin)' : '') }),
        el('td', { class: `user-status status-${status(u).toLowerCase()}`, text: status(u) }),
        el('td', { text: u.createdAt ? new Date(u.createdAt).toLocaleDateString() : '' }),
        actions);
    });
    $('users-body').replaceChildren(...rows);
  },
  async userAction(method, path, email, done) {
    const r = await call(method, path, { email });
    this.usersMsg(r.ok ? done : (r.data.error || 'That did not work.'), r.ok);
    await this.loadUsers();
  }
};

window.auth = auth;
document.addEventListener('DOMContentLoaded', () => auth.start());
