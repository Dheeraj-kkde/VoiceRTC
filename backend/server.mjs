import "dotenv/config";
import express from "express";
import cors from "cors";
import { promises as fs } from "fs";
import path from "path";

const app = express();
const port = process.env.PORT || 8787;

app.use(cors({ origin: true }));
app.use(express.json({ limit: "1mb" }));

app.get("/healthz", (_, res) => res.send("ok"));

/** Mint a short-lived client_secret (ephemeral token) for the browser. */
app.get("/session", async (_req, res) => {
  try {
    const model =
      process.env.REALTIME_MODEL || "gpt-4o-realtime-preview-2024-12-17";
    const voice = process.env.REALTIME_VOICE || "verse";
    const instructions =
      process.env.REALTIME_INSTRUCTIONS ||
      "You are a helpful, concise assistant. Keep answers short.";

    const r = await fetch("https://api.openai.com/v1/realtime/sessions", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${process.env.OPENAI_API_KEY}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        model,
        voice,
        modalities: ["audio", "text"],
        instructions,
        turn_detection: {
          type: "server_vad",
          create_response: true,
          interrupt_response: true,
        },
      }),
    });

    const data = await r.json();
    if (!r.ok) return res.status(r.status).json(data);
    res.json(data);
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: "Failed to create ephemeral session" });
  }
});

/** Simple server-side logging endpoint (JSONL). */
app.post("/log", async (req, res) => {
  try {
    const payload = req.body || {};
    const entry = {
      ts: new Date().toISOString(),
      ...payload,
    };
    console.log("[realtime-log]", entry);

    const dir = path.join(process.cwd(), "logs");
    await fs.mkdir(dir, { recursive: true });
    const file = path.join(
      dir,
      `realtime-${new Date().toISOString().slice(0, 10)}.log`
    );
    await fs.appendFile(file, JSON.stringify(entry) + "\n", "utf8");

    res.json({ ok: true });
  } catch (e) {
    console.error("log write failed:", e);
    res.status(500).json({ ok: false });
  }
});

app.listen(port, () => {
  console.log(`Realtime backend on http://localhost:${port}`);
});
