import cron from "node-cron";
import { db } from "./db.js";
import { addDays, daysLeft, escapeHtml, formatDate, missingBullets, now, todayString } from "./helpers.js";
import { queueEmail } from "./email.js";
import { calculateFireDate, scheduleRunIndex } from "./schedule.js";

export function missingRequired(requestId: number, requestClientId: number) {
  return db.prepare(`
    SELECT d.id,d.name FROM request_documents d
    WHERE d.request_id=? AND d.required=1 AND NOT EXISTS (
      SELECT 1 FROM submissions s
      WHERE s.request_document_id=d.id AND s.request_client_id=? AND s.review_status='accepted'
    )`).all(requestId, requestClientId) as { id: number; name: string }[];
}

function recomputeClientStatus(requestId: number, requestClientId: number, dueDate: string) {
    const missing = missingRequired(requestId, requestClientId);
    const hasRejected = db.prepare(`SELECT 1 FROM submissions s JOIN request_documents d ON d.id=s.request_document_id
      WHERE s.request_client_id=? AND d.required=1 AND s.review_status='rejected' LIMIT 1`).get(requestClientId);
    let status = missing.length || hasRejected ? "pending" : "complete";
    if (status !== "complete" && dueDate < todayString(db)) status = "overdue";
    db.prepare("UPDATE request_clients SET status=? WHERE id=?").run(status, requestClientId);
}

export function recomputeRequestClientStatuses(requestId: number) {
    const request = db.prepare("SELECT due_date FROM requests WHERE id=?").get(requestId) as { due_date: string } | undefined;
    if (!request) return;
    const rows = db.prepare(`SELECT rc.id FROM request_clients rc JOIN clients c ON c.id=rc.client_id
      WHERE rc.request_id=? AND rc.removed_at IS NULL AND c.deleted_at IS NULL`).all(requestId) as Array<{ id: number }>;
    for (const row of rows) recomputeClientStatus(requestId, row.id, request.due_date);
}

export function refreshStatuses(requestId: number) {
    const request = db.prepare("SELECT * FROM requests WHERE id=?").get(requestId) as any;
    if (!request) return;
    const rows = db.prepare(`SELECT rc.id FROM request_clients rc JOIN clients c ON c.id=rc.client_id
      WHERE rc.request_id=? AND rc.removed_at IS NULL AND c.deleted_at IS NULL`).all(requestId) as Array<{ id: number }>;
  for (const rc of rows) {
      recomputeClientStatus(requestId, rc.id, request.due_date);
  }
  const complete = db.prepare(`SELECT COUNT(*) n FROM request_clients rc JOIN clients c ON c.id=rc.client_id
    WHERE rc.request_id=? AND rc.removed_at IS NULL AND c.deleted_at IS NULL AND rc.status='complete'`).get(requestId) as {n:number};
  const total = db.prepare(`SELECT COUNT(*) n FROM request_clients rc JOIN clients c ON c.id=rc.client_id
    WHERE rc.request_id=? AND rc.removed_at IS NULL AND c.deleted_at IS NULL`).get(requestId) as {n:number};
  if (request.status === "active" && total.n > 0 && complete.n === total.n) {
    db.prepare("UPDATE requests SET status='completed' WHERE id=?").run(requestId);
    const firm = db.prepare("SELECT * FROM firms WHERE id=?").get(request.firm_id) as any;
    queueEmail(request.firm_id, firm.reply_to_email || "", "All documents collected", `All documents have been collected for ${request.title}.`);
  }
}

export function resetDemoClock(firmId: number) {
  db.transaction(() => {
    db.prepare("INSERT OR REPLACE INTO settings(key,value) VALUES ('clock_offset_days','0')").run();
    db.prepare("DELETE FROM step_runs").run();
    db.prepare("DELETE FROM schedule_run_instances").run();
    db.prepare("UPDATE request_clients SET escalated_at=NULL").run();
    const requests = db.prepare("SELECT id FROM requests").all() as Array<{ id: number }>;
    for (const request of requests) recomputeRequestClientStatuses(request.id);
    db.prepare(`INSERT INTO events(firm_id,type,detail_json,created_at) VALUES (?,?,?,?)`)
      .run(firmId, "demo_clock_reset", "{}", new Date().toISOString());
  })();
}

function render(body: string, subject: string, values: Record<string,string>) {
  let renderedBody = body;
  let renderedSubject = subject;
  for (const [k,v] of Object.entries(values)) {
    renderedBody = renderedBody.replaceAll(`{{${k}}}`, escapeHtml(v));
    renderedSubject = renderedSubject.replaceAll(`{{${k}}}`, escapeHtml(v));
  }
  return { subject: renderedSubject, body: renderedBody };
}

export function runScheduler() {
  const active = db.prepare("SELECT * FROM requests WHERE status='active'").all() as any[];
  for (const request of active) {
    if (request.start_mode === "scheduled" && request.start_date && todayString(db) < request.start_date) continue;
    refreshStatuses(request.id);
    const steps = db.prepare("SELECT * FROM schedule_steps WHERE request_id=? AND enabled=1 ORDER BY step_order")
      .all(request.id) as any[];
    const clients = db.prepare(`SELECT rc.*, c.name,c.email,c.company FROM request_clients rc
      JOIN clients c ON c.id=rc.client_id WHERE rc.request_id=? AND rc.removed_at IS NULL AND c.deleted_at IS NULL`).all(request.id) as any[];
    for (const step of steps) {
      const anchor = step.anchor === "activation" ? "activation" : "due_date";
      const fireDate = calculateFireDate(request.due_date, request.activated_at, anchor, Number(step.offset_days_from_due));
      if (!fireDate) continue;
      const repeatEvery = Number(step.repeat_every_days) > 0 ? Number(step.repeat_every_days) : null;
      let runIndex = scheduleRunIndex(todayString(db), fireDate, repeatEvery);
      if (runIndex < 0) continue;
      if (anchor === "activation" && repeatEvery) {
        const lastBeforeDue = scheduleRunIndex(request.due_date, fireDate, repeatEvery);
        if (lastBeforeDue < 0) continue;
        runIndex = Math.min(runIndex, lastBeforeDue);
      }
      const hasRun = (requestClientId: number | null) => {
        if (db.prepare("SELECT 1 FROM schedule_run_instances WHERE schedule_step_id=? AND request_client_id IS ? AND run_index=?")
          .get(step.id, requestClientId, runIndex)) return true;
        return runIndex === 0 && requestClientId !== null
          ? !!db.prepare("SELECT 1 FROM step_runs WHERE schedule_step_id=? AND request_client_id=?").get(step.id, requestClientId)
          : false;
      };
      if (step.kind === "escalate_to_firm") {
        const missingClients = clients.filter((c) => missingRequired(request.id, c.id).length);
        if (!missingClients.length) continue;
        if (!hasRun(null) && !(runIndex === 0 && db.prepare("SELECT 1 FROM step_runs WHERE schedule_step_id=? AND request_client_id=?").get(step.id, missingClients[0].id))) {
          const firm = db.prepare("SELECT * FROM firms WHERE id=?").get(request.firm_id) as any;
          const digest = missingClients.map((c) => {
            const missing = missingRequired(request.id, c.id).map((d) => d.name);
            return `${c.name} (${c.email}) — ${missing.join(", ")}`;
          }).join("\n");
          const subject = step.subject.replaceAll("{{firm_name}}", firm.name);
          const body = `${step.body.replaceAll("{{missing_list}}", digest)}\n\nReply-to: ${firm.reply_to_email || ""}`;
          const recipients = String(request.escalation_emails || firm.reply_to_email || "")
            .split(/[;,\n]+/).map((address: string) => address.trim()).filter(Boolean);
          for (const recipient of recipients) queueEmail(request.firm_id, recipient, subject, body);
          const runAt = now(db).toISOString();
          db.prepare(`INSERT OR IGNORE INTO schedule_run_instances(schedule_step_id,request_client_id,run_index,run_at,result)
            VALUES (?,NULL,?,?,?)`).run(step.id, runIndex, runAt, "queued");
          if (runIndex === 0) {
            const ins = db.prepare(`INSERT OR IGNORE INTO step_runs(schedule_step_id,request_client_id,run_at,result) VALUES (?,?,?,?)`);
            for (const c of missingClients) ins.run(step.id, c.id, runAt, "queued");
          }
          for (const c of missingClients) {
            db.prepare("UPDATE request_clients SET escalated_at=? WHERE id=?").run(runAt, c.id);
          }
          db.prepare(`INSERT INTO events(firm_id,request_id,type,detail_json,created_at)
            VALUES (?,?,?,?,?)`).run(request.firm_id, request.id, "escalated", JSON.stringify({client_count:missingClients.length}), runAt);
        }
      } else {
        for (const rc of clients) {
          const missing = missingRequired(request.id, rc.id);
          if (step.kind !== "initial_request" && !missing.length) continue;
          if (hasRun(rc.id)) continue;
          const firm = db.prepare("SELECT * FROM firms WHERE id=?").get(request.firm_id) as any;
          const base = `${process.env.APP_BASE_URL || "http://localhost:3000"}/u/${rc.upload_token}`;
          const values = {
            client_name: rc.name, firm_name: firm.name, due_date: formatDate(request.due_date),
            days_left: String(daysLeft(db, request.due_date)),
            missing_list: missingBullets(missing.map((d) => d.name)), upload_link: base
          };
          const rendered = render(step.body, step.subject, values);
          const body = `${rendered.body}\n\nFooter\nUpload documents: ${base}\nReply-to: ${firm.reply_to_email || ""}`;
          queueEmail(request.firm_id, rc.email, rendered.subject, body, rc.id);
          const runAt = now(db).toISOString();
          db.prepare(`INSERT OR IGNORE INTO schedule_run_instances(schedule_step_id,request_client_id,run_index,run_at,result)
            VALUES (?,?,?,?,?)`).run(step.id, rc.id, runIndex, runAt, "queued");
          if (runIndex === 0) {
            db.prepare(`INSERT OR IGNORE INTO step_runs(schedule_step_id,request_client_id,run_at,result)
              VALUES (?,?,?,?)`).run(step.id, rc.id, runAt, "queued");
          }
          db.prepare("UPDATE request_clients SET last_reminded_at=? WHERE id=?").run(runAt, rc.id);
          const eventType = step.kind === "initial_request" ? "initial_email_sent" : "reminder_sent";
          db.prepare(`INSERT INTO events(firm_id,request_id,request_client_id,type,detail_json,created_at)
            VALUES (?,?,?,?,?,?)`).run(request.firm_id, request.id, rc.id, eventType, JSON.stringify({run_index:runIndex}), runAt);
        }
      }
    }
  }
}

export function startScheduler() {
  cron.schedule("* * * * *", runScheduler);
}
