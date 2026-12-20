import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdir, readFile, realpath, rename, rm, writeFile } from "node:fs/promises";
import { isAbsolute, join } from "node:path";
import { promisify } from "node:util";
import type { ModelLogin } from "../../kernel/index.ts";

const exec = promisify(execFile);

export function piModelLogin(profile: string, env: NodeJS.ProcessEnv = process.env): ModelLogin {
  if (!isAbsolute(profile)) throw new Error("An absolute Pi profile path is required");
  return {
    async issue({ provider, minimumValidityMs, agentDirs }) {
      let access: string;
      try {
        const { stdout } = await exec("pi", ["auth", "print-bearer-token", "--provider", provider,
          "--min-expiry", `${minimumValidityMs}ms`], {
          env: { ...env, PI_CODING_AGENT_DIR: profile }, cwd: profile, timeout: 30_000, killSignal: "SIGKILL",
        });
        access = stdout.trim();
      } catch (error) {
        // Child diagnostics and stdout can contain credentials. Persist only the failure status.
        const { code, signal } = error as NodeJS.ErrnoException & { signal?: string };
        return { error: `pi auth print-bearer-token failed (${code ?? signal ?? "unknown error"})` };
      }
      let entry: Record<string, unknown> | undefined;
      let realProfile: string;
      try {
        realProfile = await realpath(profile);
        const auth = await readFile(join(realProfile, "auth.json"), "utf8");
        entry = JSON.parse(auth.replace(/^\uFEFF/, ""))[provider];
      } catch {
        return { error: "cannot read the Pi profile's auth.json after token export" };
      }
      const expires = entry?.expires;
      if (!access || /\s/.test(access) || entry?.type !== "oauth" || typeof expires !== "number" || !Number.isSafeInteger(expires)) {
        return { error: "Pi did not return a bearer token and a valid OAuth profile entry" };
      }
      const contents = JSON.stringify({ [provider]: { ...entry, access, refresh: "not-issued-by-teg" } });
      let failure: string | undefined;
      for (const dir of agentDirs) {
        try {
          await mkdir(dir, { recursive: true, mode: 0o700 });
          if (await realpath(dir) === realProfile) {
            failure = "Agent credential directory is the user's Pi profile";
            continue;
          }
          const temp = join(dir, `.auth-${randomUUID()}.tmp`);
          await writeFile(temp, contents, { flag: "wx", mode: 0o600 });
          try { await rename(temp, join(dir, "auth.json")); }
          finally { await rm(temp, { force: true }); }
        } catch (error) {
          failure ??= `cannot write Agent credentials (${(error as NodeJS.ErrnoException).code ?? "unknown error"})`;
        }
      }
      return failure ? { error: failure } : { expires };
    },
  };
}
