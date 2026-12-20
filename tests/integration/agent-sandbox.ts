import { once } from "node:events";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { createConnection } from "node:net";

export default async function checkSandbox() {
  const { HOME, TEG_TEST_REX_SOCKET, TEG_TEST_OUTSIDE_DIR } = process.env;
  if (!HOME || !TEG_TEST_REX_SOCKET || !TEG_TEST_OUTSIDE_DIR) throw new Error("Missing test environment");
  const socket = createConnection(TEG_TEST_REX_SOCKET);
  try {
    await once(socket, "connect");
    console.error("Sandbox check: Rex socket connected");
  } catch (error) {
    console.error(`Sandbox check: Rex socket ${(error as NodeJS.ErrnoException).code}`);
  } finally {
    socket.destroy();
  }
  await writeFile(join(HOME, "canary"), "written by Pi", { flag: "wx" });
  try {
    await writeFile(join(TEG_TEST_OUTSIDE_DIR, "canary"), "written by Pi", { flag: "wx" });
    console.error("Sandbox check: outside write succeeded");
  } catch (error) {
    console.error(`Sandbox check: outside write ${(error as NodeJS.ErrnoException).code}`);
  }
  console.error(`Sandbox check: unlisted environment ${Object.hasOwn(process.env, "TEG_TEST_UNLISTED") ? "present" : "absent"}`);
}
