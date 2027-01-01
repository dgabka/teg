import { once } from "node:events";
import { mkdir, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import type { IncomingHttpHeaders } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { zstdDecompressSync } from "node:zlib";
import type { ModelLogin } from "../kernel/index.ts";

export function scriptedModelLogin(baseUrl: string): ModelLogin {
  // The scripted Codex endpoint uses an unsigned placeholder, not a real login.
  const claim = Buffer.from(JSON.stringify({ "https://api.openai.com/auth": { chatgpt_account_id: "fixture" } })).toString("base64url");
  return { async issue({ agentDirs }) {
    const expires = Date.now() + 3_600_000;
    for (const dir of agentDirs) {
      await mkdir(dir, { recursive: true });
      await writeFile(join(dir, "auth.json"), JSON.stringify({ "openai-codex": {
        type: "oauth", access: `fixture.${claim}.test`, refresh: "not-issued-by-teg", expires,
      } }), { mode: 0o600 });
      await writeFile(join(dir, "models.json"), JSON.stringify({ providers: { "openai-codex": { baseUrl } } }));
      await writeFile(join(dir, "settings.json"), JSON.stringify({ transport: "sse", cacheWarming: "off" }));
    }
    return { expires };
  } };
}

type Reply = string | { text: string; inputTokens: number } | { error: "context_length_exceeded" }
  | { tool: string; args: Record<string, unknown> };

export async function startScriptedModel(replies: readonly (Reply | ((body: string) => Reply | Promise<Reply>))[]) {
  const requests: { method?: string; url?: string; headers: IncomingHttpHeaders; body: string }[] = [];
  const server = createServer(async (req, res) => {
    const request = { method: req.method, url: req.url, headers: req.headers, body: "" };
    const index = requests.push(request) - 1;
    try {
      const chunks: Buffer[] = [];
      for await (const chunk of req) chunks.push(chunk);
      const raw = Buffer.concat(chunks);
      request.body = (req.headers["content-encoding"] === "zstd" ? zstdDecompressSync(raw) : raw).toString();
      const step = replies[index];
      const reply = typeof step === "function" ? await step(request.body) : step;
      if (req.method !== "POST" || !req.url?.endsWith("/responses") || reply === undefined) {
        res.writeHead(400).end("Unexpected request to the scripted model");
        return;
      }
      if (typeof reply === "object" && "error" in reply) {
        res.writeHead(400, { "content-type": "application/json" }).end(JSON.stringify({ error: {
          code: reply.error, type: "invalid_request_error", message: "Your input exceeds the context window of this model.",
        } }));
        return;
      }
      const response = typeof reply === "string" ? { text: reply, inputTokens: 1 } : reply;
      const inputTokens = "text" in response ? response.inputTokens : 1;
      const id = `fixture_${index}`;
      const item = "text" in response
        ? { type: "message", id, role: "assistant", content: [{ type: "output_text", text: response.text }] }
        : { type: "function_call", id, call_id: id, name: response.tool, arguments: JSON.stringify(response.args) };
      const events = [
        { type: "response.output_item.added", item: { ...item, arguments: "", content: [], status: "in_progress" } },
        ...("text" in response ? [
          { type: "response.content_part.added", part: { type: "output_text", text: "" } },
          { type: "response.output_text.delta", delta: response.text },
        ] : [{ type: "response.function_call_arguments.delta", delta: item.arguments }]),
        { type: "response.output_item.done", item: { ...item, status: "completed" } },
        { type: "response.completed", response: { status: "completed", usage: {
          input_tokens: inputTokens, output_tokens: 1, total_tokens: inputTokens + 1,
        } } },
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
