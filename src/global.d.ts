/// <reference types="vite/client" />

declare const __BUILD_TIME__: string;

/** Typed Vite env vars (see .env.example). Merges with vite/client's ImportMetaEnv. */
interface ImportMetaEnv {
  readonly VITE_FIREBASE_API_KEY: string;
  readonly VITE_FIREBASE_AUTH_DOMAIN: string;
  readonly VITE_FIREBASE_PROJECT_ID: string;
  readonly VITE_FIREBASE_STORAGE_BUCKET: string;
  readonly VITE_FIREBASE_MESSAGING_SENDER_ID: string;
  readonly VITE_FIREBASE_APP_ID: string;
  readonly VITE_FIREBASE_MEASUREMENT_ID: string;
  readonly VITE_SUPERADMIN_EMAILS: string;
  readonly VITE_ADMIN_EMAILS: string;
  /** QA-harness only; honoured solely by the dev server. See .env.e2e. */
  readonly VITE_E2E_AUTH: string;
  /** Optional override for the Spark Central app switcher script URL. */
  readonly VITE_SPARK_SWITCHER_URL?: string;
}
