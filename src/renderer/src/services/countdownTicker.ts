/**
 * Beeps for the pre-interview countdown (3 · 2 · 1 · go).
 *
 * The old code built a brand-new AudioContext for every beep and never closed it.
 * Each new context opens a fresh output stream, and USB / Bluetooth headsets (and
 * Windows audio endpoints waking up) swallow the first tens of milliseconds of a
 * new stream — so an 80 ms blip was often clipped to nothing, and some counts were
 * silent. Here one context is opened ("warmed") before the first count and reused
 * for every beep, each beep is long enough to survive, and beeps are scheduled a
 * hair ahead of `currentTime` so none lands in the past.
 */

/** The slice of AudioContext this needs (keeps it unit-testable). */
export type TickerContext = Pick<
  AudioContext,
  'state' | 'currentTime' | 'destination' | 'resume' | 'close' | 'createOscillator' | 'createGain'
>

export interface CountdownTicker {
  /** Open (or wake) the output stream before the first beep is due. */
  warm: () => void
  /** One beep; `final` is the longer "go" tone. */
  tick: (pitch: number, final?: boolean) => void
  /** Release the audio device. */
  close: () => void
}

const LEAD_S = 0.03 // schedule slightly ahead of now
const PEAK = 0.22
const BEEP_S = 0.18
const FINAL_BEEP_S = 0.42

export function createCountdownTicker(make: () => TickerContext): CountdownTicker {
  let ctx: TickerContext | null = null

  const ensure = (): TickerContext | null => {
    try {
      if (!ctx || ctx.state === 'closed') ctx = make()
      if (ctx.state === 'suspended') void ctx.resume().catch(() => {})
      return ctx
    } catch {
      ctx = null
      return null
    }
  }

  return {
    warm(): void {
      ensure()
    },

    tick(pitch: number, final = false): void {
      const c = ensure()
      if (!c) return
      try {
        const t = c.currentTime + LEAD_S
        const dur = final ? FINAL_BEEP_S : BEEP_S
        const osc = c.createOscillator()
        const gain = c.createGain()
        osc.type = 'sine'
        osc.frequency.setValueAtTime(pitch, t)
        // Short attack (no click), then a smooth exponential tail.
        gain.gain.setValueAtTime(0.0001, t)
        gain.gain.linearRampToValueAtTime(PEAK, t + 0.008)
        gain.gain.exponentialRampToValueAtTime(0.0001, t + dur)
        osc.connect(gain)
        gain.connect(c.destination)
        osc.start(t)
        osc.stop(t + dur + 0.02)
      } catch {
        // audio is best-effort; the countdown itself must never break
      }
    },

    close(): void {
      const c = ctx
      ctx = null
      if (c && c.state !== 'closed') void c.close().catch(() => {})
    }
  }
}

/** Browser AudioContext factory (with the old webkit prefix fallback). */
export function browserAudioContext(): TickerContext {
  const Ctor =
    window.AudioContext ||
    (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext
  return new Ctor()
}
