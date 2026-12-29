import { useEffect } from 'react';
import { SPARK_SWITCHER_APP_KEY } from '../config/switcher';
import { ensureSwitcherScript } from '../lib/switcherScript';

/**
 * Spark Central app switcher. The script is loaded from here rather than
 * index.html so it is only ever fetched once a signed-in screen mounts —
 * Header is the sole consumer and lives behind ProtectedRoute, so /login
 * never loads it.
 */
export function AppSwitcher() {
  useEffect(() => {
    ensureSwitcherScript();
  }, []);

  return <spark-app-switcher current={SPARK_SWITCHER_APP_KEY} align="right" />;
}
