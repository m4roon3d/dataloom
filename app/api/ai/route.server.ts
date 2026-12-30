import { NextResponse } from "next/server";

/**
 * POST /api/ai — proxies a chat completion to any OpenAI-compatible endpoint.
 * Only built for server deployments (`npm run build`). The GitHub Pages build is
 * static, so there the browser calls the endpoint directly.
 *
 * The key and base URL come from the request (the user's Settings) or, if absent,
 * from AI_API_KEY / AI_BASE_URL / AI_MODEL environment variables on the server.
 */
export async function POST(req: Request) {
  let body: { baseUrl?: string; apiKey?: string; model?: string; messages?: unknown; temperature?: number };
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
  }
  const baseUrl = (body.baseUrl || process.env.AI_BASE_URL || "https://api.openai.com/v1").replace(/\/+$/, "");
  const apiKey = body.apiKey || process.env.AI_API_KEY || "";
  const model = body.model || process.env.AI_MODEL || "gpt-4o-mini";
  if (!/^https?:\/\//.test(baseUrl)) return NextResponse.json({ error: "Base URL must start with http(s)://" }, { status: 400 });
  if (!Array.isArray(body.messages)) return NextResponse.json({ error: "messages[] is required" }, { status: 400 });
  const upstream = await fetch(`${baseUrl}/chat/completions`, {
    method: "POST",
    headers: { "content-type": "application/json", ...(apiKey ? { authorization: `Bearer ${apiKey}` } : {}) },
    body: JSON.stringify({ model, messages: body.messages, temperature: body.temperature ?? 0.2 }),
  });
  const text = await upstream.text();
  return new NextResponse(text, { status: upstream.status, headers: { "content-type": upstream.headers.get("content-type") || "application/json" } });
}

export async function GET() {
  return NextResponse.json({ ok: true, serverKeyConfigured: !!process.env.AI_API_KEY });
}
