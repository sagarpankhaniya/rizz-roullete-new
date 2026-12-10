# Production hosting (SEO + chat + admin)

**Gujarati summary:** Blog/SEO pages `seo/site` માં છે — deploy/build-static.sh ચલાવો, પછી `deploy/output/www` marketing domain પર અને `deploy/output/admin` admin subdomain પર મૂકો. Subdomain (જેમ કે `admin.rizzroulette.chat`) DNS માં A/CNAME ઉમેરી Nginx example અનુસાર host કરો.

## What gets hosted

| Bundle | Source | Typical URL |
|--------|--------|-------------|
| SEO / blog pages | `seo/site/` (17 static HTML pages) | `https://rizzroulette.chat/` |
| Chat app | `frontend/` Vite build | `https://rizzroulette.chat/chat` |
| Admin | `admin/` Vite build | `https://admin.rizzroulette.chat/` |
| API | NestJS `:3001` | `/api`, `/socket.io` (proxied) |

## One-command build

```bash
chmod +x deploy/build-static.sh
./deploy/build-static.sh
```

Outputs:

- `deploy/output/www` — upload to the main site
- `deploy/output/admin` — upload to the admin subdomain

### Build options

```bash
# Chat at /chat (default; matches SEO CTAs)
VITE_BASE_PATH=/chat ./deploy/build-static.sh

# Chat on its own subdomain at /
VITE_BASE_PATH=/ ./deploy/build-static.sh
# Then deploy www/chat to app. subdomain per nginx example comment.

# Admin at subdomain root (recommended)
VITE_ADMIN_BASE_PATH=/ ./deploy/build-static.sh
```

## Server steps

1. **DNS** — Point `rizzroulette.chat`, `www`, and `admin` (or your subdomains) to the VPS.
2. **Backend** — Run NestJS on `127.0.0.1:3001` (systemd). Set `CORS_ORIGIN` to your public site origins (comma-separated HTTPS URLs).
3. **Static files** — Copy `deploy/output/www` → `/var/www/rizzroulette/www`, `deploy/output/admin` → `/var/www/rizzroulette/admin`.
4. **Nginx** — Copy [`deploy/nginx/rizzroulette.conf.example`](./nginx/rizzroulette.conf.example), adjust paths, enable site, reload.
5. **TLS** — `certbot --nginx -d rizzroulette.chat -d www.rizzroulette.chat -d admin.rizzroulette.chat`
6. **Verify**
   - `curl -s https://rizzroulette.chat/ | head` — SEO HTML, not empty SPA shell
   - `curl -s https://rizzroulette.chat/sitemap.xml`
   - Open `https://rizzroulette.chat/chat` — login / match flow
   - Open `https://admin.rizzroulette.chat/` — admin sign-in

## Important

- Do **not** let the SPA catch-all on `/` replace SEO routes — Nginx must serve `seo/site` files first; only `/chat` (or `app.` subdomain) serves the React app.
- After deploy, set `frontend` API URL if you use a separate API host (otherwise same-origin `/api` works with the proxy above).