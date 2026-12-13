import { describe,it,expect } from "vitest";
import { escapeHtml, missingBullets, addDays } from "../src/helpers.js";

describe("template helpers",()=>{
  it("escapes substituted values",()=>{
    expect(escapeHtml("<b>Acme</b>")).toBe("&lt;b&gt;Acme&lt;/b&gt;");
  });
  it("builds missing document bullets",()=>{
    expect(missingBullets(["PAN","Bank"])).toBe("• PAN\n• Bank");
  });
  it("calculates fire dates",()=>{
    expect(addDays("2026-01-20",-7)).toBe("2026-01-13");
    expect(addDays("2026-01-20",3)).toBe("2026-01-23");
  });
});
