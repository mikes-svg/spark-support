import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { AppSwitcher } from './AppSwitcher';
import { ensureSwitcherScript } from '../lib/switcherScript';
import { SPARK_SWITCHER_SCRIPT_URL } from '../config/switcher';

/**
 * The suite runs in the node environment (see vitest.config.ts), so this is the
 * small slice of Document that ensureSwitcherScript touches rather than jsdom.
 */
interface FakeScript {
  async: boolean;
  src: string;
  attrs: Record<string, string>;
  setAttribute(name: string, value: string): void;
  getAttribute(name: string): string | null;
}

function fakeScript(): FakeScript {
  return {
    async: false,
    src: '',
    attrs: {},
    setAttribute(name, value) {
      this.attrs[name] = value;
    },
    getAttribute(name) {
      if (name === 'src') return this.src || null;
      return this.attrs[name] ?? null;
    },
  };
}

function fakeDocument(existing: FakeScript[] = []) {
  const scripts = [...existing];
  const doc = {
    scripts,
    createElement: () => fakeScript(),
    head: {
      appendChild(script: FakeScript) {
        scripts.push(script);
        return script;
      },
    },
  };
  return { scripts, doc: doc as unknown as Document };
}

describe('AppSwitcher', () => {
  it('renders the switcher element for the support app, right-aligned', () => {
    expect(renderToStaticMarkup(<AppSwitcher />)).toBe(
      '<spark-app-switcher current="support" align="right"></spark-app-switcher>',
    );
  });

  it('does not inject the script during render (only once mounted)', () => {
    // No `document` exists here: rendering would throw if it touched the DOM.
    expect(() => renderToStaticMarkup(<AppSwitcher />)).not.toThrow();
  });
});

describe('ensureSwitcherScript', () => {
  it('appends an async, marked script tag to head', () => {
    const { scripts, doc } = fakeDocument();
    ensureSwitcherScript(doc);

    expect(scripts).toHaveLength(1);
    expect(scripts[0].src).toBe(SPARK_SWITCHER_SCRIPT_URL);
    expect(scripts[0].async).toBe(true);
    expect(scripts[0].getAttribute('data-spark-switcher')).toBe('true');
  });

  it('injects the script once across repeated mounts', () => {
    const { scripts, doc } = fakeDocument();
    ensureSwitcherScript(doc);
    ensureSwitcherScript(doc);
    ensureSwitcherScript(doc);

    expect(scripts).toHaveLength(1);
  });

  it('skips injection when a tag with the same src already exists', () => {
    const existing = fakeScript();
    existing.src = SPARK_SWITCHER_SCRIPT_URL;
    const { scripts, doc } = fakeDocument([existing]);
    ensureSwitcherScript(doc);

    expect(scripts).toHaveLength(1);
  });

  it('skips injection when a marked tag already exists under another src', () => {
    const existing = fakeScript();
    existing.src = 'https://example.test/other-switcher.js';
    existing.setAttribute('data-spark-switcher', 'true');
    const { scripts, doc } = fakeDocument([existing]);
    ensureSwitcherScript(doc);

    expect(scripts).toHaveLength(1);
  });
});
