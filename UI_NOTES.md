# Paperchase UI audit

Audit scope: the existing server-rendered EJS views, shared header/footer, stylesheet, and route-backed states. The app has no separate requests index, custom 404 template, or shared flash-message component.

## Page and partial inventory

| Page / partial | Current state | Top visual problems |
|---|---|---|
| Login (`login.ejs`) | Email/password form; inline invalid-login message | Inputs rely on placeholders instead of visible labels; error styling is an unstructured red paragraph; no demo-credential hint or dismissible help. |
| Dashboard (`dashboard.ejs`) | Active requests, two counts, recent activity | Only two stat cards and no awaiting-documents/complete summary; repeated generic cards do not establish priority or due-date urgency; empty request/activity states are plain text and provide no next step. |
| Request detail — matrix (`request.ejs`, `#matrix`) | Client-by-document table with inline download/review forms | Wide matrix becomes difficult to scan on small screens; every cell repeats large controls instead of compact status affordances; no filtering/search, sticky identity column, or clear empty state. |
| Request detail — clients (`request.ejs`, `#clients`) | Add-client form and table with three actions per row | Form and table hierarchy are weak; row actions crowd the table and wrap poorly on mobile; no per-client document progress or last-reminded context. |
| Request detail — documents (`request.ejs`, `#documents`) | Add form and document list/table | Add controls are mixed into a dense form; required state is plain text rather than a clear chip/toggle; rows have little hierarchy and no empty state. |
| Request detail — schedule (`request.ejs`, `#schedule`) | One full form card per schedule step | Repeated cards are visually heavy; offset, fire date, subject, body, and enabled state lack a timeline hierarchy; no preview or helpful empty state. |
| Request detail — activity (`request.ejs`, `#activity`) | Raw event names and timestamps | Event types are technical and visually indistinguishable; timestamp hierarchy is weak; no icon treatment or empty state. |
| Outbox (`outbox.ejs`) | Table with recipient, subject, status, date, truncated body | No empty state; preview truncation cannot be expanded; raw timestamps and inconsistent status labels reduce scanability. |
| MCP connection (`mcp-info.ejs`) | URL field, copy and regenerate controls, numbered list | Setup instructions are a plain list rather than a guided sequence; URL and copy action have little visual emphasis; token regeneration has no confirmation or warning hierarchy. |
| Settings (`settings.ejs`) | Firm name, reply-to, and demo time travel | Firm details and demo-only controls are not clearly grouped; time-travel actions lack a prominent demo warning; controls have inconsistent spacing and little explanatory context. |
| Client upload (`upload.ejs`) | Public upload form per requested document | Mobile controls and file inputs are small; no overall completion progress or clearly visible required state; rejected reasons and completion state have limited visual emphasis. |
| Shared header (`partials/header.ejs`) | Dark sidebar, basic links, simulated-date banner | Navigation has no icons, active state, firm/user identity, or mobile menu; at narrow widths it becomes a crowded horizontal nav; simulated-date banner is visually detached from the content shell. |
| Shared footer (`partials/footer.ejs`) | Closes the main content and shell | No shared page footer or contextual support/contact treatment; layout responsibility is implicit; no shared location for client-side scripts or page metadata. |
| Empty states | Dashboard has plain “No active requests”; other lists render empty tables/containers | Empty states are inconsistent or absent on activity, clients, documents, schedule, and Outbox; no empty state explains what the user can do next. |
| Error states | Invalid login inline text; route errors are plain Express responses | No consistent branded error treatment; 404/file-missing and invalid-form responses have no recovery action; success/error feedback is not presented consistently. |

## Cross-cutting findings

- `public/styles.css` is a compact, single-line stylesheet with malformed/incomplete declarations and many inline styles in templates.
- Typography, spacing, focus states, buttons, form controls, badges, and responsive behavior are not defined consistently.
- Request navigation currently uses anchor links that scroll to sections; the interface has no true tab behavior.
- Current route form field names, action URLs, and hidden CSRF inputs are part of the working behavior and must remain unchanged during the visual refactor.
- Existing backend-provided data does not include some requested UI metrics (for example escalated count, per-client progress, or actual relative timestamps). The redesign must derive what is safe from rendered data or avoid claiming unavailable data.

## Before / after summary

- **Login:** Replaced placeholder-led fields and plain error text with labeled inputs, a centered branded card, a visible error treatment, and a dismissible demo-credentials hint.
- **Dashboard:** Added the four collection summary cards, prioritized request cards with due-date urgency and progress, recent activity, and clearer empty states.
- **Request detail:** Added a request summary and draft guidance, accessible tabs, a filterable sticky matrix, client progress/actions, document and schedule sections, activity history, and review/preview dialogs.
- **Outbox and MCP connection:** Reworked the outbox into a responsive table with a full-message preview; presented connector setup as steps with copy actions and a token-regeneration confirmation.
- **Settings and client upload:** Grouped firm/email/demo settings; made upload cards, required/rejected states, progress, and mobile actions easier to scan and use.
- **Shared UI and polish:** Added the responsive navigation shell, design tokens and reusable components in one stylesheet, keyboard/focus behavior, human-readable activity labels, page-specific titles, and a favicon. Removed obsolete CSS selectors and template inline styles.

## Validation checklist

- [x] Opened login, dashboard, request detail, Outbox, MCP connection, and Settings at 360px, 768px, and 1280px; all rendered without horizontal page overflow.
- [x] Uploaded PDF and PNG files from the seeded client link; both submissions persisted, appeared in the request matrix, and moved the client status from `partial` to `pending` review.
- [x] Verified an `.exe` upload returns a friendly unsupported-type message and a file over 15 MB returns a friendly size message; the app remains healthy after both rejections.
- [x] Verified a public upload succeeds without a CSRF token while a firm due-date update is rejected without CSRF and succeeds with a valid token.
- [x] Rechecked dashboard, request detail, Outbox, MCP connection, and Settings after Phase 5 at all three widths; pages returned HTTP 200, titles are page-specific, and the favicon is linked.
- [x] Confirmed the favicon is served with HTTP 200 and no browser console/page errors occurred during the post-polish page sweep.
- [x] Earlier interaction checks passed for login success/error, request edits, adding a client/document/schedule step, submission rejection validation, Settings save, demo-date advance/reset, tab keyboard navigation, dialogs/Escape, matrix review, and mobile navigation.
- [ ] Custom branded 404/error page: not present; adding one would require a route change, so Express's existing error response is unchanged.
- [ ] Persistent document rename/reorder: no corresponding web route exists; the UI does not claim that these actions are saved.
- [x] Latest validation passed: `npm test` (11 tests), `npm run build`, and `npm run check:no-ai`.

Public uploads now skip session CSRF because their long random URL token authorizes access. CSRF remains enabled for firm-user forms. Upload size and file-type errors are handled with clear responses and shown in the client-page toast.

## Activity pagination and compact spacing

- Added one shared accessible pager to the dashboard activity card, request Activity tab, and full Activity page. Dashboard and request-tab paging use partial fetches with plain-link fallbacks; full-page filters remain in the page query string.
- Replaced the loose spacing variables with a six-step 4–24px scale, tightened headings, cards, buttons, fields, tables, tabs, matrix cells, and sidebar sizing, and kept mobile upload actions at 48px.
- The shell uses a 232px sidebar, a left-aligned 1280px content area at that stage, compact mobile top bar, two-line firm identity, and a slim demo-date banner with a working reset button.
- Browser smoke checks opened Dashboard, Outbox, MCP connection, Settings, Request detail, Activity, Login, and a seeded client upload page at 360px, 768px, and desktop width. No horizontal overflow or browser console errors were observed; settings save, activity filters, tabs, and time-travel advance/reset submitted successfully.

## Dashboard date, activity, and stat fixes

- Activity and email timestamps now use the simulated clock for relative labels (`just now`, minutes/hours ago, `Yesterday`, days ago, then a short full date); full date/time stays available in each timestamp tooltip.
- Escalations now create one summary activity event per scheduler run while retaining per-client `escalated_at` and `step_runs` records. The activity message includes the number of clients still missing documents.
- Dashboard stats classify active-request clients into mutually exclusive complete, awaiting, and overdue groups; each stat links to a filtered dashboard request list. Request cards are whole-card links with formatted due dates, urgency chips, progress, missing/escalated counts, and a View action.
- The Claude connection button, sidebar account block, and simulated-date banner were polished. The banner now has a human-readable date and a working “Reset to today” action.
- At +14 simulated days with a 25 Dec 2026 due date, the seeded dashboard showed 3 complete, 0 awaiting, and 9 overdue clients; one escalation summary appeared for the 9 clients. Resetting the simulated date did not duplicate the event.
- Final browser checks covered all eight views at 360px, 768px, and desktop widths with no horizontal overflow or console errors. The matrix drawer, request tabs, dashboard partial pager, outbox preview, upload controls, date editing, and time-travel actions worked.
- At 1366×768 after Part C, the stat cards were 81px high, the stat row ended at y=176px, the first request card ended at y=429px, and the activity card was 600px high. Measured document height was 820px versus 819px immediately before Part C; the earlier pre-spacing total-height baseline was not recorded.

## Requests overview, dashboard layout, and reset consistency

- The main content now fills and centers in the area beside the sidebar, with a 1440px maximum width. At 1366px and 1600px it fills the available area; at 1920px its 1440px container is centered with balanced side margins. Dashboard and Requests were checked at 1366px, 1600px, 1920px, 768px, and 360px with no document-level horizontal overflow.
- Dashboard now shows stats, the three earliest-due active requests, Needs attention with per-client reminder forms, and Recent activity. Recent activity has content-height rows, an internal scroll limit, and only the View all footer link when it has one page. Stat cards measured 80px at all checked widths.
- Added `/requests` as a separate management page with counted status tabs, title search, due/recent/progress sorting, formatted dates, progress, actions, and 10-row pagination. The seed is idempotent and ensures 15 mixed-status sample requests in addition to the original demo collection.
- On the isolated seeded app, status/search/sort changes submitted correctly, pagination retained filters and clamped `page=999`, and no-match results showed the empty state. The browser showed 16 total requests (15 added fixtures plus the existing collection).
- At simulated +14 days, the original request showed “Needs attention,” 9 escalated clients, and 9 reminder actions. Resetting returned the request chip to Active, cleared all step runs and escalated flags, recomputed clients to 3 complete / 9 pending against the real due date, and added a `Demo clock reset` event. Automated tests cover that reset behavior and the 27-reminders/12-clients activity wording.
- Latest validation: `npm test` passed (14 tests), `npm run build` passed, and `npm run check:no-ai` passed.
- **Unfinished:** Pause is shown disabled in request actions because the existing request statuses/routes have no paused state; adding one would violate the no-route/no-schema behavior constraint.
