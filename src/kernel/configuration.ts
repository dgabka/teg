import { Type } from "@sinclair/typebox";
import { Value } from "@sinclair/typebox/value";
import { messages, modelCombination } from "../protocol/index.ts";

const exact = { additionalProperties: false };
const { extensions, mcpServers, confinement } = messages.launchSpec.properties;
const path = Type.String({ pattern: "^[^\\u0000]+$" });
const forge = Type.Object({
  host: Type.String({ pattern: "^[a-zA-Z0-9](?:[a-zA-Z0-9-]*[a-zA-Z0-9])?(?:\\.[a-zA-Z0-9](?:[a-zA-Z0-9-]*[a-zA-Z0-9])?)*$" }),
  kind: Type.Optional(Type.Literal("github")),
  mirrorOnly: Type.Optional(Type.Boolean()),
}, exact);
export const forgeGateDefaults = { firstResultTimeoutMs: 600_000, completionTimeoutMs: 7_200_000 };
const timeout = Type.Optional(Type.Integer({ minimum: 1, maximum: Number.MAX_SAFE_INTEGER }));
const configuration = Type.Object({
  checkouts: Type.Array(path),
  forges: Type.Optional(Type.Array(forge)),
  forgeGate: Type.Optional(Type.Object({ firstResultTimeoutMs: timeout, completionTimeoutMs: timeout }, exact)),
  roles: Type.Array(Type.Object({
    name: Type.String({ minLength: 1, maxLength: 256, pattern: "\\S" }),
    kind: Type.Union([Type.Literal("specialist"), Type.Literal("chief")]),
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
  let hasChief = false;
  for (const [i, role] of value.roles.entries()) {
    if (names.has(role.name)) throw new Error(`/roles/${i}/name: Duplicate Role name`);
    names.add(role.name);
    if (role.kind === "chief") {
      if (hasChief) throw new Error(`/roles/${i}/kind: Only one chief Role is allowed`);
      if ("localSockets" in role) throw new Error(`/roles/${i}/localSockets: Not allowed for chief`);
      hasChief = true;
    }
  }
  if (!hasChief) throw new Error("/roles: Expected one Role of kind chief");
  const hosts = new Set<string>();
  for (const [i, forge] of (value.forges ?? []).entries()) {
    const host = forge.host.toLowerCase();
    if (hosts.has(host)) throw new Error(`/forges/${i}/host: Duplicate forge host`);
    if (host !== "github.com" && !forge.kind && !forge.mirrorOnly) {
      throw new Error(`/forges/${i}/kind: Expected a forge kind unless the host is mirror-only`);
    }
    hosts.add(host);
  }
  const { firstResultTimeoutMs, completionTimeoutMs } = { ...forgeGateDefaults, ...value.forgeGate };
  if (completionTimeoutMs < firstResultTimeoutMs) {
    throw new Error("/forgeGate/completionTimeoutMs: Must be at least firstResultTimeoutMs");
  }
  return value;
}
