import type Database from "better-sqlite3";
import { now } from "./helpers.js";

export const defaultEmailTemplates = [
  {
    name: "First request",
    kind: "initial_request",
    subject: "Documents needed for {{due_date}}",
    body: "Hi {{client_name}},\n\nWe are collecting documents for {{firm_name}}. Please upload the requested items by {{due_date}}:\n\n{{missing_list}}\n\nSecure upload link: {{upload_link}}\n\nThank you."
  },
  {
    name: "Friendly reminder",
    kind: "reminder",
    subject: "A friendly reminder about your documents",
    body: "Hi {{client_name}},\n\nJust a friendly reminder that your documents are due {{due_date}}. We are still missing:\n\n{{missing_list}}\n\nUpload them securely here: {{upload_link}}\n\nThank you."
  },
  {
    name: "Firm reminder",
    kind: "reminder",
    subject: "Action needed: documents due {{due_date}}",
    body: "Hi {{client_name}},\n\nPlease send the outstanding documents by {{due_date}} so we can complete your file:\n\n{{missing_list}}\n\nUpload: {{upload_link}}"
  },
  {
    name: "Final notice",
    kind: "final_notice",
    subject: "Final reminder: documents due {{due_date}}",
    body: "Hi {{client_name}},\n\nThis is a final reminder. We still need:\n\n{{missing_list}}\n\nPlease upload the documents by {{due_date}}: {{upload_link}}"
  },
  {
    name: "Thank you",
    kind: "thank_you",
    subject: "Thank you for sending your documents",
    body: "Hi {{client_name}},\n\nWe have received your documents. We will contact you if anything else is needed.\n\nThank you,\n{{firm_name}}"
  },
  {
    name: "Escalation digest",
    kind: "escalate_to_firm",
    subject: "Documents still outstanding for {{firm_name}}",
    body: "The following clients still have documents outstanding:\n\n{{missing_list}}"
  }
] as const;

export const defaultDocumentTemplates = [
  { name: "GST filing", items: ["Bank statement", "Sales invoices", "Purchase invoices", "GSTR-2B", "TDS certificate", "PAN card", "GST certificate"] },
  { name: "ITR filing", items: ["PAN card", "Aadhaar", "Form 16", "Bank statement", "Investment proofs", "Previous return acknowledgement"] },
  { name: "Loan application", items: ["PAN card", "Aadhaar", "Bank statement", "Salary slips", "Form 16", "Business financial statements"] }
] as const;

export function seedDefaultTemplates(database: InstanceType<typeof Database>, firmId: number) {
  const addEmail = database.prepare("INSERT OR IGNORE INTO email_templates(firm_id,name,kind,subject,body,created_at) VALUES (?,?,?,?,?,?)");
  for (const template of defaultEmailTemplates) {
    addEmail.run(firmId, template.name, template.kind, template.subject, template.body, now(database).toISOString());
  }
  const addDocuments = database.prepare("INSERT OR IGNORE INTO document_templates(firm_id,name,items_json,created_at) VALUES (?,?,?,?)");
  for (const template of defaultDocumentTemplates) {
    addDocuments.run(firmId, template.name, JSON.stringify(template.items), now(database).toISOString());
  }
}
