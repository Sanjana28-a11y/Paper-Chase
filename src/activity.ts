import { db } from "./db.js";

export interface ActivityQuery {
  firmId: number;
  requestId?: number;
  type?: string;
  page: number;
  pageSize: number;
}

export interface ActivityPage {
  items: Array<{
    id: number;
    type: string;
    request_id: number | null;
    request_title: string | null;
    created_at: string;
    event_count: number;
    file_count: number;
    client_count: number | null;
    distinct_client_count: number;
    client_names: string | null;
    detail_json: string;
  }>;
  total: number;
  page: number;
  pageSize: number;
  totalPages: number;
}

export function activityLabel(item: ActivityPage["items"][number]) {
  const client = item.client_names || "A client";
  const count = item.event_count;
  const reminderSummary = () => {
    const reminders = `${count} reminder${count === 1 ? "" : "s"} sent`;
    const clients = item.distinct_client_count;
    return clients > 0 ? `${reminders} to ${clients} client${clients === 1 ? "" : "s"}` : reminders;
  };
  const details = JSON.parse(item.detail_json || "{}") as Record<string, unknown>;
  switch (item.type) {
    case "reminder_sent":
    case "manual_nudge": return reminderSummary();
    case "escalated": {
      const clients = item.client_count ?? count;
      return `Escalation sent to you: ${clients} ${clients === 1 ? "client is" : "clients"} still missing documents`;
    }
    case "files_uploaded": {
      const files = item.file_count || count;
      const clients = item.distinct_client_count;
      return `${files} document${files === 1 ? "" : "s"} uploaded by ${clients} client${clients === 1 ? "" : "s"}`;
    }
    case "client_added": return `Client added: ${client}`;
    case "client_removed": return `${client} removed from request${details.kept_history ? " (history kept)" : ""}`;
    case "client_marked_complete": return `${client} marked complete`;
    case "client_created": return `Client added to directory: ${String(details.email || "")}`;
    case "client_updated": return `Client details updated: ${String(details.email || "")}`;
    case "client_archived": return `Client archived: ${String(details.email || "")}`;
    case "clients_imported": return `${count} clients imported`;
    case "clients_updated": return "Request clients updated";
    case "request_created": return "Request created";
    case "request_edited":
    case "request_updated": return "Request updated";
    case "request_activated": return "Collection activated";
    case "request_status_changed": return "Request status changed";
    case "initial_email_sent": return `First email sent to ${client}`;
    case "document_added": return "Document added";
    case "document_removed": return `Document removed: ${String(details.name || "")}`;
    case "document_updated": return `Document updated: ${String(details.name || "")}`;
    case "documents_updated": return `${count} request documents updated`;
    case "schedule_updated":
    case "schedule_step_updated": return "Reminder schedule updated";
    case "initial_email_updated": return "First email updated";
    case "test_email_sent": return `Test email sent to ${String(details.to || "you")}`;
    case "message_sent": return `Message sent to ${client}`;
    case "demo_clock_reset": return "Demo clock reset";
    case "seeded": return "Demo data loaded";
    default: return item.type.replaceAll("_", " ");
  }
}

export function activityIcon(item: ActivityPage["items"][number]) {
  if (item.type === "files_uploaded") return "upload";
  if (item.type === "manual_nudge" || item.type === "reminder_sent") return "mail";
  if (item.type === "escalated") return "alert";
  if (item.type === "client_added") return "person";
  if (item.type === "request_activated") return "check";
  if (item.type === "seeded" || item.type === "demo_clock_reset") return "clock";
  return "file";
}

const groupedEvents = `
  WITH filtered AS (
    SELECT e.id, e.type, e.request_id, e.request_client_id, e.detail_json, e.created_at,
      r.title AS request_title,
      COALESCE(c.name, json_extract(e.detail_json, '$.email')) AS client_name
    FROM events e
    LEFT JOIN requests r ON r.id=e.request_id
    LEFT JOIN request_clients rc ON rc.id=e.request_client_id
    LEFT JOIN clients c ON c.id=rc.client_id
    WHERE e.firm_id=?
      AND (? IS NULL OR e.request_id=?)
  ), sequenced AS (
    SELECT *,
      LAG(type) OVER (ORDER BY created_at DESC, id DESC) AS previous_type,
      LAG(request_id) OVER (ORDER BY created_at DESC, id DESC) AS previous_request_id
    FROM filtered
  ), islands AS (
    SELECT *,
      SUM(CASE WHEN type=previous_type AND request_id IS previous_request_id THEN 0 ELSE 1 END)
        OVER (ORDER BY created_at DESC, id DESC) AS event_group
    FROM sequenced
  ), grouped AS (
    SELECT MAX(id) AS id, type, request_id, request_title, MAX(created_at) AS created_at,
      COUNT(*) AS event_count,
      COALESCE(SUM(CAST(json_extract(detail_json, '$.count') AS INTEGER)), COUNT(*)) AS file_count,
      MAX(CAST(json_extract(detail_json, '$.client_count') AS INTEGER)) AS client_count,
      COUNT(DISTINCT request_client_id) AS distinct_client_count,
      GROUP_CONCAT(client_name, ', ') AS client_names,
      MAX(detail_json) AS detail_json
    FROM islands
    GROUP BY event_group, type, request_id, request_title
  )
`;

export function getActivity(query: ActivityQuery): ActivityPage {
  const { firmId, requestId = null, type = null, pageSize } = query;
  const filterValues = [firmId, requestId, requestId];
  const total = (db.prepare(`${groupedEvents} SELECT COUNT(*) AS count FROM grouped WHERE (? IS NULL OR type=?)`)
    .get(...filterValues, type, type) as { count: number }).count;
  const totalPages = Math.max(1, Math.ceil(total / pageSize));
  const page = Math.min(Math.max(1, Math.floor(query.page)), totalPages);
  const items = db.prepare(`${groupedEvents}
    SELECT * FROM grouped WHERE (? IS NULL OR type=?) ORDER BY created_at DESC, id DESC LIMIT ? OFFSET ?`)
    .all(...filterValues, type, type, pageSize, (page - 1) * pageSize) as ActivityPage["items"];

  return { items, total, page, pageSize, totalPages };
}

export function listActivityTypes(firmId: number) {
  return db.prepare("SELECT DISTINCT type FROM events WHERE firm_id=? ORDER BY type")
    .all(firmId) as { type: string }[];
}

export function listActivityRequests(firmId: number) {
  return db.prepare(`SELECT DISTINCT r.id, r.title FROM requests r
    JOIN events e ON e.request_id=r.id WHERE r.firm_id=? ORDER BY r.title`)
    .all(firmId) as { id: number; title: string }[];
}

export function activityPageNumbers(page: number, totalPages: number) {
  const values = new Set<number>([1, totalPages]);
  for (let current = Math.max(1, page - 2); current <= Math.min(totalPages, page + 2); current++) values.add(current);
  return [...values].sort((a, b) => a - b);
}
