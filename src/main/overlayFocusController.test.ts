import { describe, it, expect, vi } from 'vitest'
import { createOverlayFocusController, type OverlayFocusDeps } from './overlayFocusController'

interface Harness {
  controller: ReturnType<typeof createOverlayFocusController>
  deps: OverlayFocusDeps
  calls: string[]
  getState: () => { focused: boolean; focusable: boolean; foreground: number }
  setForeground: (h: number) => void
  invalidateHandle: (h: number) => void
  markDestroyed: () => void
}

function makeHarness(opts?: {
  foreground?: number
  ownHandles?: number[]
  destroyed?: boolean
}): Harness {
  let destroyed = opts?.destroyed ?? false
  let focused = false
  let focusable = false
  let foreground = opts?.foreground ?? 1001
  const validHandles = new Set<number>([1001, 2002, ...(opts?.ownHandles ?? [9001])])

  const calls: string[] = []
  const deps: OverlayFocusDeps = {
    isDestroyed: () => destroyed,
    isFocused: () => focused,
    setFocusable: vi.fn((f: boolean) => {
      focusable = f
      calls.push(`setFocusable:${f}`)
    }),
    focus: vi.fn(() => {
      focused = true
      foreground = 9001
      calls.push('focus')
    }),
    blur: vi.fn(() => {
      focused = false
      calls.push('blur')
    }),
    assertTopmost: vi.fn(() => {
      calls.push('topmost')
    }),
    getForegroundHandle: () => foreground,
    setForegroundHandle: vi.fn((h: number) => {
      foreground = h
      focused = false
      calls.push(`setFg:${h}`)
    }),
    isValidWindowHandle: (h: number) => validHandles.has(h),
    ownHandles: () => opts?.ownHandles ?? [9001]
  }

  const controller = createOverlayFocusController(deps)
  return {
    controller,
    deps,
    calls,
    getState: () => ({ focused, focusable, foreground }),
    setForeground: (h: number) => {
      foreground = h
    },
    invalidateHandle: (h: number) => {
      validHandles.delete(h)
    },
    markDestroyed: () => {
      destroyed = true
    }
  }
}

describe('overlayFocusController', () => {
  it('starts non-activating so header clicks never activate the window', () => {
    const h = makeHarness()
    expect(h.controller.shouldActivateOnMouse()).toBe(false)
    expect(h.controller.getPreviousForegroundHandle()).toBe(0)
  })

  it('captures prior browser window, focuses composer, and restores browser on release', () => {
    const h = makeHarness({ foreground: 1001 })

    const active = h.controller.setInputFocus(true)
    expect(active).toBe(true)
    expect(h.controller.shouldActivateOnMouse()).toBe(true)
    expect(h.controller.getPreviousForegroundHandle()).toBe(1001)
    expect(h.getState()).toEqual({ focused: true, focusable: true, foreground: 9001 })

    // Re-clicking inside the composer must not overwrite the saved browser handle with the overlay itself.
    h.controller.setInputFocus(true)
    expect(h.controller.getPreviousForegroundHandle()).toBe(1001)

    // Submitting / leaving composer drops focusability and hands focus right back to the browser.
    const released = h.controller.setInputFocus(false)
    expect(released).toBe(false)
    expect(h.controller.shouldActivateOnMouse()).toBe(false)
    expect(h.getState()).toEqual({ focused: false, focusable: false, foreground: 1001 })
    expect(h.calls).toContain('blur')
    expect(h.calls).toContain('setFg:1001')
  })

  it('does not steal foreground when disabling if it was already non-activating', () => {
    const h = makeHarness({ foreground: 1001 })
    h.controller.setInputFocus(false)
    expect(h.deps.setForegroundHandle).not.toHaveBeenCalled()
    expect(h.getState().foreground).toBe(1001)
  })

  it('clears input focus on external blur without overriding where the user clicked', () => {
    const h = makeHarness({ foreground: 1001 })
    h.controller.setInputFocus(true)

    // User clicks into another app (2002), causing overlay blur event.
    h.setForeground(2002)
    h.controller.onWindowBlur()

    expect(h.controller.shouldActivateOnMouse()).toBe(false)
    expect(h.controller.getPreviousForegroundHandle()).toBe(0)
    expect(h.deps.setForegroundHandle).not.toHaveBeenCalled()
    expect(h.getState().foreground).toBe(2002)
    expect(h.deps.assertTopmost).toHaveBeenCalled()
  })

  it('ignores invalid previous handles on release', () => {
    const h = makeHarness({ foreground: 1001 })
    h.controller.setInputFocus(true)
    h.invalidateHandle(1001)

    h.controller.setInputFocus(false)
    expect(h.deps.setForegroundHandle).not.toHaveBeenCalled()
    expect(h.controller.shouldActivateOnMouse()).toBe(false)
  })

  it('fails safely if the overlay window is already destroyed', () => {
    const h = makeHarness({ destroyed: true })
    expect(h.controller.setInputFocus(true)).toBe(false)
    expect(h.deps.focus).not.toHaveBeenCalled()
  })
})
