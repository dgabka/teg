import { Type } from "@sinclair/typebox";
import { probeReport } from "./probe-report.ts";

export default function probe(pi: { registerTool(tool: object): void }) {
  pi.registerTool({
    name: "extension_probe", label: "Sandbox probe", description: "Run the sandbox probe inside Pi",
    parameters: Type.Object({ input: Type.String() }),
    async execute(_id: string, { input }: { input: string }) {
      return { content: [{ type: "text", text: await probeReport(input) }] };
    },
  });
}
