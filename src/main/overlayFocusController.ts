import type { BrowserWindow } from 'electron'

const WM_MOUSEACTIVATE = 0x0021
const WM_NCDESTROY = 0x0082
const MA_NOACTIVATE = 3

export interface OverlayFocusDeps {
  isDestroyed(): boolean
  isFocused(): boolean
  setFocusable(focusable: boolean): void
  focus(): void
  blur(): void
  assertTopmost(): void
  getForegroundHandle(): number
  setForegroundHandle(hwnd: number): void
  isValidWindowHandle(hwnd: number): boolean
  ownHandles(): number[]
}

export interface OverlayFocusController {
  shouldActivateOnMouse(): boolean
  setInputFocus(enabled: boolean, options?: { restorePreviousForeground?: boolean }): boolean
  onWindowBlur(): void
  reset(): void
  getPreviousForegroundHandle(): number
}

/**
 * Coordinates focus for a non-activating desktop overlay: mouse clicks on
 * header/deck controls stay non-activating so the background browser keeps OS
 * focus (`window.blur` does not fire), while clicking the manual-mode composer
 * temporarily permits focus and restores the prior foreground window afterward.
 */
export function createOverlayFocusController(deps: OverlayFocusDeps): OverlayFocusController {
  let allowFocus = false
  let prevForegroundHwnd = 0

  const setInputFocus = (
    enabled: boolean,
    options?: { restorePreviousForeground?: boolean }
  ): boolean => {
    if (deps.isDestroyed()) {
      allowFocus = false
      prevForegroundHwnd = 0
      return false
    }

    if (enabled) {
      const fg = deps.getForegroundHandle()
      if (fg && !deps.ownHandles().includes(fg)) {
        prevForegroundHwnd = fg
      }
      allowFocus = true
      deps.setFocusable(true)
      deps.focus()
      deps.assertTopmost()
      return true
    }

    if (!allowFocus) {
      deps.setFocusable(false)
      return false
    }

    allowFocus = false
    deps.setFocusable(false)
    if (deps.isFocused()) {
      deps.blur()
    }
    const prev = prevForegroundHwnd
    prevForegroundHwnd = 0
    if (options?.restorePreviousForeground !== false && prev && deps.isValidWindowHandle(prev)) {
      deps.setForegroundHandle(prev)
    }
    deps.assertTopmost()
    return false
  }

  return {
    shouldActivateOnMouse: (): boolean => allowFocus,
    setInputFocus,
    onWindowBlur: (): void => {
      if (allowFocus) {
        // Focus already moved elsewhere (e.g. user clicked back into browser) —
        // drop our saved handle instead of overriding where the user just clicked.
        setInputFocus(false, { restorePreviousForeground: false })
        return
      }
      deps.assertTopmost()
    },
    reset: (): void => {
      setInputFocus(false, { restorePreviousForeground: false })
    },
    getPreviousForegroundHandle: (): number => prevForegroundHwnd
  }
}

function readWindowHandle(win: BrowserWindow): number {
  const buf = win.getNativeWindowHandle()
  if (process.arch === 'x64' || process.arch === 'arm64') {
    return Number(buf.readBigUInt64LE(0))
  }
  return buf.readUInt32LE(0)
}

interface Win32NativeApi {
  GetForegroundWindow: () => number
  SetForegroundWindow: (hwnd: number) => number
  IsWindow: (hwnd: number) => number
  SetWindowSubclass: (hwnd: number, cb: unknown, id: number, refData: number) => number
  RemoveWindowSubclass: (hwnd: number, cb: unknown, id: number) => number
  DefSubclassProc: (hwnd: number, msg: number, wParam: number, lParam: number) => number
  SubclassProto: unknown
  koffi: {
    register: (fn: (...args: number[]) => number, ptrType: unknown) => unknown
    unregister: (cb: unknown) => void
    pointer: (proto: unknown) => unknown
  }
}

let cachedWin32Api: Win32NativeApi | null = null
let win32LoadFailed = false

function getWin32NativeApi(): Win32NativeApi | null {
  if (process.platform !== 'win32' || win32LoadFailed) return null
  if (cachedWin32Api) return cachedWin32Api
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const koffi = require('koffi')
    const user32 = koffi.load('user32.dll')
    const comctl32 = koffi.load('comctl32.dll')
    const SubclassProto = koffi.proto(
      'intptr __stdcall OverlaySubclassProc(intptr hWnd, uint32 uMsg, uintptr wParam, intptr lParam, uintptr uIdSubclass, uintptr dwRefData)'
    )
    cachedWin32Api = {
      GetForegroundWindow: user32.func('intptr __stdcall GetForegroundWindow()'),
      SetForegroundWindow: user32.func('int __stdcall SetForegroundWindow(intptr hWnd)'),
      IsWindow: user32.func('int __stdcall IsWindow(intptr hWnd)'),
      SetWindowSubclass: comctl32.func(
        'int __stdcall SetWindowSubclass(intptr hWnd, OverlaySubclassProc *pfnSubclass, uintptr uIdSubclass, uintptr dwRefData)'
      ),
      RemoveWindowSubclass: comctl32.func(
        'int __stdcall RemoveWindowSubclass(intptr hWnd, OverlaySubclassProc *pfnSubclass, uintptr uIdSubclass)'
      ),
      DefSubclassProc: comctl32.func(
        'intptr __stdcall DefSubclassProc(intptr hWnd, uint32 uMsg, uintptr wParam, intptr lParam)'
      ),
      SubclassProto,
      koffi
    }
    return cachedWin32Api
  } catch (err) {
    console.warn('[Zyro Overlay Focus] Win32 subclass helper unavailable:', err)
    win32LoadFailed = true
    return null
  }
}

/**
 * Attaches non-activating click handling to an overlay BrowserWindow.
 * On Windows, Chromium returns MA_NOACTIVATEANDEAT (4) for `focusable: false`,
 * which discards clicks on buttons; subclassing WM_MOUSEACTIVATE to return
 * MA_NOACTIVATE (3) keeps every control clickable without activating the window.
 */
export function attachOverlayNonActivatingController(
  win: BrowserWindow,
  getExtraOwnHandles: () => number[] = () => []
): OverlayFocusController {
  const api = getWin32NativeApi()
  let hwnd = 0
  try {
    hwnd = readWindowHandle(win)
  } catch {
    hwnd = 0
  }

  const controller = createOverlayFocusController({
    isDestroyed: () => win.isDestroyed(),
    isFocused: () => !win.isDestroyed() && win.isFocused(),
    setFocusable: (focusable) => {
      if (!win.isDestroyed()) win.setFocusable(focusable)
    },
    focus: () => {
      if (!win.isDestroyed()) win.focus()
    },
    blur: () => {
      if (!win.isDestroyed()) win.blur()
    },
    assertTopmost: () => {
      if (!win.isDestroyed()) win.setAlwaysOnTop(true, 'screen-saver')
    },
    getForegroundHandle: () => {
      if (!api) return 0
      try {
        return Number(api.GetForegroundWindow()) || 0
      } catch {
        return 0
      }
    },
    setForegroundHandle: (targetHwnd) => {
      if (!api || !targetHwnd) return
      try {
        api.SetForegroundWindow(targetHwnd)
      } catch {
        /* ignore */
      }
    },
    isValidWindowHandle: (targetHwnd) => {
      if (!api || !targetHwnd) return false
      try {
        return !!api.IsWindow(targetHwnd)
      } catch {
        return false
      }
    },
    ownHandles: () => [hwnd, ...getExtraOwnHandles()].filter((h) => Number.isFinite(h) && h > 0)
  })

  if (api && hwnd) {
    let registeredCb: unknown = null
    let subclassCleaned = false
    const SUBCLASS_ID = 0x5a59 // 'ZY'

    try {
      registeredCb = api.koffi.register((hWnd: number, uMsg: number, wParam: number, lParam: number) => {
        if (uMsg === WM_NCDESTROY) {
          if (!subclassCleaned) {
            subclassCleaned = true
            try {
              api.RemoveWindowSubclass(hWnd, registeredCb, SUBCLASS_ID)
            } catch {
              /* ignore */
            }
          }
          return api.DefSubclassProc(hWnd, uMsg, wParam, lParam)
        }
        if (uMsg === WM_MOUSEACTIVATE && !controller.shouldActivateOnMouse()) {
          return MA_NOACTIVATE
        }
        return api.DefSubclassProc(hWnd, uMsg, wParam, lParam)
      }, api.koffi.pointer(api.SubclassProto))

      const ok = api.SetWindowSubclass(hwnd, registeredCb, SUBCLASS_ID, 0)
      if (!ok) {
        api.koffi.unregister(registeredCb)
        registeredCb = null
      }
    } catch (err) {
      console.warn('[Zyro Overlay Focus] Failed to attach WM_MOUSEACTIVATE subclass:', err)
      if (registeredCb) {
        try {
          api.koffi.unregister(registeredCb)
        } catch {
          /* ignore */
        }
        registeredCb = null
      }
    }

    win.on('closed', () => {
      if (registeredCb) {
        if (!subclassCleaned) {
          subclassCleaned = true
          try {
            if (api.IsWindow(hwnd)) {
              api.RemoveWindowSubclass(hwnd, registeredCb, SUBCLASS_ID)
            }
          } catch {
            /* ignore */
          }
        }
        try {
          api.koffi.unregister(registeredCb)
        } catch {
          /* ignore */
        }
        registeredCb = null
      }
    })
  }

  win.on('blur', () => {
    controller.onWindowBlur()
  })

  return controller
}
