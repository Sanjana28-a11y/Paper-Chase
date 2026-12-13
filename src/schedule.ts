import { z } from "zod";
import { addDays } from "./helpers.js";

export const isoDateSchema = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine((value) => {
  const date = new Date(`${value}T00:00:00.000Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
}, "Enter a valid calendar date.");

export const scheduleStepSchema = z.object({
  kind: z.enum(["initial_request", "reminder", "final_notice", "escalate_to_firm"]),
  anchor: z.enum(["due_date", "activation"]).default("due_date"),
  offset: z.coerce.number().int().min(-365).max(365),
  repeat_every_days: z.union([z.literal(""), z.coerce.number().int().min(1).max(365)]).optional(),
  subject: z.string().trim().min(1).max(300),
  body: z.string().trim().min(1).max(10000),
  enabled: z.enum(["on", "off"]).default("on")
});

export const allowedPlaceholders = [
  "client_name",
  "firm_name",
  "due_date",
  "days_left",
  "missing_list",
  "upload_link"
] as const;

export function invalidPlaceholders(...messages: string[]) {
  const found = messages.flatMap((message) => [...message.matchAll(/{{\s*([^{}]+?)\s*}}/g)].map((match) => match[1]));
  return [...new Set(found.filter((name) => !allowedPlaceholders.includes(name as typeof allowedPlaceholders[number])))];
}

export function calculateFireDate(dueDate: string, activatedAt: string | null, anchor: "due_date" | "activation", offset: number) {
  if (anchor === "due_date") return addDays(dueDate, offset);
  if (!activatedAt) return null;
  return addDays(activatedAt.slice(0, 10), offset);
}

export function scheduleRunIndex(today: string, fireDate: string, repeatEveryDays: number | null) {
  if (today < fireDate) return -1;
  if (!repeatEveryDays) return 0;
  const todayTime = new Date(`${today}T12:00:00Z`).getTime();
  const fireTime = new Date(`${fireDate}T12:00:00Z`).getTime();
  return Math.floor((todayTime - fireTime) / 86400000 / repeatEveryDays);
}

export function wizardReadiness(input: {
  documents: Array<{ name: string }>;
  clientCount: number;
  emails: Array<{ subject: string; body: string }>;
}) {
  const checks = [
    { key: "documents", label: "At least one document", complete: input.documents.some((item) => item.name.trim()) },
    { key: "clients", label: "At least one client", complete: input.clientCount > 0 },
    { key: "messages", label: "Every email has a subject and body", complete: input.emails.length > 0 && input.emails.every((item) => item.subject.trim() && item.body.trim()) },
    { key: "placeholders", label: "Every placeholder is valid", complete: input.emails.every((item) => invalidPlaceholders(item.subject, item.body).length === 0) },
    { key: "upload", label: "First email includes the upload link", complete: input.emails[0]?.body.includes("{{upload_link}}") === true }
  ];
  return { checks, ready: checks.every((check) => check.complete) };
}
