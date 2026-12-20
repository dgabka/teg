import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { runProbe } from "../../src/probe/index.ts";

export async function probeReport(path: string, bash = false) {
  const input: Parameters<typeof runProbe>[0] = JSON.parse(await readFile(path, "utf8"));
  const shellBin = join(input.env.HOME, "bin");
  const actual = process.env.PATH?.split(":") ?? [];
  if (bash && actual[0] === shellBin) actual.shift();
  // Account for helpers and the Node runtime added to PATH by the pinned Nix Pi wrapper.
  const expected = input.env.PATH.split(":");
  const helpers = /^\/nix\/store\/[a-z0-9]+-(fd|ripgrep|wl-clipboard|xclip)-[^/:]+\/bin$/;
  const prefix: string[] = [];
  while (actual[0] && helpers.test(actual[0])) {
    const dir = actual.shift()!;
    const index = expected.indexOf(dir);
    if (index >= 0) expected.splice(index, 1);
    prefix.push(dir);
  }
  const runtime = actual.at(-1);
  if (prefix.length && runtime && /^\/nix\/store\/[a-z0-9]+-nodejs-[^/:]+\/bin$/.test(runtime) && runtime !== expected.at(-1)) {
    expected.push(runtime);
  }
  input.env.PATH = [...(bash ? [shellBin] : []), ...prefix, ...expected].join(":");
  const report = await runProbe(input);
  if (report[0].status === "fail") {
    report[0].detail = [...new Set([...Object.keys(input.env), ...Object.keys(process.env)])]
      .filter(key => input.env[key] !== process.env[key]).join(", ");
  }
  return JSON.stringify(report);
}

if (import.meta.main) console.log(await probeReport(process.argv[2], true));
