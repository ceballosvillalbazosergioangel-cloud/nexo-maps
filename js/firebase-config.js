// Configuración pública de Firebase de NEXO Maps (proyecto separado de NEXO fidelidad).
// La apiKey web de Firebase es un identificador público; la seguridad la dan Auth + reglas de Firestore.
export const firebaseConfig = {
  apiKey: "AIzaSyDVZypWkmQIPEbcuv52M4_SD9jBtUBbMvE",
  authDomain: "nexo-maps-a6958.firebaseapp.com",
  projectId: "nexo-maps-a6958",
  storageBucket: "nexo-maps-a6958.firebasestorage.app",
  messagingSenderId: "21988792332",
  appId: "1:21988792332:web:1865258e35a223de027629"
};
export const firebaseReady = !firebaseConfig.apiKey.startsWith("__");
