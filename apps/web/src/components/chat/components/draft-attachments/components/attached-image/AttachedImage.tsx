import { useLayoutEffect, useRef } from 'react'
import type { AttachedImageProps } from './types'

/**
 * An attached image, shown from an object URL it holds only while it's on
 * screen, so removing, sending, discarding or leaving frees it.
 */
export const AttachedImage = ({ file, alt }: AttachedImageProps) => {
  const img = useRef<HTMLImageElement>(null)
  useLayoutEffect(() => {
    const url = URL.createObjectURL(file)
    img.current!.src = url
    return () => URL.revokeObjectURL(url)
  }, [file])

  return (
    <img
      ref={img}
      alt={alt}
      className="size-16 object-cover ring-1 ring-foreground/10"
    />
  )
}
