import assert from "node:assert/strict";
import { test } from "node:test";
import { decode, encode } from "../src/ui/share.ts";

test("programs survive the trip through a link", async () => {
  for (const code of ["", "let a = '✓ é 😀';\n\tconsole.log(a);", "x+/=&#".repeat(5000)]) {
    const hash = await encode(code, 41);
    assert.match(hash, /^[\w&=-]+$/);
    assert.deepEqual(await decode("#" + hash), { code, step: 41 });
  }
});

test("damaged and hostile links are refused", async () => {
  const good = await encode("console.log(1);".repeat(20), 0), bomb = await encode("a".repeat(5_000_000), 0);
  for (const bad of ["", "#step=3", "#code=", "#code=%%%", "#code=zzzz", "#" + good.slice(0, 25), "#" + bomb]) assert.equal(await decode(bad), null, bad.slice(0, 40));
  assert.equal((await decode("#" + good.replace(/step=.*/, "step=-9e99")))!.step, 0);
});
