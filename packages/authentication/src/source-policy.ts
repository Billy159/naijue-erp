import type { AuthenticationPolicy } from "./ports.ts";

export function createSourceAuthenticationPolicy(sessionTtlSeconds: number): AuthenticationPolicy {
  return Object.freeze({
    sessionTtlSeconds,
    activeEmploymentStatuses: Object.freeze(["在职"]),
    roleHallScopes: Object.freeze({ ADMIN: "OPTIONAL_HALL", FINANCE: "OPTIONAL_HALL", WAREHOUSE: "OPTIONAL_HALL", SALESPERSON: "REQUIRED_HALL" } as const),
    assertNewPassword(password: string): void {
      if (typeof password !== "string" || password.length < 8 || /[\0\r\n]/.test(password) || Buffer.byteLength(password, "utf8") > 1024) throw new Error("Password change rejected");
    }
  });
}
