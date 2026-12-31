const TOKEN_PREFIX = "uberfix-property-qr:v1:";

function toBase64Url(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

function fromBase64Url(value: string): Uint8Array | null {
  if (!/^[A-Za-z0-9_-]{43}$/.test(value)) return null;
  try {
    const padded = value.replace(/-/g, "+").replace(/_/g, "/") + "=";
    return Uint8Array.from(atob(padded), (char) => char.charCodeAt(0));
  } catch {
    return null;
  }
}

/** الإصدار 1 يطابق الرموز المطبوعة سابقًا؛ رفع إصدار العقار يُبطل كل ما صدر قبله. */
async function signature(propertyId: string, secret: string, version = 1): Promise<Uint8Array> {
  const tokenVersion = Number.isInteger(version) && version > 1 ? version : 1;
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const signed = await crypto.subtle.sign(
    "HMAC",
    key,
    new TextEncoder().encode(tokenVersion > 1 ? `${TOKEN_PREFIX}${propertyId}:v${tokenVersion}` : `${TOKEN_PREFIX}${propertyId}`),
  );
  return new Uint8Array(signed);
}

export async function createPropertyQrToken(propertyId: string, secret: string, version = 1): Promise<string> {
  return toBase64Url(await signature(propertyId, secret, version));
}

export async function verifyPropertyQrToken(
  propertyId: string,
  token: string,
  secret: string,
  version = 1,
): Promise<boolean> {
  const provided = fromBase64Url(token);
  if (!provided) return false;
  const expected = await signature(propertyId, secret, version);
  if (provided.length !== expected.length) return false;
  let mismatch = 0;
  for (let index = 0; index < expected.length; index += 1) {
    mismatch |= expected[index] ^ provided[index];
  }
  return mismatch === 0;
}
/** سرّ توقيع رموز QR؛ مصدر واحد حتى تتحقق كل الدوال من الرمز نفسه. */
export function propertyQrSigningSecret(): string {
  return Deno.env.get('UBERFIX_GATEWAY_JWT_SECRET') ?? '';
}
