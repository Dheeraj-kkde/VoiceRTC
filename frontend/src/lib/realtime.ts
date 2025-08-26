/**
 * OpenAI Realtime WebRTC client with:
 * - WebRTC negotiation via ephemeral session (from /session)
 * - Audio in/out, data channel events
 * - onAssistantText / onUserTranscript callbacks
 * - sendText(text): input_text.append + response.create
 * - push-to-talk controls (server VAD toggle)
 */

export type RealtimeEvent = any
type UIState = 'connecting'|'listening'|'processing'|'speaking'|'idle'|'error'

export class RealtimeClient {
  pc: RTCPeerConnection | null = null
  dc: RTCDataChannel | null = null
  localStream: MediaStream | null = null
  remoteAudioEl: HTMLAudioElement
  sender: RTCRtpSender | null = null
  connected = false
  /** Realtime session id from /session (for logging correlation) */
  sessionId?: string

  // hooks
  onEvent: (e: RealtimeEvent) => void = () => {}
  onState: (s: UIState) => void = () => {}
  onError: (err: any) => void = () => {}
  onAssistantText: (delta: string, done: boolean) => void = () => {}
  onUserTranscript: (delta: string, done: boolean) => void = () => {}

  constructor(el?: HTMLAudioElement) {
    this.remoteAudioEl = el || Object.assign(document.createElement('audio'), { autoplay: true })
    if (!el) document.body.appendChild(this.remoteAudioEl)
  }

  async connect() {
    this.onState('connecting')

    // 1) Ephemeral key
    const sessResp = await fetch('/session')
    if (!sessResp.ok) throw new Error(`Session error ${sessResp.status}: ${await sessResp.text()}`)
    const sess = await sessResp.json()
    const ephemeralKey: string = sess?.client_secret?.value
    if (!ephemeralKey) throw new Error('No ephemeral key')
    this.sessionId = sess?.id

    // 2) PeerConnection
    const pc = new RTCPeerConnection()
    this.pc = pc

    pc.ontrack = (e) => {
      this.remoteAudioEl.srcObject = e.streams[0]
      this.remoteAudioEl.play().catch(()=>{})
      this.onState('speaking')
    }

    // 3) Mic
    try {
      this.localStream = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: false },
        video: false
      })
    } catch (err) {
      this.onError(new Error('Microphone access denied'))
      this.onState('error')
      throw err
    }
    const [track] = this.localStream.getAudioTracks()
    this.sender = pc.addTrack(track, this.localStream)
    this.onState('listening')

    // 4) Data channel
    const dc = pc.createDataChannel('oai-events')
    this.dc = dc

    dc.addEventListener('open', () => {
      // Optional session tuning after connect
      this.send({ type: 'session.update', session: { input_audio_format: { type: 'wav' } } })
    })

    dc.addEventListener('message', (e) => {
      let evt: any
      try { evt = JSON.parse(e.data) } catch { return }
      this.onEvent(evt)

      // Assistant streaming text
      if (evt.type === 'response.output_text.delta') {
        this.onAssistantText(evt.delta ?? '', false)
      } else if (evt.type === 'response.completed' || evt.type === 'response.output_text.done') {
        this.onAssistantText('', true)
        this.onState('idle')
      } else if (evt.type === 'response.created' || evt.type === 'response.started') {
        this.onState('processing')
      }

      // User transcript (server VAD / transcription events)
      if (typeof evt.type === 'string') {
        if (evt.type.endsWith('.transcript.delta') || evt.type.endsWith('.transcription.delta')) {
          const delta = evt.delta ?? evt.text ?? ''
          this.onUserTranscript(delta, false)
        }
        if (
          evt.type.endsWith('.transcript.done') ||
          evt.type.endsWith('.transcription.done') ||
          evt.type === 'input_audio_buffer.speech_stopped'
        ) {
          this.onUserTranscript('', true)
        }
        if (evt.type === 'input_audio_buffer.speech_started') {
          this.onState('listening')
        }
      }
    })

    dc.addEventListener('close', () => this.onState('idle'))

    // 5) SDP exchange
    const offer = await pc.createOffer()
    await pc.setLocalDescription(offer)

    const sdpResp = await fetch(
      `https://api.openai.com/v1/realtime?model=${encodeURIComponent('gpt-4o-realtime-preview-2024-12-17')}`,
      {
        method: 'POST',
        headers: { Authorization: `Bearer ${ephemeralKey}`, 'Content-Type': 'application/sdp' },
        body: offer.sdp
      }
    )

    if (!sdpResp.ok) {
      this.onError(new Error(`SDP exchange failed: ${sdpResp.status}`))
      this.onState('error')
      return
    }

    const answer = { type: 'answer', sdp: await sdpResp.text() } as RTCSessionDescriptionInit
    await pc.setRemoteDescription(answer)

    this.connected = true
    this.onState('idle')
  }

  /** Enable/disable server VAD for push-to-talk. */
  setPushToTalk(enabled: boolean) {
    this.send({
      type: 'session.update',
      session: {
        turn_detection: enabled ? null : { type: 'server_vad', create_response: true, interrupt_response: true }
      }
    })
  }

  /** Hold to speak (PTT): unmute local track and barge in. */
  pushToTalkStart() {
    if (this.sender?.track) this.sender.track.enabled = true
    this.bargeIn()
    this.onState('listening')
  }

  /** Release: mute and ask model to respond now. */
  pushToTalkStop() {
    if (this.sender?.track) this.sender.track.enabled = false
    this.send({ type: 'response.create' })
    this.onState('processing')
  }

  /** Typed text input → append then request response. */
  sendText(text: string) {
    this.send({ type: 'input_text.append', text })
    this.send({ type: 'response.create' })
  }

  /** Generic event send. */
  send(obj: any) {
    if (this.dc?.readyState === 'open') this.dc.send(JSON.stringify(obj))
  }

  /** Interrupt current response. */
  bargeIn() {
    this.send({ type: 'response.cancel' })
  }

  /** Close and free resources. */
  close() {
    try { this.dc?.close() } catch {}
    try { this.pc?.getSenders().forEach(s => s.track && s.track.stop()) } catch {}
    try { this.pc?.close() } catch {}
    this.dc = null; this.pc = null; this.localStream = null; this.sender = null
    this.onState('idle')
  }
}
