<div align="center">
  <img src="public/favicon.svg" alt="Meffin Logo" width="120" height="120" />
  <h1>Meffin</h1>
  <p><strong>Budgeting that's actually sweet.</strong></p>
  <p>Simple, lightweight monthly budget tracking. Built for simplicity and self-hosting.</p>
</div>


## ✨ Features

- 💰 Track income and expenses
- 🔄 Monthly and yearly recurring transactions, with forecasts for coming months
- 🔎 Search across every month
- 📈 Trends over time
- 🛒 Shopping lists that turn into expenses
- 📤 Excel export
- 📊 Custom categories with colors
- 👥 Partner invites for budget collaboration
- 📱 Mobile-friendly PWA
- 🌍 Multi-language support (EN, FR)
- 🎨 Dark/Light theme
- 🏠 Self-hostable
- 🤖 Connect Claude or ChatGPT to ask about your budget (MCP)

## 🚀 Quick Start

```bash
git clone https://github.com/lucasnevespereira/meffin.git
```

```bash
cd meffin
```

```bash
cp .env.example .env.local
```

```bash
# Edit DATABASE_URL in .env.local (optional - uses Docker by default)
make dev
```

Open [http://localhost:3000](http://localhost:3000)

## 🤖 Use Meffin with Claude or ChatGPT

Add `https://meffin.app/api/mcp` as a custom connector in your assistant, then sign in to Meffin and approve access.

Step-by-step guide: [English](docs/connect-ai-assistant.md) · [Français](docs/connect-ai-assistant.fr.md). The same guide with copy buttons is at [meffin.app/en/ai-connector](https://meffin.app/en/ai-connector).

Self-hosting? Use your own origin instead. Server details are in [docs/ai-connector.md](docs/ai-connector.md).

## 🛠️ Commands

```bash
make dev      # Start development (auto-setup)
make migrate  # Generate migration after schema changes
make build    # Build for production
make clean    # Clean up and stop services
```

## 🏠 Self-hosting

Meffin is a Next.js app with a PostgreSQL database. Deploy it anywhere that runs Node.js 22 or newer (Vercel, Railway, a VPS…) with PostgreSQL 16 (Neon, Supabase, or your own).

Set these environment variables:

```bash
DATABASE_URL=postgresql://user:password@host:5432/meffin
BETTER_AUTH_SECRET=...                   # openssl rand -base64 32
BETTER_AUTH_URL=https://budget.example.com
NEXT_PUBLIC_APP_URL=https://budget.example.com
```

Use the same public HTTPS origin for both URLs: sign-in and the AI connector both depend on it.

Then build and start:

```bash
pnpm install --frozen-lockfile
pnpm build   # applies database migrations, then builds
pnpm start
```

No cron job or background worker is needed: recurring transactions are filled in when a month is read.

**Optional sign-in providers.** Email and password always work. Google sign-in turns on when `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET` are set; use `https://your-origin/api/auth/callback/google` as the redirect URI. `APPLE_CLIENT_ID`, `APPLE_CLIENT_SECRET` and `APPLE_APP_BUNDLE_IDENTIFIER` are only for a native mobile client signing in with Apple; the web app doesn't use them.

## 🤝 Contributing

Contributions welcome! Fork the repo and submit a PR.

1. **Fork & clone**
```bash
git checkout -b feature/your-feature
```

2. **Make changes & commit**
```bash
git commit -m "feat: your feature"
```

3. **Push & create PR**
```bash
git push origin feature/your-feature
```

## 📄 License

This project is under [MIT LICENSE](LICENSE)
