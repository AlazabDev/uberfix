import { assertEquals } from "https://deno.land/std@0.224.0/assert/mod.ts";
import { isAllowedMediaType, isSafePublicMediaUrl } from "./media-url.ts";

Deno.test("a public https file link is accepted", () => {
  assertEquals(isSafePublicMediaUrl("https://cdn.example.com/files/photo.jpg"), true);
});

Deno.test("non-https, internal and credentialed links are rejected", () => {
  for (const url of [
    "http://cdn.example.com/a.jpg", "https://127.0.0.1/a.jpg", "https://[::1]/a.jpg", "https://localhost/a.jpg",
    "https://files.internal/a.jpg", "https://user:pass@example.com/a.jpg", "https://example.com:8443/a.jpg", "ftp://example.com/a.jpg", "not a url",
  ]) assertEquals(isSafePublicMediaUrl(url), false, url);
});

Deno.test("only WhatsApp media types are accepted", () => {
  assertEquals(isAllowedMediaType("image"), true);
  assertEquals(isAllowedMediaType("template"), false);
});
