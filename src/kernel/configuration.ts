import { Type } from "@sinclair/typebox";
import type { Static } from "@sinclair/typebox";
import { Value } from "@sinclair/typebox/value";
import { commandGate, messages, modelCombination, operationDefinitionSummary, roleKind, verdictGateSummary } from "../protocol/index.ts";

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
const verdictGate = Type.Object({ ...verdictGateSummary.properties, instructions: path }, exact);
const gate = Type.Union([verdictGate, commandGate]);
const operationDefinition = Type.Object({ ...operationDefinitionSummary.properties, gates: Type.Array(gate) }, exact);
export type OperationDefinition = Static<typeof operationDefinition>;

const configuration = Type.Object({
  checkouts: Type.Array(path),
  forges: Type.Optional(Type.Array(forge)),
  forgeGate: Type.Optional(Type.Object({ firstResultTimeoutMs: timeout, completionTimeoutMs: timeout }, exact)),
  operationDefinitions: Type.Optional(Type.Array(operationDefinition)),
  roles: Type.Array(Type.Object({
    name: Type.String({ minLength: 1, maxLength: 256, pattern: "\\S" }),
    kind: roleKind,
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
    let error = Value.Errors(configuration, value).First()!;
    if (error.schema === gate && error.value && typeof error.value === "object" && !Array.isArray(error.value)) {
      const kind = "kind" in error.value ? error.value.kind : undefined;
      const index = kind === "verdict" ? 0 : kind === "command" ? 1 : -1;
      if (index < 0) throw new Error(`${error.path}/kind: Expected verdict or command`);
      error = error.errors[index].First()!;
    }
    throw new Error(`${error.path || "/"}: ${error.message}`);
  }
  const roles = new Map<string, Static<typeof roleKind>>();
  let hasChief = false;
  for (const [i, role] of value.roles.entries()) {
    if (roles.has(role.name)) throw new Error(`/roles/${i}/name: Duplicate Role name`);
    roles.set(role.name, role.kind);
    if (role.kind === "chief") {
      if (hasChief) throw new Error(`/roles/${i}/kind: Only one chief Role is allowed`);
      if ("localSockets" in role) throw new Error(`/roles/${i}/localSockets: Not allowed for chief`);
      hasChief = true;
    }
  }
  if (!hasChief) throw new Error("/roles: Expected one Role of kind chief");
  function requireRole(name: string, kind: "director" | "specialist", field: string) {
    const actual = roles.get(name);
    if (!actual) throw new Error(`${field}: Unknown Role`);
    if (actual !== kind) throw new Error(`${field}: Expected a ${kind} Role`);
  }
  const definitions = new Set<string>();
  for (const [i, definition] of (value.operationDefinitions ?? []).entries()) {
    const field = `/operationDefinitions/${i}`;
    if (definitions.has(definition.name)) throw new Error(`${field}/name: Duplicate Operation definition name`);
    definitions.add(definition.name);
    requireRole(definition.director, "director", `${field}/director`);
    function requireStaffed(name: string, field: string) {
      requireRole(name, "specialist", field);
      if (!Object.hasOwn(definition.staffing, name)) throw new Error(`${field}: Role is not in staffing`);
    }
    for (const name of Object.keys(definition.staffing)) {
      requireRole(name, "specialist", `${field}/staffing/${name.replaceAll("~", "~0").replaceAll("/", "~1")}`);
    }
    requireStaffed(definition.planner, `${field}/planner`);
    const gates = new Set<string>();
    for (const [j, gate] of definition.gates.entries()) {
      const gateField = `${field}/gates/${j}`;
      if (gates.has(gate.name)) throw new Error(`${gateField}/name: Duplicate Gate name`);
      gates.add(gate.name);
      if (gate.kind === "verdict") requireStaffed(gate.role, `${gateField}/role`);
    }
  }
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
