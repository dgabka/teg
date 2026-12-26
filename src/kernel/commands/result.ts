import type { RejectionReason } from "../../protocol/index.ts";

export const ok = <T>(value: T) => ({ ok: true as const, value });
export const reject = (reason: RejectionReason, detail?: string) => ({ ok: false as const, reason, ...(detail !== undefined && { detail }) });
