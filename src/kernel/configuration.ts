import { Type } from "@sinclair/typebox";
import { Value } from "@sinclair/typebox/value";
import { messages, modelCombination } from "../protocol/index.ts";

const exact = { additionalProperties: false };
const { extensions, mcpServers, confinement } = messages.launchSpec.properties;
const path = Type.String({ pattern: "^[^\\u0000]+$" });
const configuration = Type.Object({
  checkouts: Type.Array(path),
  roles: Type.Array(Type.Object({
    name: Type.String({ minLength: 1, maxLength: 256, pattern: "\\S" }),
    kind: Type.Literal("specialist"),
    model: modelCombination,
    instructions: path,
    extensions,
    mcpServers,
    localSockets: Type.Optional(confinement.properties.localSockets),
  }, exact)),
}, exact);

export function parseConfiguration(json: string) {
  let value: unknown;
  try { value = JSON.parse(json); }
  catch { throw new Error("Invalid JSON"); }
  if (!Value.Check(configuration, value)) {
    const error = Value.Errors(configuration, value).First()!;
    throw new Error(`${error.path || "/"}: ${error.message}`);
  }
  const names = new Set<string>();
  for (const [i, role] of value.roles.entries()) {
    if (names.has(role.name)) throw new Error(`/roles/${i}/name: Duplicate Role name`);
    names.add(role.name);
  }
  return value;
}
