// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Swapwick contributors

/** Public landing notes. No account, no email list for sale: one row per note. */

import type { Env, RouteHelpers } from './env';

const CATEGORIES = new Set(['indicator', 'drawing', 'exchange', 'other']);
const MESSAGE_MIN = 8;
const MESSAGE_MAX = 800;
const CONTACT_MAX = 80;
const BODY_MAX = 4000;
const RATE_LIMIT = 5;
const RATE_WINDOW_S = 60 * 60;

const CREATE_TABLE = `CREATE TABLE IF NOT EXISTS feedback (
  id TEXT PRIMARY KEY,
  created_at INTEGER NOT NULL,
  category TEXT NOT NULL,
  message TEXT NOT NULL,
  contact TEXT
)`;
const CREATE_INDEX = 'CREATE INDEX IF NOT EXISTS feedback_created ON feedback (created_at)';

let schemaReady: Promise<void> | null = null;

function ensureTable(db: D1Database): Promise<void> {
  if (!schemaReady) {
    schemaReady = (async () => {
      await db.prepare(CREATE_TABLE).run();
      await db.prepare(CREATE_INDEX).run();
    })().catch((err: unknown) => {
      schemaReady = null;
      throw err;
    });
  }
  return schemaReady;
}

async function rateKey(ip: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(`swapwick-feedback:${ip}`));
  const hex = [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
  return `feedback:${hex.slice(0, 32)}`;
}

function jsonOk(helpers: RouteHelpers, body: unknown, status = 200): Response {
  const headers = new Headers({ 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  helpers.applyCors(headers, helpers.origin);
  return new Response(JSON.stringify(body), { status, headers });
}

export async function tryHandleFeedback(request: Request, env: Env | undefined, helpers: RouteHelpers): Promise<Response | null> {
  const path = new URL(request.url).pathname;
  if (path !== '/feedback') return null;
  if (request.method !== 'POST') return helpers.jsonError(405, 'Method not allowed', helpers.origin);
  if (!env?.DB || !env.ACCOUNTS) return helpers.jsonError(503, 'Feedback is not configured on this Worker yet', helpers.origin);

  const raw = await request.text();
  if (raw.length > BODY_MAX) return helpers.jsonError(413, 'Note is too long', helpers.origin);
  let body: Record<string, unknown>;
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('shape');
    body = parsed as Record<string, unknown>;
  } catch {
    return helpers.jsonError(400, 'Invalid JSON', helpers.origin);
  }

  const trap = body.website ?? body.company;
  if (typeof trap === 'string' && trap.trim()) return jsonOk(helpers, { ok: true });

  const message = typeof body.message === 'string' ? body.message.trim() : '';
  if (message.length < MESSAGE_MIN || message.length > MESSAGE_MAX || message.includes('\0')) {
    return helpers.jsonError(400, 'Write a short note', helpers.origin);
  }
  const contactRaw = typeof body.contact === 'string' ? body.contact.trim() : '';
  if (contactRaw.length > CONTACT_MAX || /[\r\n\0]/.test(contactRaw)) {
    return helpers.jsonError(400, 'Contact is too long', helpers.origin);
  }
  const categoryRaw = typeof body.category === 'string' ? body.category.trim().toLowerCase() : '';
  const category = categoryRaw === '' ? 'other' : categoryRaw;
  if (!CATEGORIES.has(category)) return helpers.jsonError(400, 'Unknown category', helpers.origin);

  const ip = request.headers.get('CF-Connecting-IP') || 'local';
  const key = await rateKey(ip);
  const seen = Number((await env.ACCOUNTS.get(key)) ?? '0');
  if (Number.isFinite(seen) && seen >= RATE_LIMIT) {
    return helpers.jsonError(429, 'Too many notes from this network', helpers.origin);
  }

  await ensureTable(env.DB);
  await env.DB.prepare('INSERT INTO feedback (id, created_at, category, message, contact) VALUES (?, ?, ?, ?, ?)').bind(
    crypto.randomUUID(),
    Date.now(),
    category,
    message,
    contactRaw || null,
  ).run();
  await env.ACCOUNTS.put(key, String((Number.isFinite(seen) ? seen : 0) + 1), { expirationTtl: RATE_WINDOW_S });
  return jsonOk(helpers, { ok: true });
}
