import { db } from "./db.js";
import { now } from "./helpers.js";

export async function queueEmail(firmId: number, to: string, subject: string, body: string, requestClientId: number | null = null) {
  if (!process.env.RESEND_API_KEY) {
    const r = db.prepare(`INSERT INTO emails(firm_id,request_client_id,to_email,subject,body,status,created_at)
      VALUES (?,?,?,?,?,'outbox',?)`).run(firmId, requestClientId, to, subject, body, now(db).toISOString());
    return { status: "outbox", id: Number(r.lastInsertRowid) };
  }
  try {
    const response = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: { Authorization: `Bearer ${process.env.RESEND_API_KEY}`, "Content-Type": "application/json" },
      body: JSON.stringify({ from: process.env.EMAIL_FROM || "Paperchase <onboarding@resend.dev>", to: [to], subject, html: body })
    });
    const data = await response.json() as { id?: string };
    if (!response.ok) throw new Error(`Resend ${response.status}`);
    db.prepare(`INSERT INTO emails(firm_id,request_client_id,to_email,subject,body,status,provider_id,created_at)
      VALUES (?,?,?,?,?,'sent',?,?)`).run(firmId, requestClientId, to, subject, body, data.id || null, now(db).toISOString());
    return { status: "sent", id: data.id };
  } catch (error) {
    const r = db.prepare(`INSERT INTO emails(firm_id,request_client_id,to_email,subject,body,status,created_at)
      VALUES (?,?,?,?,?,'failed',?)`).run(firmId, requestClientId, to, subject, body, now(db).toISOString());
    return { status: "failed", id: Number(r.lastInsertRowid), error: String(error) };
  }
}
