# PocketCoach

WhatsApp financial coach for South Africans — friendly budgeting, spend tracking, and premium money tools via Twilio, Claude, and Supabase.

## Features

**Free plan**
- Onboarding: name, income, payday, top 3 fixed expenses
- Budget breakdown and daily 8am balance message
- Quick spend logging (`spent 50`, `taxi 25`)
- `BALANCE`, `BUDGET`, `SPENT`, `HELP`, `STOP`

**Premium (R39/month)**
- "Can I afford it?" checks
- Debt tracker with interest estimates
- Savings goals
- Payday progress report
- Wednesday money tips
- 3-day inactivity nudge
- Salary countdown (15 days before payday)

## Tech stack

- Node.js + Express
- Twilio WhatsApp API
- Anthropic Claude (`claude-sonnet-4-20250514`)
- Supabase (Postgres)
- node-cron (Africa/Johannesburg)

## Setup

### 1. Clone and install

```bash
npm install
cp .env.example .env
```

Fill in `.env` with your credentials.

### 2. Supabase schema

Run this SQL in the Supabase SQL editor:

```sql
-- Users
CREATE TABLE users (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  phone TEXT UNIQUE NOT NULL,
  name TEXT,
  monthly_income NUMERIC,
  payday_day INTEGER CHECK (payday_day BETWEEN 1 AND 31),
  fixed_expenses JSONB DEFAULT '[]',
  plan TEXT DEFAULT 'free' CHECK (plan IN ('free', 'premium')),
  premium_until TIMESTAMPTZ,
  onboarding_state TEXT DEFAULT 'awaiting_name',
  daily_messages_enabled BOOLEAN DEFAULT true,
  last_active_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ DEFAULT now(),
  updated_at TIMESTAMPTZ DEFAULT now()
);

-- Transactions
CREATE TABLE transactions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID REFERENCES users(id) ON DELETE CASCADE,
  amount NUMERIC NOT NULL,
  description TEXT DEFAULT 'Spend',
  created_at TIMESTAMPTZ DEFAULT now()
);

CREATE INDEX idx_transactions_user_created ON transactions(user_id, created_at);

-- Debts (premium)
CREATE TABLE debts (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID REFERENCES users(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  balance NUMERIC NOT NULL,
  interest_rate NUMERIC DEFAULT 0,
  created_at TIMESTAMPTZ DEFAULT now()
);

-- Savings goals (premium)
CREATE TABLE goals (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID REFERENCES users(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  target_amount NUMERIC NOT NULL,
  current_amount NUMERIC DEFAULT 0,
  created_at TIMESTAMPTZ DEFAULT now()
);

-- Row Level Security (optional — service uses anon key server-side)
ALTER TABLE users ENABLE ROW LEVEL SECURITY;
ALTER TABLE transactions ENABLE ROW LEVEL SECURITY;
ALTER TABLE debts ENABLE ROW LEVEL SECURITY;
ALTER TABLE goals ENABLE ROW LEVEL SECURITY;

-- Allow service role / anon for server app (tighten in production)
CREATE POLICY "service_all_users" ON users FOR ALL USING (true) WITH CHECK (true);
CREATE POLICY "service_all_transactions" ON transactions FOR ALL USING (true) WITH CHECK (true);
CREATE POLICY "service_all_debts" ON debts FOR ALL USING (true) WITH CHECK (true);
CREATE POLICY "service_all_goals" ON goals FOR ALL USING (true) WITH CHECK (true);
```

### 3. Twilio WhatsApp

1. Create a [Twilio](https://www.twilio.com) account.
2. Enable WhatsApp Sandbox (or approved business number).
3. Set webhook URL: `https://YOUR_DOMAIN/webhook/whatsapp` (POST).
4. Add to `.env`:
   - `TWILIO_ACCOUNT_SID`
   - `TWILIO_AUTH_TOKEN`
   - `TWILIO_WHATSAPP_NUMBER` (e.g. `whatsapp:+14155238886`)

### 4. Anthropic

Get an API key from [Anthropic](https://console.anthropic.com) and set `ANTHROPIC_API_KEY`.

### 5. Flutterwave

Create a R39/month payment link and set `FLUTTERWAVE_PAYMENT_LINK`. Users reply `PAID` after paying to activate premium.

### 6. Run locally

```bash
npm start
```

Expose with [ngrok](https://ngrok.com) for Twilio webhooks:

```bash
ngrok http 3000
```

## Commands

| Command | Description |
|---------|-------------|
| `BALANCE` | Remaining money and days to payday |
| `SPENT 50` | Log a spend |
| `BUDGET` | Full budget breakdown |
| `DEBT` | Debt summary (Premium) |
| `DEBT ADD Store Card 5000 24` | Add debt (Premium) |
| `AFFORD KFC 120` | Affordability check (Premium) |
| `GOAL` | Savings goals (Premium) |
| `GOAL ADD Holiday 10000` | New goal (Premium) |
| `GOAL SAVE Holiday 500` | Add to goal (Premium) |
| `UPGRADE` | Payment instructions |
| `PAID` | Confirm premium payment |
| `STOP` / `START` | Pause / resume daily messages |
| `HELP` | Command list |

Natural language: `spent 50`, `taxi 25`, `can I afford KFC R120`

## Scheduled jobs (SAST)

| Time | Job |
|------|-----|
| 08:00 daily | Morning balance message |
| 09:00 Wednesday | Premium money tip |
| 10:00 daily | Inactivity nudge, salary countdown, payday reports, renewal reminders |

## Project structure

```
├── index.js           # Express server & message routing
├── whatsapp.js        # Twilio send/receive
├── claude.js          # Claude personality & parsing
├── supabase.js        # Database operations
├── scheduler.js       # Cron jobs
├── budgetCalculator.js
├── package.json
├── .env.example
└── README.md
```

## Production notes

- Use Supabase **service role** key server-side and restrict RLS policies.
- Verify Flutterwave payments via webhook before honouring `PAID` (current flow trusts user reply for MVP).
- Deploy on Railway, Render, or Fly.io with always-on process for cron.
- Add `TWILIO_AUTH_TOKEN` validation middleware on webhook if desired.

## License

MIT
