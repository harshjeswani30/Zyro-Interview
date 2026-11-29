import React, { useCallback, useEffect, useRef, useState } from 'react'
import { AnimatePresence, motion } from 'framer-motion'
import {
  Mic,
  Volume2,
  VolumeX,
  Play,
  CheckCircle2,
  Headphones,
  ArrowRight,
  ChevronDown,
  Check,
  Loader2,
  RotateCcw,
  AudioLines,
  Minus,
  X
} from 'lucide-react'
import '../assets/micTest.css'
import {
  browserAudioContext,
  createCountdownTicker,
  type CountdownTicker
} from '../services/countdownTicker'

interface MicSpeakerTestProps {
  onProceed: () => void
  onBack?: () => void
}

const BAR_COUNT = 24
const PROMPT_PHRASE = 'Hello Zyro, checking my audio for the interview'
const CHECK_DURATION_MS = 3200
// Normalised analyser average (0..1) a frame must clear to count as speech. Idle
// room tone reads well below this; speaking the prompt sits comfortably above it.
const SPEECH_LEVEL_THRESHOLD = 0.08
// How many voiced frames across the ~3.2s window prove the user actually spoke
// (rAF ≈ 60fps, so this is well under a second of real speech — a stray tap or
// cough cannot reach it, a spoken phrase clears it easily).
const MIN_VOICED_FRAMES = 12

export default function MicSpeakerTest({ onProceed }: MicSpeakerTestProps): React.ReactElement {
  // Mic state
  const [isCheckingMic, setIsCheckingMic] = useState(false)
  const [micTested, setMicTested] = useState(false)
  // Set when a check ran the full window but never heard the user speak.
  const [micFailed, setMicFailed] = useState(false)
  const [micLevel, setMicLevel] = useState(0)
  const [checkProgress, setCheckProgress] = useState(0)
  const [audioDevices, setAudioDevices] = useState<MediaDeviceInfo[]>([])
  const [selectedDeviceId, setSelectedDeviceId] = useState<string>('')
  const [isMicDropdownOpen, setIsMicDropdownOpen] = useState(false)
  const [micBars, setMicBars] = useState<number[]>(() => new Array(BAR_COUNT).fill(0.06))

  // Speaker state
  const [isPlayingTone, setIsPlayingTone] = useState(false)
  const [speakerTested, setSpeakerTested] = useState(false)
  const [speakerVolume, setSpeakerVolume] = useState(0.8)
  const [speakerProgress, setSpeakerProgress] = useState(0)
  const [speakerBars, setSpeakerBars] = useState<number[]>(() => new Array(BAR_COUNT).fill(0.06))

  // Auto-countdown state (cinematic center film reel)
  const [countdown, setCountdown] = useState<number | null>(null)
  const [isPaused, setIsPaused] = useState(false)

  // Audio refs
  const streamRef = useRef<MediaStream | null>(null)
  const audioContextRef = useRef<AudioContext | null>(null)
  const analyserRef = useRef<AnalyserNode | null>(null)
  const animFrameRef = useRef<number>(0)
  const speakerAnimRef = useRef<number>(0)
  const checkTimerRef = useRef<NodeJS.Timeout | null>(null)
  const progressTimerRef = useRef<NodeJS.Timeout | null>(null)
  const micDropdownRef = useRef<HTMLDivElement | null>(null)
  // Number of analyser frames during the check whose level cleared the speech
  // threshold. The test only passes if the user actually spoke — enough frames,
  // not one stray click.
  const voicedFramesRef = useRef(0)

  // Click outside to close mic dropdown
  useEffect(() => {
    const handleClickOutside = (e: MouseEvent): void => {
      if (micDropdownRef.current && !micDropdownRef.current.contains(e.target as Node)) {
        setIsMicDropdownOpen(false)
      }
    }
    document.addEventListener('mousedown', handleClickOutside)
    return () => document.removeEventListener('mousedown', handleClickOutside)
  }, [])

  // Enumerate input devices on mount
  const refreshDevices = useCallback(async () => {
    try {
      const devices = await navigator.mediaDevices.enumerateDevices()
      const inputs = devices.filter((d) => d.kind === 'audioinput')
      setAudioDevices(inputs)
      if (inputs.length > 0 && !selectedDeviceId) {
        setSelectedDeviceId(inputs[0].deviceId)
      }
    } catch {
      // Ignored
    }
  }, [selectedDeviceId])

  useEffect(() => {
    refreshDevices()
    navigator.mediaDevices.addEventListener('devicechange', refreshDevices)
    return () => navigator.mediaDevices.removeEventListener('devicechange', refreshDevices)
  }, [refreshDevices])

  // Stop mic audio resources completely (kills wobble)
  const stopMicStream = useCallback(() => {
    if (animFrameRef.current) {
      cancelAnimationFrame(animFrameRef.current)
      animFrameRef.current = 0
    }
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((t) => t.stop())
      streamRef.current = null
    }
    if (audioContextRef.current && audioContextRef.current.state !== 'closed') {
      audioContextRef.current.close().catch(() => {})
      audioContextRef.current = null
    }
    analyserRef.current = null
    setMicLevel(0)
    setMicBars(new Array(BAR_COUNT).fill(0.06))
  }, [])

  // Cleanup on unmount
  useEffect(() => {
    return () => {
      stopMicStream()
      if (speakerAnimRef.current) cancelAnimationFrame(speakerAnimRef.current)
      if (checkTimerRef.current) clearTimeout(checkTimerRef.current)
      if (progressTimerRef.current) clearInterval(progressTimerRef.current)
    }
  }, [stopMicStream])

  // Start Mic Check (Manual 3.2s Listening Calibration)
  const startMicCheck = useCallback(async () => {
    stopMicStream()
    setIsCheckingMic(true)
    setMicTested(false)
    setMicFailed(false)
    setCheckProgress(0)
    voicedFramesRef.current = 0

    try {
      const constraints: MediaStreamConstraints = {
        audio: selectedDeviceId ? { deviceId: { exact: selectedDeviceId } } : true,
        video: false
      }
      const stream = await navigator.mediaDevices.getUserMedia(constraints)
      streamRef.current = stream

      const audioCtx = new (
        window.AudioContext ||
        (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext
      )()
      audioContextRef.current = audioCtx

      const analyser = audioCtx.createAnalyser()
      analyser.fftSize = 64
      analyser.smoothingTimeConstant = 0.75
      analyserRef.current = analyser

      const source = audioCtx.createMediaStreamSource(stream)
      source.connect(analyser)

      const dataArray = new Uint8Array(analyser.frequencyBinCount)

      const tick = (): void => {
        if (!analyserRef.current) return
        analyserRef.current.getByteFrequencyData(dataArray)

        let sum = 0
        const bars: number[] = []
        const step = Math.max(1, Math.floor(dataArray.length / BAR_COUNT))

        for (let i = 0; i < BAR_COUNT; i++) {
          const val = (dataArray[i * step] || 0) / 255
          sum += val
          bars.push(Math.max(0.06, val))
        }

        const avg = sum / BAR_COUNT
        setMicLevel(avg)
        setMicBars(bars)

        // Count frames that clear the speech floor. Idle room noise sits well under
        // this; actually saying the prompt phrase pushes past it for many frames.
        if (avg > SPEECH_LEVEL_THRESHOLD) voicedFramesRef.current += 1

        animFrameRef.current = requestAnimationFrame(tick)
      }

      tick()

      // Track smooth progress bar
      const startTime = Date.now()
      if (progressTimerRef.current) clearInterval(progressTimerRef.current)
      progressTimerRef.current = setInterval(() => {
        const elapsed = Date.now() - startTime
        const pct = Math.min(100, Math.round((elapsed / CHECK_DURATION_MS) * 100))
        setCheckProgress(pct)
      }, 50)

      // Complete verification after 3.2 seconds — but only PASS if the user actually
      // spoke during the window. A silent check now fails and asks them to try again,
      // instead of waving through a mic that was never proven to work.
      if (checkTimerRef.current) clearTimeout(checkTimerRef.current)
      checkTimerRef.current = setTimeout(() => {
        if (progressTimerRef.current) clearInterval(progressTimerRef.current)
        const heardVoice = voicedFramesRef.current >= MIN_VOICED_FRAMES
        stopMicStream()
        setIsCheckingMic(false)
        setMicTested(heardVoice)
        setMicFailed(!heardVoice)
        setCheckProgress(heardVoice ? 100 : 0)
      }, CHECK_DURATION_MS)
    } catch {
      setIsCheckingMic(false)
      setMicTested(false)
      setMicFailed(false)
      setCheckProgress(0)
    }
  }, [selectedDeviceId, stopMicStream])

  // Play Harmonic Studio Chime for Speaker Check
  const playTestSound = useCallback(() => {
    if (isPlayingTone) return
    setIsPlayingTone(true)
    setSpeakerTested(false)
    setSpeakerProgress(0)

    try {
      const audioCtx = new (
        window.AudioContext ||
        (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext
      )()
      const masterGain = audioCtx.createGain()
      masterGain.gain.setValueAtTime(Math.max(0.05, speakerVolume * 0.45), audioCtx.currentTime)
      masterGain.connect(audioCtx.destination)

      // Rich C-Major 9th chord: C4 (261.63Hz), E4 (329.63Hz), G4 (392.00Hz), B4 (493.88Hz)
      const chord = [261.63, 329.63, 392.0, 493.88]
      const totalDuration = 2.4

      chord.forEach((freq, idx) => {
        const osc = audioCtx.createOscillator()
        const noteGain = audioCtx.createGain()
        osc.type = idx % 2 === 0 ? 'sine' : 'triangle'
        osc.frequency.setValueAtTime(freq, audioCtx.currentTime)

        const noteStart = audioCtx.currentTime + idx * 0.12
        const noteEnd = audioCtx.currentTime + totalDuration

        noteGain.gain.setValueAtTime(0, audioCtx.currentTime)
        noteGain.gain.linearRampToValueAtTime(0.28, noteStart + 0.05)
        noteGain.gain.exponentialRampToValueAtTime(0.0001, noteEnd)

        osc.connect(noteGain)
        noteGain.connect(masterGain)

        osc.start(noteStart)
        osc.stop(noteEnd)
      })

      const startTime = performance.now()
      const animateSpeakerBars = (currentTime: number): void => {
        const elapsed = (currentTime - startTime) / 1000
        const progress = Math.min(1, elapsed / totalDuration)
        setSpeakerProgress(Math.round(progress * 100))

        if (progress < 1) {
          const decay = Math.max(0, 1 - progress * 0.85)
          const newBars = Array.from({ length: BAR_COUNT }, (_, i) => {
            const wave = Math.sin(progress * 14 + i * 0.6) * 0.5 + 0.5
            const jitter = Math.sin(progress * 30 + i) * 0.15
            return Math.max(0.06, Math.min(1, (wave * 0.75 + jitter) * decay * speakerVolume))
          })
          setSpeakerBars(newBars)
          speakerAnimRef.current = requestAnimationFrame(animateSpeakerBars)
        } else {
          setSpeakerBars(new Array(BAR_COUNT).fill(0.06))
          setIsPlayingTone(false)
          setSpeakerTested(true)
          setSpeakerProgress(100)
          audioCtx.close().catch(() => {})
        }
      }

      speakerAnimRef.current = requestAnimationFrame(animateSpeakerBars)
    } catch {
      setIsPlayingTone(false)
      setSpeakerTested(false)
      setSpeakerProgress(0)
    }
  }, [isPlayingTone, speakerVolume])

  // Countdown beeps: ONE shared audio context (see countdownTicker.ts for why a
  // fresh context per beep left some counts silent).
  const [ticker] = useState<CountdownTicker>(() => createCountdownTicker(browserAudioContext))

  // Open the output stream as soon as the first check passes, so the device is
  // awake well before "3" — headsets clip the start of a freshly opened stream.
  useEffect(() => {
    if (micTested || speakerTested) ticker.warm()
  }, [micTested, speakerTested, ticker])

  // Release the device on unmount, after the final "go" beep has finished.
  useEffect(() => {
    return () => {
      setTimeout(() => ticker.close(), 600)
    }
  }, [ticker])

  // Auto-start cinematic countdown when both tests pass
  const bothReady = micTested && speakerTested

  useEffect(() => {
    if (bothReady && countdown === null && !isPaused) {
      setCountdown(3)
    }
  }, [bothReady, countdown, isPaused])

  // Film Reel Countdown Tick Loop
  useEffect(() => {
    if (countdown === null || isPaused) return

    if (countdown > 0) {
      ticker.tick(countdown === 1 ? 880 : 440)
      const timer = setTimeout(() => {
        setCountdown((prev) => (prev !== null ? prev - 1 : null))
      }, 1000)
      return () => clearTimeout(timer)
    } else if (countdown === 0) {
      ticker.tick(1200, true)
      onProceed()
    }
    return undefined
  }, [countdown, isPaused, onProceed, ticker])

  // Device label helper
  const currentDeviceLabel =
    audioDevices.find((d) => d.deviceId === selectedDeviceId)?.label ||
    (audioDevices.length > 0 ? 'Default System Microphone' : 'Default Microphone')

  // Decibel calculation display for mic
  const micDecibels = micTested
    ? '-18 dBFS'
    : isCheckingMic
      ? `${Math.round(-54 + micLevel * 48)} dBFS`
      : '-∞ dBFS'

  const micLive = isCheckingMic
  const spkLive = isPlayingTone
  const promptWords = PROMPT_PHRASE.split(' ')
  // Karaoke cursor: which word the 3.2s check has reached.
  const wordCursor = Math.min(
    promptWords.length,
    Math.floor((checkProgress / 100) * promptWords.length)
  )
  const micPct = micTested ? 100 : checkProgress
  const spkPct = speakerTested ? 100 : speakerProgress

  const barHeight = (bar: number, live: boolean, ok: boolean): number =>
    ok ? 6 : live ? Math.max(4, Math.round(bar * 58)) : 4

  return (
    <div className="mt">
      {/* ── Header (window drag area) ── */}
      <header className="mt-head" style={{ WebkitAppRegion: 'drag' } as React.CSSProperties}>
        <div className="mt-brand">
          <span className="mt-brand-ico">
            <AudioLines size={20} />
          </span>
          <div style={{ minWidth: 0 }}>
            <h1 className="mt-title">Audio check</h1>
            <p className="mt-sub">
              {bothReady
                ? 'Microphone and speaker are working. Starting your interview…'
                : 'Two quick checks so Zyro can hear the interviewer and you can hear Zyro.'}
            </p>
          </div>
        </div>
        <div className="mt-win">
          <button
            type="button"
            title="Minimize"
            aria-label="Minimize"
            onClick={() => window.api.minimizeWindow()}
          >
            <Minus size={15} />
          </button>
          <button
            type="button"
            className="close"
            title="Close app"
            aria-label="Close app"
            onClick={() => window.api.quitApp()}
          >
            <X size={15} />
          </button>
        </div>
      </header>

      <div className="mt-body">
        {/* ═══ Microphone ═══ */}
        <motion.section
          className={`mt-card ${micLive ? 'is-live' : ''} ${micTested ? 'is-ok' : ''}`}
          initial={{ opacity: 0, y: 14 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.35, ease: [0.22, 1, 0.36, 1] }}
          aria-labelledby="mt-mic-h"
        >
          <div className="mt-card-head">
            <div className="mt-card-id">
              <span className="mt-ico">
                {micLive && (
                  <>
                    <span className="ring" />
                    <span className="ring" />
                  </>
                )}
                {micTested ? <CheckCircle2 size={20} /> : <Mic size={20} />}
              </span>
              <div style={{ minWidth: 0 }}>
                <div id="mt-mic-h" className="mt-card-title">
                  Microphone
                </div>
                <div className="mt-card-sub">Make sure Zyro can hear you</div>
              </div>
            </div>
            <span
              className={`mt-chip ${micTested ? 'ok' : micLive ? 'live' : micFailed ? 'bad' : ''}`}
            >
              <span className="dot" />
              {micTested ? 'Verified' : micLive ? 'Listening' : micFailed ? 'Not heard' : 'Ready'}
            </span>
          </div>

          {/* Device picker */}
          <div className="mt-field" ref={micDropdownRef}>
            <button
              type="button"
              className={`mt-select ${isMicDropdownOpen ? 'open' : ''}`}
              aria-haspopup="listbox"
              aria-expanded={isMicDropdownOpen}
              onClick={() => setIsMicDropdownOpen((prev) => !prev)}
            >
              <Mic size={15} color="#b69cff" style={{ flexShrink: 0 }} />
              <span className="label">{currentDeviceLabel}</span>
              <ChevronDown size={16} className="chev" />
            </button>
            <AnimatePresence>
              {isMicDropdownOpen && (
                <motion.div
                  className="mt-menu"
                  role="listbox"
                  initial={{ opacity: 0, y: -4 }}
                  animate={{ opacity: 1, y: 0 }}
                  exit={{ opacity: 0, y: -4 }}
                  transition={{ duration: 0.15 }}
                >
                  {audioDevices.length > 0 ? (
                    audioDevices.map((dev, idx) => {
                      const isSelected =
                        (dev.deviceId && dev.deviceId === selectedDeviceId) ||
                        (!selectedDeviceId && idx === 0)
                      return (
                        <button
                          type="button"
                          role="option"
                          aria-selected={!!isSelected}
                          key={dev.deviceId || idx}
                          className={`mt-opt ${isSelected ? 'sel' : ''}`}
                          onClick={() => {
                            setSelectedDeviceId(dev.deviceId)
                            setIsMicDropdownOpen(false)
                            setMicTested(false)
                            setMicFailed(false)
                            stopMicStream()
                          }}
                        >
                          <Mic size={13} style={{ flexShrink: 0 }} />
                          <span>{dev.label || `Microphone ${idx + 1}`}</span>
                          {isSelected && <Check size={14} style={{ flexShrink: 0 }} />}
                        </button>
                      )
                    })
                  ) : (
                    <div className="mt-opt">
                      <span>Default system microphone</span>
                    </div>
                  )}
                </motion.div>
              )}
            </AnimatePresence>
          </div>

          {/* Live level */}
          <div className="mt-viz">
            <div className="mt-viz-top">
              <span>Input level</span>
              <span className="val">{micDecibels}</span>
            </div>
            <div
              className={`mt-bars ${micLive ? 'live' : ''} ${micTested ? 'ok' : ''}`}
              aria-hidden
            >
              {micBars.map((bar, i) => (
                <i
                  key={i}
                  style={{ height: barHeight(bar, micLive && micLevel > 0.02, micTested) }}
                />
              ))}
            </div>
            <div className="mt-track">
              <div className="bar">
                <div className={`fill ${micTested ? 'ok' : ''}`} style={{ width: `${micPct}%` }} />
              </div>
              <span className="pct">{micPct}%</span>
            </div>
          </div>

          {/* What to say */}
          <div className="mt-prompt">
            <div className={`k ${micTested ? 'ok' : micFailed ? 'bad' : ''}`}>
              {micLive
                ? 'Speak now'
                : micTested
                  ? 'We heard you'
                  : micFailed
                    ? 'Didn’t hear you — try again and speak up'
                    : 'Say this out loud'}
            </div>
            <div className="v">
              “
              {micLive
                ? promptWords.map((w, i) => (
                    <span
                      key={i}
                      className={`w ${i < wordCursor ? 'done' : i === wordCursor ? 'on' : ''}`}
                    >
                      {w}
                      {i < promptWords.length - 1 ? ' ' : ''}
                    </span>
                  ))
                : PROMPT_PHRASE}
              ”
            </div>
          </div>

          <button
            type="button"
            className={`mt-btn ${micLive ? 'busy' : micTested ? 'ok' : ''}`}
            onClick={startMicCheck}
            disabled={micLive}
          >
            {micLive ? (
              <>
                <Loader2 size={16} className="spin" />
                Listening…
              </>
            ) : micTested ? (
              <>
                <RotateCcw size={15} />
                Verified · Test again
              </>
            ) : (
              <>
                <Mic size={16} />
                {micFailed ? 'Try again' : 'Start mic check'}
              </>
            )}
          </button>
        </motion.section>

        {/* ═══ Speaker ═══ */}
        <motion.section
          className={`mt-card ${spkLive ? 'is-live' : ''} ${speakerTested ? 'is-ok' : ''}`}
          initial={{ opacity: 0, y: 14 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.35, delay: 0.06, ease: [0.22, 1, 0.36, 1] }}
          aria-labelledby="mt-spk-h"
        >
          <div className="mt-card-head">
            <div className="mt-card-id">
              <span className="mt-ico">
                {spkLive && (
                  <>
                    <span className="ring" />
                    <span className="ring" />
                  </>
                )}
                {speakerTested ? <CheckCircle2 size={20} /> : <Headphones size={20} />}
              </span>
              <div style={{ minWidth: 0 }}>
                <div id="mt-spk-h" className="mt-card-title">
                  Speaker
                </div>
                <div className="mt-card-sub">Make sure you can hear sound</div>
              </div>
            </div>
            <span className={`mt-chip ${speakerTested ? 'ok' : spkLive ? 'live' : ''}`}>
              <span className="dot" />
              {speakerTested ? 'Verified' : spkLive ? 'Playing' : 'Ready'}
            </span>
          </div>

          {/* Volume */}
          <div className="mt-volume mt-field">
            <button
              type="button"
              className={`mt-mute ${speakerVolume === 0 ? 'muted' : ''}`}
              aria-label={speakerVolume === 0 ? 'Unmute' : 'Mute'}
              onClick={() => setSpeakerVolume((prev) => (prev > 0 ? 0 : 0.8))}
            >
              {speakerVolume === 0 ? <VolumeX size={17} /> : <Volume2 size={17} />}
            </button>
            <span className="lbl">Volume</span>
            <input
              className="mt-range"
              type="range"
              min="0"
              max="1"
              step="0.05"
              value={speakerVolume}
              aria-label="Test sound volume"
              onChange={(e) => setSpeakerVolume(parseFloat(e.target.value))}
              style={{ '--fill': `${Math.round(speakerVolume * 100)}%` } as React.CSSProperties}
            />
            <span className="pct">{Math.round(speakerVolume * 100)}%</span>
          </div>

          {/* Output */}
          <div className="mt-viz">
            <div className="mt-viz-top">
              <span>Output</span>
              <span className="val">
                {speakerTested ? 'Played clearly' : spkLive ? 'Playing chime' : 'Waiting'}
              </span>
            </div>
            <div
              className={`mt-bars ${spkLive ? 'live' : ''} ${speakerTested ? 'ok' : ''}`}
              aria-hidden
            >
              {speakerBars.map((bar, i) => (
                <i key={i} style={{ height: barHeight(bar, spkLive, speakerTested) }} />
              ))}
            </div>
            <div className="mt-track">
              <div className="bar">
                <div
                  className={`fill ${speakerTested ? 'ok' : ''}`}
                  style={{ width: `${spkPct}%` }}
                />
              </div>
              <span className="pct">{spkPct}%</span>
            </div>
          </div>

          <div className="mt-prompt">
            <div className={`k ${speakerTested ? 'ok' : ''}`}>
              {spkLive ? 'Listen' : speakerTested ? 'Sound played' : 'You should hear'}
            </div>
            <div className="v">A soft four-note chime</div>
          </div>

          <button
            type="button"
            className={`mt-btn ${spkLive ? 'busy' : speakerTested ? 'ok' : ''}`}
            onClick={playTestSound}
            disabled={spkLive}
          >
            {spkLive ? (
              <>
                <Volume2 size={16} />
                Playing…
              </>
            ) : speakerTested ? (
              <>
                <RotateCcw size={15} />
                Verified · Play again
              </>
            ) : (
              <>
                <Play size={15} fill="currentColor" />
                Play test sound
              </>
            )}
          </button>
        </motion.section>
      </div>

      {/* ── Footer: progress + start ── */}
      <footer className="mt-foot">
        <div className="mt-steps" aria-label="Audio check progress">
          <span className={`mt-step ${micTested ? 'ok' : ''}`}>
            <span className="n">{micTested ? <Check size={12} strokeWidth={3} /> : 1}</span>
            Microphone
          </span>
          <span className={`link ${micTested ? 'ok' : ''}`} />
          <span className={`mt-step ${speakerTested ? 'ok' : ''}`}>
            <span className="n">{speakerTested ? <Check size={12} strokeWidth={3} /> : 2}</span>
            Speaker
          </span>
        </div>
        {bothReady ? (
          <button type="button" className="mt-btn mt-go" onClick={onProceed}>
            Start interview
            <ArrowRight size={17} />
          </button>
        ) : (
          <span className="mt-hint">Finish both checks to start your interview</span>
        )}
      </footer>

      {/* ── 🎬 Cinematic film-reel countdown (original design) ── */}
      {bothReady && countdown !== null && !isPaused && (
        <div
          className="no-drag"
          style={
            {
              position: 'absolute',
              inset: 0,
              zIndex: 100,
              background: 'rgba(8, 9, 14, 0.9)',
              backdropFilter: 'blur(20px)',
              display: 'flex',
              flexDirection: 'column',
              alignItems: 'center',
              justifyContent: 'center',
              WebkitAppRegion: 'no-drag'
            } as React.CSSProperties
          }
        >
          {/* Fullscreen Crosshairs */}
          <div
            style={{
              position: 'absolute',
              top: 0,
              bottom: 0,
              left: '50%',
              width: 1,
              background:
                'linear-gradient(180deg, transparent 0%, rgba(255, 255, 255, 0.07) 15%, rgba(255, 255, 255, 0.07) 85%, transparent 100%)',
              pointerEvents: 'none'
            }}
          />
          <div
            style={{
              position: 'absolute',
              left: 0,
              right: 0,
              top: '50%',
              height: 1,
              background:
                'linear-gradient(90deg, transparent 0%, rgba(255, 255, 255, 0.07) 15%, rgba(255, 255, 255, 0.07) 85%, transparent 100%)',
              pointerEvents: 'none'
            }}
          />

          {/* Center Film Reel Circle */}
          <div
            style={{
              position: 'relative',
              width: 190,
              height: 190,
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              marginBottom: 20
            }}
          >
            {/* Outer Film Frame Ring */}
            <div
              style={{
                position: 'absolute',
                inset: 0,
                borderRadius: '50%',
                border: '2px dashed rgba(139, 92, 246, 0.4)',
                boxShadow:
                  '0 0 35px rgba(139, 92, 246, 0.35), inset 0 0 25px rgba(139, 92, 246, 0.15)'
              }}
            />

            {/* Inner Solid Target Ring */}
            <div
              style={{
                position: 'absolute',
                inset: 12,
                borderRadius: '50%',
                border: '1.5px solid rgba(255, 255, 255, 0.12)'
              }}
            />

            {/* Center Circle */}
            <div
              style={{
                position: 'absolute',
                inset: 28,
                borderRadius: '50%',
                background:
                  'radial-gradient(circle, rgba(139, 92, 246, 0.15) 0%, rgba(10, 11, 16, 0.4) 100%)',
                border: '1px solid rgba(139, 92, 246, 0.2)'
              }}
            />

            {/* Cardinal Ticks */}
            <div
              style={{ position: 'absolute', top: 3, width: 2, height: 6, background: '#a78bfa' }}
            />
            <div
              style={{
                position: 'absolute',
                bottom: 3,
                width: 2,
                height: 6,
                background: '#a78bfa'
              }}
            />
            <div
              style={{ position: 'absolute', left: 3, width: 6, height: 2, background: '#a78bfa' }}
            />
            <div
              style={{ position: 'absolute', right: 3, width: 6, height: 2, background: '#a78bfa' }}
            />

            {/* Clock Hand / Radar Sweep */}
            <div
              style={{
                position: 'absolute',
                inset: 0,
                borderRadius: '50%',
                transform: `rotate(${((3 - (countdown || 0)) / 3) * 360}deg)`,
                transition: 'transform 1s linear',
                pointerEvents: 'none'
              }}
            >
              <div
                style={{
                  position: 'absolute',
                  top: '50%',
                  left: '50%',
                  width: '50%',
                  height: 2,
                  background: 'linear-gradient(90deg, rgba(139, 92, 246, 0.1) 0%, #a78bfa 100%)',
                  transformOrigin: '0% 50%',
                  boxShadow: '0 0 10px rgba(167, 139, 250, 0.8)'
                }}
              />
            </div>

            {/* Big Countdown Number */}
            <span
              key={countdown}
              style={{
                position: 'relative',
                fontSize: 66,
                fontWeight: 800,
                fontFamily: "'JetBrains Mono', 'Inter', monospace",
                color: '#ffffff',
                textShadow: '0 0 24px rgba(139, 92, 246, 0.75)',
                zIndex: 2,
                lineHeight: 1
              }}
            >
              {countdown}
            </span>
          </div>

          {/* Under-circle Status Tag */}
          <div
            style={{
              fontSize: 11,
              fontWeight: 700,
              letterSpacing: '0.18em',
              textTransform: 'uppercase',
              color: '#4ade80',
              marginBottom: 16,
              display: 'flex',
              alignItems: 'center',
              gap: 6
            }}
          >
            <div
              style={{
                width: 6,
                height: 6,
                borderRadius: '50%',
                background: '#22c55e',
                boxShadow: '0 0 8px #22c55e'
              }}
            />
            Ready • Starting Interview
          </div>

          {/* Only Pause during the countdown — the run starts on its own at zero. */}
          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            <button
              onClick={() => setIsPaused(true)}
              style={{
                background: 'rgba(255, 255, 255, 0.05)',
                border: '1px solid rgba(255, 255, 255, 0.12)',
                borderRadius: 8,
                padding: '7px 16px',
                color: '#94a3b8',
                fontSize: 12,
                cursor: 'pointer',
                transition: 'all 0.15s'
              }}
              onMouseEnter={(e) => {
                e.currentTarget.style.color = '#fff'
                e.currentTarget.style.borderColor = 'rgba(255, 255, 255, 0.25)'
              }}
              onMouseLeave={(e) => {
                e.currentTarget.style.color = '#94a3b8'
                e.currentTarget.style.borderColor = 'rgba(255, 255, 255, 0.12)'
              }}
            >
              Pause
            </button>
          </div>
        </div>
      )}
    </div>
  )
}
