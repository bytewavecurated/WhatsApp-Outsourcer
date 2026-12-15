import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const PORT = 3999;
const BASE = `http://127.0.0.1:${PORT}`;
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wao-test-'));
fs.rmSync(dataDir, { recursive: true, force: true });

const child = spawn(process.execPath, ['src/server.js'], {
  cwd: process.cwd(),
  env: {
    ...process.env,
    NODE_ENV: 'development',
    PORT: String(PORT),
    APP_URL: BASE,
    DATA_DIR: dataDir,
    OWNER_EMAIL: 'owner@test.dev',
    OWNER_PASSWORD: 'ownerpass12345',
    SMTP_HOST: '',
    SMTP_USER: '',
    SMTP_PASS: '',
  },
  stdio: ['ignore', 'pipe', 'pipe'],
});

let log = '';
child.stdout.on('data', (d) => (log += d.toString()));
child.stderr.on('data', (d) => (log += d.toString()));

const results = [];
const check = (name, ok, extra = '') => results.push(`${ok ? 'PASS' : 'FAIL'}  ${name}${extra ? ' — ' + extra : ''}`);

const waitFor = async () => {
  for (let i = 0; i < 60; i++) {
    try {
      const r = await fetch(`${BASE}/healthz`);
      if (r.ok) return true;
    } catch {}
    await new Promise((r) => setTimeout(r, 250));
  }
  return false;
};

let cookie = '';
let csrf = '';

async function call(path, { method = 'GET', body, useCsrf = true, withCookie = true } = {}) {
  const headers = {};
  if (body !== undefined) headers['content-type'] = 'application/json';
  if (withCookie && cookie) headers.cookie = cookie;
  if (useCsrf && csrf && method !== 'GET') headers['x-csrf-token'] = csrf;
  const res = await fetch(BASE + path, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
    redirect: 'manual',
  });
  const setCookie = res.headers.get('set-cookie');
  if (setCookie) cookie = setCookie.split(';')[0];
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch {}
  return { status: res.status, json, text };
}

try {
  const up = await waitFor();
  check('server boots and answers /healthz', up);
  if (!up) throw new Error('server did not start: ' + log);

  const home = await fetch(BASE + '/');
  check('GET / serves login page', home.status === 200 && (await home.text()).includes('WhatsApp Outsourcer'));

  const appNoAuth = await fetch(BASE + '/app', { redirect: 'manual' });
  check('GET /app without session redirects to /', appNoAuth.status === 302);

  const noAuthApi = await call('/api/chats');
  check('GET /api/chats without session is 401', noAuthApi.status === 401);

  const badLogin = await call('/api/auth/login', { method: 'POST', body: { email: 'owner@test.dev', password: 'nope-nope-1' }, useCsrf: false });
  check('login with wrong password is 401', badLogin.status === 401 && badLogin.json.error === 'invalid_credentials');

  const login = await call('/api/auth/login', { method: 'POST', body: { email: 'owner@test.dev', password: 'ownerpass12345' }, useCsrf: false });
  check('login with right password issues OTP challenge', login.status === 200 && !!login.json.challenge && !!login.json.devCode);

  const wrongOtp = await call('/api/auth/verify', { method: 'POST', body: { challenge: login.json.challenge, code: '000000' }, useCsrf: false });
  check('wrong OTP rejected', wrongOtp.status === 401);

  const verify = await call('/api/auth/verify', { method: 'POST', body: { challenge: login.json.challenge, code: login.json.devCode }, useCsrf: false });
  check('correct OTP creates session', verify.status === 200 && !!cookie && !!verify.json.csrfToken && verify.json.user.role === 'owner');
  csrf = verify.json.csrfToken;

  const me = await call('/api/me');
  check('GET /api/me returns owner', me.status === 200 && me.json.user.email === 'owner@test.dev');

  const noCsrf = await call('/api/team', { method: 'POST', body: { email: 'x@y.dev' }, useCsrf: false });
  check('POST without CSRF token is rejected', noCsrf.status === 403);

  const addMember = await call('/api/team', { method: 'POST', body: { email: 'member@test.dev' } });
  check('owner adds teammate with generated password', addMember.status === 201 && !!addMember.json.tempPassword);

  const dup = await call('/api/team', { method: 'POST', body: { email: 'member@test.dev' } });
  check('duplicate email rejected', dup.status === 409);

  const team = await call('/api/team');
  check('team list shows 1 member', team.status === 200 && team.json.members.length === 1);

  const chats = await call('/api/chats');
  check('chat list is empty but valid', chats.status === 200 && Array.isArray(chats.json.chats) && chats.json.chats.length === 0);

  const assign = await call('/api/assign', { method: 'POST', body: { jid: '919999999999@s.whatsapp.net', memberId: team.json.members[0].id } });
  check('owner assigns a chat to the member', assign.status === 200 && assign.json.memberId === team.json.members[0].id);

  const sendNoWa = await call('/api/messages', { method: 'POST', body: { jid: '919999999999@s.whatsapp.net', text: 'hello' } });
  check('sending while WhatsApp is unlinked returns 409', sendNoWa.status === 409 && sendNoWa.json.error === 'wa_not_connected');

  const waStatus = await call('/api/wa/status');
  check('wa status endpoint works', waStatus.status === 200 && typeof waStatus.json.status === 'string');

  // member login
  cookie = '';
  csrf = '';
  const mLogin = await call('/api/auth/login', { method: 'POST', body: { email: 'member@test.dev', password: addMember.json.tempPassword }, useCsrf: false });
  check('member can start login with temp password', mLogin.status === 200 && !!mLogin.json.devCode);

  const mVerify = await call('/api/auth/verify', { method: 'POST', body: { challenge: mLogin.json.challenge, code: mLogin.json.devCode }, useCsrf: false });
  check('member verifies OTP', mVerify.status === 200 && mVerify.json.user.mustChangePassword === true);
  csrf = mVerify.json.csrfToken;

  const blocked = await call('/api/chats');
  check('member on temp password is blocked from chats', blocked.status === 403 && blocked.json.error === 'password_change_required');

  const change = await call('/api/password', { method: 'POST', body: { currentPassword: addMember.json.tempPassword, newPassword: 'memberpass123' } });
  check('member changes password', change.status === 200);

  // fresh login as member with new password
  cookie = '';
  csrf = '';
  const mLogin2 = await call('/api/auth/login', { method: 'POST', body: { email: 'member@test.dev', password: 'memberpass123' }, useCsrf: false });
  const mVerify2 = await call('/api/auth/verify', { method: 'POST', body: { challenge: mLogin2.json.challenge, code: mLogin2.json.devCode }, useCsrf: false });
  check('member signs in with own password', mVerify2.status === 200);
  csrf = mVerify2.json.csrfToken;

  const mChats = await call('/api/chats');
  check('member sees exactly the assigned chat', mChats.status === 200 && mChats.json.chats.length === 1, );

  const mOther = await call('/api/messages?jid=918888888888%40s.whatsapp.net');
  check('member cannot read an unassigned chat', mOther.status === 403);

  const mAssign = await call('/api/assign', { method: 'POST', body: { jid: '918888888888@s.whatsapp.net', memberId: 1 } });
  check('member cannot assign chats (owner only)', mAssign.status === 403);

  const mTeam = await call('/api/team');
  check('member cannot read the team list', mTeam.status === 403);

  const mWa = await call('/api/wa/status');
  check('member cannot touch WhatsApp session', mWa.status === 403);

  const logout = await call('/api/logout', { method: 'POST', body: {} });
  check('logout works', logout.status === 200);
  const after = await call('/api/me');
  check('session is dead after logout', after.status === 401);

  const csp = await fetch(BASE + '/');
  check('security headers present', Boolean(csp.headers.get('content-security-policy')) && Boolean(csp.headers.get('x-content-type-options')));
} catch (err) {
  results.push('FAIL  harness error — ' + err.message);
} finally {
  child.kill('SIGTERM');
  await new Promise((r) => setTimeout(r, 600));
}

console.log(results.join('\n'));
const failures = results.filter((r) => r.startsWith('FAIL')).length;
console.log(`\n${results.length - failures}/${results.length} checks passed`);
if (failures) {
  console.log('\n--- server log ---\n' + log.slice(-3000));
  process.exitCode = 1;
}
