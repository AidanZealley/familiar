import { useEffect, useState } from 'react'

/** The time and the date, either side of its row. */
export const Clock = () => {
  const [now, setNow] = useState(() => new Date())
  useEffect(() => {
    const timer = setInterval(() => setNow(new Date()), 1000)
    return () => clearInterval(timer)
  }, [])

  return (
    <>
      <time className="text-[52px] leading-none font-semibold tabular-nums">
        {now.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
      </time>
      <span className="order-last text-[22px] text-muted-foreground">
        {now.toLocaleDateString([], {
          weekday: 'short',
          day: 'numeric',
          month: 'long',
        })}
      </span>
    </>
  )
}
