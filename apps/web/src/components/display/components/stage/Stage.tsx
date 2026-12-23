import { useMemo, useState } from 'react'
import { canTouch, STAGE_WIDTH, StageContext, useFit } from './size'
import type { StageProps } from './types'

/** The screen, drawn at one width and scaled to fill what it's on. */
export const Stage = ({ lost, children }: StageProps) => {
  const { height, scale } = useFit()
  const [touch] = useState(canTouch)
  const size = useMemo(() => ({ height, scale, touch }), [height, scale, touch])

  return (
    <StageContext value={size}>
      <div className="fixed inset-0 grid place-items-center overflow-hidden bg-black">
        <div style={{ width: STAGE_WIDTH * scale, height: height * scale }}>
          <main
            className="relative overflow-hidden bg-background font-mono text-foreground select-none"
            style={{
              width: STAGE_WIDTH,
              height,
              transform: `scale(${scale})`,
              transformOrigin: '0 0',
            }}
          >
            {children}
            {lost && (
              <p
                role="status"
                className="absolute bottom-0 left-0 animate-delayed-in bg-background px-4 py-2 text-[20px] text-foreground [animation-delay:3s]"
              >
                Can't reach Familiar. Trying again…
              </p>
            )}
          </main>
        </div>
      </div>
    </StageContext>
  )
}
