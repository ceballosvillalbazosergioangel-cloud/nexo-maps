// Configuración pública de Firebase de NEXO Maps (proyecto separado de NEXO fidelidad).
// Reemplaza los valores __FIREBASE_*__ con los del proyecto "nexo-maps" al crearlo en la consola.
// La apiKey web de Firebase es un identificador público; la seguridad la dan Auth + reglas de Firestore.
export const firebaseConfig = {
  apiKey: "__FIREBASE_API_KEY__",
  authDomain: "__FIREBASE_AUTH_DOMAIN__",
  projectId: "__FIREBASE_PROJECT_ID__",
  storageBucket: "__FIREBASE_STORAGE_BUCKET__",
  messagingSenderId: "__FIREBASE_MESSAGING_SENDER_ID__",
  appId: "__FIREBASE_APP_ID__"
};
export const firebaseReady = !firebaseConfig.apiKey.startsWith("__");
