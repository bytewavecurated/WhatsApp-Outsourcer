/* Login: password first, then the emailed one-time code. */
const $ = (id) => document.getElementById(id);

let challenge = null;

function setError(message) {
  const box = $('error');
  if (!message) {
    box.classList.add('hidden');
    box.textContent = '';
    return;
  }
  box.textContent = message;
  box.classList.remove('hidden');
}

function busy(button, isBusy, label) {
  button.disabled = isBusy;
  if (isBusy) {
    button.dataset.label = button.textContent;
    button.textContent = label || 'Working…';
  } else if (button.dataset.label) {
    button.textContent = button.dataset.label;
  }
}

async function post(path, body) {
  const res = await fetch(path, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    credentials: 'same-origin',
    body: JSON.stringify(body || {}),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = new Error(data.message || data.error || 'request_failed');
    err.data = data;
    throw err;
  }
  return data;
}

const MESSAGES = {
  invalid_credentials: 'Email or password is incorrect.',
  account_disabled: 'This account has been disabled.',
  account_locked: 'Too many attempts. Try again in 15 minutes.',
  too_many_requests: 'Too many attempts. Please wait a minute.',
  otp_delivery_failed: 'Could not send the email code. Contact the owner.',
  wrong_code: 'That code is not right.',
  expired: 'That code has expired. Sign in again.',
  already_used: 'That code was already used. Sign in again.',
  too_many_attempts: 'Too many wrong codes. Sign in again.',
  invalid_challenge: 'Session expired. Sign in again.',
  missing_fields: 'Enter your email and password.',
};

const friendly = (err) => MESSAGES[err.data?.error] || err.message || 'Something went wrong.';

$('step1').addEventListener('submit', async (event) => {
  event.preventDefault();
  setError('');
  const button = $('submit1');
  busy(button, true);
  try {
    const data = await post('/api/auth/login', {
      email: $('email').value.trim(),
      password: $('password').value,
    });
    challenge = data.challenge;
    $('step1').classList.add('hidden');
    $('step2').classList.remove('hidden');
    $('otpNote').textContent = `We sent a 6-digit code to ${data.email}. It expires in 10 minutes.`;
    $('otp').value = '';
    $('otp').focus();
    if (data.devCode) {
      $('devcode').textContent = `Dev mode (no SMTP configured) — your code is ${data.devCode}`;
      $('devcode').classList.remove('hidden');
    }
  } catch (err) {
    setError(friendly(err));
  } finally {
    busy(button, false);
  }
});

$('step2').addEventListener('submit', async (event) => {
  event.preventDefault();
  setError('');
  const button = $('submit2');
  busy(button, true);
  try {
    await post('/api/auth/verify', { challenge, code: $('otp').value.trim() });
    window.location.replace('/app');
  } catch (err) {
    setError(friendly(err));
    busy(button, false);
  }
});

$('back').addEventListener('click', () => {
  challenge = null;
  $('step2').classList.add('hidden');
  $('step1').classList.remove('hidden');
  $('devcode').classList.add('hidden');
  setError('');
});

$('otp').addEventListener('input', (event) => {
  event.target.value = event.target.value.replace(/\D/g, '').slice(0, 6);
});
