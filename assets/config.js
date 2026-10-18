// Site configuration. Edit here, not in app.js.

// Firebase project shared with the Android app (same accounts, profiles and HiveMQ settings).
// Firebase web API keys are meant to be public: access is controlled by the Firestore rules
// (android-app/firestore.rules) and by Firebase Auth. If sign-in fails with "API key not valid" or
// "requests from this referer are blocked", register a Web app in the Firebase console
// (Project settings -> Your apps -> Add app -> Web) and paste its config here.
export const FIREBASE_CONFIG = {
  apiKey: "AIzaSyAHr23yMHzHvJMEbCSqX5B0CIMxo3dz3AY",
  authDomain: "weather-monitor-4e5fd.firebaseapp.com",
  projectId: "weather-monitor-4e5fd",
  storageBucket: "weather-monitor-4e5fd.firebasestorage.app",
  messagingSenderId: "1015141822386",
};

// Broker defaults. Browsers can't open raw MQTT sockets, so the site uses MQTT over secure
// WebSockets (HiveMQ Cloud: port 8884, path /mqtt). The app keeps using port 8883.
export const BROKER = {
  defaultHost: "bfc1544d121142dd8c36774c1e7a7e14.s1.eu.hivemq.cloud",
  wsPort: 8884,
  wsPath: "/mqtt",
  appPort: 8883,
};

// Topics: must match main/app_config.h in the firmware. {id} is the device id (e.g. WN-A1B2C3).
export const TOPICS = {
  data: "weather/data",
  status: "weather/{id}/status",
  command: "weather/{id}/cmd",
  response: "weather/{id}/resp",
};

// Air-quality thresholds on the raw MQ135 value (same as the firmware and the app).
export const GAS = { warning: 1000, critical: 2000 };
