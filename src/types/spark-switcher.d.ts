import type { DetailedHTMLProps, HTMLAttributes } from 'react';

/** Props for the <spark-app-switcher> custom element served by Spark Central. */
interface SparkAppSwitcherAttributes extends HTMLAttributes<HTMLElement> {
  /** Registry key of the app being viewed, so the switcher can mark it current. */
  current?: string;
  /** Which edge of the trigger the menu aligns to. */
  align?: 'left' | 'right';
}

declare module 'react' {
  namespace JSX {
    interface IntrinsicElements {
      'spark-app-switcher': DetailedHTMLProps<SparkAppSwitcherAttributes, HTMLElement>;
    }
  }
}
