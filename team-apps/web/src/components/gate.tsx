import type { ReactNode } from 'react';

/* The room before signing in. There is no app to light it yet, so the mark is
   the light. It comes into focus while the form is being filled in. */
export function Gate({ focus, children }: { focus: number; children: ReactNode }) {
  return (
    <div className="gate">
      <div
        className="gate-mark"
        style={{ filter: `blur(calc(${1 - focus} * min(46px, 6vw)))` }}
        aria-hidden="true"
      >
        <img src="/brand/mark-dark.svg" alt="" />
      </div>
      <img className="gate-logo" src="/brand/horizontal-dark.svg" alt="Sidewake" />
      <main className="gate-form">{children}</main>
    </div>
  );
}
