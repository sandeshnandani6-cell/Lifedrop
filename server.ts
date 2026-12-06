import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';
import express, { type NextFunction, type Request, type Response } from 'express';

dotenv.config();

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PORT = 3000;
const IS_PROD = process.env.NODE_ENV === 'production';

interface FirebaseAppletConfig {
  apiKey?: string;
  projectId?: string;
}

function loadFirebaseApiKey(): string {
  try {
    const configPath = path.resolve(__dirname, 'firebase-applet-config.json');
    const raw = fs.readFileSync(configPath, 'utf-8');
    const parsed = JSON.parse(raw) as FirebaseAppletConfig;
    return typeof parsed.apiKey === 'string' ? parsed.apiKey : '';
  } catch {
    return '';
  }
}

const FIREBASE_API_KEY = loadFirebaseApiKey();

const ALLOWED_BLOOD_GROUPS = new Set([
  'A+',
  'A-',
  'B+',
  'B-',
  'AB+',
  'AB-',
  'O+',
  'O-',
]);

interface DispatchRecipientInput {
  donorUid?: unknown;
  donorName?: unknown;
  phone?: unknown;
  consentGranted?: unknown;
  distanceKm?: unknown;
}

interface WhatsAppWebhookReplyEvent {
  id: string;
  alertId: string;
  action: 'accept' | 'reject';
  maskedPhone: string;
  donorPhoneDigits: string;
  receivedAt: string;
}

const MAX_REPLY_EVENTS = 200;
const webhookReplyEvents: WhatsAppWebhookReplyEvent[] = [];

function getWhatsAppConfig() {
  const accessToken = (process.env.WHATSAPP_ACCESS_TOKEN || '').trim();
  const phoneNumberId = (process.env.WHATSAPP_PHONE_NUMBER_ID || '').trim();
  const verifyToken = (process.env.WHATSAPP_VERIFY_TOKEN || '').trim();
  const appSecret = (process.env.WHATSAPP_APP_SECRET || '').trim();
  const rawVersion = (process.env.WHATSAPP_API_VERSION || 'v21.0').trim();
  const apiVersion = /^v\d+\.\d+$/.test(rawVersion) ? rawVersion : 'v21.0';

  return {
    configured: Boolean(accessToken && phoneNumberId),
    webhookConfigured: Boolean(verifyToken),
    accessToken,
    phoneNumberId,
    verifyToken,
    appSecret,
    apiVersion,
  };
}

function normalizePhoneDigits(rawPhone: string): string {
  const digits = rawPhone.replace(/\D/g, '');
  if (digits.length === 10) return `91${digits}`;
  if (digits.length >= 11 && digits.length <= 15) return digits;
  return '';
}

function maskPhone(digits: string): string {
  if (digits.length <= 4) return '****';
  return `${'*'.repeat(Math.max(4, digits.length - 4))}${digits.slice(-4)}`;
}

function safeTimingEqual(a: string, b: string): boolean {
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

interface VerifiedUser {
  uid: string;
  emailVerified: boolean;
}

async function verifyFirebaseBearerToken(req: Request): Promise<VerifiedUser | null> {
  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith('Bearer ')) return null;
  const idToken = authHeader.slice('Bearer '.length).trim();
  if (!idToken || idToken.length > 4096 || !FIREBASE_API_KEY) {
    return null;
  }

  try {
    const resp = await fetch(
      `https://identitytoolkit.googleapis.com/v1/accounts:lookup?key=${encodeURIComponent(FIREBASE_API_KEY)}`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ idToken }),
      }
    );
    if (!resp.ok) return null;
    const data = (await resp.json()) as {
      users?: Array<{ localId?: string; emailVerified?: boolean }>;
    };
    const first = data.users?.[0];
    if (!first?.localId) return null;
    return {
      uid: first.localId,
      emailVerified: Boolean(first.emailVerified),
    };
  } catch {
    return null;
  }
}

async function requireVerifiedAuth(
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> {
  const verified = await verifyFirebaseBearerToken(req);
  if (!verified || !verified.emailVerified) {
    res.status(401).json({ error: 'Verified Firebase authentication required.' });
    return;
  }
  (req as Request & { authUser?: VerifiedUser }).authUser = verified;
  next();
}

async function startServer() {
  const app = express();
  app.disable('x-powered-by');

  app.use((_req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    next();
  });

  app.use(
    express.json({
      limit: '100kb',
      verify: (req, _res, buf) => {
        (req as Request & { rawBody?: Buffer }).rawBody = buf;
      },
    })
  );

  // Health & WhatsApp Business configuration readiness (no secrets exposed)
  app.get('/api/whatsapp/status', (_req, res) => {
    const cfg = getWhatsAppConfig();
    res.json({
      ok: true,
      whatsappBusinessConfigured: cfg.configured,
      webhookVerifyConfigured: cfg.webhookConfigured,
      apiVersion: cfg.apiVersion,
    });
  });

  // Authenticated WhatsApp Business emergency alert dispatch (strictly consent-gated)
  app.post('/api/whatsapp/dispatch', requireVerifiedAuth, async (req, res) => {
    const body = req.body as Record<string, unknown>;
    const alertId = typeof body?.alertId === 'string' ? body.alertId.trim() : '';
    const bloodGroup = typeof body?.bloodGroup === 'string' ? body.bloodGroup.trim() : '';
    const hospitalName =
      typeof body?.hospitalName === 'string' ? body.hospitalName.trim().slice(0, 120) : '';
    const hospitalAddress =
      typeof body?.hospitalAddress === 'string' ? body.hospitalAddress.trim().slice(0, 180) : '';
    const emergencyPhone =
      typeof body?.emergencyPhone === 'string' ? body.emergencyPhone.trim().slice(0, 24) : '';
    const city = typeof body?.city === 'string' ? body.city.trim().slice(0, 60) : '';
    const rawLat = typeof body?.lat === 'number' ? body.lat : Number.NaN;
    const rawLng = typeof body?.lng === 'number' ? body.lng : Number.NaN;
    const hasValidCoords =
      Number.isFinite(rawLat) &&
      rawLat >= -90 &&
      rawLat <= 90 &&
      Number.isFinite(rawLng) &&
      rawLng >= -180 &&
      rawLng <= 180;

    const rawMapsUrl = typeof body?.googleMapsUrl === 'string' ? body.googleMapsUrl.trim().slice(0, 240) : '';
    const safeMapsUrl =
      rawMapsUrl.startsWith('https://www.google.com/maps/') ||
      rawMapsUrl.startsWith('https://maps.google.com/')
        ? rawMapsUrl
        : hasValidCoords
          ? `https://www.google.com/maps/search/?api=1&query=${rawLat.toFixed(4)},${rawLng.toFixed(4)}`
          : '';

    const urgency = body?.urgency === 'urgent' ? 'urgent' : 'critical';
    const unitsNeeded = Math.max(1, Math.min(50, Math.round(Number(body?.unitsNeeded) || 1)));
    const radiusKm = Math.max(1, Math.min(200, Math.round(Number(body?.radiusKm) || 10)));
    const recipientsRaw = Array.isArray(body?.recipients)
      ? (body.recipients as DispatchRecipientInput[]).slice(0, 50)
      : [];

    if (
      !/^[a-zA-Z0-9_-]{1,128}$/.test(alertId) ||
      !ALLOWED_BLOOD_GROUPS.has(bloodGroup) ||
      hospitalName.length < 2 ||
      city.length < 2
    ) {
      res.status(400).json({ error: 'Invalid emergency alert dispatch payload.' });
      return;
    }

    const cfg = getWhatsAppConfig();
    let consentedCount = 0;
    let skippedNoConsentCount = 0;
    let skippedInvalidPhoneCount = 0;
    let sentCount = 0;
    let failedCount = 0;

    const results: Array<{
      donorUid: string;
      status: 'sent' | 'consent_fallback' | 'skipped_no_consent' | 'skipped_no_phone' | 'failed';
      locationPinSent?: boolean;
      error?: string;
    }> = [];

    for (const item of recipientsRaw) {
      const donorUid =
        typeof item?.donorUid === 'string' && /^[a-zA-Z0-9_-]{1,128}$/.test(item.donorUid)
          ? item.donorUid
          : 'donor';
      const donorName =
        typeof item?.donorName === 'string' ? item.donorName.trim().slice(0, 80) : 'Donor';
      const consentGranted = item?.consentGranted === true;

      if (!consentGranted) {
        skippedNoConsentCount += 1;
        results.push({ donorUid, status: 'skipped_no_consent' });
        continue;
      }

      consentedCount += 1;
      const normalizedPhone =
        typeof item?.phone === 'string' ? normalizePhoneDigits(item.phone) : '';

      if (!normalizedPhone) {
        skippedInvalidPhoneCount += 1;
        results.push({ donorUid, status: 'skipped_no_phone' });
        continue;
      }

      if (!cfg.configured) {
        results.push({ donorUid, status: 'consent_fallback', locationPinSent: false });
        continue;
      }

      const distanceText =
        typeof item?.distanceKm === 'number' && Number.isFinite(item.distanceKm)
          ? ` (~${item.distanceKm} km away)`
          : '';

      const addressSummary = hospitalAddress ? `${hospitalAddress}, ${city}` : city;
      const phoneSummary = emergencyPhone ? ` Emergency Helpline: ${emergencyPhone}.` : '';
      const mapSummary = safeMapsUrl ? ` Navigate (Google Maps): ${safeMapsUrl}.` : '';

      const alertBody =
        `URGENT BLOOD REQUEST (${urgency.toUpperCase()}): ` +
        `${donorName}, a patient needs ${unitsNeeded} unit(s) of ${bloodGroup} blood at ` +
        `${hospitalName} (${addressSummary})${distanceText} within ${radiusKm} km.` +
        `${phoneSummary}${mapSummary} ` +
        `Reply below or open Vitalis Blood Network to confirm and share live ETA.`;

      const endpoint = `https://graph.facebook.com/${encodeURIComponent(cfg.apiVersion)}/${encodeURIComponent(cfg.phoneNumberId)}/messages`;

      try {
        const waResp = await fetch(endpoint, {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${cfg.accessToken}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            messaging_product: 'whatsapp',
            recipient_type: 'individual',
            to: normalizedPhone,
            type: 'interactive',
            interactive: {
              type: 'button',
              header: {
                type: 'text',
                text: `Emergency ${bloodGroup} Blood Alert`,
              },
              body: {
                text: alertBody.slice(0, 1024),
              },
              footer: {
                text: 'Vitalis Emergency Blood Network · Consent-Verified Alert',
              },
              action: {
                buttons: [
                  {
                    type: 'reply',
                    reply: {
                      id: `accept:${alertId}`,
                      title: 'Accept & Help',
                    },
                  },
                  {
                    type: 'reply',
                    reply: {
                      id: `reject:${alertId}`,
                      title: 'Unable Now',
                    },
                  },
                ],
              },
            },
          }),
        });

        if (waResp.ok) {
          let locationPinSent = false;
          if (hasValidCoords) {
            try {
              const locResp = await fetch(endpoint, {
                method: 'POST',
                headers: {
                  Authorization: `Bearer ${cfg.accessToken}`,
                  'Content-Type': 'application/json',
                },
                body: JSON.stringify({
                  messaging_product: 'whatsapp',
                  recipient_type: 'individual',
                  to: normalizedPhone,
                  type: 'location',
                  location: {
                    latitude: rawLat,
                    longitude: rawLng,
                    name: hospitalName.slice(0, 120),
                    address: addressSummary.slice(0, 180),
                  },
                }),
              });
              locationPinSent = locResp.ok;
            } catch {
              locationPinSent = false;
            }
          }

          sentCount += 1;
          results.push({ donorUid, status: 'sent', locationPinSent });
        } else {
          failedCount += 1;
          results.push({
            donorUid,
            status: 'failed',
            error: `WhatsApp API status ${waResp.status}`,
          });
        }
      } catch {
        failedCount += 1;
        results.push({
          donorUid,
          status: 'failed',
          error: 'Network error calling WhatsApp Business API',
        });
      }
    }

    res.json({
      ok: true,
      configured: cfg.configured,
      mode: cfg.configured ? 'whatsapp_business_cloud_api' : 'consent_fallback',
      googleMapsUrl: safeMapsUrl,
      consentedCount,
      skippedNoConsentCount,
      skippedInvalidPhoneCount,
      sentCount,
      failedCount,
      results,
    });
  });

  // WhatsApp Business Webhook verification endpoint (Meta Cloud API)
  app.get('/api/whatsapp/webhook', (req, res) => {
    const cfg = getWhatsAppConfig();
    const mode = typeof req.query['hub.mode'] === 'string' ? req.query['hub.mode'] : '';
    const token =
      typeof req.query['hub.verify_token'] === 'string' ? req.query['hub.verify_token'] : '';
    const challenge =
      typeof req.query['hub.challenge'] === 'string' ? req.query['hub.challenge'] : '';

    if (
      mode === 'subscribe' &&
      cfg.verifyToken &&
      safeTimingEqual(token, cfg.verifyToken) &&
      challenge
    ) {
      res.status(200).type('text/plain').send(challenge);
      return;
    }

    res.status(403).type('text/plain').send('Webhook verification failed.');
  });

  // WhatsApp Business incoming donor reply webhook (Accept / Reject button or keyword)
  app.post('/api/whatsapp/webhook', (req, res) => {
    const cfg = getWhatsAppConfig();
    if (cfg.appSecret) {
      const signature =
        typeof req.headers['x-hub-signature-256'] === 'string'
          ? req.headers['x-hub-signature-256']
          : '';
      const rawBody = (req as Request & { rawBody?: Buffer }).rawBody;
      if (!rawBody || !signature.startsWith('sha256=')) {
        res.status(401).json({ error: 'Invalid webhook signature.' });
        return;
      }
      const expected =
        'sha256=' +
        crypto.createHmac('sha256', cfg.appSecret).update(rawBody).digest('hex');
      if (!safeTimingEqual(signature, expected)) {
        res.status(401).json({ error: 'Webhook signature mismatch.' });
        return;
      }
    }

    const payload = req.body as {
      entry?: Array<{
        changes?: Array<{
          value?: {
            messages?: Array<{
              from?: string;
              type?: string;
              text?: { body?: string };
              interactive?: { button_reply?: { id?: string; title?: string } };
            }>;
          };
        }>;
      }>;
    };

    const entries = Array.isArray(payload?.entry) ? payload.entry : [];
    for (const entry of entries) {
      const changes = Array.isArray(entry?.changes) ? entry.changes : [];
      for (const change of changes) {
        const messages = Array.isArray(change?.value?.messages)
          ? change.value.messages
          : [];
        for (const msg of messages) {
          const fromDigits = typeof msg?.from === 'string' ? normalizePhoneDigits(msg.from) : '';
          if (!fromDigits) continue;

          const replyId = msg?.interactive?.button_reply?.id || '';
          const textBody = (msg?.text?.body || '').trim().toUpperCase();
          let action: 'accept' | 'reject' | null = null;
          let alertId = '';

          if (replyId.startsWith('accept:')) {
            action = 'accept';
            alertId = replyId.slice('accept:'.length).trim();
          } else if (replyId.startsWith('reject:')) {
            action = 'reject';
            alertId = replyId.slice('reject:'.length).trim();
          } else if (textBody.startsWith('ACCEPT')) {
            action = 'accept';
            alertId = textBody.split(/\s+/)[1] || '';
          } else if (textBody.startsWith('REJECT') || textBody.startsWith('DECLINE')) {
            action = 'reject';
            alertId = textBody.split(/\s+/)[1] || '';
          }

          if (action && (!alertId || /^[a-zA-Z0-9_-]{1,128}$/.test(alertId))) {
            webhookReplyEvents.unshift({
              id: `wa_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
              alertId,
              action,
              maskedPhone: maskPhone(fromDigits),
              donorPhoneDigits: fromDigits,
              receivedAt: new Date().toISOString(),
            });
            if (webhookReplyEvents.length > MAX_REPLY_EVENTS) {
              webhookReplyEvents.length = MAX_REPLY_EVENTS;
            }
          }
        }
      }
    }

    res.status(200).json({ received: true });
  });

  // Authenticated read of incoming WhatsApp webhook replies for a specific alert
  app.get('/api/whatsapp/replies', requireVerifiedAuth, (req, res) => {
    const alertId = typeof req.query.alertId === 'string' ? req.query.alertId.trim() : '';
    if (alertId && !/^[a-zA-Z0-9_-]{1,128}$/.test(alertId)) {
      res.status(400).json({ error: 'Invalid alertId filter.' });
      return;
    }

    const items = webhookReplyEvents
      .filter((ev) => !alertId || ev.alertId === alertId)
      .slice(0, 30)
      .map((ev) => ({
        id: ev.id,
        alertId: ev.alertId,
        action: ev.action,
        maskedPhone: ev.maskedPhone,
        receivedAt: ev.receivedAt,
      }));

    res.json({ ok: true, replies: items });
  });

  if (!IS_PROD) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(__dirname, 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`Vitalis Blood Network server listening on http://0.0.0.0:${PORT}`);
  });
}

void startServer();
