import { describe, expect, it } from "vitest";
import { passkeyName, passkeyProvider } from "../../shared/aaguid";

describe("passkey 名稱", () => {
  it("認得 Apple 密碼和 Bitwarden", () => {
    expect(passkeyName("iPhone", "fbfc3007-154e-4ecc-8c0b-6e020557d7bd")).toBe("Apple Passwords · iPhone");
    expect(passkeyName("iPhone", "D548826E-79B4-DB40-A3D8-11116F7E8349")).toBe("Bitwarden · iPhone");
  });
  it("不認得或全零就只用裝置名", () => {
    expect(passkeyName("Mac", "00000000-0000-0000-0000-000000000000")).toBe("Mac");
    expect(passkeyName("", undefined)).toBe("Passkey");
    expect(passkeyProvider(undefined)).toBeNull();
  });
  it("名稱最長 40 字", () => {
    expect(passkeyName("x".repeat(60), "d548826e-79b4-db40-a3d8-11116f7e8349").length).toBe(40);
  });
});
