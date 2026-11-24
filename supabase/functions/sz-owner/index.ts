// sz-owner — PIN-only owner sign-in for SpeekZone (Supabase project lsxdlmrjrcivxwgfkpop, deploy with verify_jwt off like sz-upload).
// The HSW365 owner-login script gives the browser a signed owner token after the PIN is checked by the owner-pin
// service. This function never trusts the browser: it re-checks that token with owner-pin and only then opens a
// normal SpeekZone session (speekzone_keys) on the owner's own account, with the permanent verified badge (comp).
import { createClient } from "npm:@supabase/supabase-js@2";

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type, x-hsw-owner",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const OWNER_PIN_URL = "https://lsxdlmrjrcivxwgfkpop.supabase.co/functions/v1/owner-pin";
// The owner's SpeekZone account is the first of these emails that has one.
const OWNER_EMAILS = ["hsw365media@gmail.com", "hoodstarent365@gmail.com"];
const j = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { ...CORS, "Content-Type": "application/json" } });

async function sha256hex(s: string) {
  const d = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s));
  return Array.from(new Uint8Array(d)).map((b) => b.toString(16).padStart(2, "0")).join("");
}
function newSessionToken() {
  const b = new Uint8Array(32);
  crypto.getRandomValues(b);
  return Array.from(b).map((x) => x.toString(16).padStart(2, "0")).join("");
}

const verified = new Map<string, number>(); // owner token -> cache expiry (ms), positive results only
async function ownerTokenOk(token: string) {
  if (!token || token.length > 512) return false;
  const now = Date.now();
  if ((verified.get(token) || 0) > now) return true;
  try {
    const r = await fetch(OWNER_PIN_URL, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ a: "verify", token }),
      signal: AbortSignal.timeout(6000),
    });
    const d = await r.json().catch(() => null);
    if (d && d.ok === true) {
      if (verified.size > 200) verified.clear();
      verified.set(token, now + 5 * 60 * 1000);
      return true;
    }
  } catch { /* owner-pin unreachable: treat as not verified */ }
  return false;
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  if (req.method !== "POST") return j({ message: "Method not allowed" }, 405);
  let body: { token?: string };
  try { body = await req.json(); } catch { return j({ message: "Bad request" }, 400); }
  const ownerToken = String(body.token || req.headers.get("x-hsw-owner") || "").trim();
  if (!(await ownerTokenOk(ownerToken))) return j({ message: "Owner session ended. Enter your PIN again.", code: "28000" }, 401);

  const sb = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false } });
  let profileId: string | null = null;
  for (const email of OWNER_EMAILS) {
    const { data } = await sb.from("speekzone_accounts").select("profile_id").ilike("email", email).limit(1).maybeSingle();
    if (data?.profile_id) { profileId = data.profile_id; break; }
  }
  if (!profileId) return j({ message: "No SpeekZone account uses the owner email yet. Sign up once with hsw365media@gmail.com, then use your PIN.", code: "P0002" }, 404);

  let { data: p, error } = await sb.from("speekzone_profiles").select("*").eq("id", profileId).single();
  if (error || !p) return j({ message: "Couldn't open the owner account. Try again." }, 500);
  if (!p.comp || !p.verified) {
    const up = await sb.from("speekzone_profiles").update({ comp: true, verified: true }).eq("id", profileId).select("*").single();
    if (!up.error && up.data) p = up.data;
  }

  const token = newSessionToken();
  const ins = await sb.from("speekzone_keys").insert({ profile_id: profileId, token_hash: await sha256hex(token) });
  if (ins.error) return j({ message: "Couldn't start the owner session. Try again." }, 500);

  return j({
    id: p.id, handle: p.handle, display_name: p.display_name, bio: p.bio, created_at: p.created_at,
    free_until: p.free_until, verified: true, comp: true, paid_until: p.paid_until, active: true, pending: false,
    owner: true, token,
  });
});
