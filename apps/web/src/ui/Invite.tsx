import { useEffect, useRef } from 'react';

const TITLE = 'Draw anywhere.';

/** The empty board's invitation. Its letters thicken under the pointer, the way the dots do. */
export function Invite() {
  const title = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    if (matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    const letters = [...title.current!.children] as HTMLElement[];
    let frame = 0;
    let at: [number, number] | null = null;
    const paint = () => {
      frame = 0;
      for (const letter of letters) {
        const box = letter.getBoundingClientRect();
        const d = at ? Math.hypot(at[0] - (box.left + box.width / 2), at[1] - (box.top + box.height / 2)) : Infinity;
        const near = Math.max(0, 1 - d / 260);
        letter.style.fontWeight = String(Math.round(420 + 380 * near * near));
      }
    };
    const move = (e: PointerEvent) => {
      at = e.pointerType === 'touch' ? null : [e.clientX, e.clientY];
      frame ||= requestAnimationFrame(paint);
    };
    paint();
    addEventListener('pointermove', move, { passive: true });
    return () => {
      removeEventListener('pointermove', move);
      cancelAnimationFrame(frame);
    };
  }, []);
  return (
    <p className="invite">
      <span className="invite-title" ref={title} aria-label={TITLE}>
        {[...TITLE].map((letter, i) => (
          <span key={i} aria-hidden="true">
            {letter === ' ' ? '\u00a0' : letter}
          </span>
        ))}
      </span>
      <span className="invite-sub">Share the link and watch each other's ink appear.</span>
    </p>
  );
}
