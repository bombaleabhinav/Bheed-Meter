import { describe, expect, it } from "vitest";
import { isEmailAllowed } from "@/lib/supabase/env";
import { safeNextPath } from "@/lib/auth";

describe("isEmailAllowed (MANAGER_ALLOWED_EMAILS)", () => {
  it("allows any signed-in email when the list is empty", () => {
    expect(isEmailAllowed("a@b.com", "")).toBe(true);
    expect(isEmailAllowed(null, "")).toBe(false);
  });
  it("matches exact emails and @domains, case-insensitively", () => {
    const list = "ops@punemetro.in, @mahametro.org";
    expect(isEmailAllowed("OPS@punemetro.in", list)).toBe(true);
    expect(isEmailAllowed("someone@mahametro.org", list)).toBe(true);
    expect(isEmailAllowed("someone@gmail.com", list)).toBe(false);
    expect(isEmailAllowed("x@evilmahametro.org", list)).toBe(false);
  });
});

describe("safeNextPath", () => {
  it("only allows /manager paths", () => {
    expect(safeNextPath("/manager")).toBe("/manager");
    expect(safeNextPath("/manager/x?y=1")).toBe("/manager/x?y=1");
    expect(safeNextPath("https://evil.com")).toBe("/manager");
    expect(safeNextPath("//evil.com/manager")).toBe("/manager");
    expect(safeNextPath("/manager/login")).toBe("/manager");
    expect(safeNextPath(null)).toBe("/manager");
  });
});
