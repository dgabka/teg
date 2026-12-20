import assert from "node:assert/strict";
import { test } from "node:test";
import lock from "../../../package-lock.json" with { type: "json" };
import manifest from "../../../package.json" with { type: "json" };
import { sandbox } from "./index.ts";

test("the loaded sandbox runtime matches the exact manifest and lockfile pin", () => {
  const pin = manifest.dependencies["@anthropic-ai/sandbox-runtime"];
  assert.match(pin, /^\d+\.\d+\.\d+$/);
  assert.equal(lock.packages["node_modules/@anthropic-ai/sandbox-runtime"].version, pin);
  assert.equal(sandbox.runtimeVersion(), pin);
});
