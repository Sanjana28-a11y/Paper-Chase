import { Router } from "express";
import { z } from "zod";
import { db } from "./db.js";
import { addDays, daysLeft, escapeHtml, formatDate, now, todayString, uploadToken } from "./helpers.js";
import { clientInputSchema, parseClientImport } from "./client-import.js";
import { findClientByEmail, getClientPickerItems, getClients } from "./client-directory.js";
import { calculateFireDate, invalidPlaceholders, isoDateSchema, scheduleStepSchema, wizardReadiness } from "./schedule.js";
import { missingRequired, refreshStatuses, runScheduler } from "./scheduler.js";
import { queueEmail } from "./email.js";

const router = Router();
const emailKindSchema = z.enum(["initial_request", "reminder", "final_notice", "thank_you", "escalate_to_firm"]);
const docItemSchema = z.object({
  name: z.string().trim().min(1).max(160),
  description: z.string().trim().max(500).optional().default(""),
  required: z.enum(["on", "off"]).default("on")
});
const wizardDetailsSchema = z.object({
  title: z.string().trim().min(1).max(160),
  description: z.string().trim().max(2000).optional().default(""),
  internal_note: z.string().trim().max(2000).optional().default(""),
  due_date: isoDateSchema,
  start_mode: z.enum(["activate", "scheduled"]),
  start_date: z.union([z.literal(""), isoDateSchema]).optional().default("")
});

router.use((req: any, res: any, next: any) => {
  const protectedPath = req.path === "/clients" || req.path.startsWith("/clients/")
    || req.path === "/templates" || req.path.startsWith("/templates/")
    || req.path === "/requests/new" || req.path.startsWith("/requests/new/")
    || /^\/requests\/\d+\/(?:wizard\/|preview-email$|test-email$|initial-email$|message$|schedule\/|documents\/)/.test(req.path);
  if (!protectedPath) return next();
  if (!req.session.user) return res.redirect("/login");
  next();
});

function firmId(req: any) {
  return Number(req.session.user.firmId);
}

function logEvent(fid: number, type: string, detail: unknown, requestId: number | null = null, requestClientId: number | null = null) {
  db.prepare("INSERT INTO events(firm_id,request_id,request_client_id,type,detail_json,created_at) VALUES (?,?,?,?,?,?)")
    .run(fid, requestId, requestClientId, type, JSON.stringify(detail), now(db).toISOString());
}

function pageNumber(value: unknown) {
  const parsed = z.coerce.number().int().min(1).safeParse(value);
  return parsed.success ? parsed.data : 1;
}

function clientPage(req: any, res: any, extra: Record<string, unknown> = {}) {
  const query = z.object({
    search: z.string().trim().max(120).optional().default(""),
    sort: z.enum(["name", "company", "last_reminded"]).optional().default("name")
  }).safeParse(req.query);
  const search = query.success ? query.data.search : "";
  const sort = query.success ? query.data.sort : "name";
  const clientPageData = getClients({ firmId: firmId(req), search, sort, page: pageNumber(req.query.page), pageSize: 15 });
  const activeRequests = db.prepare("SELECT id,title,status FROM requests WHERE firm_id=? AND status IN ('active','draft') ORDER BY created_at DESC")
    .all(firmId(req)) as Array<{id:number;title:string;status:string}>;
  const currentEditId = z.coerce.number().int().positive().safeParse(req.query.edit);
  const editClient = currentEditId.success
    ? db.prepare("SELECT * FROM clients WHERE id=? AND firm_id=? AND deleted_at IS NULL").get(currentEditId.data, firmId(req))
    : null;
  res.render("clients", {
    pageTitle: "Clients | Paperchase", firm: db.prepare("SELECT * FROM firms WHERE id=?").get(firmId(req)),
    clientPage: clientPageData, search, sort, activeRequests, editClient,
    added: req.query.added, updated: req.query.updated, archived: req.query.archived, imported: req.query.imported,
    formError: null, formValues: null, duplicateClient: null, importRows: null, importError: null,
    importFormat: "paste", importSource: "",
    ...extra
  });
}

router.get("/clients", (req: any, res: any) => clientPage(req, res));

router.post("/clients/new", (req: any, res: any) => {
  const parsed = clientInputSchema.safeParse(req.body);
  if (!parsed.success) return clientPage(req, res, { formError: parsed.error.issues[0]?.message || "Check the client details.", formValues: req.body });
  const existing = findClientByEmail(firmId(req), parsed.data.email);
  if (existing) return clientPage(req, res, {
    formError: existing.deleted_at ? "This email belongs to an archived client. Contact support to restore the record." : "A client with this email already exists.",
    duplicateClient: existing, formValues: req.body
  });
  db.prepare("INSERT INTO clients(firm_id,name,email,phone,company,notes) VALUES (?,?,?,?,?,?)")
    .run(firmId(req), parsed.data.name, parsed.data.email, parsed.data.phone || null, parsed.data.company || null, parsed.data.notes || null);
  logEvent(firmId(req), "client_created", { email: parsed.data.email });
  res.redirect("/clients?added=1");
});

router.post("/clients/:id/update", (req: any, res: any) => {
  const id = z.coerce.number().int().positive().safeParse(req.params.id);
  if (!id.success) return res.status(404).send("Client not found");
  const client = db.prepare("SELECT id FROM clients WHERE id=? AND firm_id=? AND deleted_at IS NULL").get(id.data, firmId(req));
  if (!client) return res.status(404).send("Client not found");
  const parsed = clientInputSchema.safeParse(req.body);
  if (!parsed.success) return clientPage(req, res, { formError: parsed.error.issues[0]?.message || "Check the client details.", formValues: req.body, editClient: { ...req.body, id: id.data } });
  const duplicate = findClientByEmail(firmId(req), parsed.data.email);
  if (duplicate && duplicate.id !== id.data) {
    return clientPage(req, res, { formError: "Another client already uses this email address.", formValues: req.body, editClient: { ...req.body, id: id.data } });
  }
  db.prepare("UPDATE clients SET name=?,email=?,phone=?,company=?,notes=? WHERE id=? AND firm_id=?")
    .run(parsed.data.name, parsed.data.email, parsed.data.phone || null, parsed.data.company || null, parsed.data.notes || null, id.data, firmId(req));
  logEvent(firmId(req), "client_updated", { email: parsed.data.email });
  res.redirect("/clients?updated=1");
});

router.post("/clients/:id/archive", (req: any, res: any) => {
  const parsedId = z.coerce.number().int().positive().safeParse(req.params.id);
  const confirmed = z.literal("yes").safeParse(req.body.confirmed);
  if (!parsedId.success) return res.status(404).send("Client not found");
  const client = db.prepare("SELECT * FROM clients WHERE id=? AND firm_id=? AND deleted_at IS NULL").get(parsedId.data, firmId(req)) as any;
  if (!client) return res.status(404).send("Client not found");
  if (!confirmed.success) return res.status(400).send("Confirm before archiving this client.");
  db.prepare("UPDATE clients SET deleted_at=? WHERE id=? AND firm_id=?").run(now(db).toISOString(), parsedId.data, firmId(req));
  logEvent(firmId(req), "client_archived", { email: client.email });
  res.redirect("/clients?archived=1");
});

router.post("/clients/:id/add-to-request", (req: any, res: any) => {
  const parsed = z.object({ request_id: z.coerce.number().int().positive(), send_first_email: z.enum(["yes","no"]).optional() }).safeParse(req.body);
  if (!parsed.success) return res.status(400).send("Choose a request.");
  const client = db.prepare("SELECT * FROM clients WHERE id=? AND firm_id=? AND deleted_at IS NULL").get(req.params.id, firmId(req)) as any;
  const request = db.prepare("SELECT * FROM requests WHERE id=? AND firm_id=? AND status IN ('draft','active')")
    .get(parsed.data.request_id, firmId(req)) as any;
  if (!client || !request) return res.status(404).send("Client or request not found.");
  const result = db.prepare(`INSERT OR IGNORE INTO request_clients(request_id,client_id,upload_token,status)
    VALUES (?,?,?,'pending')`).run(request.id, client.id, uploadToken());
  const membership = db.prepare("SELECT id,removed_at FROM request_clients WHERE request_id=? AND client_id=?")
    .get(request.id, client.id) as {id:number;removed_at:string|null};
  if (membership.removed_at) db.prepare("UPDATE request_clients SET removed_at=NULL WHERE id=?").run(membership.id);
  if (result.changes || membership.removed_at) {
    logEvent(firmId(req), "client_added", { email: client.email }, request.id);
    if (request.status === "active") {
      const initialStep = db.prepare("SELECT id FROM schedule_steps WHERE request_id=? AND kind='initial_request' ORDER BY step_order LIMIT 1").get(request.id) as {id:number}|undefined;
      if (initialStep && req.body.send_first_email === "yes") runScheduler();
      else if (initialStep) {
        db.prepare(`INSERT OR IGNORE INTO schedule_run_instances(schedule_step_id,request_client_id,run_index,run_at,result)
          VALUES (?,?,0,?,'skipped')`).run(initialStep.id, membership.id, now(db).toISOString());
      }
    }
  }
  res.redirect(`/requests/${request.id}?tab=clients`);
});

router.post("/clients/import/preview", (req: any, res: any) => {
  const parsed = z.object({
    source: z.string().max(500000),
    format: z.enum(["paste", "csv"])
  }).safeParse(req.body);
  if (!parsed.success) return clientPage(req, res, { importError: "Paste client rows or choose a CSV file first." });
  try {
    const rows = parseClientImport(parsed.data.source, parsed.data.format).map((row) => {
      if (row.error) return row;
      const existing = findClientByEmail(firmId(req), row.email);
      return existing ? { ...row, error: existing.deleted_at ? "This email is archived." : "This email already exists." } : row;
    });
    clientPage(req, res, { importRows: rows, importSource: parsed.data.source, importFormat: parsed.data.format });
  } catch (error) {
    if (error instanceof Error) return clientPage(req, res, { importError: error.message, importSource: parsed.data.source, importFormat: parsed.data.format });
    throw error;
  }
});

router.post("/clients/import", (req: any, res: any) => {
  const sourceRows = req.body.rows;
  const rows = Array.isArray(sourceRows) ? sourceRows : sourceRows ? Object.values(sourceRows) : [];
  const valid: Array<z.infer<typeof clientInputSchema>> = [];
  const errors: string[] = [];
  for (const [index, raw] of rows.entries()) {
    const row = raw as Record<string, unknown>;
    if (row.skip === "yes") continue;
    const parsed = clientInputSchema.safeParse(row);
    if (!parsed.success) {
      errors.push(`Row ${index + 1}: ${parsed.error.issues[0]?.message || "Check the row."}`);
      continue;
    }
    if (findClientByEmail(firmId(req), parsed.data.email) || valid.some((item) => item.email === parsed.data.email)) {
      errors.push(`Row ${index + 1}: ${parsed.data.email} already exists or is repeated.`);
      continue;
    }
    valid.push(parsed.data);
  }
  if (errors.length) {
    const importRows = rows.map((raw: any, index: number) => ({
      name: String(raw?.name || ""), email: String(raw?.email || ""), phone: String(raw?.phone || ""),
      company: String(raw?.company || ""), notes: "", rowNumber: index + 1, error: errors.find((message) => message.startsWith(`Row ${index + 1}:`)) || null
    }));
    return clientPage(req, res, { importRows, importError: "Fix or remove the highlighted rows, then import again." });
  }
  const addClient = db.prepare("INSERT INTO clients(firm_id,name,email,phone,company,notes) VALUES (?,?,?,?,?,?)");
  const insertMany = db.transaction((items: typeof valid) => {
    for (const item of items) addClient.run(firmId(req), item.name, item.email, item.phone || null, item.company || null, null);
  });
  insertMany(valid);
  logEvent(firmId(req), "clients_imported", { count: valid.length });
  res.redirect(`/clients?imported=${valid.length}`);
});

router.get("/templates", (req: any, res: any) => {
  const fid = firmId(req);
  const emailTemplates = db.prepare("SELECT * FROM email_templates WHERE firm_id=? ORDER BY kind,name COLLATE NOCASE").all(fid) as any[];
  const documentTemplates = db.prepare("SELECT * FROM document_templates WHERE firm_id=? ORDER BY name COLLATE NOCASE").all(fid) as any[];
  const editingEmail = z.coerce.number().int().positive().safeParse(req.query.edit_email);
  const editingDocuments = z.coerce.number().int().positive().safeParse(req.query.edit_documents);
  res.render("templates", {
    pageTitle: "Email templates | Paperchase", firm: db.prepare("SELECT * FROM firms WHERE id=?").get(fid),
    emailTemplates, documentTemplates, error: req.query.error, saved: req.query.saved,
    editEmail: editingEmail.success ? emailTemplates.find((item) => item.id === editingEmail.data) : null,
    editDocuments: editingDocuments.success ? documentTemplates.find((item) => item.id === editingDocuments.data) : null,
    emailKinds: [
      { value: "initial_request", label: "First request" }, { value: "reminder", label: "Reminder" },
      { value: "final_notice", label: "Final notice" }, { value: "thank_you", label: "Thank you" },
      { value: "escalate_to_firm", label: "Escalation digest" }
    ]
  });
});

router.post("/templates/email/save", (req: any, res: any) => {
  const parsed = z.object({
    id: z.coerce.number().int().positive().optional(),
    name: z.string().trim().min(1).max(120), kind: emailKindSchema,
    subject: z.string().trim().min(1).max(300), body: z.string().trim().min(1).max(10000)
  }).safeParse(req.body);
  if (!parsed.success) return res.redirect("/templates?error=email");
  const duplicate = db.prepare(`SELECT id FROM email_templates WHERE firm_id=? AND kind=? AND name=?
    AND (? IS NULL OR id<>?)`).get(firmId(req), parsed.data.kind, parsed.data.name, parsed.data.id || null, parsed.data.id || null);
  if (duplicate) return res.redirect("/templates?error=email");
  if (parsed.data.id) {
    const updated = db.prepare("UPDATE email_templates SET name=?,kind=?,subject=?,body=? WHERE id=? AND firm_id=?")
      .run(parsed.data.name, parsed.data.kind, parsed.data.subject, parsed.data.body, parsed.data.id, firmId(req));
    if (!updated.changes) return res.status(404).send("Template not found");
  } else {
    db.prepare("INSERT INTO email_templates(firm_id,name,kind,subject,body,created_at) VALUES (?,?,?,?,?,?)")
      .run(firmId(req), parsed.data.name, parsed.data.kind, parsed.data.subject, parsed.data.body, now(db).toISOString());
  }
  res.redirect("/templates?saved=email");
});

router.post("/templates/email/:id/duplicate", (req: any, res: any) => {
  const source = db.prepare("SELECT * FROM email_templates WHERE id=? AND firm_id=?").get(req.params.id, firmId(req)) as any;
  if (!source) return res.status(404).send("Template not found");
  const baseName = `${source.name} copy`;
  let name = baseName;
  let suffix = 2;
  while (db.prepare("SELECT 1 FROM email_templates WHERE firm_id=? AND kind=? AND name=?").get(firmId(req), source.kind, name)) {
    name = `${baseName} ${suffix}`;
    suffix += 1;
  }
  db.prepare("INSERT INTO email_templates(firm_id,name,kind,subject,body,created_at) VALUES (?,?,?,?,?,?)")
    .run(firmId(req), name, source.kind, source.subject, source.body, now(db).toISOString());
  res.redirect("/templates");
});

router.post("/templates/email/:id/delete", (req: any, res: any) => {
  db.prepare("DELETE FROM email_templates WHERE id=? AND firm_id=?").run(req.params.id, firmId(req));
  res.redirect("/templates");
});

router.post("/templates/documents/save", (req: any, res: any) => {
  const parsed = z.object({
    id: z.coerce.number().int().positive().optional(),
    name: z.string().trim().min(1).max(120),
    items: z.string().max(10000)
  }).safeParse(req.body);
  if (!parsed.success) return res.redirect("/templates?error=documents");
  const items = parsed.data.items.split(/\r?\n/).map((item) => item.trim()).filter(Boolean);
  const validatedItems = z.array(z.string().min(1).max(160)).min(1).max(100).safeParse(items);
  if (!validatedItems.success) return res.redirect("/templates?error=documents");
  const duplicate = db.prepare(`SELECT id FROM document_templates WHERE firm_id=? AND name=?
    AND (? IS NULL OR id<>?)`).get(firmId(req), parsed.data.name, parsed.data.id || null, parsed.data.id || null);
  if (duplicate) return res.redirect("/templates?error=documents");
  if (parsed.data.id) {
    const updated = db.prepare("UPDATE document_templates SET name=?,items_json=? WHERE id=? AND firm_id=?")
      .run(parsed.data.name, JSON.stringify(validatedItems.data), parsed.data.id, firmId(req));
    if (!updated.changes) return res.status(404).send("Template not found");
  } else {
    db.prepare("INSERT INTO document_templates(firm_id,name,items_json,created_at) VALUES (?,?,?,?)")
      .run(firmId(req), parsed.data.name, JSON.stringify(validatedItems.data), now(db).toISOString());
  }
  res.redirect("/templates?saved=documents");
});

router.post("/templates/documents/:id/duplicate", (req: any, res: any) => {
  const source = db.prepare("SELECT * FROM document_templates WHERE id=? AND firm_id=?").get(req.params.id, firmId(req)) as any;
  if (!source) return res.status(404).send("Template not found");
  const baseName = `${source.name} copy`;
  let name = baseName;
  let suffix = 2;
  while (db.prepare("SELECT 1 FROM document_templates WHERE firm_id=? AND name=?").get(firmId(req), name)) {
    name = `${baseName} ${suffix}`;
    suffix += 1;
  }
  db.prepare("INSERT INTO document_templates(firm_id,name,items_json,created_at) VALUES (?,?,?,?)")
    .run(firmId(req), name, source.items_json, now(db).toISOString());
  res.redirect("/templates");
});

router.post("/templates/documents/:id/delete", (req: any, res: any) => {
  db.prepare("DELETE FROM document_templates WHERE id=? AND firm_id=?").run(req.params.id, firmId(req));
  res.redirect("/templates");
});

function getWizardViewModel(req: any, requestId: number | null, step: number, overrides: Record<string, unknown> = {}) {
  const fid = firmId(req);
  const request = requestId
    ? db.prepare("SELECT * FROM requests WHERE id=? AND firm_id=? AND status='draft'").get(requestId, fid) as any
    : null;
  if (requestId && !request) return null;
  const documents = request
    ? db.prepare("SELECT * FROM request_documents WHERE request_id=? ORDER BY position,id").all(request.id) as any[]
    : [];
  const clients = request
    ? db.prepare(`SELECT rc.id AS request_client_id,rc.upload_token,c.* FROM request_clients rc
      JOIN clients c ON c.id=rc.client_id WHERE rc.request_id=? AND rc.removed_at IS NULL AND c.deleted_at IS NULL ORDER BY c.name COLLATE NOCASE`).all(request.id) as any[]
    : [];
  const schedule = request
    ? db.prepare("SELECT * FROM schedule_steps WHERE request_id=? ORDER BY step_order,id").all(request.id) as any[]
    : [];
  const activationBase = request?.start_mode === "scheduled" && request.start_date
    ? `${request.start_date}T00:00:00.000Z`
    : now(db).toISOString();
  const initialEmail = schedule.find((item) => item.kind === "initial_request") || {
    subject: "Documents needed by {{due_date}}",
    body: "Hi {{client_name}},\n\nPlease upload the documents requested by {{due_date}}:\n\n{{missing_list}}\n\nSecure upload link: {{upload_link}}\n\nThank you,\n{{firm_name}}"
  };
  const reminders = schedule.filter((item) => item.kind !== "initial_request").map((item) => ({
    ...item,
    anchor: item.anchor || "due_date",
    fireDate: calculateFireDate(request.due_date, activationBase, item.anchor || "due_date", Number(item.offset_days_from_due))
  }));
  const documentTemplates = db.prepare("SELECT id,name,items_json FROM document_templates WHERE firm_id=? ORDER BY name COLLATE NOCASE")
    .all(fid).map((item: any) => ({ ...item, items: JSON.parse(item.items_json) }));
  const emailTemplates = db.prepare("SELECT id,name,kind,subject,body FROM email_templates WHERE firm_id=? ORDER BY name COLLATE NOCASE").all(fid);
  const emailBodies = [{ subject: initialEmail.subject, body: initialEmail.body }, ...reminders.map((item) => ({ subject: item.subject, body: item.body }))];
  const readiness = wizardReadiness({ documents, clientCount: clients.length, emails: emailBodies });
  const invalid = invalidPlaceholders(...emailBodies.flatMap((item) => [item.subject, item.body]));
  return {
    pageTitle: step === 1 ? "New request | Paperchase" : "Build your request | Paperchase",
    firm: db.prepare("SELECT * FROM firms WHERE id=?").get(fid),
    request, requestId: request?.id || null, step, documents, clients, schedule: reminders,
    initialEmail, readiness, invalidPlaceholders: invalid,
    clientOptions: getClientPickerItems(fid),
    documentTemplates, emailTemplates,
    today: todayString(db), tomorrow: addDays(todayString(db), 1), activationBase,
    dueDateLabel: request?.due_date ? formatDate(request.due_date) : "",
    ...overrides
  };
}

function renderWizard(req: any, res: any, requestId: number | null, step: number, overrides: Record<string, unknown> = {}) {
  const model = getWizardViewModel(req, requestId, step, overrides);
  if (!model) return res.status(404).send("Draft request not found");
  res.render("wizard", { ...model, test: req.query.test });
}

router.get("/requests/new", (req: any, res: any) => {
  const parsedId = z.coerce.number().int().positive().safeParse(req.query.request_id);
  const step = Math.min(5, Math.max(1, pageNumber(req.query.step)));
  if (!parsedId.success && step !== 1) return res.redirect("/requests/new");
  renderWizard(req, res, parsedId.success ? parsedId.data : null, step);
});

router.post("/requests/new/details", (req: any, res: any) => {
  const requestId = z.coerce.number().int().positive().safeParse(req.body.request_id);
  const parsed = wizardDetailsSchema.safeParse(req.body);
  if (!parsed.success) {
    const formValues = { ...req.body, due_date: req.body.due_date || "", start_mode: req.body.start_mode || "activate" };
    return renderWizard(req, res, requestId.success ? requestId.data : null, 1, {
      errors: [parsed.error.issues[0]?.message || "Check the request details."], formValues
    });
  }
  const data = parsed.data;
  const errors: string[] = [];
  if (data.due_date <= todayString(db)) errors.push("Choose a due date in the future.");
  if (data.start_mode === "scheduled" && (!/^\d{4}-\d{2}-\d{2}$/.test(data.start_date) || data.start_date <= todayString(db))) {
    errors.push("Choose a scheduled start date in the future.");
  }
  if (errors.length) {
    const formValues = { ...req.body, due_date: req.body.due_date || "", start_mode: req.body.start_mode || "activate" };
    return renderWizard(req, res, requestId.success ? requestId.data : null, 1, { errors, formValues });
  }
  let id: number;
  if (requestId.success) {
    const existing = db.prepare("SELECT id FROM requests WHERE id=? AND firm_id=? AND status='draft'").get(requestId.data, firmId(req));
    if (!existing) return res.status(404).send("Draft request not found");
    db.prepare(`UPDATE requests SET title=?,description=?,internal_note=?,due_date=?,start_mode=?,start_date=? WHERE id=?`)
      .run(data.title, data.description || null, data.internal_note || null, data.due_date, data.start_mode,
        data.start_mode === "scheduled" ? data.start_date : null, requestId.data);
    id = requestId.data;
  } else {
    const result = db.prepare(`INSERT INTO requests(firm_id,title,description,internal_note,due_date,status,created_at,start_mode,start_date)
      VALUES (?,?,?,?,?,'draft',?,?,?)`).run(firmId(req), data.title, data.description || null, data.internal_note || null,
        data.due_date, now(db).toISOString(), data.start_mode, data.start_mode === "scheduled" ? data.start_date : null);
    id = Number(result.lastInsertRowid);
    logEvent(firmId(req), "request_created", { source: "web" }, id);
  }
  res.redirect(`/requests/new?request_id=${id}&step=2`);
});

function postedArray(value: unknown): any[] {
  if (Array.isArray(value)) return value;
  if (value && typeof value === "object") {
    const record = value as Record<string, unknown>;
    if (Object.keys(record).every((key) => /^\d+$/.test(key))) return Object.values(record);
  }
  return value === undefined || value === null || value === "" ? [] : [value];
}

function draftRequest(req: any, requestId: unknown) {
  const parsedId = z.coerce.number().int().positive().safeParse(requestId);
  if (!parsedId.success) return null;
  return db.prepare("SELECT * FROM requests WHERE id=? AND firm_id=? AND status='draft'")
    .get(parsedId.data, firmId(req)) as any;
}

router.post("/requests/:id/wizard/2", (req: any, res: any) => {
  const request = draftRequest(req, req.params.id);
  if (!request) return res.status(404).send("Draft request not found");
  const postedDocuments = postedArray(req.body.documents);
  const parsedDocuments = z.array(docItemSchema).max(100).safeParse(postedDocuments);
  if (!parsedDocuments.success) return renderWizard(req, res, request.id, 2, { errors: [parsedDocuments.error.issues[0]?.message || "Check the document list."], formDocuments: postedDocuments });
  const documents = parsedDocuments.data.filter((item) => item.name);
  const saveTemplate = req.body.intent === "save-template";
  if (saveTemplate && documents.length === 0) {
    return renderWizard(req, res, request.id, 2, { errors: ["Add at least one document before saving a list as a template."], formDocuments: postedDocuments });
  }
  const templateName = z.string().trim().min(1).max(120).safeParse(req.body.template_name);
  if (saveTemplate && !templateName.success) {
    return renderWizard(req, res, request.id, 2, { errors: ["Enter a name to save this document list as a template."], formDocuments: documents });
  }
  if (saveTemplate && db.prepare("SELECT 1 FROM document_templates WHERE firm_id=? AND name=?")
    .get(firmId(req), templateName.data)) {
    return renderWizard(req, res, request.id, 2, { errors: ["A document list already uses that name."], formDocuments: documents });
  }
  const persist = db.transaction(() => {
    db.prepare("DELETE FROM request_documents WHERE request_id=?").run(request.id);
    const insert = db.prepare("INSERT INTO request_documents(request_id,name,description,required,position) VALUES (?,?,?,?,?)");
    documents.forEach((item, index) => insert.run(request.id, item.name, item.description || null, item.required === "on" ? 1 : 0, index));
    if (saveTemplate) {
      db.prepare("INSERT INTO document_templates(firm_id,name,items_json,created_at) VALUES (?,?,?,?)")
        .run(firmId(req), templateName.data, JSON.stringify(documents), now(db).toISOString());
    }
  });
  persist();
  logEvent(firmId(req), "documents_updated", { count: documents.length }, request.id);
  res.redirect(`/requests/new?request_id=${request.id}&step=${saveTemplate ? 2 : req.body.intent === "back" ? 1 : 3}`);
});

router.post("/requests/:id/wizard/3", (req: any, res: any) => {
  const request = draftRequest(req, req.params.id);
  if (!request) return res.status(404).send("Draft request not found");
  const selectedIds = postedArray(req.body.selected_client_ids).map((value) => z.coerce.number().int().positive().safeParse(value))
    .filter((parsed) => parsed.success).map((parsed) => parsed.data);
  const pendingNewClients: any[] = [];
  for (const raw of postedArray(req.body.new_clients)) {
    if (!raw || typeof raw !== "object") continue;
    const row = raw as Record<string, unknown>;
    if (![row.name, row.email, row.phone, row.company].some((value) => String(value || "").trim())) continue;
    const parsed = clientInputSchema.safeParse(row);
    if (!parsed.success) return renderWizard(req, res, request.id, 3, {
      errors: [`New client: ${parsed.error.issues[0]?.message || "Check the client details."}`],
      selectedClientIds: selectedIds, newClients: postedArray(req.body.new_clients), bulkText: req.body.bulk_text || ""
    });
    pendingNewClients.push(parsed.data);
  }
  const bulkText = z.string().max(50000).safeParse(req.body.bulk_text || "");
  const bulkFormat = z.enum(["paste", "csv"]).safeParse(req.body.bulk_format || "paste");
  let bulkRows: ReturnType<typeof parseClientImport> = [];
  if (!bulkText.success || !bulkFormat.success) {
    return renderWizard(req, res, request.id, 3, { errors: ["Bulk client input is too large or invalid."], selectedClientIds: selectedIds });
  }
  try {
    bulkRows = parseClientImport(bulkText.data, bulkFormat.data);
  } catch (error) {
    return renderWizard(req, res, request.id, 3, {
      errors: [error instanceof Error ? error.message : "Could not read the pasted rows."],
      selectedClientIds: selectedIds, bulkText: bulkText.data
    });
  }
  const invalidBulk = bulkRows.find((row) => row.error);
  if (invalidBulk) {
    return renderWizard(req, res, request.id, 3, {
      errors: [`Bulk row ${invalidBulk.rowNumber}: ${invalidBulk.error}`],
      selectedClientIds: selectedIds, newClients: pendingNewClients, bulkText: bulkText.data
    });
  }
  const resolvedClientIds = new Set<number>();
  const validSelected = db.prepare("SELECT id FROM clients WHERE firm_id=? AND deleted_at IS NULL AND id=?");
  for (const id of selectedIds) if (validSelected.get(firmId(req), id)) resolvedClientIds.add(id);

  const createOrFind = db.transaction((items: typeof pendingNewClients) => {
    const resolved = [...resolvedClientIds];
    for (const item of items) {
      let existing = findClientByEmail(firmId(req), item.email);
      if (!existing) {
        const inserted = db.prepare("INSERT INTO clients(firm_id,name,email,phone,company,notes) VALUES (?,?,?,?,?,?)")
          .run(firmId(req), item.name, item.email, item.phone || null, item.company || null, item.notes || null);
        existing = { id: Number(inserted.lastInsertRowid) };
      }
      if (!resolved.includes(existing.id)) resolved.push(existing.id);
    }
    return resolved;
  });
  const parsedBulk = bulkRows.map((row) => ({ name: row.name, email: row.email, phone: row.phone, company: row.company, notes: "" }));
  const requestedClients = [...pendingNewClients, ...parsedBulk];
  const archived = requestedClients.find((item) => findClientByEmail(firmId(req), item.email)?.deleted_at);
  if (archived) return renderWizard(req, res, request.id, 3, {
    errors: `${archived.email} belongs to an archived client and cannot be re-added.`,
    selectedClientIds: selectedIds, newClients: pendingNewClients, bulkText: bulkText.data
  });
  const resolved = createOrFind(requestedClients);
  const existingRows = db.prepare("SELECT id,client_id,removed_at FROM request_clients WHERE request_id=?").all(request.id) as Array<{id:number;client_id:number;removed_at:string|null}>;
  const desired = new Set(resolved);
  const sync = db.transaction(() => {
    for (const member of existingRows) {
      if (desired.has(member.client_id)) {
        if (member.removed_at) db.prepare("UPDATE request_clients SET removed_at=NULL WHERE id=?").run(member.id);
        continue;
      }
      if (member.removed_at) continue;
      const hasSubmissions = db.prepare("SELECT 1 FROM submissions WHERE request_client_id=? LIMIT 1").get(member.id);
      if (!hasSubmissions) db.prepare("DELETE FROM request_clients WHERE id=?").run(member.id);
      else db.prepare("UPDATE request_clients SET removed_at=? WHERE id=?").run(now(db).toISOString(), member.id);
    }
    const insert = db.prepare(`INSERT INTO request_clients(request_id,client_id,upload_token,status) VALUES (?,?,?,'pending')
      ON CONFLICT(request_id,client_id) DO UPDATE SET removed_at=NULL WHERE request_clients.removed_at IS NOT NULL`);
    for (const clientId of desired) insert.run(request.id, clientId, uploadToken());
  });
  sync();
  logEvent(firmId(req), "clients_updated", { count: desired.size }, request.id);
  res.redirect(`/requests/new?request_id=${request.id}&step=${req.body.intent === "back" ? 2 : 4}`);
});

const emailAddressList = z.string().max(2000).transform((value) => value.split(/[;,\n]+/).map((item) => item.trim()).filter(Boolean))
  .pipe(z.array(z.string().email()).max(20));

router.post("/requests/:id/wizard/4", (req: any, res: any) => {
  const request = draftRequest(req, req.params.id);
  if (!request) return res.status(404).send("Draft request not found");
  const firstEmail = z.object({
    subject: z.string().trim().max(300),
    body: z.string().trim().max(10000)
  }).safeParse({ subject: req.body.initial_subject || "", body: req.body.initial_body || "" });
  const steps = postedArray(req.body.steps);
  const parsedSteps = z.array(scheduleStepSchema).max(50).safeParse(steps);
  const escalation = emailAddressList.safeParse(req.body.escalation_emails || "");
  const errorOverrides = { formInitialEmail: req.body, formSteps: steps, formEscalationEmails: req.body.escalation_emails };
  if (!firstEmail.success) return renderWizard(req, res, request.id, 4, {
    ...errorOverrides, errors: [firstEmail.error.issues[0]?.message || "Check the first email."]
  });
  if (!parsedSteps.success) return renderWizard(req, res, request.id, 4, {
    ...errorOverrides, errors: [parsedSteps.error.issues[0]?.message || "Check the reminder schedule."]
  });
  if (!escalation.success) return renderWizard(req, res, request.id, 4, {
    ...errorOverrides, errors: ["Enter valid escalation email addresses separated by commas."]
  });
  const updateSchedule = db.transaction(() => {
    db.prepare("DELETE FROM schedule_steps WHERE request_id=?").run(request.id);
    const insert = db.prepare(`INSERT INTO schedule_steps(request_id,step_order,kind,offset_days_from_due,subject,body,enabled,anchor,repeat_every_days)
      VALUES (?,?,?,?,?,?,?,?,?)`);
    insert.run(request.id, 1, "initial_request", 0, firstEmail.data.subject, firstEmail.data.body, 1, "activation", null);
    parsedSteps.data.forEach((step, index) => {
      const repeat = step.repeat_every_days === "" ? null : Number(step.repeat_every_days);
      insert.run(request.id, index + 2, step.kind, step.offset, step.subject, step.body, step.enabled === "on" ? 1 : 0,
        step.anchor, repeat);
    });
    db.prepare("UPDATE requests SET escalation_emails=? WHERE id=?")
      .run(escalation.data.join(", "), request.id);
  });
  updateSchedule();
  logEvent(firmId(req), "schedule_updated", { count: parsedSteps.data.length + 1 }, request.id);
  res.redirect(`/requests/new?request_id=${request.id}&step=${req.body.intent === "back" ? 3 : 5}`);
});

router.post("/requests/:id/wizard/5", (req: any, res: any) => {
  const request = draftRequest(req, req.params.id);
  if (!request) return res.status(404).send("Draft request not found");
  const model = getWizardViewModel(req, request.id, 5);
  if (!model) return res.status(404).send("Draft request not found");
  const issues: string[] = [];
  if (request.due_date <= todayString(db)) issues.push("Choose a due date in the future.");
  if (request.start_mode === "scheduled" && (!request.start_date || request.start_date <= todayString(db))) {
    issues.push("Choose a scheduled start date in the future.");
  }
  if (!model.readiness.ready) issues.push("Complete the checklist before activating this request.");
  if (req.body.intent === "draft") return res.redirect(`/requests/${request.id}?tab=overview&saved=draft`);
  if (req.body.intent !== "activate" || issues.length) {
    return renderWizard(req, res, request.id, 5, { errors: issues.length ? issues : ["Choose whether to save this draft or activate it."] });
  }
  const activationDate = request.start_mode === "scheduled" ? `${request.start_date}T00:00:00.000Z` : now(db).toISOString();
  db.prepare("UPDATE requests SET status='active',activated_at=? WHERE id=? AND firm_id=?")
    .run(activationDate, request.id, firmId(req));
  logEvent(firmId(req), "request_activated", { source: "web", start_date: request.start_date }, request.id);
  runScheduler();
  res.redirect(`/requests/${request.id}?notice=activated`);
});

function requestClientValues(request: any, client: any) {
  const firm = db.prepare("SELECT * FROM firms WHERE id=?").get(request.firm_id) as any;
  const missing = missingRequired(request.id, client.request_client_id || client.id).map((item) => item.name);
  const values: Record<string, string> = {
    client_name: client.name,
    firm_name: firm.name,
    due_date: formatDate(request.due_date),
    days_left: String(daysLeft(db, request.due_date)),
    missing_list: missing.length ? missing.map((name) => `• ${name}`).join("\n") : "None",
    upload_link: `${process.env.APP_BASE_URL || "http://localhost:3000"}/u/${client.upload_token}`
  };
  const replace = (text: string) => Object.entries(values).reduce(
    (result, [key, value]) => result.replaceAll(`{{${key}}}`, value),
    text
  );
  return { firm, values, replace };
}

router.post("/requests/:id/preview-email", (req: any, res: any) => {
  const request = db.prepare("SELECT * FROM requests WHERE id=? AND firm_id=?").get(req.params.id, firmId(req)) as any;
  if (!request) return res.status(404).json({ error: "Request not found." });
  const parsed = z.object({
    client_id: z.coerce.number().int().positive(),
    subject: z.string().max(300),
    body: z.string().max(10000)
  }).safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: "Choose a client and check the email fields." });
  const client = db.prepare(`SELECT rc.id AS request_client_id,rc.upload_token,c.name,c.email FROM request_clients rc
    JOIN clients c ON c.id=rc.client_id WHERE rc.request_id=? AND c.id=? AND rc.removed_at IS NULL AND c.deleted_at IS NULL`)
    .get(request.id, parsed.data.client_id) as any;
  if (!client) return res.status(404).json({ error: "That client is not part of this request." });
  const rendered = requestClientValues(request, client);
  return res.json({
    to: client.email,
    subject: rendered.replace(parsed.data.subject),
    body: rendered.replace(parsed.data.body)
  });
});

router.post("/requests/:id/initial-email", (req: any, res: any) => {
  const request = db.prepare("SELECT id FROM requests WHERE id=? AND firm_id=?").get(req.params.id, firmId(req));
  if (!request) return res.status(404).send("Request not found");
  const parsed = z.object({
    subject: z.string().trim().min(1).max(300),
    body: z.string().trim().min(1).max(10000)
  }).safeParse(req.body);
  if (!parsed.success) return res.status(400).send("Add a subject and message for the first email.");
  const existing = db.prepare("SELECT id FROM schedule_steps WHERE request_id=? AND kind='initial_request' ORDER BY step_order LIMIT 1")
    .get(req.params.id) as {id:number}|undefined;
  if (existing) {
    db.prepare("UPDATE schedule_steps SET subject=?,body=? WHERE id=? AND request_id=?")
      .run(parsed.data.subject, parsed.data.body, existing.id, req.params.id);
  } else {
    const order = (db.prepare("SELECT COALESCE(MAX(step_order),0)+1 AS next FROM schedule_steps WHERE request_id=?")
      .get(req.params.id) as {next:number}).next;
    db.prepare(`INSERT INTO schedule_steps(request_id,step_order,kind,offset_days_from_due,subject,body,enabled,anchor)
      VALUES (?,?,'initial_request',0,?,?,1,'activation')`)
      .run(req.params.id, order, parsed.data.subject, parsed.data.body);
  }
  logEvent(firmId(req), "initial_email_updated", {}, Number(req.params.id));
  res.redirect(`/requests/${req.params.id}?tab=schedule`);
});

router.post("/requests/:id/test-email", (req: any, res: any) => {
  const request = db.prepare("SELECT * FROM requests WHERE id=? AND firm_id=?").get(req.params.id, firmId(req)) as any;
  if (!request) return res.status(404).send("Request not found");
  const parsed = z.object({
    subject: z.string().trim().min(1).max(300).optional(),
    body: z.string().trim().min(1).max(10000).optional(),
    initial_subject: z.string().trim().min(1).max(300).optional(),
    initial_body: z.string().trim().min(1).max(10000).optional(),
    preview_client_id: z.coerce.number().int().positive().optional()
  }).safeParse(req.body);
  if (!parsed.success) return res.status(400).send("Add a subject and message before sending a test.");
  const subject = parsed.data.subject || parsed.data.initial_subject;
  const body = parsed.data.body || parsed.data.initial_body;
  if (!subject || !body) return res.status(400).send("Add a subject and message before sending a test.");
  const client = parsed.data.preview_client_id
    ? db.prepare(`SELECT rc.id AS request_client_id,rc.upload_token,c.name,c.email FROM request_clients rc
      JOIN clients c ON c.id=rc.client_id WHERE rc.request_id=? AND c.id=? AND rc.removed_at IS NULL AND c.deleted_at IS NULL`).get(request.id, parsed.data.preview_client_id) as any
    : db.prepare(`SELECT rc.id AS request_client_id,rc.upload_token,c.name,c.email FROM request_clients rc
      JOIN clients c ON c.id=rc.client_id WHERE rc.request_id=? AND rc.removed_at IS NULL AND c.deleted_at IS NULL ORDER BY c.name LIMIT 1`).get(request.id) as any;
  if (!client) return res.status(400).send("Add a client before sending a test email.");
  const rendered = requestClientValues(request, client);
  const finalSubject = rendered.replace(subject);
  const finalBody = rendered.replace(body);
  db.prepare(`INSERT INTO emails(firm_id,request_client_id,to_email,subject,body,status,created_at)
    VALUES (?,?,?,?,?,'outbox',?)`).run(firmId(req), client.request_client_id, req.session.user.email,
      `[Test] ${finalSubject}`, escapeHtml(finalBody).replace(/\r?\n/g, "<br>"), now(db).toISOString());
  logEvent(firmId(req), "test_email_sent", { to: req.session.user.email }, request.id, client.request_client_id);
  const backToWizard = req.get("referer")?.includes("/requests/new");
  res.redirect(backToWizard
    ? `/requests/new?request_id=${request.id}&step=4&test=sent`
    : `/requests/${request.id}?tab=schedule&test=sent`);
});

router.post("/requests/:id/message", async (req: any, res: any) => {
  const request = db.prepare("SELECT * FROM requests WHERE id=? AND firm_id=?").get(req.params.id, firmId(req)) as any;
  if (!request) return res.status(404).send("Request not found");
  const parsed = z.object({
    client_ids: z.array(z.coerce.number().int().positive()).min(1).max(200),
    subject: z.string().trim().min(1).max(300),
    body: z.string().trim().min(1).max(10000)
  }).safeParse(req.body);
  if (!parsed.success) return res.status(400).send("Choose clients and add a subject and message.");
  for (const id of parsed.data.client_ids) {
    const client = db.prepare(`SELECT rc.id AS request_client_id,rc.upload_token,c.name,c.email FROM request_clients rc
      JOIN clients c ON c.id=rc.client_id WHERE rc.request_id=? AND rc.id=? AND rc.removed_at IS NULL AND c.deleted_at IS NULL`).get(request.id, id) as any;
    if (!client) continue;
    const rendered = requestClientValues(request, client);
    await queueEmail(firmId(req), client.email, rendered.replace(parsed.data.subject),
      escapeHtml(rendered.replace(parsed.data.body)).replace(/\r?\n/g, "<br>"), client.request_client_id);
    logEvent(firmId(req), "message_sent", { email: client.email }, request.id, client.request_client_id);
  }
  res.redirect(`/requests/${request.id}?tab=clients&message=sent`);
});

router.post("/requests/:id/documents/:docId/update", (req: any, res: any) => {
  const parsed = z.object({
    name: z.string().trim().min(1).max(160),
    description: z.string().trim().max(500).optional().default(""),
    required: z.enum(["on", "off"])
  }).safeParse(req.body);
  if (!parsed.success) return res.status(400).send("Check the document details.");
  const result = db.prepare("UPDATE request_documents SET name=?,description=?,required=? WHERE id=? AND request_id=? AND request_id IN (SELECT id FROM requests WHERE firm_id=?)")
    .run(parsed.data.name, parsed.data.description || null, parsed.data.required === "on" ? 1 : 0, req.params.docId, req.params.id, firmId(req));
  if (!result.changes) return res.status(404).send("Document not found");
  refreshStatuses(Number(req.params.id));
  logEvent(firmId(req), "document_updated", { name: parsed.data.name }, Number(req.params.id));
  res.redirect(`/requests/${req.params.id}?tab=documents`);
});

router.post("/requests/:id/documents/:docId/move", (req: any, res: any) => {
  const parsed = z.object({ direction: z.enum(["up", "down"]) }).safeParse(req.body);
  if (!parsed.success) return res.status(400).send("Choose a valid document order.");
  const docs = db.prepare(`SELECT id,position FROM request_documents WHERE request_id=?
    AND request_id IN (SELECT id FROM requests WHERE firm_id=?) ORDER BY position,id`)
    .all(req.params.id, firmId(req)) as Array<{id:number;position:number}>;
  const index = docs.findIndex((item) => item.id === Number(req.params.docId));
  const nextIndex = index + (parsed.data.direction === "up" ? -1 : 1);
  if (index < 0) return res.status(404).send("Document not found");
  if (nextIndex >= 0 && nextIndex < docs.length) {
    const swap = db.transaction(() => {
      db.prepare("UPDATE request_documents SET position=? WHERE id=?").run(-1, docs[index].id);
      db.prepare("UPDATE request_documents SET position=? WHERE id=?").run(docs[index].position, docs[nextIndex].id);
      db.prepare("UPDATE request_documents SET position=? WHERE id=?").run(docs[nextIndex].position, docs[index].id);
    });
    swap();
  }
  res.redirect(`/requests/${req.params.id}?tab=documents`);
});

router.post("/requests/:id/schedule/add", (req: any, res: any) => {
  const parsed = scheduleStepSchema.extend({kind:z.enum(["reminder","final_notice","escalate_to_firm"])}).safeParse(req.body);
  if (!parsed.success) return res.status(400).send("Check the new reminder details.");
  const request = db.prepare("SELECT id FROM requests WHERE id=? AND firm_id=?").get(req.params.id, firmId(req));
  if (!request) return res.status(404).send("Request not found");
  const count = (db.prepare("SELECT COALESCE(MAX(step_order),0)+1 AS next FROM schedule_steps WHERE request_id=?")
    .get(req.params.id) as {next:number}).next;
  const repeat = parsed.data.repeat_every_days === "" ? null : Number(parsed.data.repeat_every_days);
  db.prepare(`INSERT INTO schedule_steps(request_id,step_order,kind,offset_days_from_due,subject,body,enabled,anchor,repeat_every_days)
    VALUES (?,?,?,?,?,?,?,?,?)`).run(req.params.id, count, parsed.data.kind, parsed.data.offset, parsed.data.subject,
      parsed.data.body, parsed.data.enabled === "on" ? 1 : 0, parsed.data.anchor, repeat);
  res.redirect(`/requests/${req.params.id}?tab=schedule`);
});

router.post("/requests/:id/schedule/:stepId/update", (req: any, res: any) => {
  const parsed = scheduleStepSchema.extend({kind:z.enum(["reminder","final_notice","escalate_to_firm"])}).safeParse(req.body);
  if (!parsed.success) return res.status(400).send("Check the reminder details.");
  const repeat = parsed.data.repeat_every_days === "" ? null : Number(parsed.data.repeat_every_days);
  const result = db.prepare(`UPDATE schedule_steps SET kind=?,offset_days_from_due=?,subject=?,body=?,enabled=?,anchor=?,repeat_every_days=?
    WHERE id=? AND request_id=? AND request_id IN (SELECT id FROM requests WHERE firm_id=?)`)
    .run(parsed.data.kind, parsed.data.offset, parsed.data.subject, parsed.data.body, parsed.data.enabled === "on" ? 1 : 0,
      parsed.data.anchor, repeat, req.params.stepId, req.params.id, firmId(req));
  if (!result.changes) return res.status(404).send("Schedule step not found");
  logEvent(firmId(req), "schedule_step_updated", { step_id: Number(req.params.stepId) }, Number(req.params.id));
  res.redirect(`/requests/${req.params.id}?tab=schedule`);
});

router.post("/requests/:id/schedule/:stepId/delete", (req: any, res: any) => {
  const result = db.prepare("DELETE FROM schedule_steps WHERE id=? AND request_id=? AND request_id IN (SELECT id FROM requests WHERE firm_id=?)")
    .run(req.params.stepId, req.params.id, firmId(req));
  if (!result.changes) return res.status(404).send("Schedule step not found");
  res.redirect(`/requests/${req.params.id}?tab=schedule`);
});

export default router;
