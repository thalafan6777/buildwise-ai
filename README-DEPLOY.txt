# BuildWise AI — complete Vercel + Supabase package

This package contains the company login, construction dashboard, secure API, database schema, and private file-storage setup. The client portal is intentionally excluded from this version and can be added later.

## Included files

- `index.html` — company sign-in and company registration.
- `index3.html` — construction dashboard: projects, workers, materials, tasks, problems, worker wages/payments, cloud files and reports.
- `api/index.js` — Vercel API. Verifies each Supabase access token with Supabase Auth and uses the user's RLS-scoped client.
- `supabase/schema.sql` — database tables, registration trigger, RLS policies and private storage bucket. Legacy client-project database structures are retained for a future portal release but are not exposed by this version.
- `supabase-config.js` — public browser Supabase URL and publishable/anon key placeholders.
- `vercel.json`, `package.json`, `.nvmrc` — deployment configuration.

## Before you start

1. Download and unzip this package.
2. Back up your current GitHub repository. Do not delete your Supabase project, Auth users, companies, or existing workspace data.
3. This package is designed to use the same existing Supabase project. The SQL uses `CREATE TABLE IF NOT EXISTS` and replaces named policies/functions; it does not drop your companies or workspace rows. Review the SQL before running it on a production database.

## Step 1 — configure Supabase

1. Open your existing Supabase project.
2. Open **SQL Editor** and run `supabase/schema.sql`.
3. In **Project Settings → API**, copy the Project URL and the publishable key (or legacy anon key).
4. Open `supabase-config.js` and replace the two placeholders:

```js
window.BUILDWISE_SUPABASE_URL = 'https://YOUR_PROJECT_REF.supabase.co';
window.BUILDWISE_SUPABASE_ANON_KEY = 'YOUR_PUBLISHABLE_OR_ANON_KEY';
```

These are public browser values. Never put a service-role key or Supabase secret key in this file.

5. In **Authentication → URL Configuration**, add your Vercel production URL to the Site URL / Redirect URLs. For example: `https://YOUR-VERCEL-DOMAIN.vercel.app/**`.
6. Choose whether email confirmation is enabled under Supabase Authentication settings. If confirmation is enabled, users must confirm their email before they can sign in.

## Step 2 — configure Vercel

1. Push the contents of this package to the root of the SAME GitHub repository connected to your Vercel project. The `api` and `supabase` folders must remain at the repository root.
2. In Vercel → Project → Settings → General, use **Other** as the framework preset.
3. Build command: leave empty. Output directory: `.`. Install command: `npm install`.
4. In Vercel → Settings → Environment Variables, add these for Production (and Preview if you use preview deployments):

| Name | Value |
|---|---|
| `SUPABASE_URL` | Same Supabase Project URL |
| `SUPABASE_PUBLISHABLE_KEY` | Same publishable/anon key |
| `SUPABASE_STORAGE_BUCKET` | `buildwise-private` |

5. Optional MailerSend notifications: add `MAILERSEND_API_KEY`, `MAILERSEND_FROM_EMAIL` (verified sender), and optionally `MAILERSEND_FROM_NAME`.
6. Redeploy after setting variables.

**Important:** This version does not use `@supabase/server`, `SUPABASE_SECRET_KEY`, or the service-role key. The previous `MISSING_DEFAULT_SECRET_KEY` error is avoided by verifying the user's access token through Supabase Auth using the publishable/anon key and then applying the user's RLS permissions. Do not add a secret/service-role key to the browser.

## Step 3 — first test

1. Open `https://YOUR-VERCEL-DOMAIN.vercel.app/api/health`. It should return `{"ok":true,"service":"BuildWise API"}`.
2. Open `/index.html`, sign in with an existing owner account, and confirm the dashboard opens at `/index3.html`.
3. Create a test project, worker, material, task and problem. Refresh and confirm the data remains.
4. Upload a small PDF or image (maximum 20 MB). Confirm it appears in Cloud Storage and opens.
5. Sign out and confirm the dashboard returns to the login page.
6. Test a second owner account in a separate browser profile. Each account should see only its own company workspace.

## Client portal (future phase)

The client portal page and client-facing API endpoint are not included in this release. The related database structures are retained for a later implementation. For now, use owner/manager/staff accounts for the construction dashboard.

## Storage and limits

- Supabase Storage bucket: `buildwise-private` (private).
- Allowed file types: PNG, JPG/JPEG, GIF, WEBP, PDF, DOC/DOCX, XLS/XLSX and TXT.
- Maximum file size: 20 MB per file.
- Files are served with short-lived signed URLs after the API verifies company membership.
- This package does not provide unlimited free storage. Check your Supabase plan and usage dashboard.

## Troubleshooting

- **`/api/health` 404:** check that `api/index.js` exists at the repository root under `api/`, and that `vercel.json` is at the root.
- **API says Supabase environment variables are missing:** verify exact variable names and Production scope in the same Vercel project, then redeploy.
- **Login works but dashboard shows session expired:** check browser console and Vercel function logs. Confirm `SUPABASE_URL` and `SUPABASE_PUBLISHABLE_KEY` refer to the same Supabase project as `supabase-config.js`.
- **Company membership missing:** do not create a duplicate account. Check Supabase `company_members` for the authenticated user's UUID and the correct company ID.
- **Never paste passwords, publishable/secret keys, service-role keys, or MailerSend API keys into chat or commit them to GitHub.**

## Important safety / data notes

- Keep a separate backup of important data before changing production deployments.
- This package does not automatically migrate data stored only in another browser profile or another Supabase project.
- The current dashboard keeps a local display cache, but the authenticated Supabase workspace is the shared source of truth. Browser local storage is not a backup.
- Enable Supabase backups appropriate to your plan and periodically export important documents.
- The app is a starter application, not a formal security certification. Test tenant isolation with separate accounts before inviting clients or uploading sensitive documents.
