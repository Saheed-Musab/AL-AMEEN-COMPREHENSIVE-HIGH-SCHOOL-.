# Al-Ameen Comprehensive High School — Vercel & Supabase Deployment Guide

## 1. Environment Variables (Vercel & Local `.env`)

Configure these variables in Vercel **Project Settings -> Environment Variables** (or in local `.env` for Supabase-backed development):

- `SUPABASE_URL` *(or `NEXT_PUBLIC_SUPABASE_URL`)* — Official Al-Ameen Supabase project URL (`https://ypixzeopszaibwgwyhjk.supabase.co`).
- `SUPABASE_PUBLISHABLE_KEY` *(or `SUPABASE_ANON_KEY` / `NEXT_PUBLIC_SUPABASE_ANON_KEY`)* — Your Al-Ameen Supabase Publishable key (`sb_publishable_...` or legacy `anon` key).
- `SUPABASE_SECRET_KEY` *(or `SUPABASE_SERVICE_ROLE_KEY`)* — Server-only Al-Ameen Supabase Secret key (`sb_secret_...` or legacy `service_role` key). **Never place the `sb_publishable_` / `anon` key here**, and never expose this key in `VITE_*` or `NEXT_PUBLIC_*` client variables. Misconfiguring a public/anon key in `SUPABASE_SECRET_KEY` will trigger a `503` configuration error on `/api/health` and `/api/public/bootstrap` instead of silent database permission errors.
- `ADMIN_BOOTSTRAP_PASSCODE` — A private passcode you choose to protect the one-time Initial Super Administrator setup form.
- `DATABASE_PATH` — Local SQLite file path (`./data/al_ameen.db`) used **only** for local development when Supabase is not configured. In Vercel/production (`NODE_ENV=production` or `VERCEL=1`), the backend strictly requires Supabase credentials and refuses SQLite fallback so production data is never ephemeral.
- `SESSION_SECRET` — *(Local SQLite dev only)* Optional 32+ character signing secret for local development sessions. Production on Vercel uses Supabase Auth JWTs.
- `SCHOOL_ENQUIRY_EMAIL`, `SCHOOL_ENQUIRY_FROM_EMAIL`, `RESEND_API_KEY` — *(Optional server-only outbound notifications)* Used exclusively on the backend to forward submitted public admission enquiries without ever exposing the school's enquiry email address in browser code or UI.

## 2. Supabase Database, Storage & RLS Setup

1. Open the Al-Ameen Supabase Dashboard (`ypixzeopszaibwgwyhjk`) -> **SQL Editor**.
2. Execute the migrations in strict order (only once against a new database; never re-run completed migrations):
   1. `/supabase/migrations/001_initial_schema.sql` — Creates all 24 PostgreSQL tables, indexes, security triggers, base RLS policies, and the `school-media` (public) and `student-documents` (private) Storage buckets.
   2. `/supabase/migrations/002_seed_initial_data.sql` — Seeds classes, departments, subjects, grading scales, the `2026/2027` academic session and three terms, all school gallery photographs, the Proprietor's photograph, official Facebook & Google Maps links, and initial website content.
   3. `/supabase/migrations/003_security_hardening_upgrade.sql` — Hardens RLS policies, concurrency-safe Super Admin guards, pinned function `search_path`, and immutable audit logging.
   4. `/supabase/migrations/004_public_website_permissions.sql` — Grants least-privilege `SELECT` to `anon` and `authenticated` on public website tables and administrative management permissions on `admission_enquiries`.
   5. `/supabase/migrations/005_admission_enquiry_security.sql` — Revokes direct `anon`/`authenticated` `INSERT` on `admission_enquiries` so all public submissions pass strictly through server-side validation, honeypot filtering, and rate limiting.
   6. `/supabase/migrations/006_distributed_security_and_atomic_rpcs.sql` — Adds `system_bootstrap_lock`, distributed `rate_limit_buckets` + `consume_rate_limit` RPC, and atomic `replace_grading_scales` RPC.
3. Verify your setup anytime with:
   ```bash
   npm run verify:supabase
   ```

## 3. Migrate Local SQLite Records & Uploads (Optional, Non-Destructive)

If you already created accounts, student records, results, or uploaded images in `./data/al_ameen.db`:

1. Ensure `.env` has your Al-Ameen `SUPABASE_URL`, `SUPABASE_PUBLISHABLE_KEY`, and `SUPABASE_SECRET_KEY`.
2. Run:
   ```bash
   npm run migrate:supabase
   ```
3. This script reads `./data/al_ameen.db` in read-only mode (your local SQLite file is **never modified or deleted**), uploads local `./data/uploads/*` files into Supabase Storage, and upserts all records into Supabase PostgreSQL.

## 4. Vercel Deployment

- **Build Command**: `vite build` (configured in `vercel.json`)
- **Output Directory**: `dist`
- **API Serverless Entrypoint**: `/api/index.ts` (receives all `/api/*` requests via `vercel.json` rewrites; `node:sqlite` is lazy-loaded so serverless cold starts never depend on SQLite)
- **Health Check Endpoint**: `GET /api/health` (verifies database store readiness, project ref `ypixzeopszaibwgwyhjk`, and confirms `SUPABASE_SECRET_KEY` is not an `anon`/`publishable` key without exposing secrets)
- After deploying, open `/`, click **School Portal**, and complete the one-time **Initial Administrator Setup** (using `ADMIN_BOOTSTRAP_PASSCODE`).
- In **Admin Portal -> Sessions & Terms**, set the official term dates and activate the active term once approved by school leadership.
- In **Admin Portal -> Website Content**, confirm the Proprietor's profile/portrait, upload the **Principal** and **Vice Principal** portraits (stored in the `school-media` Supabase Storage bucket and saved via **Save Leadership Profiles**), and add official phone/email/WhatsApp numbers and Science Laboratory photo when available.

## 5. Local Development (SQLite Fallback Mode)

- Run `npm run dev` without Supabase variables to run locally on port `3000` with `./data/al_ameen.db`.
