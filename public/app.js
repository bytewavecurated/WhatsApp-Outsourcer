/* WhatsApp Outsourcer — dashboard. Plain JS, no build step, no inline handlers. */

const $ = (id) => document.getElementById(id);

const state = {
  me: null,
  csrf: null,
  chats: [],
  members: [],
  messages: [],
  activeJid: null,
  tab: 'chats',
  search: '',
  wa: { status: 'disconnected', qr: null, phone: null },
  es: null,
  tempPassword: null,
};

/* ------------------------------------------------------------------ */
/* helpers                                                             */
/* ------------------------------------------------------------------ */

function el(tag, opts = {}, children = []) {
  const node = document.createElement(tag);
  if (opts.class) node.className = opts.class;
  if (opts.text !== undefined && opts.text !== null) node.textContent = String(opts.text);
  if (opts.attrs) {
    for (const [key, value] of Object.entries(opts.attrs)) {
      if (value !== null && value !== undefined) node.setAttribute(key, String(value));
    }
  }
  if (opts.on) {
    for (const [event, handler] of Object.entries(opts.on)) node.addEventListener(event, handler);
  }
  for (const child of [].concat(children)) if (child) node.appendChild(child);
  return node;
}

const fmtTime = (ts) =>
  new Date(ts).toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' });

const fmtWhen = (ts) => {
  if (!ts) return '';
  const d = new Date(ts);
  const now = new Date();
  if (d.toDateString() === now.toDateString()) return fmtTime(ts);
  return d.toLocaleDateString('en-IN', { day: '2-digit', month: 'short' });
};

const jidLabel = (jid) => {
  const user = String(jid || '').split('@')[0].split(':')[0];
  return /^\d{6,}$/.test(user) ? `+${user}` : user;
};

const chatTitle = (chat) => chat.name || jidLabel(chat.jid);

async function api(path, { method = 'GET', body } = {}) {
  const opts = { method, credentials: 'same-origin', headers: {} };
  if (body !== undefined) {
    opts.headers['content-type'] = 'application/json';
    opts.body = JSON.stringify(body);
  }
  if (method !== 'GET') opts.headers['x-csrf-token'] = state.csrf;

  const res = await fetch(path, opts);
  const data = await res.json().catch(() => ({}));
  if (res.status === 401) {
    window.location.replace('/');
    throw new Error('auth_required');
  }
  if (!res.ok) {
    const err = new Error(data.message || data.error || 'request_failed');
    err.status = res.status;
    err.data = data;
    throw err;
  }
  return data;
}

let toastTimer = null;
function toast(message) {
  const box = $('toast');
  box.textContent = message;
  box.classList.remove('hidden');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => box.classList.add('hidden'), 3200);
}

/* ------------------------------------------------------------------ */
/* top bar                                                             */
/* ------------------------------------------------------------------ */

function renderTopbar() {
  $('who').textContent = state.me.email;

  const tabs = $('tabs');
  tabs.replaceChildren();
  const items = [['chats', 'Chats']];
  if (state.me.role === 'owner') items.push(['team', 'Team'], ['wa', 'WhatsApp']);
  for (const [id, label] of items) {
    tabs.appendChild(
      el('button', {
        class: `tab${state.tab === id ? ' active' : ''}`,
        text: label,
        attrs: { type: 'button' },
        on: {
          click: () => {
            state.tab = id;
            render();
            if (id === 'wa') refreshWa();
          },
        },
      })
    );
  }

  const pill = $('waPill');
  const label = {
    connected: 'connected',
    qr: 'scan QR',
    connecting: 'connecting…',
    reconnecting: 'reconnecting…',
    logged_out: 'logged out',
    disconnected: 'not linked',
  }[state.wa.status] || state.wa.status;
  pill.textContent = `WhatsApp: ${label}`;
  pill.className = `pill pill-${state.wa.status}`;
}

/* ------------------------------------------------------------------ */
/* chats view                                                          */
/* ------------------------------------------------------------------ */

function chatMatches(chat) {
  if (!state.search) return true;
  const q = state.search.toLowerCase();
  return chatTitle(chat).toLowerCase().includes(q) || chat.jid.toLowerCase().includes(q);
}

function viewChats() {
  const list = el('div', { class: 'chat-list', attrs: { id: 'chatList' } });

  const search = el('input', {
    class: 'search',
    attrs: { placeholder: 'Search chats', value: state.search, 'aria-label': 'Search chats' },
  });
  search.addEventListener('input', (event) => {
    state.search = event.target.value;
    for (const node of list.children) {
      const jid = node.dataset.jid;
      const chat = state.chats.find((c) => c.jid === jid);
      node.classList.toggle('hidden', Boolean(chat) && !chatMatches(chat));
    }
  });

  const items = state.chats.filter(chatMatches);
  if (!items.length) {
    list.appendChild(
      el('p', {
        class: 'muted small pad',
        text:
          state.me.role === 'owner'
            ? 'No chats yet. Link WhatsApp, then messages will appear here.'
            : 'No chats assigned to you yet.',
      })
    );
  }
  for (const chat of items) list.appendChild(chatRow(chat));

  const sidebar = el('aside', { class: 'sidebar' }, [search, list]);
  const thread = el('section', { class: 'thread' }, [threadPane()]);
  return [el('div', { class: 'chats-layout' }, [sidebar, thread])];
}

function chatRow(chat) {
  const assigned = chat.assignedTo?.length ? chat.assignedTo[0].email.split('@')[0] : null;
  const meta = [];
  if (chat.isGroup) meta.push('group');
  if (state.me.role === 'owner') meta.push(assigned ? `→ ${assigned}` : 'unassigned');

  return el(
    'button',
    {
      class: `chat-row${state.activeJid === chat.jid ? ' active' : ''}`,
      attrs: { type: 'button', 'data-jid': chat.jid },
      on: { click: () => openChat(chat.jid) },
    },
    [
      el('div', { class: 'chat-row-top' }, [
        el('span', { class: 'chat-name', text: chatTitle(chat) }),
        el('span', { class: 'chat-time muted small', text: fmtWhen(chat.lastAt) }),
      ]),
      el('div', { class: 'chat-row-bottom' }, [
        el('span', { class: 'chat-preview muted small', text: chat.lastBody || '—' }),
        meta.length ? el('span', { class: 'chat-meta small', text: meta.join(' · ') }) : null,
      ]),
    ]
  );
}

function threadPane() {
  if (!state.activeJid) {
    return el('div', { class: 'empty' }, [
      el('p', { class: 'muted', text: 'Pick a chat on the left to read and reply.' }),
    ]);
  }
  const chat = state.chats.find((c) => c.jid === state.activeJid) || { jid: state.activeJid };

  const header = el('div', { class: 'thread-head' }, [
    el('div', {}, [
      el('div', { class: 'thread-title', text: chatTitle(chat) }),
      el('div', { class: 'muted small', text: `${jidLabel(chat.jid)}${chat.isGroup ? ' · group' : ''}` }),
    ]),
    state.me.role === 'owner' ? assignSelect(chat) : null,
  ]);

  const list = el('div', { class: 'messages', attrs: { id: 'messages' } }, messageNodes());

  const input = el('textarea', {
    class: 'composer-input',
    attrs: { rows: '2', placeholder: 'Write a reply…', id: 'composerInput' },
  });
  input.addEventListener('keydown', (event) => {
    if (event.key === 'Enter' && !event.shiftKey) {
      event.preventDefault();
      send();
    }
  });

  const sendBtn = el('button', { class: 'btn primary', text: 'Send', attrs: { type: 'button' }, on: { click: send } });

  const form = el('div', { class: 'composer' }, [input, sendBtn]);

  return el('div', { class: 'thread-inner' }, [header, list, form]);
}

function messageNodes() {
  if (!state.messages.length) {
    return [el('p', { class: 'muted small pad', text: 'No messages stored yet for this chat.' })];
  }
  return state.messages.map((message) => {
    const out = message.direction === 'out';
    const meta = out
      ? message.senderEmail
        ? `sent by ${message.senderEmail.split('@')[0]}`
        : 'sent from your number'
      : 'received';
    return el('div', { class: `bubble-row${out ? ' out' : ''}` }, [
      el('div', { class: `bubble${out ? ' out' : ''}` }, [
        el('div', { class: 'bubble-text', text: message.body }),
        el('div', { class: 'bubble-meta', text: `${fmtTime(message.createdAt)} · ${meta}` }),
      ]),
    ]);
  });
}

function assignSelect(chat) {
  const current = chat.assignedTo?.[0]?.memberId || '';
  const select = el('select', { class: 'select', attrs: { 'aria-label': 'Assign chat' } }, [
    el('option', { text: 'Unassigned', attrs: { value: '' } }),
    ...state.members.map((m) =>
      el('option', { text: m.email, attrs: { value: String(m.id) } })
    ),
  ]);
  select.value = current ? String(current) : '';
  select.addEventListener('change', async () => {
    try {
      const memberId = select.value ? Number(select.value) : null;
      await api('/api/assign', { method: 'POST', body: { jid: chat.jid, memberId } });
      await loadChats();
      toast(memberId ? 'Chat assigned.' : 'Chat unassigned.');
    } catch (err) {
      toast(err.message);
    }
  });
  return el('label', { class: 'assign' }, [el('span', { class: 'muted small', text: 'Assigned to' }), select]);
}

async function openChat(jid) {
  state.activeJid = jid;
  render();
  await loadMessages(jid);
}

async function loadMessages(jid) {
  try {
    const data = await api(`/api/messages?jid=${encodeURIComponent(jid)}`);
    if (state.activeJid !== jid) return;
    state.messages = data.messages || [];
    const box = $('messages');
    if (box) {
      box.replaceChildren(...messageNodes());
      box.scrollTop = box.scrollHeight;
    }
  } catch (err) {
    toast(err.message);
  }
}

async function send() {
  const input = $('composerInput');
  if (!input) return;
  const text = input.value.trim();
  if (!text) return;
  const button = document.querySelector('.composer .btn.primary');
  if (button) button.disabled = true;
  try {
    await api('/api/messages', { method: 'POST', body: { jid: state.activeJid, text } });
    input.value = '';
    await loadMessages(state.activeJid);
    await loadChats();
  } catch (err) {
    toast(
      err.data?.error === 'wa_not_connected'
        ? 'WhatsApp is not connected. The owner must link the phone first.'
        : err.message
    );
  } finally {
    if (button) button.disabled = false;
  }
}

async function loadChats() {
  try {
    const data = await api('/api/chats');
    state.chats = data.chats || [];
    render();
  } catch (err) {
    toast(err.message);
  }
}

/* ------------------------------------------------------------------ */
/* team view (owner)                                                   */
/* ------------------------------------------------------------------ */

function viewTeam() {
  const email = el('input', { attrs: { type: 'email', placeholder: 'teammate@example.com', required: 'required' } });
  const password = el('input', {
    attrs: { type: 'text', placeholder: 'Optional: set their password (10+ chars)' },
  });
  const createBtn = el('button', { class: 'btn primary', text: 'Add teammate', attrs: { type: 'submit' } });

  const form = el('form', { class: 'card stack' }, [
    el('h2', { class: 'card-title', text: 'Add a teammate' }),
    el('p', { class: 'muted small', text: 'They sign in with this email, the password you set (or one we generate), then a one-time code sent to that email.' }),
    el('div', { class: 'row' }, [email, password, createBtn]),
  ]);

  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    createBtn.disabled = true;
    try {
      const data = await api('/api/team', {
        method: 'POST',
        body: { email: email.value.trim(), password: password.value.trim() || undefined },
      });
      state.tempPassword = { email: data.member.email, password: data.tempPassword };
      email.value = '';
      password.value = '';
      await loadMembers();
      toast('Teammate added.');
    } catch (err) {
      toast(err.message);
    } finally {
      createBtn.disabled = false;
    }
  });

  const banner = state.tempPassword
    ? el('div', { class: 'card notice' }, [
        el('p', { class: 'small', text: `Temporary password for ${state.tempPassword.email}` }),
        el('div', { class: 'row' }, [
          el('code', { class: 'code', text: state.tempPassword.password }),
          el('button', {
            class: 'btn ghost small',
            text: 'Copy',
            attrs: { type: 'button' },
            on: {
              click: async () => {
                try {
                  await navigator.clipboard.writeText(state.tempPassword.password);
                  toast('Copied.');
                } catch {
                  toast('Copy failed — select it manually.');
                }
              },
            },
          }),
          el('button', {
            class: 'btn ghost small',
            text: 'Dismiss',
            attrs: { type: 'button' },
            on: {
              click: () => {
                state.tempPassword = null;
                render();
              },
            },
          }),
        ]),
        el('p', { class: 'muted small', text: 'Share it over a safe channel. They must change it on first login.' }),
      ])
    : null;

  const table = el('div', { class: 'card' }, [
    el('h2', { class: 'card-title', text: `Team (${state.members.length})` }),
    state.members.length
      ? el('table', { class: 'table' }, [
          el('thead', {}, [
            el('tr', {}, [
              el('th', { text: 'Email' }),
              el('th', { text: 'Status' }),
              el('th', { text: 'Chats' }),
              el('th', { text: 'Last login' }),
              el('th', { text: '' }),
            ]),
          ]),
          el('tbody', {}, state.members.map(memberRow)),
        ])
      : el('p', { class: 'muted small', text: 'No teammates yet.' }),
  ]);

  return [el('div', { class: 'page' }, [form, banner, table])];
}

function memberRow(member) {
  const actions = el('div', { class: 'row tight' }, [
    el('button', {
      class: 'btn ghost small',
      text: 'Reset password',
      attrs: { type: 'button' },
      on: {
        click: async () => {
          try {
            const data = await api(`/api/team/${member.id}/password`, { method: 'POST', body: {} });
            state.tempPassword = { email: member.email, password: data.tempPassword };
            render();
            toast('Password reset. Share the new temporary password.');
          } catch (err) {
            toast(err.message);
          }
        },
      },
    }),
    el('button', {
      class: 'btn ghost small',
      text: member.status === 'active' ? 'Disable' : 'Enable',
      attrs: { type: 'button' },
      on: {
        click: async () => {
          try {
            await api(`/api/team/${member.id}/status`, {
              method: 'POST',
              body: { status: member.status === 'active' ? 'disabled' : 'active' },
            });
            await loadMembers();
          } catch (err) {
            toast(err.message);
          }
        },
      },
    }),
    el('button', {
      class: 'btn danger small',
      text: 'Remove',
      attrs: { type: 'button' },
      on: {
        click: async () => {
          if (!window.confirm(`Remove ${member.email}? Their chat assignments are deleted.`)) return;
          try {
            await api(`/api/team/${member.id}`, { method: 'DELETE' });
            await loadMembers();
            await loadChats();
            toast('Teammate removed.');
          } catch (err) {
            toast(err.message);
          }
        },
      },
    }),
  ]);

  return el('tr', {}, [
    el('td', { text: member.email }),
    el('td', {}, [
      el('span', {
        class: `badge ${member.status === 'active' ? 'ok' : 'off'}`,
        text: member.mustChangePassword ? 'temp password' : member.status,
      }),
    ]),
    el('td', { text: String(member.chatCount) }),
    el('td', { text: member.lastLoginAt ? fmtWhen(member.lastLoginAt) : '—' }),
    el('td', {}, [actions]),
  ]);
}

async function loadMembers() {
  const data = await api('/api/team');
  state.members = data.members || [];
  render();
}

/* ------------------------------------------------------------------ */
/* whatsapp view (owner)                                               */
/* ------------------------------------------------------------------ */

function viewWhatsApp() {
  const status = state.wa.status;
  const connect = el('button', {
    class: 'btn primary',
    text: status === 'logged_out' || status === 'disconnected' ? 'Link WhatsApp' : 'Reconnect',
    attrs: { type: 'button' },
    on: {
      click: async () => {
        try {
          const data = await api('/api/wa/connect', {
            method: 'POST',
            body: { fresh: status === 'logged_out' },
          });
          state.wa = { ...state.wa, ...data };
          render();
        } catch (err) {
          toast(err.message);
        }
      },
    },
  });

  const logout = el('button', {
    class: 'btn danger',
    text: 'Unlink this WhatsApp',
    attrs: { type: 'button' },
    on: {
      click: async () => {
        if (!window.confirm('Unlink? Messages will stop working until you pair again.')) return;
        try {
          await api('/api/wa/logout', { method: 'POST', body: {} });
          state.wa = { status: 'logged_out', qr: null, phone: null };
          render();
        } catch (err) {
          toast(err.message);
        }
      },
    },
  });

  const qrBox = state.wa.qr
    ? el('div', { class: 'qr-box' }, [
        el('img', { attrs: { src: state.wa.qr, alt: 'WhatsApp pairing QR code', width: '280', height: '280' } }),
        el('p', { class: 'muted small', text: 'WhatsApp → Linked devices → Link a device → scan this code.' }),
      ])
    : el('p', {
        class: 'muted small',
        text:
          status === 'connected'
            ? 'This number is linked and stays linked while the server runs.'
            : 'Click “Link WhatsApp” to generate a pairing QR code.',
      });

  return [
    el('div', { class: 'page' }, [
      el('div', { class: 'card' }, [
        el('h2', { class: 'card-title', text: 'WhatsApp connection' }),
        el('div', { class: 'row' }, [
          el('span', { class: `badge ${status === 'connected' ? 'ok' : 'off'}`, text: status }),
          state.wa.phone ? el('span', { class: 'muted small', text: `+${state.wa.phone}` }) : null,
        ]),
        qrBox,
        el('div', { class: 'row' }, [connect, logout]),
      ]),
      el('div', { class: 'card' }, [
        el('h2', { class: 'card-title', text: 'How this works' }),
        el('ol', { class: 'list' }, [
          el('li', { text: 'You link your own WhatsApp once, by scanning the code above.' }),
          el('li', { text: 'Every chat you can see is pulled into the Chats tab.' }),
          el('li', { text: 'Assign a chat to a teammate from the chat header.' }),
          el('li', { text: 'Their replies leave from your number, and each one is logged against their account.' }),
        ]),
      ]),
    ]),
  ];
}

async function refreshWa() {
  if (state.me.role !== 'owner') return;
  try {
    const data = await api('/api/wa/status');
    state.wa = { ...state.wa, ...data };
    renderTopbar();
    if (state.tab === 'wa') render();
  } catch {
    /* ignore */
  }
}

/* ------------------------------------------------------------------ */
/* password change                                                     */
/* ------------------------------------------------------------------ */

function viewPasswordChange() {
  const current = el('input', { attrs: { type: 'password', autocomplete: 'current-password', required: 'required' } });
  const next = el('input', { attrs: { type: 'password', autocomplete: 'new-password', required: 'required' } });
  const button = el('button', { class: 'btn primary', text: 'Set new password', attrs: { type: 'submit' } });

  const form = el('form', { class: 'card stack narrow' }, [
    el('h2', { class: 'card-title', text: 'Set your own password' }),
    el('p', { class: 'muted small', text: 'You are signed in with a temporary password. Choose a new one (10+ characters, letters and numbers).' }),
    el('label', { class: 'field' }, [el('span', { text: 'Current password' }), current]),
    el('label', { class: 'field' }, [el('span', { text: 'New password' }), next]),
    button,
  ]);

  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    button.disabled = true;
    try {
      await api('/api/password', {
        method: 'POST',
        body: { currentPassword: current.value, newPassword: next.value },
      });
      toast('Password changed. Sign in again.');
      setTimeout(() => window.location.replace('/'), 900);
    } catch (err) {
      toast(err.message);
      button.disabled = false;
    }
  });

  return el('div', { class: 'page' }, [form]);
}

/* ------------------------------------------------------------------ */
/* live events                                                         */
/* ------------------------------------------------------------------ */

let reloadTimer = null;
function scheduleThreadReload(jid) {
  clearTimeout(reloadTimer);
  reloadTimer = setTimeout(() => {
    if (state.activeJid === jid) loadMessages(jid);
    loadChats();
  }, 250);
}

function handleEvent(event) {
  if (event.type === 'status') {
    state.wa = {
      status: event.status || state.wa.status,
      qr: event.qr ?? (event.status === 'connected' ? null : state.wa.qr),
      phone: event.phone || state.wa.phone,
    };
    renderTopbar();
    if (state.tab === 'wa') render();
    return;
  }
  if (event.type === 'qr') {
    state.wa = { status: 'qr', qr: event.qr, phone: state.wa.phone };
    renderTopbar();
    if (state.tab === 'wa') render();
    return;
  }
  if (event.type === 'message') {
    scheduleThreadReload(event.jid);
    return;
  }
  if (event.type === 'chats') {
    loadChats();
  }
}

function connectEvents() {
  if (state.es) state.es.close();
  const es = new EventSource('/api/events');
  es.onmessage = (message) => {
    try {
      handleEvent(JSON.parse(message.data));
    } catch {
      /* ignore malformed frame */
    }
  };
  state.es = es;
}

/* ------------------------------------------------------------------ */
/* boot                                                                */
/* ------------------------------------------------------------------ */

function render() {
  if (!state.me) return;
  if (state.me.mustChangePassword) {
    $('who').textContent = state.me.email;
    $('view').replaceChildren(viewPasswordChange());
    return;
  }
  renderTopbar();
  const content =
    state.tab === 'team' && state.me.role === 'owner'
      ? viewTeam()
      : state.tab === 'wa' && state.me.role === 'owner'
        ? viewWhatsApp()
        : viewChats();
  $('view').replaceChildren(...content);

  const box = $('messages');
  if (box) box.scrollTop = box.scrollHeight;
}

$('logout').addEventListener('click', async () => {
  try {
    await api('/api/logout', { method: 'POST', body: {} });
  } catch {
    /* ignore */
  }
  window.location.replace('/');
});

document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible') loadChats();
});

async function boot() {
  try {
    const me = await api('/api/me');
    state.me = me.user;
    state.csrf = me.csrfToken;
  } catch {
    return;
  }

  if (state.me.mustChangePassword) {
    render();
    return;
  }

  render();
  connectEvents();
  await loadChats();
  if (state.me.role === 'owner') {
    await refreshWa();
    try {
      await loadMembers();
    } catch {
      /* ignore */
    }
  }
}

boot();
