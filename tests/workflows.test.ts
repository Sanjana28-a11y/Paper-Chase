import { describe, expect, it } from "vitest";
import { parseClientImport } from "../src/client-import.js";
import { calculateFireDate, invalidPlaceholders, isoDateSchema, scheduleRunIndex, wizardReadiness } from "../src/schedule.js";

describe("client import parsing", () => {
  it("parses pasted name/email forms and reports invalid rows", () => {
    const rows = parseClientImport([
      "Asha Rao <asha@example.com>",
      "Ben Shah, ben@example.com, Shah & Co.",
      "Broken Person, not-an-email"
    ].join("\n"), "paste");

    expect(rows).toHaveLength(3);
    expect(rows[0]).toMatchObject({ name: "Asha Rao", email: "asha@example.com", error: null });
    expect(rows[1]).toMatchObject({ name: "Ben Shah", email: "ben@example.com", company: "Shah & Co.", error: null });
    expect(rows[2].error).toMatch(/valid email/i);
  });

  it("parses quoted CSV columns and optional headers", () => {
    const rows = parseClientImport(
      'name,email,phone,company\r\n"Chandra, Kumar",chandra@example.com,555-0101,"Example, LLP"\r\n',
      "csv"
    );
    expect(rows).toEqual([expect.objectContaining({
      name: "Chandra, Kumar",
      email: "chandra@example.com",
      phone: "555-0101",
      company: "Example, LLP",
      error: null
    })]);
  });
});

describe("schedule and wizard validation", () => {
  it("accepts real calendar dates and rejects impossible dates", () => {
    expect(isoDateSchema.safeParse("2028-02-29").success).toBe(true);
    expect(isoDateSchema.safeParse("2027-02-29").success).toBe(false);
    expect(isoDateSchema.safeParse("2027-13-01").success).toBe(false);
  });

  it("calculates due-date and activation anchored dates and repeat indexes", () => {
    expect(calculateFireDate("2026-12-25", "2026-12-10T12:00:00.000Z", "due_date", -7)).toBe("2026-12-18");
    expect(calculateFireDate("2026-12-25", "2026-12-10T12:00:00.000Z", "activation", 2)).toBe("2026-12-12");
    expect(calculateFireDate("2026-12-25", null, "activation", 2)).toBeNull();
    expect(scheduleRunIndex("2026-12-20", "2026-12-16", 2)).toBe(2);
    expect(scheduleRunIndex("2026-12-15", "2026-12-16", 2)).toBe(-1);
  });

  it("checks placeholders and request activation readiness", () => {
    expect(invalidPlaceholders("Hello {{client_name}} {{unknown_field}}")).toEqual(["unknown_field"]);
    expect(wizardReadiness({
      documents: [{ name: "Tax record" }],
      clientCount: 1,
      emails: [{ subject: "Upload by {{due_date}}", body: "Use {{upload_link}}" }]
    }).ready).toBe(true);
    expect(wizardReadiness({ documents: [], clientCount: 0, emails: [] }).ready).toBe(false);
  });
});
