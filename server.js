// Meridian Trading Desk — local Anthropic API proxy.
// Holds your ANTHROPIC_API_KEY server-side so the browser never sees it.
// Run:  npm install  &&  npm start   (after copying .env.example -> .env)

import dotenv from 'dotenv';
import express from 'express';
import cors from 'cors';
import path from 'path';
import fs from 'fs';
import { fileURLToPath } from 'url';
import { DatabaseSync } from 'node:sqlite';
import Anthropic from '@anthropic-ai/sdk';

// Silence the one-line "SQLite is experimental" warning for clean startup output.
const _emit = process.emit;
process.emit = function (name, data) {
  if (name === 'warning' && data && data.name === 'ExperimentalWarning' && /SQLite/i.test(data.message)) return false;
  return _emit.apply(process, arguments);
};

dotenv.config({ override: true }); // .env wins over any stale system env var

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PORT = process.env.PORT || 8787;
const MODEL = process.env.MODEL || 'claude-opus-4-8';
// Password that gates every /api/* route when deployed publicly. Empty = open (local dev).
const APP_PASSWORD = (process.env.APP_PASSWORD || '').trim();
// Find the dashboard HTML: env override → next to server.js (deploy) → one folder up (local).
const HTML_PATH = [process.env.HTML_PATH, path.resolve(__dirname, 'trading-site.html'), path.resolve(__dirname, '..', 'trading-site.html')]
  .filter(Boolean).find(p => fs.existsSync(p)) || path.resolve(__dirname, '..', 'trading-site.html');
if (!fs.existsSync(HTML_PATH)) {
  console.warn(`  ! trading-site.html not found at ${HTML_PATH}\n    Set HTML_PATH if it lives elsewhere.`);
}

// Clean the key: trim whitespace and strip accidental surrounding quotes.
const API_KEY = (process.env.ANTHROPIC_API_KEY || '').trim().replace(/^['"]|['"]$/g, '');

function die(msg) {
  console.error('\n  ✗ ' + msg + '\n    Fix: open trading-desk\\.env and set ONE line, no spaces, no quotes:');
  console.error('        ANTHROPIC_API_KEY=sk-ant-...(your real ~100-char key)...');
  console.error('    Get a key at https://console.anthropic.com/  →  API Keys, then restart with: npm start\n');
  process.exit(1);
}
if (!API_KEY) die('No ANTHROPIC_API_KEY found in .env.');
if (API_KEY.includes('x'.repeat(8))) die('ANTHROPIC_API_KEY is still the placeholder (sk-ant-xxxx…).');
if (!API_KEY.startsWith('sk-ant-')) die('ANTHROPIC_API_KEY does not look like an Anthropic key (should start with sk-ant-).');
if (API_KEY.length < 50) die(`ANTHROPIC_API_KEY looks too short (${API_KEY.length} chars) — likely truncated or still a placeholder.`);

const client = new Anthropic({ apiKey: API_KEY });

// ── Database (SQLite, file-based, zero-install via node:sqlite) ──
const DB_PATH = process.env.DB_PATH || path.resolve(__dirname, 'meridian.db');
const db = new DatabaseSync(DB_PATH);
db.exec(`
  CREATE TABLE IF NOT EXISTS state (
    key TEXT PRIMARY KEY, value TEXT, updated_at TEXT
  );
  CREATE TABLE IF NOT EXISTS trades (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    ts TEXT, desk TEXT, sym TEXT, side TEXT, horizon TEXT,
    entry_price REAL, exit_price REAL, pnl REAL, how TEXT, source TEXT
  );
`);
const upState = db.prepare('INSERT INTO state(key,value,updated_at) VALUES(?,?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value, updated_at=excluded.updated_at');
const insTrade = db.prepare('INSERT INTO trades(ts,desk,sym,side,horizon,entry_price,exit_price,pnl,how,source) VALUES(?,?,?,?,?,?,?,?,?,?)');

const app = express();
app.use(cors());                // page is served same-origin; CORS open is harmless behind the password gate
app.use(express.json({ limit: '2mb' }));

// Auth gate: every /api/* route requires the password when APP_PASSWORD is set.
// Local dev (no APP_PASSWORD) stays open. The static dashboard and /health are public.
app.use('/api', (req, res, next) => {
  if (!APP_PASSWORD) return next();
  const tok = req.get('x-app-token') || req.query.token || '';
  if (tok === APP_PASSWORD) return next();
  res.status(401).json({ error: 'unauthorized' });
});

// State backup/restore
app.get('/api/state', (_req, res) => {
  const out = {};
  for (const r of db.prepare('SELECT key,value FROM state').all()) out[r.key] = r.value;
  res.json(out);
});
app.post('/api/state', (req, res) => {
  const entries = req.body?.entries || {};
  const now = new Date().toISOString();
  let n = 0;
  for (const [k, v] of Object.entries(entries)) if (typeof v === 'string') { upState.run(k, v, now); n++; }
  res.json({ ok: true, count: n });
});
// Trade history log
app.post('/api/trades', (req, res) => {
  const list = Array.isArray(req.body?.trades) ? req.body.trades : [req.body];
  let n = 0;
  for (const t of list) {
    if (!t || !t.sym) continue;
    insTrade.run(t.ts || new Date().toISOString(), t.desk || '', t.sym, t.side || '', t.horizon || '',
      Number(t.entry) || 0, Number(t.exit) || 0, Number(t.pnl) || 0, t.how || '', t.source || '');
    n++;
  }
  res.json({ ok: true, count: n });
});
app.get('/api/trades', (req, res) => {
  const lim = Math.min(parseInt(req.query.limit) || 500, 5000);
  res.json({ trades: db.prepare('SELECT * FROM trades ORDER BY id DESC LIMIT ?').all(lim) });
});
app.get('/api/db/stats', (_req, res) => {
  res.json({
    stateKeys: db.prepare('SELECT COUNT(*) c FROM state').get().c,
    trades: db.prepare('SELECT COUNT(*) c FROM trades').get().c,
  });
});

// Serve the dashboard at http://localhost:8787  (so the page and API share an origin)
app.get('/', (_req, res) => res.sendFile(HTML_PATH));
app.get('/health', (_req, res) => res.json({ ok: true, model: MODEL }));

// Stable, cacheable analyst persona. cache_control => prompt caching across calls.
const DESK_PERSONA =
  'You are the analyst desk for Meridian Markets, a personal trading dashboard. ' +
  'You cover US (NYSE/NASDAQ) and Canadian (TSX) equities. You are a disciplined, ' +
  'risk-first veteran: concise, specific, and honest about uncertainty. ' +
  'Everything you produce is educational market commentary for one individual — never financial advice. ' +
  'Do not fabricate exact intraday prices; the app overlays real live prices itself.';

function sys(extra) {
  return [
    { type: 'text', text: DESK_PERSONA, cache_control: { type: 'ephemeral' } },
    ...(extra ? [{ type: 'text', text: extra }] : []),
  ];
}

function firstText(message) {
  const block = (message.content || []).find((b) => b.type === 'text');
  return block ? block.text : '';
}

// Turn raw Anthropic errors into short, friendly messages for the UI.
function errMsg(err) {
  const m = String(err?.message || err || '');
  if (/credit balance is too low/i.test(m)) return 'No Anthropic credits — add billing at console.anthropic.com → Plans & Billing.';
  if (/invalid x-api-key|authentication_error/i.test(m)) return 'Invalid API key — check ANTHROPIC_API_KEY in trading-desk\\.env.';
  if (/rate_limit/i.test(m)) return 'Rate limited — wait a moment and try again.';
  if (/overloaded/i.test(m)) return 'Anthropic is overloaded — try again shortly.';
  return m.slice(0, 200) || 'request failed';
}

// ── 1. AI trade signals (structured output) ───────────────────────────────
const SIGNALS_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['signals'],
  properties: {
    signals: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['sym', 'name', 'side', 'price', 'chg', 'entry', 'tp', 'sl', 'conf', 'reason'],
        properties: {
          sym: { type: 'string' },
          name: { type: 'string' },
          side: { type: 'string', enum: ['BUY', 'SELL', 'HOLD'] },
          price: { type: 'number' },
          chg: { type: 'string' },
          entry: { type: 'number' },
          tp: { type: 'number' },
          sl: { type: 'number' },
          conf: { type: 'integer' },
          reason: { type: 'string' },
        },
      },
    },
  },
};

app.post('/api/signals', async (req, res) => {
  const market = req.body?.market === 'CA' ? 'CA' : 'US';
  const label = market === 'CA' ? 'Canadian TSX (.TO tickers, CAD)' : 'US NYSE/NASDAQ (USD)';
  try {
    const message = await client.messages.create({
      model: MODEL,
      max_tokens: 8000,
      thinking: { type: 'adaptive' },
      system: sys(`Generate trade signals for liquid, well-known ${label} names.`),
      output_config: {
        effort: 'medium',
        format: { type: 'json_schema', schema: SIGNALS_SCHEMA },
      },
      messages: [{
        role: 'user',
        content:
          `Produce exactly 6 trade ideas for the ${label} market for the current session. ` +
          `Use realistic recent reference prices. For each: sym (use a .TO suffix for TSX), name, ` +
          `side (BUY/SELL/HOLD), price (number), chg (e.g. "+1.2%"), entry, tp (take-profit), ` +
          `sl (stop-loss), conf (integer 50-95 conviction), and reason (<=18 words). ` +
          `Mix conviction levels; include at least one HOLD and one SELL.`,
      }],
    });
    const data = JSON.parse(firstText(message));
    res.json(data);
  } catch (err) {
    console.error('signals:', err?.message || err);
    res.status(502).json({ error: errMsg(err) });
  }
});

// ── 2. Daily market summary (text) ─────────────────────────────────────────
app.post('/api/summary', async (req, res) => {
  const market = req.body?.market === 'CA' ? 'CA' : 'US';
  const label = market === 'CA' ? 'Canadian TSX' : 'US';
  try {
    const message = await client.messages.create({
      model: MODEL,
      max_tokens: 1200,
      thinking: { type: 'adaptive' },
      system: sys(),
      output_config: { effort: 'low' },
      messages: [{
        role: 'user',
        content:
          `Write a concise ${label} market brief for today (3-4 sentences, plain text, no markdown): ` +
          `the overall tone, one sector or name worth watching, and one risk to keep an eye on. ` +
          `Friendly but professional, for a beginner trader.`,
      }],
    });
    res.json({ text: firstText(message).trim() });
  } catch (err) {
    console.error('summary:', err?.message || err);
    res.status(502).json({ error: errMsg(err) });
  }
});

// ── 3. Explain a signal (text) ─────────────────────────────────────────────
app.post('/api/explain', async (req, res) => {
  const s = req.body?.signal || {};
  try {
    const message = await client.messages.create({
      model: MODEL,
      max_tokens: 1400,
      thinking: { type: 'adaptive' },
      system: sys(),
      output_config: { effort: 'medium' },
      messages: [{
        role: 'user',
        content:
          `Explain this trade setup to a beginner in 4-6 short sentences (plain text):\n` +
          `${JSON.stringify(s)}\n` +
          `Cover: the thesis behind the ${s.side} call, what the entry/target/stop imply about ` +
          `risk-to-reward, and the single biggest risk that would invalidate it.`,
      }],
    });
    res.json({ text: firstText(message).trim() });
  } catch (err) {
    console.error('explain:', err?.message || err);
    res.status(502).json({ error: errMsg(err) });
  }
});

// ── 5. Parse a natural-language trade command into a structured action ──────
const COMMAND_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['action'],
  properties: {
    action: { type: 'string', enum: ['buy', 'sell', 'close', 'flatten', 'none'] },
    symbol: { type: 'string' },
    side: { type: 'string', enum: ['long', 'short'] },
    size_pct: { type: 'number' },
    note: { type: 'string' },
  },
};

app.post('/api/agent-command', async (req, res) => {
  const text = String(req.body?.text || '');
  try {
    const message = await client.messages.create({
      model: MODEL,
      max_tokens: 1200,
      thinking: { type: 'adaptive' },
      system: sys(
        'Parse the user trading instruction into ONE structured action for a paper-trading desk. ' +
        'action: "buy" = open a long; "sell" = open a short; "close" = close a named symbol; ' +
        '"flatten" = close every open position; "none" = not a trade command. ' +
        'symbol: uppercase ticker; append ".TO" only if the user clearly means a Canadian/TSX listing. ' +
        'size_pct: fraction of desk cash 0-1 (e.g. "30%"=0.3); default 0.3 if unspecified. ' +
        'If the message is a question, not an order, return action "none".'),
      output_config: { effort: 'low', format: { type: 'json_schema', schema: COMMAND_SCHEMA } },
      messages: [{ role: 'user', content: text }],
    });
    res.json(JSON.parse(firstText(message)));
  } catch (err) {
    console.error('command:', err?.message || err);
    res.status(502).json({ error: errMsg(err) });
  }
});

// ── 4. Chat assistant (streaming SSE) ──────────────────────────────────────
app.post('/api/chat', async (req, res) => {
  const history = Array.isArray(req.body?.messages) ? req.body.messages.slice(-20) : [];
  const context = req.body?.context ? `Live desk context the user is looking at:\n${req.body.context}` : '';
  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('Connection', 'keep-alive');
  res.flushHeaders?.();

  let stream;
  try {
    stream = client.messages.stream({
      model: MODEL,
      max_tokens: 2048,
      thinking: { type: 'adaptive' },
      system: sys(context || undefined),
      messages: history.map((m) => ({
        role: m.role === 'assistant' ? 'assistant' : 'user',
        content: String(m.content || ''),
      })),
    });
    req.on('close', () => stream.abort?.());
    for await (const ev of stream) {
      if (ev.type === 'content_block_delta' && ev.delta.type === 'text_delta') {
        res.write(`data: ${JSON.stringify({ text: ev.delta.text })}\n\n`);
      }
    }
    res.write('data: [DONE]\n\n');
    res.end();
  } catch (err) {
    console.error('chat:', err?.message || err);
    res.write(`data: ${JSON.stringify({ error: errMsg(err) })}\n\n`);
    res.end();
  }
});

app.listen(PORT, () => {
  console.log(`\n  ▸ Meridian desk proxy on http://localhost:${PORT}`);
  console.log(`  ▸ Model: ${MODEL}`);
  console.log(`  ▸ Database: ${DB_PATH}`);
  console.log(`  ▸ Auth: ${APP_PASSWORD ? 'password-protected (APP_PASSWORD set)' : 'OPEN — set APP_PASSWORD before deploying publicly'}`);
  console.log(`  ▸ Open the dashboard at  http://localhost:${PORT}\n`);
});
