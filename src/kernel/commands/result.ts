import type { RejectionReason } from "../../protocol/index.ts";

export const ok = <T>(value: T) => ({ ok: true as const, value });
export const reject = (reason: RejectionReason) => ({ ok: false as const, reason });
