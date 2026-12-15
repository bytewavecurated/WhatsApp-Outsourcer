import nodemailer from 'nodemailer';
import { config } from './config.js';

let transporter = null;
if (config.smtpConfigured) {
  transporter = nodemailer.createTransport({
    host: config.smtp.host,
    port: config.smtp.port,
    secure: config.smtp.secure,
    auth: { user: config.smtp.user, pass: config.smtp.pass },
    pool: true,
    maxConnections: 2,
  });
}

const shell = (body) => `<!doctype html><html><body style="margin:0;background:#0f172a;padding:32px;
  font-family:system-ui,-apple-system,'Segoe UI',sans-serif;color:#e2e8f0">
  <div style="max-width:440px;margin:0 auto;background:#111c33;border:1px solid #1e293b;
       border-radius:14px;padding:28px">
    ${body}
    <p style="margin-top:24px;font-size:12px;color:#64748b">If this wasn't you, ignore this email and
    change your password.</p>
  </div></body></html>`;

export async function sendOtpEmail(to, code) {
  if (!transporter) {
    console.warn(`[mail] SMTP not configured. OTP for ${to}: ${code}`);
    return { delivered: false, logged: true };
  }
  await transporter.sendMail({
    from: config.smtp.from,
    to,
    subject: `Your login code: ${code}`,
    text: `Your WhatsApp Outsourcer login code is ${code}. It expires in ${config.otpTtlMinutes} minutes.`,
    html: shell(`
      <h2 style="margin:0 0 8px;font-size:18px">Login verification</h2>
      <p style="margin:0 0 18px;color:#94a3b8;font-size:14px">Enter this code to finish signing in.</p>
      <div style="font-size:34px;letter-spacing:10px;font-weight:700;background:#0b1220;
           border:1px solid #1e293b;border-radius:10px;padding:16px;text-align:center">${code}</div>
      <p style="margin:18px 0 0;color:#94a3b8;font-size:13px">Valid for ${config.otpTtlMinutes} minutes.</p>`),
  });
  return { delivered: true };
}

export async function sendWelcomeEmail(to, { tempPassword, url }) {
  if (!transporter) {
    console.warn(`[mail] SMTP not configured. Invite for ${to} — temp password: ${tempPassword}`);
    return { delivered: false, logged: true };
  }
  await transporter.sendMail({
    from: config.smtp.from,
    to,
    subject: 'You have been added to a WhatsApp inbox',
    text: `You have been added as a team member.\n\nLogin: ${url}\nEmail: ${to}\nTemporary password: ${tempPassword}\n\nYou will be asked to change it after signing in.`,
    html: shell(`
      <h2 style="margin:0 0 8px;font-size:18px">You're on the team</h2>
      <p style="margin:0 0 16px;color:#94a3b8;font-size:14px">An owner added you to their WhatsApp inbox.</p>
      <table style="font-size:14px;color:#e2e8f0">
        <tr><td style="color:#94a3b8;padding:4px 12px 4px 0">Login</td><td>${url}</td></tr>
        <tr><td style="color:#94a3b8;padding:4px 12px 4px 0">Email</td><td>${to}</td></tr>
        <tr><td style="color:#94a3b8;padding:4px 12px 4px 0">Temp password</td>
            <td style="font-family:ui-monospace,monospace">${tempPassword}</td></tr>
      </table>
      <p style="margin:18px 0 0;color:#94a3b8;font-size:13px">You'll be asked to set your own
      password on first login.</p>`),
  });
  return { delivered: true };
}
