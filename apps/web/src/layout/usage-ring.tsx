import type { JSX, ReactNode } from "react"

const OUTER_RADIUS = 15.5
const INNER_RADIUS = 11
const OUTER = 2 * Math.PI * OUTER_RADIUS
const INNER = 2 * Math.PI * INNER_RADIUS

export function usageTone(remaining: number): string {
  if (remaining < 25) return "var(--danger)"
  if (remaining < 50) return "var(--warning)"
  return "var(--success)"
}

function dash(percent: number, circumference: number): string {
  return `${((circumference * percent) / 100).toFixed(1)} ${circumference.toFixed(1)}`
}

function Arc({
  radius,
  circumference,
  percent,
}: {
  readonly radius: number
  readonly circumference: number
  readonly percent: number | null
}): JSX.Element {
  return (
    <>
      <circle cx="17" cy="17" r={radius} fill="none" stroke="var(--ink-500)" strokeWidth="2.2" />
      {percent === null ? null : (
        <circle
          cx="17"
          cy="17"
          r={radius}
          fill="none"
          stroke={usageTone(percent)}
          strokeWidth="2.2"
          strokeLinecap="round"
          strokeDasharray={dash(percent, circumference)}
        />
      )}
    </>
  )
}

export function UsageRing({
  primary,
  secondary,
  children,
}: {
  readonly primary: number | null
  readonly secondary: number | null
  readonly children?: ReactNode
}): JSX.Element {
  return (
    <span className="relative flex size-10 items-center justify-center">
      <svg
        width="34"
        height="34"
        viewBox="0 0 34 34"
        aria-hidden="true"
        className="absolute inset-[3px] -rotate-90"
      >
        <Arc radius={OUTER_RADIUS} circumference={OUTER} percent={primary} />
        {secondary === null ? null : (
          <Arc radius={INNER_RADIUS} circumference={INNER} percent={secondary} />
        )}
      </svg>
      <span className="flex size-5 items-center justify-center rounded-full bg-surface-control">
        {children}
      </span>
    </span>
  )
}
