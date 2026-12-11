import express from "express";

const KEY = process.env.GEMINI_API_KEY;
if (!KEY) {
  console.error("GEMINI_API_KEY belum diisi. Buat file .env lalu isi key dari Google AI Studio.");
  process.exit(1);
}
const MODEL = process.env.MODEL || "gemini-3.5-flash";
const app = express();
app.use(express.json({ limit: "1mb" }));
app.use(express.static("public"));

// Pembatas sederhana: maks 20 permintaan/menit per IP
const hits = new Map();
const wait = ms => new Promise(r => setTimeout(r, ms));

async function callGemini(system, messages, maxTokens) {
  // Gemini memakai peran "user" dan "model" (bukan "assistant"), dan harus diawali "user"
  let contents = messages.map(m => ({ role: m.role === "assistant" ? "model" : "user", parts: [{ text: String(m.content) }] }));
  while (contents.length && contents[0].role !== "user") contents.shift();
  const body = {
    contents,
    generationConfig: { maxOutputTokens: maxTokens }
  };
  if (system) body.systemInstruction = { parts: [{ text: system }] };

  const url = `https://generativelanguage.googleapis.com/v1beta/models/${MODEL}:generateContent`;
  for (let attempt = 0; attempt < 3; attempt++) {
    const r = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-goog-api-key": KEY },
      body: JSON.stringify(body)
    });
    const data = await r.json().catch(() => ({}));
    if (r.ok) {
      const text = (data.candidates?.[0]?.content?.parts || []).map(p => p.text || "").join("");
      if (!text) throw { status: 502, message: data.promptFeedback?.blockReason ? "Diblokir filter keamanan: " + data.promptFeedback.blockReason : "AI tidak mengembalikan teks." };
      return text;
    }
    // 503 = server sibuk: coba lagi sebentar
    if ((r.status === 503 || r.status === 500) && attempt < 2) { await wait(1500 * (attempt + 1)); continue; }
    throw { status: r.status, message: data.error?.message || r.statusText };
  }
}

app.post("/api/ai", async (req, res) => {
  const now = Date.now();
  const recent = (hits.get(req.ip) || []).filter(t => now - t < 60000);
  if (recent.length >= 20) return res.status(429).json({ error: "Terlalu banyak permintaan, tunggu semenit." });
  hits.set(req.ip, [...recent, now]);

  const { system = "", messages, max_tokens = 3000 } = req.body;
  if (!Array.isArray(messages) || !messages.length) return res.status(400).json({ error: "Pesan kosong." });
  try {
    // ruang ekstra karena model Gemini 3.x bisa memakai token untuk "berpikir"
    const text = await callGemini(system, messages, Math.min(Number(max_tokens) || 3000, 4000) * 2);
    res.json({ text });
  } catch (e) {
    console.error("Gemini error:", e.status, e.message);
    const s = e.status;
    const msg = /API key not valid|API_KEY_INVALID/i.test(e.message) ? "API key salah. Buat ulang di Google AI Studio."
      : s === 403 ? "Key ditolak (cek apakah key sudah aktif / dibatasi)."
      : s === 404 ? `Model "${MODEL}" tidak tersedia untuk akunmu. Ganti MODEL di .env.`
      : s === 429 ? "Kuota gratis habis atau terlalu cepat. Tunggu sebentar lalu coba lagi."
      : s === 503 ? "AI sedang sibuk, coba lagi sebentar."
      : "Gagal memanggil AI: " + e.message;
    res.status(s >= 400 && s < 600 ? s : 500).json({ error: msg });
  }
});

app.listen(process.env.PORT || 3000, () => console.log("PenaBuku jalan di http://localhost:" + (process.env.PORT || 3000) + " | model: " + MODEL));
