import { spawnSync } from "node:child_process";
import { buildSandbox } from "../../src/adapters/sandbox/index.ts";
import { programs } from "../../src/paths.ts";
import type { LaunchSpec } from "../../src/protocol/index.ts";

const spec: LaunchSpec = JSON.parse(process.argv[2]);
process.chdir(spec.agentDir);
const sandbox = await buildSandbox(spec, [process.execPath, programs.probe, process.argv[3]], {});
try {
  const child = spawnSync("sh", ["-c", sandbox.command], { stdio: "inherit", env: sandbox.env,
    cwd: spec.workspace?.path ?? spec.agentDir, timeout: 15_000 });
  if (child.error) throw child.error;
  process.exitCode = child.status ?? 1;
} finally { sandbox.cleanup(); }
