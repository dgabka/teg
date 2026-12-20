import { readFile, realpath, stat } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { parseConfiguration } from "../kernel/index.ts";
import type { KernelOptions } from "../kernel/index.ts";
import { maxFrameBytes, maxLaunchFrameBytes } from "../protocol/index.ts";

// Leave room in the launch frame for the kernel-generated fields (identity, Workspace, and Confinement).
const configurationBudget = maxLaunchFrameBytes - maxFrameBytes;

export async function loadConfiguration(file: string): Promise<Pick<KernelOptions, "roles" | "userCheckouts">> {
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
  const roles = new Map(await Promise.all(config.roles.map(async ({ name, instructions, ...role }, i) => {
    const text = await at(` /roles/${i}/instructions`, async () => {
      const path = resolve(directory, instructions);
      if (!(await stat(path)).isFile()) throw new Error("Expected a Role instructions file");
      return readFile(path, "utf8");
    });
    // Pi needs to find sh on hosts without /bin/bash. Never inherit the user's PATH.
    const configured = { ...role, env: { PATH: "/usr/bin:/bin" }, instructions: text };
    if (Buffer.byteLength(JSON.stringify(configured)) + checkoutBytes > configurationBudget) {
      throw new Error(`${file} /roles/${i}: Too large for a launch specification`);
    }
    return [name, configured] as const;
  })));
  return { roles, userCheckouts };
}
