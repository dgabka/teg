import { createInterface } from "node:readline";
import { probeReport } from "./probe-report.ts";

for await (const line of createInterface({ input: process.stdin, crlfDelay: Infinity })) {
  const { id, method, params } = JSON.parse(line);
  if (id === undefined) continue;
  let result: object;
  switch (method) {
    case "initialize":
      result = { protocolVersion: "2025-11-25", capabilities: { tools: {} }, serverInfo: { name: "probe", version: "1" } };
      break;
    case "tools/list":
      result = { tools: [{ name: "run", description: "Run the sandbox probe inside the MCP server",
        inputSchema: { type: "object", properties: { input: { type: "string" } }, required: ["input"] } }] };
      break;
    case "tools/call": {
      result = { content: [{ type: "text", text: await probeReport(params.arguments.input) }] };
      break;
    }
    default:
      console.log(JSON.stringify({ jsonrpc: "2.0", id, error: { code: -32601, message: "Method not found" } }));
      continue;
  }
  console.log(JSON.stringify({ jsonrpc: "2.0", id, result }));
}
