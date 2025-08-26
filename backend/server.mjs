import "dotenv/config";
import express from "express";
import cors from "cors";

const app = express();
app.use(cors({ origin: true }));
app.use(express.json({ limit: "1mb" }));

const PORT = process.env.PORT || 8787;
const ENDPOINT = (process.env.AZURE_OPENAI_ENDPOINT || "").replace(/\/$/, "");
const API_KEY = process.env.AZURE_OPENAI_API_KEY;
const API_VERSION =
  process.env.AZURE_OPENAI_API_VERSION || "2024-10-01-preview";
const DEPLOYMENT = process.env.AZURE_OPENAI_REALTIME_DEPLOYMENT;
const VOICE = process.env.REALTIME_VOICE || "verse";
const INSTRUCTIONS =
  process.env.REALTIME_INSTRUCTIONS ||
  "You are a helpful, concise assistant. Keep answers short.";

if (!ENDPOINT || !API_KEY || !DEPLOYMENT) {
  console.error(
    "Missing AZURE envs. Check .env for AZURE_OPENAI_ENDPOINT / API_KEY / REALTIME_DEPLOYMENT"
  );
}

app.get("/healthz", (_, res) => res.send("ok"));

// Debug helper: list your deployments to confirm the exact name
app.get("/debug/azure/deployments", async (_req, res) => {
  try {
    const r = await fetch(
      `${ENDPOINT}/openai/deployments?api-version=${API_VERSION}`,
      {
        headers: { "api-key": API_KEY },
      }
    );
    const data = await r.json();
    res.status(r.ok ? 200 : r.status).json(data);
  } catch (e) {
    res.status(500).json({ error: String(e) });
  }
});

// Ephemeral session for WebRTC
app.get("/session", async (_req, res) => {
  try {
    // Some Azure stacks accept either deployment name OR base model id in the session body.
    // We try your deployment name first; if 404, we try the base model id.
    const tryCreate = async (modelValue) => {
      const r = await fetch(
        `${ENDPOINT}/openai/realtime/sessions?api-version=${API_VERSION}`,
        {
          method: "POST",
          headers: { "api-key": API_KEY, "Content-Type": "application/json" },
          body: JSON.stringify({
            model: modelValue, // deployment name first; fallback to base id if needed
            voice: VOICE,
            modalities: ["audio", "text"],
            instructions: INSTRUCTIONS,
            turn_detection: {
              type: "server_vad",
              create_response: true,
              interrupt_response: true,
            },
          }),
        }
      );
      const data = await r.json();
      return { ok: r.ok, status: r.status, data };
    };

    // 1) deployment name (RECOMMENDED)
    let session = await tryCreate(DEPLOYMENT);
    // 2) fallback to base model id if Azure replies 404
    if (!session.ok && String(session.status) === "404") {
      session = await tryCreate(
        process.env.AZURE_OPENAI_REALTIME_MODEL || "gpt-4o-realtime-preview"
      );
    }
    if (!session.ok) return res.status(session.status).json(session.data);

    const webrtc_url =
      `${ENDPOINT}/openai/realtime?api-version=${API_VERSION}` +
      `&deployment=${encodeURIComponent(DEPLOYMENT)}`;

    res.json({ ...session.data, webrtc_url });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: "Failed to create ephemeral session" });
  }
});

app.listen(PORT, () => {
  console.log(`[server] Azure Realtime ready on http://localhost:${PORT}`);
  console.log("[server] endpoint:", ENDPOINT);
  console.log("[server] deployment:", DEPLOYMENT);
});
