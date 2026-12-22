import { read, write } from "node:fs";
import { readFile } from "node:fs/promises";
import { setTimeout as delay } from "node:timers/promises";
import { promisify } from "node:util";
import {
  agentDelivery, channelEnv, channelFd, decode, encode, helloResponse, identitySchema,
  launchEnv, lines, messages, receive, reportOutcome, sameLaunch, validate, version,
} from "../protocol/index.ts";
import type { JournalReport, ReportOutcome, ReportReceipt } from "../protocol/index.ts";

const customType = "teg-task";
const reportType = "teg-report";
const receiptType = "teg-report-receipt";

type Pi = {
  on(event: "session_start", handler: (event: unknown, ctx: { sessionManager: { getSessionFile(): string | undefined } }) => void): void;
  on(event: "session_shutdown", handler: () => void): void;
  on(event: "session_before_compact", handler: () => { cancel: true }): void;
  appendEntry(customType: string, data: object): void;
  registerTool(tool: {
    name: string; label: string; description: string; parameters: typeof reportOutcome;
    execute(id: string, input: unknown): Promise<{ content: { type: "text"; text: string }[] }>;
  }): void;
  sendMessage(message: { customType: string; content: string; display: boolean; details: { id: string } },
    options: { deliverAs: "followUp"; triggerTurn: true }): void;
};

async function retryNonblocking<T>(operation: () => Promise<T>, signal: AbortSignal): Promise<T> {
  for (;;) {
    signal.throwIfAborted();
    try { return await operation(); }
    catch (error) {
      if (!(error instanceof Error && "code" in error && (error.code === "EAGAIN" || error.code === "EWOULDBLOCK"))) throw error;
      await delay(10, undefined, { signal });
    }
  }
}

async function* readDescriptor(fd: number, signal: AbortSignal): AsyncGenerator<Buffer> {
  const readFd = promisify(read);
  const buffer = Buffer.alloc(4096);
  for (;;) {
    const { bytesRead } = await retryNonblocking(() => readFd(fd, buffer, 0, buffer.length, null), signal);
    if (!bytesRead) return;
    yield buffer.subarray(0, bytesRead);
  }
}

async function conversationLines(file: string | undefined) {
  if (!file) return [];
  const contents = await readFile(file, "utf8").catch((error: NodeJS.ErrnoException) => {
    if (error.code !== "ENOENT") throw error;
    return "";
  });
  // The final line may still be in the middle of an append.
  return contents.split("\n").slice(0, -1);
}

async function onDisk(file: string | undefined, id: string) {
  for (const line of await conversationLines(file)) {
    if (!line.includes(customType)) continue;
    const entry = JSON.parse(line);
    if (entry.type === "custom_message" && entry.customType === customType && entry.details?.id === id) return true;
  }
  return false;
}

async function* reportEntries(file: string | undefined) {
  for (const line of await conversationLines(file)) {
    if (!line.includes(reportType)) continue;
    const entry = JSON.parse(line);
    if (entry.type !== "custom") continue;
    if (entry.customType === reportType) yield validate(messages.reportOutcome, entry.data);
    if (entry.customType === receiptType) yield validate(messages.reportReceipt, entry.data);
  }
}

function fail(error: unknown): never {
  console.error("Teg extension:", error);
  process.exit(1);
}

export default async function teg(pi: Pi) {
  const stop = new AbortController();
  const { signal } = stop;
  try {
    if (process.env[channelEnv] !== String(channelFd)) throw new Error("Missing inherited Teg descriptor");
    const identity = decode(identitySchema, process.env[launchEnv] ?? "");
    // Bun does not send on this inherited descriptor when wrapped in net.Socket.
    const writeFd = promisify(write);
    async function writeFrame(frame: object) {
      const data = Buffer.from(encode(frame));
      for (let offset = 0; offset < data.length;) {
        const { bytesWritten } = await retryNonblocking(() => writeFd(channelFd, data, offset, data.length - offset, null), signal);
        if (!bytesWritten) throw new Error("Teg descriptor did not accept a message");
        offset += bytesWritten;
      }
    }
    let sent = Promise.resolve();
    function send(frame: object) {
      sent = sent.then(() => writeFrame(frame));
      return sent;
    }
    await send({ ...identity, kind: "hello", version });
    const reader = lines(readDescriptor(channelFd, signal));
    const reply = await receive(helloResponse, reader);
    if (reply.kind === "reject") throw new Error(`Hello rejected: ${reply.reason}`);
    if (!sameLaunch(identity, reply)) throw new Error("Wrong launch in hello reply");
    console.error(`Teg: kernel acknowledged ${reply.agentId} launch ${reply.launchNumber}`);
    pi.on("session_before_compact", () => ({ cancel: true }));
    pi.on("session_shutdown", () => stop.abort());
    let submit: ((outcome: ReportOutcome) => Promise<void>) | undefined;
    if (reply.roleKind === "specialist") pi.registerTool({ name: "report_task_outcome", label: "Report Task outcome",
      description: "Report this Task attempt as done, failed or blocked, with a short summary. Include the commit ID when reporting code done.",
      parameters: reportOutcome,
      async execute(_id, input) {
        if (!submit) throw new Error("No Teg Conversation is open");
        await submit(validate(reportOutcome, input));
        return { content: [{ type: "text", text: "Task outcome applied by the kernel." }] };
      },
    });
    pi.on("session_start", (_event, { sessionManager }) => {
      let sequence = 0;
      const pending = new Map<number, JournalReport>();
      const loaded = (async () => {
        for await (const entry of reportEntries(sessionManager.getSessionFile())) {
          if (entry.kind === "report-outcome") {
            sequence = Math.max(sequence, entry.sequence);
            pending.set(entry.sequence, entry);
          } else pending.delete(entry.sequence);
        }
      })();
      let reporting = loaded.then(async () => {
        await Promise.all([...pending.values()].sort((a, b) => a.sequence - b.sequence).map(send));
      });
      void reporting.catch(error => { if (!signal.aborted) fail(error); });
      const waiters = new Map<number, (receipt: ReportReceipt) => void>();
      submit = async outcome => {
        signal.throwIfAborted();
        const receipt = Promise.withResolvers<ReportReceipt>();
        const disconnected = () => receipt.reject(new Error("Teg channel closed before the outcome receipt"));
        signal.addEventListener("abort", disconnected, { once: true });
        let ownSequence: number | undefined;
        reporting = reporting.then(async () => {
          signal.throwIfAborted();
          const report = validate(messages.reportOutcome, { ...outcome, version, kind: "report-outcome", sequence: ++sequence });
          pi.appendEntry(reportType, report);
          // Pi can buffer Conversation entries before its first write.
          for (;;) {
            let persisted = false;
            for await (const entry of reportEntries(sessionManager.getSessionFile())) {
              if (entry.kind === "report-outcome" && entry.sequence === sequence) { persisted = true; break; }
            }
            if (persisted) break;
            await delay(50, undefined, { signal });
          }
          ownSequence = report.sequence;
          pending.set(ownSequence, report);
          waiters.set(ownSequence, receipt.resolve);
          await send(report);
        });
        try {
          const [, verdict] = await Promise.all([reporting, receipt.promise]);
          if (verdict.status === "rejected") throw new Error(`Task outcome rejected: ${verdict.reason}`);
        } finally {
          signal.removeEventListener("abort", disconnected);
          if (ownSequence !== undefined) waiters.delete(ownSequence);
        }
      };
      const persisted = new Set<string>();
      let delivering = Promise.resolve();
      async function readChannel() {
        await loaded;
        for await (const line of reader) {
          const message = decode(agentDelivery, line);
          if (message.kind === "reject") throw new Error(`Message rejected: ${message.reason}`);
          if (message.kind === "report-receipt") {
            if (pending.delete(message.sequence)) pi.appendEntry(receiptType, message);
            waiters.get(message.sequence)?.(message);
            if (message.status === "rejected") console.error(`Teg: kernel rejected report ${message.sequence}: ${message.reason}`);
            continue;
          }
          // Pi can persist this message after a model turn that itself waits for a receipt.
          delivering = delivering.then(async () => {
            signal.throwIfAborted();
            const { id, taskId, attemptId, workspace, instructions } = message;
            if (!persisted.has(id)) {
              if (!await onDisk(sessionManager.getSessionFile(), id)) {
                pi.sendMessage({ customType, display: true, details: { id },
                  content: `Task: ${taskId}\nAttempt: ${attemptId}\nWorkspace: ${workspace ?? "none"}\n\n${instructions}`,
                }, { deliverAs: "followUp", triggerTurn: true });
                // Pi signals message_end before appending, and defers the first Conversation write.
                while (!await onDisk(sessionManager.getSessionFile(), id)) await delay(50, undefined, { signal });
              }
              persisted.add(id);
            }
            await send({ kind: "message-ack", version, id });
          });
          void delivering.catch(error => { if (!signal.aborted) fail(error); });
        }
      }
      void readChannel().then(() => stop.abort(), error => { if (!signal.aborted) fail(error); });
    });
  } catch (error) {
    fail(error);
  }
}
