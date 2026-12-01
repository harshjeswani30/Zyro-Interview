import { describe, it, expect } from 'vitest'
import { placeTooltip } from './tooltipPlacement'

const rect = (
  left: number,
  top: number,
  width: number,
  height: number
): { left: number; top: number; width: number; height: number; right: number; bottom: number } => ({
  left,
  top,
  width,
  height,
  right: left + width,
  bottom: top + height
})

const VW = 1000
const VH = 700

describe('placeTooltip', () => {
  it('centres a "top" bubble above the anchor — the sidebar logout key', () => {
    // A 28px key near the sidebar's right edge, low in the window; bubble 60×24.
    const p = placeTooltip('top', rect(190, 640, 28, 28), 60, 24, VW, VH)
    expect(p.left).toBe(190 + 14 - 30)
    expect(p.top).toBe(640 - 8 - 24)
  })

  it('drops a "top" bubble below the anchor when there is no room above', () => {
    const p = placeTooltip('top', rect(400, 4, 28, 28), 60, 24, VW, VH)
    expect(p.top).toBe(4 + 28 + 8)
  })

  it('keeps a right-aligned bubble inside the window', () => {
    // Close button in the top-right corner, "bottom-left" placement, wide bubble.
    const p = placeTooltip('bottom-left', rect(970, 10, 24, 24), 120, 24, VW, VH)
    expect(p.left + 120).toBeLessThanOrEqual(VW - 12)
    expect(p.top).toBe(10 + 24 + 8)
  })

  it('never goes past the left edge', () => {
    const p = placeTooltip('top', rect(0, 300, 20, 20), 160, 24, VW, VH)
    expect(p.left).toBe(12)
  })
})
