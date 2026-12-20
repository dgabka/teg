import { once } from "node:events";
import { createServer } from "node:http";
import type { IncomingHttpHeaders } from "node:http";
import type { AddressInfo } from "node:net";
import { zstdDecompressSync } from "node:zlib";

type Reply = string | { tool: string; args: Record<string, unknown> };

export async function startScriptedModel(replies: readonly Reply[]) {
  const requests: { method?: string; url?: string; headers: IncomingHttpHeaders; body: string }[] = [];
  const server = createServer(async (req, res) => {
    const request = { method: req.method, url: req.url, headers: req.headers, body: "" };
    const index = requests.push(request) - 1;
    try {
      const chunks: Buffer[] = [];
      for await (const chunk of req) chunks.push(chunk);
      const raw = Buffer.concat(chunks);
      request.body = (req.headers["content-encoding"] === "zstd" ? zstdDecompressSync(raw) : raw).toString();
      const reply = replies[index];
      if (req.method !== "POST" || !req.url?.endsWith("/responses") || reply === undefined) {
        res.writeHead(400).end("Unexpected request to the scripted model");
        return;
      }
      const id = `fixture_${index}`;
      const item = typeof reply === "string"
        ? { type: "message", id, role: "assistant", content: [{ type: "output_text", text: reply }] }
        : { type: "function_call", id, call_id: id, name: reply.tool, arguments: JSON.stringify(reply.args) };
      const events = [
        { type: "response.output_item.added", item: { ...item, arguments: "", content: [], status: "in_progress" } },
        ...(typeof reply === "string" ? [
          { type: "response.content_part.added", part: { type: "output_text", text: "" } },
          { type: "response.output_text.delta", delta: reply },
        ] : [{ type: "response.function_call_arguments.delta", delta: item.arguments }]),
        { type: "response.output_item.done", item: { ...item, status: "completed" } },
        { type: "response.completed", response: { status: "completed", usage: { input_tokens: 1, output_tokens: 1, total_tokens: 2 } } },
      ];
      res.writeHead(200, { "content-type": "text/event-stream" }).end(events.map(event => `data: ${JSON.stringify(event)}\n\n`).join(""));
    } catch {
      res.writeHead(400).end("Invalid request to the scripted model");
    }
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    requests,
    close: () => new Promise<void>((resolve, reject) => {
      server.close(error => error ? reject(error) : resolve());
      server.closeAllConnections();
    }),
  };
}
