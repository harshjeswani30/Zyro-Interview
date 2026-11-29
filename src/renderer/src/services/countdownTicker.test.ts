import { describe, expect, it, vi } from 'vitest'
import { createCountdownTicker, type TickerContext } from './countdownTicker'

interface FakeCtx {
  state: AudioContextState
  currentTime: number
  resume: ReturnType<typeof vi.fn>
  close: ReturnType<typeof vi.fn>
}

/** Minimal fake of the bits of AudioContext the ticker uses. */
function fakeContext(initial: AudioContextState = 'suspended'): {
  ctx: TickerContext & FakeCtx
  started: number[]
} {
  const started: number[] = []
  const ctx = {
    state: initial as AudioContextState,
    currentTime: 1,
    destination: {},
    resume: vi.fn(async () => {
      ctx.state = 'running'
    }),
    close: vi.fn(async () => {
      ctx.state = 'closed'
    }),
    createOscillator: vi.fn(() => ({
      type: 'sine',
      frequency: { setValueAtTime: vi.fn() },
      connect: vi.fn(),
      start: vi.fn((t: number) => started.push(t)),
      stop: vi.fn()
    })),
    createGain: vi.fn(() => ({
      gain: {
        setValueAtTime: vi.fn(),
        linearRampToValueAtTime: vi.fn(),
        exponentialRampToValueAtTime: vi.fn()
      },
      connect: vi.fn()
    }))
  }
  return { ctx: ctx as unknown as TickerContext & FakeCtx, started }
}

describe('createCountdownTicker', () => {
  it('opens ONE audio context for the whole countdown, not one per beep', () => {
    const { ctx, started } = fakeContext()
    const make = vi.fn(() => ctx)
    const ticker = createCountdownTicker(make)
    ticker.warm()
    ticker.tick(440)
    ticker.tick(440)
    ticker.tick(880)
    ticker.tick(1200, true)
    expect(make).toHaveBeenCalledTimes(1)
    expect(started).toHaveLength(4)
  })

  it('wakes a suspended context so the first beep is not silent', () => {
    const { ctx } = fakeContext('suspended')
    const ticker = createCountdownTicker(() => ctx)
    ticker.tick(440)
    expect(ctx.resume).toHaveBeenCalled()
  })

  it('schedules each beep slightly ahead of now, never in the past', () => {
    const { ctx, started } = fakeContext('running')
    const ticker = createCountdownTicker(() => ctx)
    ticker.tick(440)
    expect(started[0]).toBeGreaterThan(ctx.currentTime)
  })

  it('reopens a fresh context if the previous one was closed', () => {
    const first = fakeContext('running')
    const second = fakeContext('running')
    const make = vi.fn().mockReturnValueOnce(first.ctx).mockReturnValueOnce(second.ctx)
    const ticker = createCountdownTicker(make)
    ticker.tick(440)
    ticker.close()
    ticker.tick(440)
    expect(make).toHaveBeenCalledTimes(2)
    expect(second.started).toHaveLength(1)
  })

  it('close() releases the context', () => {
    const { ctx } = fakeContext('running')
    const ticker = createCountdownTicker(() => ctx)
    ticker.tick(440)
    ticker.close()
    expect(ctx.close).toHaveBeenCalled()
  })

  it('never throws when audio is unavailable', () => {
    const ticker = createCountdownTicker(() => {
      throw new Error('no audio device')
    })
    expect(() => {
      ticker.warm()
      ticker.tick(440)
      ticker.close()
    }).not.toThrow()
  })
})
