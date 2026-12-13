import crypto from "crypto";
import fs from "fs";
import path from "path";
import type Database from "better-sqlite3";

export function dbPath(db: InstanceType<typeof Database>): string {
  return (db as any).name;
}

export function ensureDir(dir: string) {
  fs.mkdirSync(dir, { recursive: true });
}

export function uploadToken() {
  return crypto.randomBytes(24).toString("base64url");
}

export function mcpToken() {
  return crypto.randomBytes(24).toString("base64url");
}

export function escapeHtml(value: unknown) {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#039;");
}

export function now(db: InstanceType<typeof Database>) {
  const row = db.prepare("SELECT value FROM settings WHERE key = 'clock_offset_days'").get() as { value: string } | undefined;
  const offset = Number(row?.value || 0);
  const date = new Date();
  date.setUTCDate(date.getUTCDate() + offset);
  return date;
}

export function todayString(db: InstanceType<typeof Database>) {
  return now(db).toISOString().slice(0, 10);
}

export function formatDate(value: string | Date) {
  const date = value instanceof Date
    ? new Date(value.getTime())
    : /^\d{4}-\d{2}-\d{2}$/.test(value)
      ? new Date(`${value}T12:00:00Z`)
      : new Date(value);
  if (Number.isNaN(date.getTime())) throw new RangeError("Invalid date.");
  return new Intl.DateTimeFormat("en-GB", {
    day: "2-digit",
    month: "short",
    year: "numeric",
    timeZone: "UTC"
  }).format(date);
}

export function formatDateTime(value: string | Date) {
  const date = value instanceof Date ? new Date(value.getTime()) : new Date(value);
  if (Number.isNaN(date.getTime())) throw new RangeError("Invalid date.");
  return new Intl.DateTimeFormat("en-GB", {
    day: "2-digit",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    timeZone: "UTC"
  }).format(date);
}

export function relativeTime(db: InstanceType<typeof Database>, value: string | Date) {
  const timestamp = (value instanceof Date ? new Date(value.getTime()) : new Date(value)).getTime();
  if (Number.isNaN(timestamp)) throw new RangeError("Invalid timestamp.");

  const current = now(db);
  const secondsAgo = (current.getTime() - timestamp) / 1000;
  if (secondsAgo < 60) return "just now";
  if (secondsAgo < 3600) return `${Math.floor(secondsAgo / 60)} min ago`;
  if (secondsAgo < 86400) return `${Math.floor(secondsAgo / 3600)} hours ago`;

  const currentDay = Date.UTC(current.getUTCFullYear(), current.getUTCMonth(), current.getUTCDate());
  const eventDate = new Date(timestamp);
  const eventDay = Date.UTC(eventDate.getUTCFullYear(), eventDate.getUTCMonth(), eventDate.getUTCDate());
  const daysAgo = Math.floor((currentDay - eventDay) / 86400000);
  if (daysAgo === 1) return "Yesterday";
  if (daysAgo < 7) return `${daysAgo} days ago`;
  return formatDate(eventDate);
}

export function getDashboardStats(db: InstanceType<typeof Database>, firmId: number) {
  const today = todayString(db);
  const counts = db.prepare(`
    SELECT COUNT(DISTINCT r.id) AS active_requests,
      COUNT(c.id) AS total_clients,
      COALESCE(SUM(CASE WHEN c.id IS NOT NULL AND rc.status='complete' THEN 1 ELSE 0 END),0) AS complete_clients,
      COALESCE(SUM(CASE WHEN c.id IS NOT NULL AND rc.status<>'complete' AND r.due_date<? THEN 1 ELSE 0 END),0) AS overdue_clients,
      COALESCE(SUM(CASE WHEN c.id IS NOT NULL AND rc.status<>'complete' AND r.due_date>=? THEN 1 ELSE 0 END),0) AS awaiting_documents
    FROM requests r
    LEFT JOIN request_clients rc ON rc.request_id=r.id AND rc.removed_at IS NULL
    LEFT JOIN clients c ON c.id=rc.client_id AND c.deleted_at IS NULL
    WHERE r.firm_id=? AND r.status='active'
  `).get(today, today, firmId) as {
    active_requests: number;
    total_clients: number;
    complete_clients: number;
    overdue_clients: number;
    awaiting_documents: number;
  };
  return {
    activeRequests: counts.active_requests,
    totalClients: counts.total_clients,
    completeClients: counts.complete_clients,
    awaitingDocuments: counts.awaiting_documents,
    overdueClients: counts.overdue_clients
  };
}

export function addDays(date: string | Date, days: number) {
  const d = typeof date === "string" ? new Date(`${date}T12:00:00Z`) : new Date(date);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

export function daysLeft(db: InstanceType<typeof Database>, dueDate: string) {
  const today = new Date(`${todayString(db)}T12:00:00Z`).getTime();
  const due = new Date(`${dueDate}T12:00:00Z`).getTime();
  return Math.ceil((due - today) / 86400000);
}

export function renderTemplate(db: InstanceType<typeof Database>, template: string, vars: Record<string, unknown>) {
  let out = String(template);
  for (const [key, value] of Object.entries(vars)) {
    out = out.replaceAll(`{{${key}}}`, escapeHtml(value).replace(/\n/g, "<br>"));
  }
  return out;
}

export function missingBullets(names: string[]) {
  return names.length ? names.map((name) => `• ${name}`).join("\n") : "None";
}
