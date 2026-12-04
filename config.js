/*
 * Solik admin — page config. Nothing here is secret: an OAuth client ID is public by
 * design, and data is fetched with the signed-in user's own token.
 * NEVER put keys, service accounts or tokens in this file (the Pages repo is public).
 */
window.SOLIK_CONFIG = {
  // OAuth 2.0 Web client in Google Cloud project olik-sal (Google Auth Platform → Clients).
  // Empty until it is created: see README → Setup, step 3. Demo data works without it.
  // The Shops card signs in with the same client (Sign in with Google → ID token); the Solik server takes
  // ID tokens for this client id only (ServerConfig.ADMIN_GOOGLE_CLIENT_ID / SAL_OPERATOR_GOOGLE_CLIENT_ID).
  clientId: "833396243885-pjbekt9ciajl3gcv5l45jb8495dth5on.apps.googleusercontent.com",

  // GA4 property linked to the Firebase project (numeric id). Empty = find it at sign-in
  // through the Analytics Admin API (the property linked to firebaseProjectNumber).
  ga4PropertyId: "566172116",
  firebaseProjectNumber: "833396243885",

  // BigQuery: Crashlytics export. Tables appear after the first event is exported.
  gcpProject: "olik-sal",
  crashlyticsDataset: "firebase_crashlytics",
  crashlyticsTables: {
    android: "com_olikbobik_sal_ANDROID",
    ios: "com_olikbobik_sal_IOS",
  },

  // Firebase console deep links for Crashlytics issues.
  firebaseConsole: "https://console.firebase.google.com/project/olik-sal/crashlytics/app",
  firebaseApps: {
    android: "android:com.olikbobik.sal",
    ios: "ios:com.olikbobik.sal",
  },

  // Public Solik API for the "Server & data" card. No sign-in, no key.
  apiBase: "https://sal-api.oliksplit.app",
  // Region data older than this many hours is shown in red.
  staleAfterHours: 26,

  scopes: [
    "email",
    "https://www.googleapis.com/auth/analytics.readonly",
    "https://www.googleapis.com/auth/bigquery.readonly",
  ],
};
