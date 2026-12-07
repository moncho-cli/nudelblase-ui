import { useEffect, useState } from 'react';

export interface Size {
  width: number;
  height: number;
}

/**
 * Track an element's size, so the board knows what the camera is looking at.
 * The size drives culling and the zoom-about-cursor maths, and it is read from
 * the real element rather than `window` because the board is not always the
 * whole page.
 */
export function useElementSize(ref: React.RefObject<HTMLElement | null>): Size {
  const [size, setSize] = useState<Size>({ width: 0, height: 0 });

  useEffect(() => {
    const element = ref.current;
    if (!element) return;

    const observer = new ResizeObserver((entries) => {
      const box = entries[0]?.contentRect;
      if (box) setSize({ width: box.width, height: box.height });
    });
    observer.observe(element);
    setSize({ width: element.clientWidth, height: element.clientHeight });

    return () => observer.disconnect();
  }, [ref]);

  return size;
}
