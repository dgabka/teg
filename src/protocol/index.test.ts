import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { decode, lines, messages, ProtocolError } from "./index.ts";

const fixtures = JSON.parse(readFileSync(new URL("./fixtures/v1.json", import.meta.url), "utf8")) as {
  schema: keyof typeof messages;
  line: string;
  valid: boolean;
}[];

for (const { schema, line, valid } of fixtures) {
  test(`${schema} ${valid ? "accepts" : "rejects"} ${line}`, () => {
    if (valid) assert.deepEqual(decode(messages[schema], line), JSON.parse(line));
    else assert.throws(() => decode(messages[schema], line), ProtocolError);
  });
}

test("frames survive split UTF-8 and multiple messages in a chunk", async () => {
  const data = Buffer.from('{"agentId":"ż"}\n{}\n');
  const split = data.indexOf(0xc5) + 1;
  async function* chunks() {
    yield data.subarray(0, split);
    yield data.subarray(split);
  }
  const received = [];
  for await (const line of lines(chunks())) received.push(line);
  assert.deepEqual(received, ['{"agentId":"ż"}', "{}"]);
});

test("an incomplete final frame is rejected", async () => {
  async function* chunks() { yield Buffer.from("{}"); }
  await assert.rejects(lines(chunks()).next(), ProtocolError);
});
