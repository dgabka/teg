import { writeSync } from "node:fs";
import { channelFd, encode, version } from "../../src/protocol/index.ts";

export default function wrongAttempt(pi: { on(event: "session_start", handler: () => void): void }) {
  pi.on("session_start", () => {
    writeSync(channelFd, encode({ kind: "report-outcome", version, sequence: 99,
      attemptId: "another-attempt", result: "failed", summary: "Not this Agent's attempt" }));
  });
}
