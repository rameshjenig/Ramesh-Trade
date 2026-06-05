# Deploying Meridian Trading Desk (full app)

This deploys **one container** that serves the dashboard **and** the AI/database proxy
from the same URL. Recommended host: **Render** (simple, secrets, persistent disk).

> ⚠️ **Before you deploy, do these two things:**
> 1. **Rotate your Anthropic key** (console.anthropic.com → API Keys) — the old one was exposed in chat.
> 2. **Choose a strong `APP_PASSWORD`.** It gates every `/api/*` route. Without it, anyone with the
>    URL can spend your Anthropic credits. The deploy is configured to require it.

---

## Option A — Render (recommended)

1. **Put this `trading-desk/` folder in a Git repo** (GitHub/GitLab). It already contains
   everything: `server.js`, `package.json`, `Dockerfile`, `render.yaml`, and a copy of
   `trading-site.html`.
   - Whenever you change the dashboard on your Desktop, run **`npm run sync`** here first to
     refresh the bundled copy, then commit.
   - `.env`, `node_modules`, and `*.db` are gitignored — good.

2. **Create the service on Render:**
   - New → **Blueprint** → connect the repo. Render reads `render.yaml`.
   - (Or: New → **Web Service** → "Docker" → point at this repo.)

3. **Set the secrets** (Render dashboard → your service → Environment):
   - `ANTHROPIC_API_KEY` = your **new** key
   - `APP_PASSWORD` = a strong password you'll type into the dashboard once
   - (`DB_PATH=/data/meridian.db` and `MODEL` are already in `render.yaml`.)

4. **Persistent database:** `render.yaml` mounts a 1 GB disk at `/data`. Disks require a
   **paid instance** (Starter, ~$7/mo). On the **free** instance the app still runs, but the
   SQLite DB resets on each deploy/restart — your dashboard's `localStorage` is still the live
   source of truth, so this is only a backup-history limitation.

5. **Deploy.** When it's live, open `https://<your-app>.onrender.com`, open the **Database card**,
   type your `APP_PASSWORD` into **Access password → Set**. The AI + DB features light up.
   - Free instances sleep after ~15 min idle; first request after that takes ~30–60 s to wake.

---

## Option B — Fly.io (cheaper persistent storage)

```sh
# one-time
fly launch --no-deploy           # generates fly.toml; pick a name/region
fly volumes create data --size 1 # ~$0.15/GB-mo, persistent
fly secrets set ANTHROPIC_API_KEY=sk-ant-...  APP_PASSWORD=your-strong-pw
```
In `fly.toml` set `[env] DB_PATH = "/data/meridian.db"` and add a `[mounts]` block:
`source = "data"`, `destination = "/data"`. Then `fly deploy`. Fly uses the same `Dockerfile`.

---

## Option C — Static dashboard only (no AI/DB, free, zero risk)

If you ever just want the UI online: upload **`trading-site.html`** to GitHub Pages / Netlify /
Cloudflare Pages. It runs on `localStorage` + free market data. The AI/DB buttons stay disabled
unless you also host the proxy (Option A/B). No secrets involved.

---

## Verify after deploy
- `https://<app>/health` → `{"ok":true,...}` (public, no password)
- `https://<app>/api/db/stats` **without** the password → `401 unauthorized` ✅ (gate works)
- In the dashboard, set the access password → the 🗄️ Database card shows "Connected".

## Security notes
- The container holds the API key as an **env secret** — never in the dashboard or git.
- `APP_PASSWORD` is a single shared password (fine for personal use). It is sent as an
  `x-app-token` header over HTTPS. For multi-user/stronger auth you'd want real accounts — out of
  scope for a personal tool.
- This remains **paper trading only** — it never connects to a broker or moves real money.
