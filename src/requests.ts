import { db } from "./db.js";
import { daysLeft, todayString } from "./helpers.js";

export type RequestStatusFilter = "all" | "draft" | "active" | "completed" | "cancelled";
export type RequestSort = "due_date" | "recently_created" | "progress";

export interface RequestsQuery {
  firmId: number;
  status: RequestStatusFilter;
  search: string;
  sort: RequestSort;
  page: number;
  pageSize: number;
}

export interface RequestListItem {
  id: number;
  title: string;
  description: string | null;
  due_date: string;
  status: string;
  created_at: string;
  total_clients: number;
  complete_clients: number;
  overdue_clients: number;
  escalated_clients: number;
  missing_clients: number;
  percent_complete: number;
  dueDays: number;
}

export function getRequests(query: RequestsQuery) {
  const { firmId, status, search, sort, pageSize } = query;
  const where = `r.firm_id=? AND (?='all' OR r.status=?) AND (?='' OR instr(lower(r.title),lower(?))>0)`;
  const values = [firmId, status, status, search, search];
  const total = (db.prepare(`SELECT COUNT(*) AS count FROM requests r WHERE ${where}`)
    .get(...values) as { count: number }).count;
  const totalPages = Math.max(1, Math.ceil(total / pageSize));
  const page = Math.min(Math.max(1, Number.isFinite(query.page) ? Math.floor(query.page) : 1), totalPages);
  const counts = { all: 0, draft: 0, active: 0, completed: 0, cancelled: 0 };
  counts.all = (db.prepare("SELECT COUNT(*) AS count FROM requests WHERE firm_id=?")
    .get(firmId) as { count: number }).count;
  const statusCounts = db.prepare("SELECT status,COUNT(*) AS count FROM requests WHERE firm_id=? GROUP BY status")
    .all(firmId) as Array<{ status: string; count: number }>;
  for (const item of statusCounts) {
    if (item.status === "draft" || item.status === "active" || item.status === "completed" || item.status === "cancelled") {
      counts[item.status] = item.count;
    }
  }

  const orderBy = sort === "recently_created"
    ? "created_at DESC, id DESC"
    : sort === "progress"
      ? "percent_complete DESC, created_at DESC, id DESC"
      : "due_date ASC, id DESC";
  const today = todayString(db);
  const rows = db.prepare(`
    WITH filtered AS (
      SELECT r.id,r.title,r.description,r.due_date,r.status,r.created_at,
        COUNT(c.id) AS total_clients,
        COALESCE(SUM(CASE WHEN c.id IS NOT NULL AND rc.status='complete' THEN 1 ELSE 0 END),0) AS complete_clients,
        COALESCE(SUM(CASE WHEN c.id IS NOT NULL AND rc.status<>'complete' AND r.due_date<? THEN 1 ELSE 0 END),0) AS overdue_clients,
        COALESCE(SUM(CASE WHEN c.id IS NOT NULL AND rc.escalated_at IS NOT NULL THEN 1 ELSE 0 END),0) AS escalated_clients
      FROM requests r LEFT JOIN request_clients rc ON rc.request_id=r.id AND rc.removed_at IS NULL
      LEFT JOIN clients c ON c.id=rc.client_id AND c.deleted_at IS NULL
      WHERE ${where}
      GROUP BY r.id
    )
    SELECT *,total_clients-complete_clients AS missing_clients,
      CASE WHEN total_clients=0 THEN 0 ELSE ROUND(complete_clients*100.0/total_clients) END AS percent_complete
    FROM filtered ORDER BY ${orderBy} LIMIT ? OFFSET ?
  `).all(today, ...values, pageSize, (page - 1) * pageSize) as RequestListItem[];
  const items = rows.map((row) => ({ ...row, dueDays: daysLeft(db, row.due_date) }));
  return { items, total, page, pageSize, totalPages, counts };
}
