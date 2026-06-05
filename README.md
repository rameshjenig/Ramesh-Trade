# Meridian Trading Desk — Claude proxy

A tiny local server that adds Claude-powered features to your `trading-site.html`
**without ever exposing your Anthropic API key to the browser.** The key lives in
`.env` on your machine; the page only talks to this local server.

```
trading-site.html  ──fetch──▶  localhost:8787  ──(key)──▶  Anthropic API
```

## One-time setup

1. Install [Node.js](https://nodejs.org/) (v18+).
2. In this folder, copy the env file and paste your key:
   ```
   copy .env.example .env
   ```
   Open `.env` and set `ANTHROPIC_API_KEY=sk-ant-...`
   (get one at <https://console.anthropic.com/> → API Keys).
3. Install dependencies:
   ```
   npm install
   ```

## Run it

```
npm start
```

Then open **http://localhost:8787** in your browser. The AI features
(✨ AI signals, 🧠 market brief, 💡 explain, 💬 chat) light up automatically when
the server is running. If the server is off, everything else in the dashboard
still works — only the AI buttons go quiet.

## Notes

- **Cost / speed:** defaults to `claude-opus-4-8`. To spend less, set
  `MODEL=claude-sonnet-4-6` (or `claude-haiku-4-5`) in `.env`.
- **Security:** never commit `.env` or share it — it contains your key. This
  server is meant to run locally for one person.
- **Endpoints:** `POST /api/signals`, `/api/summary`, `/api/explain`,
  `/api/chat` (streaming), and `GET /health`.
- All output is educational market commentary, not financial advice.
