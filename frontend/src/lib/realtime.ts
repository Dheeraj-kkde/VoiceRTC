/**
 * Realtime WebRTC client for OpenAI / Azure OpenAI.
 * - Fetches an ephemeral session from /session (server picks the provider)
 * - Uses returned client_secret + webrtc_url to negotiate WebRTC
 * - Streams mic → model; plays model audio in a provided <audio> element
 * - Exposes hooks for UI state, assistant text deltas, and user transcript deltas
 * - Supports barge-in (interrupt), push-to-talk, and typed input (input_text.append)
 */

export type RealtimeEvent = any;

type UIState = "connecting" | "listening" | "processing" | "speaking" | "idle" | "error";

export class RealtimeClient {
  // WebRTC bits
  pc: RTCPeerConnection | null = null;
  dc: RTCDataChannel | null = null;
  localStream: MediaStream | null = null;
  remoteAudioEl: HTMLAudioElement;
  sender: RTCRtpSender | null = null;

  // Session state
  connected = false;
  /** Realtime session id (for logging/correlation) */
  sessionId?: string;

  // Hooks (assign from your app)
  onEvent: (e: RealtimeEvent) => void = () => {};
  onState: (s: UIState) => void = () => {};
  onError: (err: any) => void = () => {};
  /** Assistant text stream (delta, done?) */
  onAssistantText: (delta: string, done: boolean) => void = () => {};
  /** User transcript stream from server VAD/STT (delta, done?) */
  onUserTranscript: (delta: string, done: boolean) => void = () => {};

  constructor(audioEl?: HTMLAudioElement) {
    // Where the model’s audio will play
    this.remoteAudioEl =
      audioEl || Object.assign(document.createElement("audio"), { autoplay: true });
    if (!audioEl) document.body.appendChild(this.remoteAudioEl);
  }

  /** Establish the Realtime session + WebRTC connection. */
  async connect() {
    this.onState("connecting");

    // 1) Ask backend for ephemeral session (provider-agnostic)
    const sessResp = await fetch("/session");
    if (!sessResp.ok) {
      throw new Error(`Session error ${sessResp.status}: ${await sessResp.text()}`);
    }
    const sess = await sessResp.json();
    const ephemeralKey: string = sess?.client_secret?.value;
    const targetUrl: string = sess?.webrtc_url; // server returns provider-specific URL
    if (!ephemeralKey || !targetUrl) {
      throw new Error("Missing ephemeral key or WebRTC URL from /session");
    }
    this.sessionId = sess?.id;

    // 2) Create RTCPeerConnection
    const pc = new RTCPeerConnection();
    this.pc = pc;

    // Play remote audio
    pc.ontrack = (e) => {
      this.remoteAudioEl.srcObject = e.streams[0];
      this.remoteAudioEl.play().catch(() => {});
      this.onState("speaking");
    };

    // 3) Capture microphone
    try {
      this.localStream = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: false },
        video: false,
      });
    } catch (err) {
      this.onError(new Error("Microphone access denied"));
      this.onState("error");
      throw err;
    }
    const [track] = this.localStream.getAudioTracks();
    this.sender = pc.addTrack(track, this.localStream);
    this.onState("listening");

    // 4) DataChannel for realtime events
    const dc = pc.createDataChannel("oai-events");
    this.dc = dc;

    dc.addEventListener("open", () => {
      // Optional post-connect tuning
      this.send({
        type: "session.update",
        session: { input_audio_format: { type: "wav" } },
      });
    });

    dc.addEventListener("message", (e) => {
      let evt: any;
      try {
        evt = JSON.parse(e.data);
      } catch {
        return;
      }
      this.onEvent(evt);

      // ----- Assistant text stream -----
      if (evt.type === "response.output_text.delta") {
        this.onAssistantText(evt.delta ?? "", false);
      } else if (
        evt.type === "response.completed" ||
        evt.type === "response.output_text.done"
      ) {
        this.onAssistantText("", true);
        this.onState("idle");
      } else if (evt.type === "response.created" || evt.type === "response.started") {
        this.onState("processing");
      }

      // ----- Server VAD / transcripts (handle several naming variants) -----
      if (typeof evt.type === "string") {
        if (
          evt.type.endsWith(".transcript.delta") ||
          evt.type.endsWith(".transcription.delta")
        ) {
          const delta = evt.delta ?? evt.text ?? "";
          this.onUserTranscript(delta, false);
        }
        if (
          evt.type.endsWith(".transcript.done") ||
          evt.type.endsWith(".transcription.done") ||
          evt.type === "input_audio_buffer.speech_stopped"
        ) {
          this.onUserTranscript("", true);
        }
        if (evt.type === "input_audio_buffer.speech_started") {
          this.onState("listening");
        }
      }
    });

    dc.addEventListener("close", () => this.onState("idle"));

    // 5) SDP offer/answer with provider-specific endpoint
    const offer = await pc.createOffer();
    await pc.setLocalDescription(offer);

    const sdpResp = await fetch(targetUrl, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${ephemeralKey}`, // works for both OpenAI Platform & Azure ephemeral
        "Content-Type": "application/sdp",
      },
      body: offer.sdp,
    });
    if (!sdpResp.ok) {
      this.onError(new Error(`SDP exchange failed: ${sdpResp.status}`));
      this.onState("error");
      return;
    }

    const answer = { type: "answer", sdp: await sdpResp.text() } as RTCSessionDescriptionInit;
    await pc.setRemoteDescription(answer);

    this.connected = true;
    this.onState("idle");
  }

  /** Enable/disable server VAD for Push-to-Talk mode. */
  setPushToTalk(enabled: boolean) {
    this.send({
      type: "session.update",
      session: {
        // When PTT is ON, disable server turn detection; when OFF, enable server VAD.
        turn_detection: enabled
          ? null
          : { type: "server_vad", create_response: true, interrupt_response: true },
      },
    });
  }

  /** Begin Push-to-Talk: unmute local mic track and barge in. */
  pushToTalkStart() {
    if (this.sender?.track) this.sender.track.enabled = true;
    this.bargeIn();
    this.onState("listening");
  }

  /** End Push-to-Talk: mute mic and request a response now. */
  pushToTalkStop() {
    if (this.sender?.track) this.sender.track.enabled = false;
    this.send({ type: "response.create" });
    this.onState("processing");
  }

  /** Send typed text via input_text.append → response.create. */
  sendText(text: string) {
    if (!text?.trim()) return;
    this.send({ type: "input_text.append", text });
    this.send({ type: "response.create" });
  }

  /** Send an arbitrary event over the data channel. */
  send(obj: any) {
    if (this.dc?.readyState === "open") {
      this.dc.send(JSON.stringify(obj));
    }
  }

  /** Interrupt current assistant speech/response. */
  bargeIn() {
    this.send({ type: "response.cancel" });
  }

  /** Close connection and free resources. */
  close() {
    try {
      this.dc?.close();
    } catch {}
    try {
      this.pc?.getSenders().forEach((s) => s.track && s.track.stop());
    } catch {}
    try {
      this.pc?.close();
    } catch {}
    this.dc = null;
    this.pc = null;
    this.localStream = null;
    this.sender = null;
    this.onState("idle");
  }
}
