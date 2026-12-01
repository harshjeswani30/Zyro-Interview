import React, { useState, useRef, useEffect, useLayoutEffect } from 'react'
import { createPortal } from 'react-dom'
import { placeTooltip, TOOLTIP_ORIGIN, type TooltipPosition } from './tooltipPlacement'

export type { TooltipPosition } from './tooltipPlacement'

interface TooltipProps {
  content: string
  position?: TooltipPosition
  children: React.ReactNode
  className?: string
  style?: React.CSSProperties
  delay?: number
}

/**
 * Hover hint. The bubble is portalled to <body> and placed in viewport
 * coordinates, because several anchors (the sidebar's logout key, for one) sit
 * inside containers with `overflow: hidden` that used to cut the bubble off.
 * Positioning is done with top/left, not transforms, so it never fights the
 * scale-in animation on `.modern-tooltip-bubble`.
 */
export default function Tooltip({
  content,
  position = 'top',
  children,
  className = '',
  style,
  delay = 80
}: TooltipProps): React.ReactElement {
  const [visible, setVisible] = useState(false)
  const [pos, setPos] = useState<{ top: number; left: number } | null>(null)
  const timerRef = useRef<NodeJS.Timeout | null>(null)
  const anchorRef = useRef<HTMLDivElement | null>(null)
  const bubbleRef = useRef<HTMLDivElement | null>(null)

  useEffect(() => {
    return () => {
      if (timerRef.current) clearTimeout(timerRef.current)
    }
  }, [])

  // Measure once the (still hidden) bubble is in the DOM, then show it in place.
  useLayoutEffect(() => {
    if (!visible) return
    const anchor = anchorRef.current
    const bubble = bubbleRef.current
    if (!anchor || !bubble) return
    setPos(
      placeTooltip(
        position,
        anchor.getBoundingClientRect(),
        bubble.offsetWidth,
        bubble.offsetHeight,
        window.innerWidth,
        window.innerHeight
      )
    )
  }, [visible, position, content])

  if (!content) return <>{children}</>

  const show = (): void => {
    if (timerRef.current) clearTimeout(timerRef.current)
    timerRef.current = setTimeout(() => setVisible(true), delay)
  }

  const hide = (): void => {
    if (timerRef.current) clearTimeout(timerRef.current)
    setVisible(false)
    setPos(null)
  }

  return (
    <div
      ref={anchorRef}
      className={`modern-tooltip-wrapper ${className}`}
      style={{
        position: 'relative',
        display: 'inline-flex',
        alignItems: 'center',
        justifyContent: 'center',
        ...style
      }}
      onMouseEnter={show}
      onMouseLeave={hide}
    >
      {children}
      {visible &&
        createPortal(
          <div
            ref={bubbleRef}
            className="modern-tooltip-bubble"
            style={{
              position: 'fixed',
              top: pos?.top ?? 0,
              left: pos?.left ?? 0,
              transformOrigin: TOOLTIP_ORIGIN[position],
              visibility: pos ? 'visible' : 'hidden'
            }}
          >
            <span>{content}</span>
          </div>,
          document.body
        )}
    </div>
  )
}
