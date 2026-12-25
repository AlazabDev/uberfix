import { sanitizeClientFrame } from './client-frames.ts';
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';

/**
 * UF.Bot voice relay — browser <-> Azure Voice Live (Foundry agent az-agent-maint).
 * The Entra token never reaches the browser; this function holds it and relays frames.
 * No agent-version is sent, so Voice Live always uses the latest published agent version.
 */
const PROJECT_ENDPOINT = (Deno.env.get('AZ_FOUNDRY_PROJECT_ENDPOINT') ?? '').replace(/\/+$/, '');
const AGENT_NAME = Deno.env.get('AZ_FOUNDRY_AGENT_NAME') ?? 'az-agent-maint';
const TENANT = Deno.env.get('AZ_TENANT_ID') ?? '';
const CLIENT_ID = Deno.env.get('AZ_CLIENT_ID') ?? '';
const CLIENT_SECRET = Deno.env.get('AZ_CLIENT_SECRET') ?? '';
const API_VERSION = Deno.env.get('AZ_VOICE_LIVE_API_VERSION') ?? '2026-07-15';
const MAX_FRAME = 256 * 1024;
const ACTIVE_USERS = new Set<string>();
const ALLOWED_ORIGINS = new Set([
  'https://uberfix.alazab.com',
  'https://uberfix.site',
  'https://www.uberfix.site',
  'https://uberfix.shop',
  'https://www.uberfix.shop',
  'https://uberfiix.lovable.app',
  'https://id-preview--c6adaf51-0eef-43e8-bf45-d65ac7ebe1aa.lovable.app',
  'http://localhost:8080',
  'http://127.0.0.1:8080',
]);

const match = PROJECT_ENDPOINT.match(/^https:\/\/([^.]+)\.services\.ai\.azure\.com\/api\/projects\/([^/?]+)/i);
const RESOURCE = match?.[1] ?? '';
const PROJECT = match?.[2] ?? '';

let cached: { value: string; exp: number } | null = null;
async function getToken(): Promise<string> {
  if (cached && cached.exp > Date.now() + 120_000) return cached.value;
  const res = await fetch(`https://login.microsoftonline.com/${TENANT}/oauth2/v2.0/token`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'client_credentials', client_id: CLIENT_ID, client_secret: CLIENT_SECRET, scope: 'https://ai.azure.com/.default' }),
  });
  const data = await res.json();
  if (!res.ok) throw new Error(`Entra token ${res.status}: ${data.error_description ?? data.error}`);
  cached = { value: data.access_token, exp: Date.now() + data.expires_in * 1000 };
  return cached.value;
}

Deno.serve(async (req) => {
  if (req.headers.get('upgrade')?.toLowerCase() !== 'websocket') {
    const configured = !!(RESOURCE && PROJECT && TENANT && CLIENT_ID && CLIENT_SECRET);
    let auth = 'not-configured';
    if (configured) {
      try {
        await getToken();
        auth = 'ok';
      } catch (e) {
        const m = e instanceof Error ? e.message : String(e);
        auth = /invalid_client|client secret|AAD7000215/i.test(m) ? 'secret-rejected' : 'token-error';
      }
    }
    return new Response(JSON.stringify({ ok: auth === 'ok', agent: AGENT_NAME, version: 'latest', configured, auth, clientIdPrefix: CLIENT_ID.slice(0, 8) }), {
      status: auth === 'ok' ? 200 : 503,
      headers: { 'Access-Control-Allow-Origin': '*', 'Content-Type': 'application/json' },
    });
  }
  if (!RESOURCE || !PROJECT) return new Response('voice not configured', { status: 503 });

  const origin = req.headers.get('origin') ?? '';
  if (!ALLOWED_ORIGINS.has(origin)) return new Response('forbidden origin', { status: 403 });

  const protocols = (req.headers.get('sec-websocket-protocol') ?? '').split(',').map((item) => item.trim());
  const bearerProtocol = protocols.find((item) => item.startsWith('bearer.'));
  const userToken = bearerProtocol?.slice('bearer.'.length) ?? '';
  if (!userToken || userToken.length > 4096 || !protocols.includes('uberfix-voice')) {
    return new Response('authentication required', { status: 401 });
  }

  const supabaseUrl = Deno.env.get('SUPABASE_URL') ?? '';
  const anonKey = Deno.env.get('SUPABASE_ANON_KEY') ?? '';
  if (!supabaseUrl || !anonKey) return new Response('authentication unavailable', { status: 503 });
  const authClient = createClient(supabaseUrl, anonKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const { data: authData, error: authError } = await authClient.auth.getUser(userToken);
  const user = authData.user;
  if (authError || !user) return new Response('authentication required', { status: 401 });
  if (ACTIVE_USERS.has(user.id)) return new Response('voice session already active', { status: 429 });

  const { socket: client, response } = Deno.upgradeWebSocket(req, { protocol: 'uberfix-voice' });
  ACTIVE_USERS.add(user.id);
  const pending: string[] = [];
  let upstream: WebSocket | null = null;

  const fail = (message: string) => {
    try { client.send(JSON.stringify({ type: 'error', error: { message } })); } catch { /* closed */ }
    try { client.close(1011, 'upstream'); } catch { /* closed */ }
  };

  client.onmessage = (ev) => {
    if (typeof ev.data !== 'string' || ev.data.length > MAX_FRAME) return;
    const frame = sanitizeClientFrame(ev.data);
    if (!frame) return;
    if (upstream?.readyState === WebSocket.OPEN) upstream.send(frame);
    else if (pending.length < 200) pending.push(frame);
  };
  client.onclose = () => {
    ACTIVE_USERS.delete(user.id);
    try { upstream?.close(); } catch { /* noop */ }
  };

  client.onopen = async () => {
    try {
      const token = await getToken();
      const url = new URL(`wss://${RESOURCE}.services.ai.azure.com/voice-live/realtime`);
      url.searchParams.set('api-version', API_VERSION);
      url.searchParams.set('agent-name', AGENT_NAME);
      url.searchParams.set('agent-project-name', PROJECT);
      url.searchParams.set('authorization', `Bearer ${token}`);
      upstream = new WebSocket(url.toString());
      upstream.onopen = () => {
        const socket = upstream;
        if (!socket) return;
        for (const message of pending.splice(0)) socket.send(message);
      };
      upstream.onmessage = (e) => { if (client.readyState === WebSocket.OPEN) client.send(typeof e.data === 'string' ? e.data : ''); };
      upstream.onerror = () => { console.error('Voice Live upstream error'); fail('تعذر الاتصال بخدمة الصوت'); };
      upstream.onclose = (e) => {
        if (e.code !== 1000) console.error('Voice Live closed', e.code, e.reason);
        try { client.close(1000, 'done'); } catch { /* closed */ }
      };
    } catch (e) {
      console.error('voice token error', e);
      fail('تعذر تجهيز جلسة الصوت');
    }
  };
  return response;
});
