# Clinic Booking App

## Stack
- Next.js (frontend + server routes)
- Supabase (Postgres database, auth)
- Deployed on Vercel

## What the app does
- **Patients** book appointment slots from their phone.
- **Staff** see today's queue.

## Hard rules

### 1. No double booking, enforced in the database
- Two people must NEVER get the same slot.
- This is enforced in the database (constraints, unique indexes or transactional functions in Supabase/Postgres), never only in the screen or in app code.
- UI checks are only for convenience. The database is the source of truth and must reject a second booking even if two requests arrive at the same moment.

### 2. Mobile first
- Design for phone screens first, then scale up to tablet/desktop.
- Buttons and tap targets must be big (at least 44x44px) and easy to hit with a thumb.
- Text must be readable without zooming (body text at least 16px, strong contrast).

### 3. No secrets in code
- No passwords, keys, tokens or API secrets in source code, commits or logs.
- Everything secret goes in `.env` (e.g. `.env.local`), which must be in `.gitignore`.
- Provide a `.env.example` with variable names only, no real values.
- Production secrets live in Vercel environment variables.
- Never expose the Supabase service-role key to the browser; only `NEXT_PUBLIC_` variables may reach the client.

## How to work with me

### 4. Plan first, wait for "yes"
- Before building any feature, show a short plan and wait for an explicit "yes".
- Do not write feature code until approved.

### 5. Explain trade-offs
- Before committing to a technical choice, state the trade-off in one line.
  Example: "Using a Postgres unique constraint: bulletproof against double booking, but rescheduling needs a cancel-then-rebook flow."
