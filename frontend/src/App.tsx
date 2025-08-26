import React, { useEffect, useMemo, useRef, useState } from "react";
import StateCircle, { UiState } from "./components/StateCircle";
import { RealtimeClient } from "./lib/realtime";

type Msg = { role: "user" | "assistant"; text: string; id: string };

export default function App() {
  const [ui, setUi] = useState<UiState>("idle");
  const [error, setError] = useState<string | undefined>();
  const [volume, setVolume] = useState(0.9);
  const [ptt, setPtt] = useState(false);
  const [textInput, setTextInput] = useState("");

  const [messages, setMessages] = useState<Msg[]>([]);
  const curAssistantRef = useRef<string>("");
  const curUserRef = useRef<string>(""); // live voice transcript

  const audioElRef = useRef<HTMLAudioElement | null>(null);
  const clientRef = useRef<RealtimeClient | null>(null);
  const isDownRef = useRef(false); // PTT gesture capture

  // create remote audio element
  useEffect(() => {
    const el = document.createElement("audio");
    el.autoplay = true;
    el.volume = volume;
    audioElRef.current = el;
    document.body.appendChild(el);
    return () => {
      try {
        el.pause();
      } catch {}
      el.remove();
    };
  }, []);
  useEffect(() => {
    if (audioElRef.current) audioElRef.current.volume = volume;
  }, [volume]);

  const label = useMemo(() => {
    if (ui === "idle") return "Idle";
    if (ui === "connecting") return "Connecting…";
    if (ui === "listening")
      return curUserRef.current
        ? `Listening… (${curUserRef.current})`
        : "Listening…";
    if (ui === "processing") return "Thinking…";
    if (ui === "speaking") return "Speaking…";
    return error ? `Error: ${error}` : "Error";
  }, [ui, error]);

  async function start() {
    setError(undefined);
    setUi("connecting");
    const c = new RealtimeClient(audioElRef.current || undefined);
    clientRef.current = c;

    c.onState = setUi;
    c.onError = (e) => {
      setError(String(e?.message || e));
      setUi("error");
    };

    // Assistant stream
    c.onAssistantText = (delta, done) => {
      if (!done) curAssistantRef.current += delta;
      else {
        const text = curAssistantRef.current.trim();
        if (text) {
          setMessages((m) => [
            ...m,
            { role: "assistant", text, id: crypto.randomUUID() },
          ]);
          logServer("assistant_text", { text, sessionId: c.sessionId });
        }
        curAssistantRef.current = "";
      }
    };

    // Voice transcript stream
    c.onUserTranscript = (delta, done) => {
      if (!done) {
        curUserRef.current += delta;
        setUi((u) => (u === "listening" ? "listening" : u));
      } else {
        const text = curUserRef.current.trim();
        if (text) {
          setMessages((m) => [
            ...m,
            { role: "user", text, id: crypto.randomUUID() },
          ]);
          logServer("user_transcript", { text, sessionId: c.sessionId });
        }
        curUserRef.current = "";
      }
    };

    try {
      await c.connect();
      c.setPushToTalk(ptt);
      if (ptt) c.pushToTalkStop();
    } catch (e: any) {
      c.close();
      setError(String(e.message || e));
      setUi("error");
    }
  }

  function stop() {
    clientRef.current?.close();
    clientRef.current = null;
    setUi("idle");
    curUserRef.current = "";
    curAssistantRef.current = "";
  }

  // Big circle behavior
  async function onToggle() {
    if (ui === "idle" || ui === "error") return start();
    if (ui === "speaking") return clientRef.current?.bargeIn();
    return stop();
  }

  // Push-to-talk gestures: hold mouse/touch OR Space
  function holdStart() {
    if (!ptt || !clientRef.current) return;
    isDownRef.current = true;
    clientRef.current.pushToTalkStart();
  }
  function holdEnd() {
    if (!ptt || !clientRef.current) return;
    if (!isDownRef.current) return;
    isDownRef.current = false;
    clientRef.current.pushToTalkStop();
  }
  useEffect(() => {
    const keyDown = (e: KeyboardEvent) => {
      if (e.code === "Space" && !isDownRef.current) {
        e.preventDefault();
        holdStart();
      }
    };
    const keyUp = (e: KeyboardEvent) => {
      if (e.code === "Space") {
        e.preventDefault();
        holdEnd();
      }
    };
    window.addEventListener("keydown", keyDown);
    window.addEventListener("keyup", keyUp);
    return () => {
      window.removeEventListener("keydown", keyDown);
      window.removeEventListener("keyup", keyUp);
    };
  }, [ptt]);

  // Apply PTT policy on existing session
  useEffect(() => {
    clientRef.current?.setPushToTalk(ptt);
    if (ptt) clientRef.current?.pushToTalkStop();
  }, [ptt]);

  // Typed input -> input_text.append + response.create
  async function sendText(e?: React.FormEvent) {
    e?.preventDefault();
    const text = textInput.trim();
    if (!text) return;
    if (!clientRef.current) await start();
    if (!clientRef.current) return;

    // add to UI immediately
    setMessages((m) => [...m, { role: "user", text, id: crypto.randomUUID() }]);
    logServer("user_text", { text, sessionId: clientRef.current.sessionId });

    clientRef.current.sendText(text);
    setTextInput("");
    // state will move to processing once response starts
  }

  return (
    <div className="vc-wrap">
      <header className="vc-header">
        <h1>OpenAI Realtime — WebRTC Voice</h1>
        <div className="vc-net">{navigator.onLine ? "Online" : "Offline"}</div>
      </header>

      <main className="vc-main">
        <section className="vc-left">
          <div
            onMouseDown={holdStart}
            onMouseUp={holdEnd}
            onMouseLeave={holdEnd}
            onTouchStart={(e) => {
              e.preventDefault();
              holdStart();
            }}
            onTouchEnd={(e) => {
              e.preventDefault();
              holdEnd();
            }}
          >
            <StateCircle state={ui} label={label} onToggle={onToggle} />
          </div>

          <div className="vc-controls">
            <div className="vc-row">
              <label>Volume</label>
              <input
                type="range"
                min={0}
                max={1}
                step={0.05}
                value={volume}
                onChange={(e) => setVolume(parseFloat(e.target.value))}
              />
            </div>

            <div className="vc-row">
              <label className="vc-ptt">
                <input
                  type="checkbox"
                  checked={ptt}
                  onChange={(e) => setPtt(e.target.checked)}
                />
                Push-to-Talk mode (hold the circle or Space to speak)
              </label>
            </div>

            <div className="vc-row vc-subtle">
              <span>
                Tip: tap the circle while the assistant speaks to interrupt
                (barge-in).
              </span>
            </div>
          </div>

          {ui === "error" && <div className="vc-warning">{error}</div>}
        </section>

        <section className="vc-right">
          <div className="vc-chat" aria-live="polite">
            {messages.map((m) => (
              <div key={m.id} className={`vc-msg vc-${m.role}`}>
                <div className="vc-msg-role">
                  {m.role === "user" ? "You" : "Assistant"}
                </div>
                <div className="vc-msg-text">{m.text}</div>
              </div>
            ))}
            {ui === "listening" && !!curUserRef.current && (
              <div className="vc-msg vc-user vc-live">
                <div className="vc-msg-role">You (speaking)</div>
                <div className="vc-msg-text">{curUserRef.current}</div>
              </div>
            )}
          </div>

          {/* Typed chat input */}
          <form className="vc-input" onSubmit={sendText}>
            <input
              value={textInput}
              onChange={(e) => setTextInput(e.target.value)}
              placeholder={
                clientRef.current
                  ? "Type a message…"
                  : "Click the circle to connect, or just type…"
              }
            />
            <button type="submit">Send</button>
          </form>
        </section>
      </main>

      <footer className="vc-footer">
        <small>
          Realtime WebRTC with ephemeral tokens. Voice, transcripts,
          push-to-talk, typed input via
          <code> input_text.append </code> → <code> response.create</code>.
          Server logs at <code>backend/logs/</code>.
        </small>
      </footer>
    </div>
  );
}

/** --- helpers --- */
async function logServer(type: string, data: Record<string, any>) {
  try {
    await fetch("/log", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ type, ...data }),
    });
  } catch {
    /* ignore logging errors */
  }
}
