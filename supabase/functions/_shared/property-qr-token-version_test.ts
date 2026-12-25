import { assertEquals } from "https://deno.land/std@0.224.0/assert/mod.ts";
import { createPropertyQrToken, verifyPropertyQrToken } from "./property-qr-token.ts";

const ID = "11111111-2222-4333-8444-555555555555";
const SECRET = "test-signing-secret";

Deno.test("codes issued before a revocation stop working after it", async () => {
  const oldToken = await createPropertyQrToken(ID, SECRET);
  assertEquals(await verifyPropertyQrToken(ID, oldToken, SECRET), true);
  assertEquals(await verifyPropertyQrToken(ID, oldToken, SECRET, 2), false);
});

Deno.test("a code issued after a revocation works for the current version only", async () => {
  const newToken = await createPropertyQrToken(ID, SECRET, 2);
  assertEquals(await verifyPropertyQrToken(ID, newToken, SECRET, 2), true);
  assertEquals(await verifyPropertyQrToken(ID, newToken, SECRET, 3), false);
  assertEquals(await verifyPropertyQrToken(ID, newToken, SECRET), false);
});
