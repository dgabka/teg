import { access, constants, open, readFile, realpath, stat } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { parseConfiguration } from "../kernel/index.ts";
import type { KernelOptions, OperationDefinition } from "../kernel/index.ts";
import { within } from "../paths.ts";
import { maxFrameBytes, maxLaunchFrameBytes } from "../protocol/index.ts";

// Leave room in the launch frame for the kernel-generated fields (identity, Workspace, and Confinement).
const configurationBudget = maxLaunchFrameBytes - maxFrameBytes;
const maxGateInstructionsBytes = 64 * 1024;

export async function loadConfiguration(file: string, protectedDirectories: readonly string[]):
  Promise<Pick<KernelOptions, "roles" | "userCheckouts" | "forges" | "forgeGate" | "operationDefinitions">> {
  const directory = dirname(file);
  async function at<T>(field: string, operation: () => T | Promise<T>): Promise<T> {
    try { return await operation(); }
    catch (error) { throw new Error(`${file}${field}: ${error instanceof Error ? error.message : String(error)}`); }
  }
  const config = await at("", async () => parseConfiguration(await readFile(file, "utf8")));
  const userCheckouts = await Promise.all(config.checkouts.map((path, i) => at(` /checkouts/${i}`, async () => {
    const checkout = await realpath(resolve(directory, path));
    if (checkout === "/" || !(await stat(checkout)).isDirectory()) throw new Error("Expected a Checkout directory");
    return checkout;
  })));
  const checkoutBytes = Buffer.byteLength(JSON.stringify(userCheckouts));
  if (checkoutBytes > configurationBudget) throw new Error(`${file} /checkouts: Too large for a launch specification`);
  const protectedPaths = await Promise.all(protectedDirectories.map(path => realpath(path).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== "ENOENT") throw error;
    return path;
  })));
  const roles = new Map(await Promise.all(config.roles.map(async ({ name, instructions, extensions, ...role }, i) => {
    const text = await at(` /roles/${i}/instructions`, async () => {
      const path = resolve(directory, instructions);
      if (!(await stat(path)).isFile()) throw new Error("Expected a Role instructions file");
      return readFile(path, "utf8");
    });
    const files = await Promise.all((extensions ?? []).map((path, j) => at(` /roles/${i}/extensions/${j}`, async () => {
      const extension = await realpath(path);
      if (protectedPaths.some(directory => within(extension, directory))) throw new Error("Extension is in a protected directory");
      if (!(await stat(extension)).isFile()) throw new Error("Expected a Role extension file");
      await access(extension, constants.R_OK);
      return extension;
    })));
    // Pi needs to find sh on hosts without /bin/bash. Never inherit the user's PATH.
    const configured = { ...role, ...(extensions && { extensions: files }), env: { PATH: "/usr/bin:/bin" }, instructions: text };
    // The paths also appear in Confinement as read-only grants.
    const extensionBytes = Buffer.byteLength(JSON.stringify(files));
    if (Buffer.byteLength(JSON.stringify(configured)) + checkoutBytes + extensionBytes > configurationBudget) {
      throw new Error(`${file} /roles/${i}: Too large for a launch specification`);
    }
    return [name, configured] as const;
  })));
  const operationDefinitions: OperationDefinition[] = [];
  for (const [i, definition] of (config.operationDefinitions ?? []).entries()) {
    const gates: OperationDefinition["gates"] = [];
    for (const [j, gate] of definition.gates.entries()) {
      if (gate.kind === "command") { gates.push(gate); continue; }
      const instructions = await at(` /operationDefinitions/${i}/gates/${j}/instructions`, async () => {
        const source = await open(resolve(directory, gate.instructions), constants.O_RDONLY | constants.O_NONBLOCK);
        try {
          if (!(await source.stat()).isFile()) throw new Error("Expected a Gate instructions file");
          const bytes = Buffer.alloc(maxGateInstructionsBytes + 1);
          let size = 0;
          while (size < bytes.length) {
            const { bytesRead } = await source.read(bytes, size, bytes.length - size);
            if (!bytesRead) break;
            size += bytesRead;
          }
          if (size > maxGateInstructionsBytes) throw new Error("Gate instructions exceed 64 KiB");
          const text = bytes.toString("utf8", 0, size);
          if (!text.trim()) throw new Error("Gate instructions are empty");
          return text;
        } finally { await source.close(); }
      });
      gates.push({ ...gate, instructions });
    }
    operationDefinitions.push({ ...definition, gates });
  }
  return { roles, userCheckouts, forges: config.forges, forgeGate: config.forgeGate, operationDefinitions };
}
