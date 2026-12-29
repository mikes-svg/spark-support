/** Spark Central app switcher (pilot). The script defines <spark-app-switcher>. */
export const SPARK_SWITCHER_SCRIPT_URL: string =
  import.meta.env.VITE_SPARK_SWITCHER_URL || 'https://central.sparkmanage.com/switcher.js';

/** This app's key in the Spark Central app registry. */
export const SPARK_SWITCHER_APP_KEY = 'support';
