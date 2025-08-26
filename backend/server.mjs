import "dotenv/config";
import express from "express";
import cors from "cors";

const app = express();
const port = process.env.PORT || 8787;

app.use(cors({ origin: true }));
app.use(express.json({ limit: "1mb" }));

app.get("/healthz", (_, res) => res.send("ok"));

const isAzure =
  (process.env.PROVIDER || "").toLowerCase() === "azure" ||
  !!process.env.AZURE_OPENAI_ENDPOINT;

app.get("/session", async (_req, res) => {
  try {
    const voice = process.env.REALTIME_VOICE || "verse";
    const instructions =
      process.env.REALTIME_INSTRUCTIONS ||
      "You are a helpful, concise assistant. Keep answers short.";

    if (isAzure) {
      // ---------- Azure OpenAI ----------
      const base = (process.env.AZURE_OPENAI_ENDPOINT || "").replace(/\/$/, "");
      const apiKey = process.env.AZURE_OPENAI_API_KEY;
      const apiVersion =
        process.env.AZURE_OPENAI_API_VERSION || "2024-10-01-preview";
      const deployment =
        process.env.AZURE_OPENAI_REALTIME_DEPLOYMENT ||
        "gpt-4o-realtime-preview";

      if (!base || !apiKey) {
        return res.status(500).json({ error: "Missing AZURE_OPENAI_* envs" });
      }

      // 1) Create ephemeral session (Azure: header is api-key, not Bearer)
      const r = await fetch(
        `${base}/openai/realtime/sessions?api-version=${apiVersion}`,
        {
          method: "POST",
          headers: {
            "api-key": apiKey,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            model: "gpt-4o-realtime-preview",
            voice,
            modalities: ["audio", "text"],
            instructions,
            turn_detection: {
              type: "server_vad",
              create_response: true,
              interrupt_response: true,
            },
          }),
        }
      );

      const data = await r.json();
      if (!r.ok) return res.status(r.status).json(data);

      // 2) Tell the client which WebRTC URL to POST its SDP to
      const webrtc_url = `${base}/openai/realtime?api-version=${apiVersion}&deployment=${encodeURIComponent(
        deployment
      )}`;
      return res.json({ ...data, webrtc_url });
    } else {
      // ---------- OpenAI Platform ----------
      const model =
        process.env.REALTIME_MODEL || "gpt-4o-realtime-preview-2024-12-17";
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
      const webrtc_url = `https://api.openai.com/v1/realtime?model=${encodeURIComponent(
        model
      )}`;
      return res.json({ ...data, webrtc_url });
    }
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: "Failed to create ephemeral session" });
  }
});

app.listen(port, () => {
  console.log(`Realtime backend on http://localhost:${port}`);
});
