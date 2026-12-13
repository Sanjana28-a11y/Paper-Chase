import { db } from "./db.js";

export type ClientSort = "name" | "company" | "last_reminded";

export function getClients(query: {
  firmId: number;
  search: string;
  sort: ClientSort;
  page: number;
  pageSize: number;
}) {
  const where = "firm_id=? AND deleted_at IS NULL AND (?='' OR instr(lower(name||' '||email||' '||coalesce(company,'')),lower(?))>0)";
  const values = [query.firmId, query.search, query.search];
  const total = (db.prepare(`SELECT COUNT(*) AS count FROM clients WHERE ${where}`).get(...values) as { count: number }).count;
  const totalPages = Math.max(1, Math.ceil(total / query.pageSize));
  const page = Math.min(Math.max(1, Math.floor(query.page) || 1), totalPages);
  const orderBy = query.sort === "company"
    ? "company COLLATE NOCASE, name COLLATE NOCASE, id"
    : query.sort === "last_reminded"
      ? "last_reminded DESC, name COLLATE NOCASE, id"
      : "name COLLATE NOCASE, id";
  const items = db.prepare(`
    WITH client_rows AS (
      SELECT c.*,
        (SELECT COUNT(DISTINCT r.id) FROM request_clients rc
          JOIN requests r ON r.id=rc.request_id
          WHERE rc.client_id=c.id AND rc.removed_at IS NULL AND r.status='active') AS active_requests,
        (SELECT COUNT(*) FROM request_clients rc
          JOIN requests r ON r.id=rc.request_id
          JOIN request_documents d ON d.request_id=r.id AND d.required=1
          WHERE rc.client_id=c.id AND rc.removed_at IS NULL AND r.status='active'
            AND NOT EXISTS (SELECT 1 FROM submissions s WHERE s.request_client_id=rc.id
              AND s.request_document_id=d.id AND s.review_status='accepted')) AS documents_missing,
        (SELECT MAX(last_reminded_at) FROM request_clients rc WHERE rc.client_id=c.id AND rc.removed_at IS NULL) AS last_reminded
      FROM clients c
      WHERE ${where}
    )
    SELECT * FROM client_rows ORDER BY ${orderBy} LIMIT ? OFFSET ?
  `).all(...values, query.pageSize, (page - 1) * query.pageSize) as Array<Record<string, unknown>>;
  return { items, total, page, pageSize: query.pageSize, totalPages };
}

export function findClientByEmail(firmId: number, email: string) {
  return db.prepare("SELECT * FROM clients WHERE firm_id=? AND lower(email)=lower(?)").get(firmId, email) as any;
}

export function getClientPickerItems(firmId: number, search = "") {
  return db.prepare(`SELECT id,name,email,company FROM clients WHERE firm_id=? AND deleted_at IS NULL
    AND (?='' OR instr(lower(name||' '||email||' '||coalesce(company,'')),lower(?))>0)
    ORDER BY name COLLATE NOCASE,id LIMIT 200`).all(firmId, search, search) as Array<{id:number;name:string;email:string;company:string|null}>;
}
