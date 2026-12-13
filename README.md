# Paperchase

Paperchase is a document collection workspace for accountants, CA firms, and consultants. Claude prepares collection plans and sends them to Paperchase over MCP; the app stores requests, hosts public upload pages, sends deterministic reminders, and maintains the audit log.

## No-AI rule

There is intentionally no AI SDK or AI HTTP integration inside the application. Claude is connected only through the MCP endpoint. Run `npm run check:no-ai` to scan source and package metadata for prohibited provider names and API key names. The check excludes dependency folders and the MCP SDK package.

## Run locally

In PowerShell:

```powershell
cd "C:\Paper Chase"
npm install
Copy-Item .env.example .env
npm run seed
npm run dev
```

Open `http://localhost:3000`. Demo login: `test@paperchase.dev` / `Test@12345`.
Keep the terminal running while you use the app. To stop it, press `Ctrl+C`.

On macOS/Linux, use `cp .env.example .env` instead of `Copy-Item`.

## What goes where

Paperchase has two kinds of email addresses:

1. **Client email addresses** are the recipients. Enter them when asking Claude to create a request, or sign in, open a request, and add each client under **Clients**.
2. **Firm reply-to/contact email** is set under **Settings > Reply-to email**. The app uses it as the destination for escalation emails and displays it in generated email text.

The sender's **From** address is not entered in the web form. Configure `EMAIL_FROM` in the server's environment, together with a `RESEND_API_KEY`, to send through Resend. Use a sender address allowed by your Resend account. Without a Resend key, messages are saved to the app's **Outbox** and are not emailed.

Note: the current Resend integration sets the `From` address, but does not set a separate email `Reply-To` header. The Settings address is included as reply/contact text and receives firm escalations.

### Creating and editing requests

You can create requests in Paperchase or have Claude create one over MCP:

- **Create manually:** open **New request** from the Requests page. Follow the five steps to enter request details, choose documents, select or add clients, write the first email, and set reminders. Your progress is saved as a draft between steps.
- **Edit an existing request:** open it from the dashboard or Requests list. Use **Edit details** to change the title, description, due date, internal note, start date, and escalation recipients.
- **Manage clients:** the sidebar's **Clients** page stores reusable client records. Import a CSV or paste rows, review and correct the preview, and then add them to a request. From a request's Clients tab, copy an upload link, send a reminder, mark a client complete, or remove them. If uploads exist, removal keeps the client's submission history.
- **Manage documents:** the request's Documents tab supports add, edit, reorder, required/optional, and removal. A document with uploads cannot be deleted; mark it optional to preserve the files and review history.
- **Reusable wording:** use **Email templates** to save and edit messages and document lists. In a request wizard, select a template, choose a tone preset, insert placeholders, and preview the rendered first email for a client before activating.
- **Schedule:** each reminder can be anchored to activation or the due date and can repeat. The wizard shows the fire date and warns about past or unusually late dates. Escalations are sent as a digest to the configured addresses.
- **Delivery:** queued messages appear in **Outbox**. With Resend configured, successful messages are sent; otherwise the local Outbox is useful for reviewing generated email without delivery.

An uploaded document is initially pending review. On the request page, download it and select **Accept** or **Reject**. A rejected document remains outstanding; the client can use the same upload link to submit a replacement.

## Public URLs: localhost versus Claude

`APP_BASE_URL` is used to build the MCP connector URL, client upload links, and review links. Its local default is `http://localhost:3000`. **Localhost only points to the computer running the app**; Claude's hosted service and your clients cannot reach it.

To connect Claude or share client links:

1. Deploy Paperchase to a host with a public HTTPS address (the repository includes a Dockerfile and Railway configuration).
2. In that host's environment variables, set `APP_BASE_URL` to the exact public base URL, for example `https://your-app.example.com` (no trailing slash).
3. Configure persistent storage and the other environment variables described below, then restart/redeploy the app.
4. Sign in at the public address. Open **MCP Connector** and copy the URL shown there. It should begin with your public domain, not `localhost`.
5. Add that URL in Claude under **Settings > Connectors > Add custom connector**. Copy client upload links from each request only after `APP_BASE_URL` is correct.

Changing `APP_BASE_URL` does not expose a locally running app to the internet; the app must actually be deployed or reachable through a secure public HTTPS tunnel. A temporary tunnel can be useful for development, but its URL may change and the local app must stay running.

The MCP URL contains a secret firm token. Treat it like a password; use **Regenerate token** on the MCP Connector page if it is exposed. Regenerating it invalidates the previous connector URL.

## Environment variables

- `PORT`: HTTP port (default `3000`)
- `APP_BASE_URL`: public application URL used in generated links; defaults to `http://localhost:3000`
- `SESSION_SECRET`: session signing secret; replace the example value for deployment
- `DB_PATH`: SQLite file path (default `./data/app.db`)
- `UPLOAD_DIR`: uploaded file directory (default `./data/uploads`)
- `RESEND_API_KEY`: optional Resend API key; without it, emails stay in the Outbox
- `EMAIL_FROM`: sender identity used for Resend, for example `Paperchase <paperchase@your-domain.com>`

## Step-by-step user workflow

1. **Create a request.** Choose **New request** for a guided manual workflow, or ask Claude to create a draft through MCP. Enter a due date, documents, and client names/email addresses.
2. **Review the setup.** Edit the title and due date, select clients, set the first email and schedule, and preview it. Save a draft to return later, or activate when everything is ready.
3. **Start collection.** Activate immediately or set a future start date. The scheduler checks active requests every minute and queues the first email and any due reminders for clients who still owe required documents.
4. **Share upload links.** Copy a client's private link from the request's Clients tab. Links for external clients must use your public domain rather than `localhost`.
5. **Collect and review files.** Clients upload without logging in. The firm downloads each file, then accepts or rejects it; rejected files remain outstanding until replaced and accepted.
6. **Monitor progress.** The dashboard highlights urgent requests and clients needing attention. Use the Requests page for search, status filters, sorting, and pagination; **Outbox** shows generated email and **Activity** records important actions.

## MCP setup and example prompts

1. Deploy the app and set the public `APP_BASE_URL` as described above.
2. Sign in to the deployed app and open **MCP Connector**.
3. Copy the complete URL shown. It has the form `https://your-domain/mcp/<firm-token>`.
4. In Claude, open **Settings > Connectors > Add custom connector**, paste the URL, and save it.
5. Ask Claude to create a **draft**. Review it in Paperchase and activate it only when it is correct.

Example prompt:

> Create a draft collection request titled "GST Q3 documents", due 2026-12-20, for these clients: [names and email addresses]. Request [document names]. Schedule a friendly reminder 7 days before the due date, a final notice 1 day before, and an escalation to the firm on the due date. Use these exact subject lines and messages: [provide wording].

The app validates and stores the request; it does not write email copy on its own. Tell Claude what tone and wording you want, or edit the subject/body in **Schedule** afterward. Other MCP requests can ask, for example, "Who is still missing documents for request 1?"

## Email delivery setup

To send real email, configure these in the deployed app's environment settings:

```text
RESEND_API_KEY=<your Resend API key>
EMAIL_FROM=Paperchase <paperchase@your-domain.com>
```

Use an address permitted by your Resend account, then restart/redeploy the app. Keep the key private; do not put it in source code or share it with Claude. Configure **Settings > Reply-to email** separately for the firm's contact/escalation address. If `RESEND_API_KEY` is blank, use **Outbox** to inspect queued messages during local testing.

## Local demo and tests

The seeded demo contains an active GST request with 12 clients and sample status data. To test real file upload/download, upload a new file; seeded submission paths are demonstration records, not real files.

Use **Settings > Demo time travel** to move the app's simulated date forward and run the scheduler immediately. This is for testing only; reset the simulated date when finished.

```powershell
npm test
npm run build
npm run check:no-ai
```

Other commands:

```powershell
npm run dev       # Start development server with reload
npm run start     # Start compiled production server (after npm run build)
npm run seed      # Add demo data if it has not already been seeded
npm run reset     # DESTRUCTIVE: deletes the local database and uploaded files
```

## Deployment

Deploy using the included Dockerfile or `railway.json`. Configure `APP_BASE_URL`, `SESSION_SECRET`, and any email settings in the hosting provider. Mount persistent storage for both SQLite and uploads. For example, mount `/data`, then set `DB_PATH=/data/app.db` and `UPLOAD_DIR=/data/uploads`. The volume must persist across deploys and restarts.
