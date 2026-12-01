export type TooltipPosition =
  | 'top'
  | 'bottom'
  | 'left'
  | 'right'
  | 'bottom-left'
  | 'bottom-right'
  | 'top-left'
  | 'top-right'

/** Gap between anchor and bubble, and the minimum distance kept from the window edge. */
const GAP = 8
const EDGE = 12

/** Where the scale-in animation grows from, for each placement. */
export const TOOLTIP_ORIGIN: Record<TooltipPosition, string> = {
  top: 'center bottom',
  bottom: 'center top',
  left: 'right center',
  right: 'left center',
  'bottom-left': 'top right',
  'bottom-right': 'top left',
  'top-left': 'bottom right',
  'top-right': 'bottom left'
}

type Rect = Pick<DOMRect, 'top' | 'left' | 'right' | 'bottom' | 'width' | 'height'>

/**
 * Viewport position (for `position: fixed`) of a w×h bubble placed `position` of
 * the anchor rect, kept inside a viewport of vw×vh. A "top*" placement with no
 * room above drops below the anchor instead.
 */
export function placeTooltip(
  position: TooltipPosition,
  r: Rect,
  w: number,
  h: number,
  vw: number,
  vh: number
): { top: number; left: number } {
  const above = r.top - GAP - h
  const below = r.bottom + GAP
  const centreX = r.left + r.width / 2 - w / 2
  const centreY = r.top + r.height / 2 - h / 2
  let p: { top: number; left: number }
  switch (position) {
    case 'bottom':
      p = { top: below, left: centreX }
      break
    case 'left':
      p = { top: centreY, left: r.left - GAP - w }
      break
    case 'right':
      p = { top: centreY, left: r.right + GAP }
      break
    case 'bottom-left':
      p = { top: below, left: r.right - w }
      break
    case 'bottom-right':
      p = { top: below, left: r.left }
      break
    case 'top-left':
      p = { top: above, left: r.right - w }
      break
    case 'top-right':
      p = { top: above, left: r.left }
      break
    default:
      p = { top: above, left: centreX }
  }
  if (p.top < EDGE && position.startsWith('top')) p.top = below
  return {
    top: Math.max(EDGE, Math.min(p.top, vh - EDGE - h)),
    left: Math.max(EDGE, Math.min(p.left, vw - EDGE - w))
  }
}
