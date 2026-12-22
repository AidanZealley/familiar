import { cn } from 'cn'
import type { CSSProperties } from 'react'
import { PixelCharacter } from '@/components/pixel-character'
import type { FigureProps } from './types'

/**
 * A Familiar as large as its page. A portrait is never cropped or flipped, as
 * nobody knows which way it looks. A character or an initial is a darker shape
 * of its page's own colour, drawn larger for the edge to crop.
 */
export const Figure = ({
  character: { familiar, portrait, strip, colours },
  size,
  talking = false,
  centred = false,
}: FigureProps) => {
  const shade = {
    '--shade': `color-mix(in srgb, ${colours.paper} 75%, black)`,
  } as CSSProperties
  const large = Math.round((size * 1.2) / 16) * 16

  return (
    <div
      aria-hidden
      className="relative shrink-0 overflow-hidden"
      style={{ width: size, height: size }}
    >
      {portrait.kind === 'image' ? (
        <div
          className={cn(
            'size-full [image-rendering:pixelated]',
            talking && 'animate-portrait-talk motion-reduce:animate-none',
          )}
          style={{
            backgroundImage: strip && `url(${strip})`,
            backgroundSize: '200% 100%',
          }}
        />
      ) : portrait.kind === 'character' ? (
        <div
          // Its own fill, as a filter would be worked out again each time it moves.
          className="absolute [&_path:first-child]:fill-(--shade)"
          style={{
            ...shade,
            left: (size - large) * (centred ? 0.5 : 1),
            bottom: -large * 0.12,
          }}
        >
          <PixelCharacter
            shape={portrait.shape}
            colour={portrait.colour}
            size={large}
            talking={talking}
          />
        </div>
      ) : (
        <span
          className={cn(
            'absolute bottom-0 left-[4%] leading-[0.73] font-extrabold text-(--shade) uppercase',
            talking &&
              'animate-[pulse_1s_steps(2)_infinite] motion-reduce:animate-none',
          )}
          style={{ ...shade, fontSize: size * 1.3 }}
        >
          {[...familiar.name][0]}
        </span>
      )}
    </div>
  )
}
