// Rodoc – Zëri i Asistentit (Gemini TTS, zëri "Algieba")
// Çelësi NUK vendoset këtu. Vendoset te Supabase → Edge Functions → Secrets si GEMINI_API_KEY.
const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  try {
    const body = await req.json();
    const { text, lang } = body;
    if (body.mode === "chat") {
      const key0 = Deno.env.get("GEMINI_API_KEY");
      if (!key0) return new Response(JSON.stringify({ error: "missing key" }), { status: 500, headers: { ...cors, "Content-Type": "application/json" } });
      const msgs = Array.isArray(body.messages) ? body.messages.slice(-14) : [];
      const contents = msgs.filter((m) => m && m.content).map((m) => ({ role: m.role === "assistant" ? "model" : "user", parts: [{ text: String(m.content).slice(0, 4000) }] }));
      while (contents.length && contents[0].role !== "user") contents.shift();
      if (!contents.length) return new Response(JSON.stringify({ text: "" }), { headers: { ...cors, "Content-Type": "application/json" } });
      const cm = Deno.env.get("CHAT_MODEL") || "gemini-2.5-flash";
      const rr = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${cm}:generateContent`, {
        method: "POST",
        headers: { "x-goog-api-key": key0, "Content-Type": "application/json" },
        body: JSON.stringify({ systemInstruction: { parts: [{ text: String(body.system || "").slice(0, 12000) }] }, contents, generationConfig: { temperature: 0.6, maxOutputTokens: 600 } }),
      });
      const jj = await rr.json();
      const out = (jj?.candidates?.[0]?.content?.parts || []).map((p) => p.text || "").join("").trim();
      return new Response(JSON.stringify(out ? { text: out } : { error: JSON.stringify(jj).slice(0, 300) }), { status: out ? 200 : 502, headers: { ...cors, "Content-Type": "application/json" } });
    }
    const t = String(text || "").replace(/[*_#`]/g, "").slice(0, 700).trim();
    if (!t) return new Response("empty", { status: 400, headers: cors });
    const key = Deno.env.get("GEMINI_API_KEY");
    if (!key) return new Response("missing GEMINI_API_KEY", { status: 500, headers: cors });
    const model = Deno.env.get("TTS_MODEL") || "gemini-2.5-flash-preview-tts";
    const voice = Deno.env.get("TTS_VOICE") || "Algieba";
    const r = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`, {
      method: "POST",
      headers: { "x-goog-api-key": key, "Content-Type": "application/json" },
      body: JSON.stringify({
        contents: [{ parts: [{ text: `Say in a warm, calm, friendly voice${lang ? ` (language: ${lang})` : ""}: ${t}` }] }],
        generationConfig: {
          responseModalities: ["AUDIO"],
          speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName: voice } } },
        },
      }),
    });
    const j = await r.json();
    const b64 = j?.candidates?.[0]?.content?.parts?.find((p) => p.inlineData)?.inlineData?.data;
    if (!b64) return new Response(JSON.stringify(j).slice(0, 500), { status: 502, headers: cors });
    const pcm = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
    // PCM 24 kHz, 16-bit, mono → WAV
    const wav = new Uint8Array(44 + pcm.length);
    const dv = new DataView(wav.buffer);
    const w = (o, s) => { for (let i = 0; i < s.length; i++) wav[o + i] = s.charCodeAt(i); };
    w(0, "RIFF"); dv.setUint32(4, 36 + pcm.length, true); w(8, "WAVE"); w(12, "fmt ");
    dv.setUint32(16, 16, true); dv.setUint16(20, 1, true); dv.setUint16(22, 1, true);
    dv.setUint32(24, 24000, true); dv.setUint32(28, 48000, true); dv.setUint16(32, 2, true); dv.setUint16(34, 16, true);
    w(36, "data"); dv.setUint32(40, pcm.length, true); wav.set(pcm, 44);
    return new Response(wav, { headers: { ...cors, "Content-Type": "audio/wav" } });
  } catch (e) {
    return new Response(String(e), { status: 500, headers: cors });
  }
});
