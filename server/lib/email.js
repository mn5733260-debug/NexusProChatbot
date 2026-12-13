import { AppError } from './http.js';

export async function sendEmail(config, { to, subject, html }) {
  if (!config.email.resendKey) {
    throw new AppError('Transactional email is not configured, so this message cannot be delivered.', {
      status: 503,
      code: 'email_not_configured',
      hint: 'Add RESEND_API_KEY and EMAIL_FROM in Settings → Environment variables to enable verification and password-reset emails.',
    });
  }
  const res = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${config.email.resendKey}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ from: config.email.from, to: [to], subject, html }),
    signal: AbortSignal.timeout(20000),
  });
  if (!res.ok) {
    const text = await res.text().catch(() => '');
    throw new AppError(`Email delivery failed (${res.status}): ${text.slice(0, 160)}`, {
      status: 502,
      code: 'email_failed',
      hint: 'Check RESEND_API_KEY and EMAIL_FROM.',
    });
  }
  return true;
}

export function requestOrigin(req) {
  const proto = String(req.headers['x-forwarded-proto'] || req.protocol || 'https').split(',')[0];
  const host = req.headers['x-forwarded-host'] || req.headers.host;
  return `${proto}://${host}`;
}
