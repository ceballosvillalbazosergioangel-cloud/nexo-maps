import { firebaseConfig, firebaseReady } from "./firebase-config.js";

// Cuenta y datos por usuario. Con Firebase configurado usa Auth + Firestore
// (colección nexoMapsUsers/{uid}/...). Sin configurar, modo local en el
// navegador para poder probar la app; se indica en pantalla.
let fb = null;
async function initFirebase() {
  if (!firebaseReady || fb) return fb;
  const [{ initializeApp }, auth, fs] = await Promise.all([
    import("https://www.gstatic.com/firebasejs/10.14.1/firebase-app.js"),
    import("https://www.gstatic.com/firebasejs/10.14.1/firebase-auth.js"),
    import("https://www.gstatic.com/firebasejs/10.14.1/firebase-firestore.js")
  ]);
  const app = initializeApp(firebaseConfig);
  fb = { auth: auth.getAuth(app), db: fs.getFirestore(app), A: auth, F: fs };
  return fb;
}
const ls = {
  get(k, d) { try { return JSON.parse(localStorage.getItem(k)) ?? d; } catch { return d; } },
  set(k, v) { localStorage.setItem(k, JSON.stringify(v)); }
};
async function hash(s) {
  const b = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s));
  return [...new Uint8Array(b)].map(x => x.toString(16).padStart(2, "0")).join("");
}
export const store = {
  user: null, mode: firebaseReady ? "firebase" : "local",
  async init(onUser) {
    if (firebaseReady) {
      const f = await initFirebase();
      f.A.onAuthStateChanged(f.auth, u => { this.user = u ? { uid: u.uid, email: u.email } : null; onUser(this.user); });
    } else {
      this.user = ls.get("nm_session", null); onUser(this.user);
    }
  },
  async register(email, pass) {
    if (firebaseReady) { const f = await initFirebase(); await f.A.createUserWithEmailAndPassword(f.auth, email, pass); return; }
    const users = ls.get("nm_users", {});
    if (users[email]) throw new Error("Ese correo ya tiene cuenta. Entra con tu contraseña.");
    if (pass.length < 6) throw new Error("La contraseña necesita al menos 6 caracteres.");
    users[email] = { pass: await hash(pass), uid: "local-" + await hash(email).then(h => h.slice(0, 12)) };
    ls.set("nm_users", users);
    this.user = { uid: users[email].uid, email }; ls.set("nm_session", this.user);
  },
  async login(email, pass) {
    if (firebaseReady) { const f = await initFirebase(); await f.A.signInWithEmailAndPassword(f.auth, email, pass); return; }
    const u = ls.get("nm_users", {})[email];
    if (!u || u.pass !== await hash(pass)) throw new Error("Correo o contraseña incorrectos.");
    this.user = { uid: u.uid, email }; ls.set("nm_session", this.user);
  },
  async reset(email) {
    if (firebaseReady) { const f = await initFirebase(); await f.A.sendPasswordResetEmail(f.auth, email); return "Te enviamos un correo para restablecer tu contraseña."; }
    return "En modo local no se envían correos; crea otra cuenta o activa Firebase.";
  },
  async logout() {
    if (firebaseReady) { const f = await initFirebase(); await f.A.signOut(f.auth); }
    this.user = null; ls.set("nm_session", null);
  },
  key(name) { return `nm_${this.user?.uid || "guest"}_${name}`; },
  async getData(name, fallback) {
    if (firebaseReady && this.user) {
      const f = await initFirebase();
      const snap = await f.F.getDoc(f.F.doc(f.db, "nexoMapsUsers", this.user.uid, "data", name));
      return snap.exists() ? snap.data().value : fallback;
    }
    return ls.get(this.key(name), fallback);
  },
  async setData(name, value) {
    if (firebaseReady && this.user) {
      const f = await initFirebase();
      await f.F.setDoc(f.F.doc(f.db, "nexoMapsUsers", this.user.uid, "data", name), { value, updatedAt: Date.now() });
      return;
    }
    ls.set(this.key(name), value);
  }
};
