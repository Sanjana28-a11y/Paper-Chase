import { z } from "zod";

export const clientInputSchema = z.object({
  name: z.string().trim().min(1, "Enter a client name.").max(160),
  email: z.string().trim().email("Enter a valid email address.").max(254).transform((value) => value.toLowerCase()),
  phone: z.string().trim().max(80).optional().default(""),
  company: z.string().trim().max(160).optional().default(""),
  notes: z.string().trim().max(2000).optional().default("")
});

export type ClientInput = z.infer<typeof clientInputSchema>;
export type ClientImportRow = ClientInput & { rowNumber: number; error: string | null };

function parseCsv(source: string) {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let quoted = false;
  for (let index = 0; index < source.length; index += 1) {
    const character = source[index];
    if (character === '"' && quoted && source[index + 1] === '"') {
      field += '"';
      index += 1;
    } else if (character === '"') {
      quoted = !quoted;
    } else if (character === "," && !quoted) {
      row.push(field.trim());
      field = "";
    } else if ((character === "\n" || character === "\r") && !quoted) {
      if (character === "\r" && source[index + 1] === "\n") index += 1;
      row.push(field.trim());
      if (row.some(Boolean)) rows.push(row);
      row = [];
      field = "";
    } else {
      field += character;
    }
  }
  if (quoted) throw new Error("A quoted CSV field is missing its closing quote.");
  row.push(field.trim());
  if (row.some(Boolean)) rows.push(row);
  return rows;
}

function parsePastedLine(line: string) {
  const angleAddress = line.match(/^(.*?)\s*<([^<>]+)>\s*$/);
  if (angleAddress) return [angleAddress[1].trim(), angleAddress[2].trim(), "", ""];
  const cells = parseCsv(line)[0] || [];
  return cells.length === 3 ? [cells[0], cells[1], "", cells[2]] : cells;
}

export function parseClientImport(source: string, format: "paste" | "csv"): ClientImportRow[] {
  const rawRows = format === "csv"
    ? parseCsv(source)
    : source.split(/\r?\n/).filter((line) => line.trim()).map(parsePastedLine);
  if (!rawRows.length) return [];
  const first = rawRows[0].map((cell) => cell.toLowerCase());
  const hasHeader = first.includes("name") && first.includes("email");
  const headers = hasHeader ? first : ["name", "email", "phone", "company"];
  return rawRows.slice(hasHeader ? 1 : 0).map((cells, index) => {
    const sourceValues: Record<string, string> = {};
    headers.forEach((header, cellIndex) => {
      sourceValues[header] = cells[cellIndex] || "";
    });
    const candidate = {
      name: sourceValues.name || "",
      email: sourceValues.email || "",
      phone: sourceValues.phone || "",
      company: sourceValues.company || "",
      notes: ""
    };
    const parsed = clientInputSchema.safeParse(candidate);
    return {
      ...candidate,
      rowNumber: index + (hasHeader ? 2 : 1),
      error: parsed.success ? null : parsed.error.issues[0]?.message || "Check this row."
    };
  });
}

export function validateClientImportRows(rows: Array<Record<string, unknown>>) {
  return rows.map((row) => clientInputSchema.safeParse(row));
}
