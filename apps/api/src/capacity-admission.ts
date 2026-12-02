import type { LoginAdmission } from "./login-admission.ts";

export type CapacityWriteKind = "session" | "upload";

export interface CapacityAdmissionLease extends ReturnType<LoginAdmission["acquire"]> {
  assertValid(): void;
  assertOperational?(): Promise<void>;
  complete?(knownOutcome: boolean): Promise<void>;
}

export interface CapacityAdmission {
  acquire(kind: CapacityWriteKind, signal?: AbortSignal): Promise<CapacityAdmissionLease>;
  close(): void;
}

export class CapacityAdmissionRejected extends Error {
  readonly code = "CAPACITY_ADMISSION_UNAVAILABLE";
  readonly statusCode = 503;
  readonly reason: string;
  readonly retryAfterSeconds: number;
  constructor(reason: string, retryAfterSeconds: number) {
    super("New session or upload capacity is temporarily unavailable");
    this.name = "CapacityAdmissionRejected";
    this.reason = reason;
    this.retryAfterSeconds = retryAfterSeconds;
  }
}
