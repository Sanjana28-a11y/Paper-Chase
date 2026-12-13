import Database from "better-sqlite3";
import fs from "fs";
import path from "path";
import { ensureDir } from "./helpers.js";

const dbPath = process.env.DB_PATH || "./data/app.db";
ensureDir(path.dirname(dbPath));

export const db = new Database(dbPath);
db.pragma("journal_mode = WAL");
db.pragma("foreign_keys = ON");

function addColumn(table: string, column: string, definition: string) {
  const columns = db.pragma(`table_info(${table})`) as Array<{ name: string }>;
  if (!columns.some((item) => item.name === column)) {
    db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
  }
}

export function initDb() {
  db.exec(`
    CREATE TABLE IF NOT EXISTS firms (
      id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL,
      mcp_token TEXT UNIQUE NOT NULL, reply_to_email TEXT,
      created_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS users (
      id INTEGER PRIMARY KEY AUTOINCREMENT, firm_id INTEGER NOT NULL,
      email TEXT UNIQUE NOT NULL, password_hash TEXT NOT NULL,
      FOREIGN KEY(firm_id) REFERENCES firms(id) ON DELETE CASCADE
    );
    CREATE TABLE IF NOT EXISTS requests (
      id INTEGER PRIMARY KEY AUTOINCREMENT, firm_id INTEGER NOT NULL, title TEXT NOT NULL,
      description TEXT, due_date TEXT NOT NULL, status TEXT NOT NULL,
      created_at TEXT NOT NULL, activated_at TEXT,
      FOREIGN KEY(firm_id) REFERENCES firms(id) ON DELETE CASCADE
    );
    CREATE TABLE IF NOT EXISTS request_documents (
      id INTEGER PRIMARY KEY AUTOINCREMENT, request_id INTEGER NOT NULL, name TEXT NOT NULL,
      description TEXT, required INTEGER NOT NULL DEFAULT 1, position INTEGER NOT NULL,
      FOREIGN KEY(request_id) REFERENCES requests(id) ON DELETE CASCADE
    );
    CREATE TABLE IF NOT EXISTS clients (
      id INTEGER PRIMARY KEY AUTOINCREMENT, firm_id INTEGER NOT NULL, name TEXT NOT NULL,
      email TEXT NOT NULL, phone TEXT, company TEXT,
      FOREIGN KEY(firm_id) REFERENCES firms(id) ON DELETE CASCADE,
      UNIQUE(firm_id,email)
    );
    CREATE TABLE IF NOT EXISTS request_clients (
      id INTEGER PRIMARY KEY AUTOINCREMENT, request_id INTEGER NOT NULL, client_id INTEGER NOT NULL,
      upload_token TEXT UNIQUE NOT NULL, status TEXT NOT NULL DEFAULT 'pending',
      last_reminded_at TEXT, escalated_at TEXT,
      FOREIGN KEY(request_id) REFERENCES requests(id) ON DELETE CASCADE,
      FOREIGN KEY(client_id) REFERENCES clients(id) ON DELETE CASCADE,
      UNIQUE(request_id,client_id)
    );
    CREATE TABLE IF NOT EXISTS submissions (
      id INTEGER PRIMARY KEY AUTOINCREMENT, request_client_id INTEGER NOT NULL,
      request_document_id INTEGER NOT NULL, filename TEXT NOT NULL, stored_path TEXT NOT NULL,
      size INTEGER NOT NULL, uploaded_at TEXT NOT NULL, review_status TEXT NOT NULL DEFAULT 'pending',
      reject_reason TEXT,
      FOREIGN KEY(request_client_id) REFERENCES request_clients(id) ON DELETE CASCADE,
      FOREIGN KEY(request_document_id) REFERENCES request_documents(id) ON DELETE CASCADE
    );
    CREATE TABLE IF NOT EXISTS schedule_steps (
      id INTEGER PRIMARY KEY AUTOINCREMENT, request_id INTEGER NOT NULL, step_order INTEGER NOT NULL,
      kind TEXT NOT NULL, offset_days_from_due INTEGER NOT NULL, subject TEXT NOT NULL,
      body TEXT NOT NULL, enabled INTEGER NOT NULL DEFAULT 1,
      FOREIGN KEY(request_id) REFERENCES requests(id) ON DELETE CASCADE
    );
    CREATE TABLE IF NOT EXISTS step_runs (
      id INTEGER PRIMARY KEY AUTOINCREMENT, schedule_step_id INTEGER NOT NULL,
      request_client_id INTEGER NOT NULL, run_at TEXT NOT NULL, result TEXT NOT NULL,
      FOREIGN KEY(schedule_step_id) REFERENCES schedule_steps(id) ON DELETE CASCADE,
      FOREIGN KEY(request_client_id) REFERENCES request_clients(id) ON DELETE CASCADE,
      UNIQUE(schedule_step_id,request_client_id)
    );
    CREATE TABLE IF NOT EXISTS emails (
      id INTEGER PRIMARY KEY AUTOINCREMENT, firm_id INTEGER NOT NULL,
      request_client_id INTEGER, to_email TEXT NOT NULL, subject TEXT NOT NULL, body TEXT NOT NULL,
      status TEXT NOT NULL, provider_id TEXT, created_at TEXT NOT NULL,
      FOREIGN KEY(firm_id) REFERENCES firms(id) ON DELETE CASCADE
    );
    CREATE TABLE IF NOT EXISTS events (
      id INTEGER PRIMARY KEY AUTOINCREMENT, firm_id INTEGER NOT NULL,
      request_id INTEGER, request_client_id INTEGER, type TEXT NOT NULL,
      detail_json TEXT NOT NULL, created_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
  `);
  addColumn("requests", "internal_note", "TEXT");
  addColumn("requests", "start_mode", "TEXT NOT NULL DEFAULT 'activate'");
  addColumn("requests", "start_date", "TEXT");
  addColumn("requests", "escalation_emails", "TEXT");
  addColumn("clients", "notes", "TEXT");
  addColumn("clients", "deleted_at", "TEXT");
  addColumn("request_clients", "removed_at", "TEXT");
  addColumn("schedule_steps", "anchor", "TEXT NOT NULL DEFAULT 'due_date' CHECK(anchor IN ('due_date','activation'))");
  addColumn("schedule_steps", "repeat_every_days", "INTEGER CHECK(repeat_every_days IS NULL OR repeat_every_days > 0)");
  addColumn("step_runs", "run_index", "INTEGER NOT NULL DEFAULT 0");
  db.exec(`
    CREATE TABLE IF NOT EXISTS email_templates (
      id INTEGER PRIMARY KEY AUTOINCREMENT, firm_id INTEGER NOT NULL, name TEXT NOT NULL,
      kind TEXT NOT NULL, subject TEXT NOT NULL, body TEXT NOT NULL, created_at TEXT NOT NULL,
      FOREIGN KEY(firm_id) REFERENCES firms(id) ON DELETE CASCADE,
      UNIQUE(firm_id,kind,name)
    );
    CREATE TABLE IF NOT EXISTS document_templates (
      id INTEGER PRIMARY KEY AUTOINCREMENT, firm_id INTEGER NOT NULL, name TEXT NOT NULL,
      items_json TEXT NOT NULL, created_at TEXT NOT NULL,
      FOREIGN KEY(firm_id) REFERENCES firms(id) ON DELETE CASCADE,
      UNIQUE(firm_id,name)
    );
    CREATE TABLE IF NOT EXISTS schedule_run_instances (
      id INTEGER PRIMARY KEY AUTOINCREMENT, schedule_step_id INTEGER NOT NULL,
      request_client_id INTEGER, run_index INTEGER NOT NULL DEFAULT 0,
      run_at TEXT NOT NULL, result TEXT NOT NULL,
      FOREIGN KEY(schedule_step_id) REFERENCES schedule_steps(id) ON DELETE CASCADE,
      FOREIGN KEY(request_client_id) REFERENCES request_clients(id) ON DELETE CASCADE
    );
    CREATE UNIQUE INDEX IF NOT EXISTS schedule_run_client_unique
      ON schedule_run_instances(schedule_step_id,request_client_id,run_index);
    CREATE UNIQUE INDEX IF NOT EXISTS schedule_run_request_unique
      ON schedule_run_instances(schedule_step_id,run_index) WHERE request_client_id IS NULL;
    INSERT OR IGNORE INTO schedule_run_instances(schedule_step_id,request_client_id,run_index,run_at,result)
      SELECT schedule_step_id,request_client_id,run_index,run_at,result FROM step_runs;
    CREATE INDEX IF NOT EXISTS clients_firm_active ON clients(firm_id,deleted_at,name);
  `);
  db.prepare("INSERT OR IGNORE INTO settings(key,value) VALUES ('clock_offset_days','0')").run();
}
