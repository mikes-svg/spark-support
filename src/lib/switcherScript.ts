import { SPARK_SWITCHER_SCRIPT_URL } from '../config/switcher';

/**
 * Appends the Spark Central switcher script to <head> unless it is already
 * there. Safe to call on every mount: a tag with the same src or the
 * data-spark-switcher marker short-circuits it.
 */
export function ensureSwitcherScript(doc: Document = document): void {
  const alreadyLoaded = Array.from(doc.scripts).some(
    (script) =>
      script.getAttribute('data-spark-switcher') === 'true' ||
      script.getAttribute('src') === SPARK_SWITCHER_SCRIPT_URL,
  );
  if (alreadyLoaded) return;

  const script = doc.createElement('script');
  script.async = true;
  script.src = SPARK_SWITCHER_SCRIPT_URL;
  script.setAttribute('data-spark-switcher', 'true');
  doc.head.appendChild(script);
}
