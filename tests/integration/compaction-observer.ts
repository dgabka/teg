import { appendFileSync } from "node:fs";
import { join } from "node:path";

type Pi = {
  on(event: "agent_settled", handler: () => void): void;
  on(event: "session_compact" | "session_compact_failed",
    handler: (event: { reason: string; aborted?: boolean }) => void): void;
};

export default function observeCompaction(pi: Pi) {
  const log = join(process.env.HOME!, "compaction-events");
  const record = (event: object) => appendFileSync(log, JSON.stringify(event) + "\n");
  pi.on("agent_settled", () => record({ type: "settled" }));
  pi.on("session_compact", ({ reason }) => record({ type: "compact", reason }));
  pi.on("session_compact_failed", ({ reason, aborted }) => record({ type: "failed", reason, aborted }));
}
