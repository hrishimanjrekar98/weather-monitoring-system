// WeatherNode Cloud: web dashboard.
// Accounts, profiles and the HiveMQ login live in the same Firebase project as the Android app
// (see AuthRepository.kt), so one account works in both. Live data comes straight from the broker.
import { initializeApp } from "https://www.gstatic.com/firebasejs/10.14.1/firebase-app.js";
import {
  getAuth, onAuthStateChanged, signInWithEmailAndPassword, createUserWithEmailAndPassword,
  sendEmailVerification, sendPasswordResetEmail, signOut, reload, EmailAuthProvider,
  reauthenticateWithCredential, updatePassword, deleteUser, setPersistence,
  browserLocalPersistence, browserSessionPersistence,
} from "https://www.gstatic.com/firebasejs/10.14.1/firebase-auth.js";
import {
  getFirestore, doc, getDoc, setDoc, updateDoc, runTransaction, serverTimestamp,
  collection, addDoc, query, orderBy, limit, getDocs,
} from "https://www.gstatic.com/firebasejs/10.14.1/firebase-firestore.js";
import { FIREBASE_CONFIG, BROKER, TOPICS, GAS } from "./config.js";

const fbApp = initializeApp(FIREBASE_CONFIG);
const auth = getAuth(fbApp);
const db = getFirestore(fbApp);

// ================================================================ Helpers

const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];
const show = (el, on = true) => el && el.classList.toggle("hidden", !on);
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const store = {
  get: (k, d) => { try { return localStorage.getItem(k) ?? d; } catch { return d; } },
  set: (k, v) => { try { localStorage.setItem(k, v); } catch { /* private mode */ } },
};
const pad = (n) => String(n).padStart(2, "0");
const fmtTime = (ms) => { const d = new Date(ms); return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`; };
const fmtDate = (ms) => new Date(ms).toLocaleDateString(undefined, { day: "2-digit", month: "short", year: "numeric" });
const fmtNum = (v, d = 1) => (v === null || v === undefined || Number.isNaN(v) ? "--" : Number(v).toFixed(d));

function relTime(ms) {
  if (!ms) return "never";
  const s = Math.max(0, Math.round((Date.now() - ms) / 1000));
  if (s < 10) return "just now";
  if (s < 60) return `${s} s ago`;
  if (s < 3600) return `${Math.floor(s / 60)} min ago`;
  if (s < 86400) return `${Math.floor(s / 3600)} h ago`;
  return fmtDate(ms);
}

function toast(message, kind = "info") {
  const icons = { good: "fa-circle-check", warn: "fa-triangle-exclamation", crit: "fa-circle-xmark", info: "fa-circle-info" };
  const el = document.createElement("div");
  el.className = `toast ${kind}`;
  el.innerHTML = `<i class="fa-solid ${icons[kind]}"></i><div>${esc(message)}</div>`;
  $("#toasts").append(el);
  setTimeout(() => el.remove(), 4500);
}

function formMsg(form, error, info) {
  const e = $('[data-role="error"]', form), i = $('[data-role="info"]', form);
  if (e) { e.textContent = error || ""; show(e, !!error); }
  if (i) { i.textContent = info || ""; show(i, !!info); }
}

async function withBusy(btn, fn) {
  btn.classList.add("loading");
  btn.disabled = true;
  try { return await fn(); } finally { btn.classList.remove("loading"); btn.disabled = false; }
}

function confirmDialog(title, text, okText = "Confirm") {
  const box = $("#confirm");
  $('[data-role="title"]', box).textContent = title;
  $('[data-role="text"]', box).textContent = text;
  $('[data-role="ok"]', box).textContent = okText;
  show(box);
  return new Promise((resolve) => {
    const done = (v) => { show(box, false); ok.onclick = cancel.onclick = null; resolve(v); };
    const ok = $('[data-role="ok"]', box), cancel = $('[data-role="cancel"]', box);
    ok.onclick = () => done(true);
    cancel.onclick = () => done(false);
  });
}

function passwordStrength(p) {
  if (!p) return 0;
  let s = 0;
  if (p.length >= 8) s++;
  if (/[a-z]/.test(p) && /[A-Z]/.test(p)) s++;
  if (/\d/.test(p)) s++;
  if (/[^A-Za-z0-9]/.test(p)) s++;
  return p.length < 8 ? Math.min(s, 1) : s;
}
const STRENGTH_TEXT = ["Use 8+ characters with a mix of letters, numbers and symbols", "Weak", "Fair", "Good", "Strong"];

function friendlyError(e) {
  const code = e?.code || "";
  const map = {
    "auth/invalid-credential": "Wrong email/username or password",
    "auth/wrong-password": "Wrong email/username or password",
    "auth/user-not-found": "No account found for these details",
    "auth/invalid-email": "That email address isn't valid",
    "auth/email-already-in-use": "An account with this email already exists",
    "auth/weak-password": "Password is too weak (at least 6 characters)",
    "auth/too-many-requests": "Too many attempts. Wait a moment and try again.",
    "auth/network-request-failed": "No internet connection",
    "auth/requires-recent-login": "Please sign in again, then retry",
    "permission-denied": "Permission denied. Check the Firestore security rules.",
    "unavailable": "No internet connection",
  };
  if (map[code]) return map[code];
  if (code.startsWith("auth/api-key") || code === "auth/invalid-api-key" || /referer/i.test(e?.message || "")) {
    return "This website isn't allowed to use the Firebase project yet. See assets/config.js.";
  }
  return e?.userMessage || e?.message || "Something went wrong";
}
const userError = (msg) => Object.assign(new Error(msg), { userMessage: msg });

// ================================================================ Accounts (mirrors AuthRepository.kt)

const USERNAME_RE = /^[a-z0-9_.]{3,20}$/;
const normUser = (u) => u.trim().toLowerCase();

async function resolveEmail(identifier) {
  const id = identifier.trim();
  if (id.includes("@")) return id;
  const snap = await getDoc(doc(db, "usernames", normUser(id)));
  if (!snap.exists() || !snap.data().email) throw userError(`No account with username "${id}"`);
  return snap.data().email;
}

async function logActivity(type, message) {
  const uid = auth.currentUser?.uid;
  if (!uid) return;
  try { await addDoc(collection(db, "users", uid, "activity"), { type, message, timestamp: serverTimestamp() }); } catch { /* best effort */ }
}

// ================================================================ State

const state = {
  profile: null,
  broker: null,            // { host, port, username, password } from users/{uid}/private/mqtt
  justSignedIn: false,
  signingUp: false,        // Sign-up in progress: don't switch screens on intermediate auth events
  mode: "boot",            // boot | auth | app
};

const devices = new Map(); // id -> device
let selectedId = store.get("wn.selected", "");
const events = [];
const pending = new Map(); // "id|op" -> resolve

const wsPort = () => Number(store.get("wn.wsPort", BROKER.wsPort)) || BROKER.wsPort;
const dataTopic = () => store.get("wn.dataTopic", TOPICS.data) || TOPICS.data;
const topicFor = (pattern, id) => pattern.replace("{id}", id);
const topicRe = (pattern) => new RegExp("^" + pattern.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace("\\{id\\}", "([^/]+)") + "$");
const STATUS_RE = topicRe(TOPICS.status);
const RESP_RE = topicRe(TOPICS.response);

function getDevice(id) {
  let d = devices.get(id);
  if (!d) {
    d = { id, name: id === "legacy" ? "WeatherNode (firmware 1.x)" : null, online: null, fw: null, ip: null,
          lastSeen: 0, readings: [], latest: null, info: null, gas: "ok", sensorOk: true };
    devices.set(id, d);
  }
  return d;
}
const devName = (d) => d.name || d.info?.name || d.id;

// ================================================================ Views & routing

const AUTH_VIEWS = { login: "#form-login", signup: "#form-signup", forgot: "#form-forgot", verify: "#form-verify" };
const PAGES = {
  dashboard: ["Dashboard", "Live readings from your devices"],
  devices: ["Devices", "Your WeatherNode fleet"],
  history: ["History", "Readings saved to your account"],
  activity: ["Activity", "Everything that happened on your account"],
  settings: ["Settings", "Broker connection and profile"],
};

function showAuth(view) {
  state.mode = "auth";
  show($("#boot"), false);
  show($("#app"), false);
  show($("#auth"));
  Object.entries(AUTH_VIEWS).forEach(([k, sel]) => show($(sel), k === view));
  $$(".auth-card").forEach((f) => formMsg(f));
  document.title = "Sign in · WeatherNode Cloud";
}

function showPage(page) {
  if (!PAGES[page]) page = "dashboard";
  $$(".page").forEach((p) => show(p, p.dataset.page === page));
  $$(".nav a").forEach((a) => a.classList.toggle("active", a.dataset.page === page));
  $("#page-title").textContent = PAGES[page][0];
  $("#page-sub").textContent = PAGES[page][1];
  document.title = `${PAGES[page][0]} · WeatherNode Cloud`;
  closeSidebar();
  if (page === "history") loadHistory();
  if (page === "activity") loadActivity();
  if (page === "settings") fillSettings();
  if (page === "devices") renderDevices();
  if (page === "dashboard") renderDashboard();
}

window.addEventListener("hashchange", () => {
  const h = location.hash.slice(1);
  if (state.mode === "auth" && AUTH_VIEWS[h] && h !== "verify") showAuth(h);
  else if (state.mode === "app") showPage(h);
});

function closeSidebar() {
  $("#sidebar").classList.remove("open");
  $("#scrim").classList.remove("show");
}
$("#menu-btn").onclick = () => { $("#sidebar").classList.add("open"); $("#scrim").classList.add("show"); };
$("#scrim").onclick = closeSidebar;

// ================================================================ Auth flow

onAuthStateChanged(auth, async (user) => {
  if (state.signingUp) return;
  if (!user) {
    leaveApp();
    const h = location.hash.slice(1);
    showAuth(AUTH_VIEWS[h] && h !== "verify" ? h : "login");
    return;
  }
  if (!user.emailVerified) {
    showAuth("verify");
    $('#form-verify [data-role="email"]').textContent = user.email;
    return;
  }
  await enterApp(user);
});

async function enterApp(user) {
  let profile = null;
  try {
    const snap = await getDoc(doc(db, "users", user.uid));
    profile = snap.exists() ? { uid: user.uid, ...snap.data() } : null;
  } catch (e) {
    showAuth("login");
    formMsg($("#form-login"), friendlyError(e));
    return;
  }
  if (!profile) {
    await signOut(auth);
    formMsg($("#form-login"), "Profile not found for this account.");
    return;
  }
  state.profile = profile;
  updateDoc(doc(db, "users", user.uid), { emailVerified: true, lastLoginAt: serverTimestamp() }).catch(() => {});
  if (state.justSignedIn) {
    state.justSignedIn = false;
    logActivity("LOGIN", "Signed in on the web");
  }
  try {
    const snap = await getDoc(doc(db, "users", user.uid, "private", "mqtt"));
    state.broker = snap.exists() && snap.data().username ? snap.data() : null;
  } catch { state.broker = null; }

  state.mode = "app";
  show($("#boot"), false);
  show($("#auth"), false);
  show($("#app"));
  fillUser();
  const h = location.hash.slice(1);
  if (!PAGES[h]) history.replaceState(null, "", "#dashboard");
  showPage(PAGES[h] ? h : "dashboard");
  connectMqtt();
}

function leaveApp() {
  disconnectMqtt();
  closeDrawer();
  for (const cb of pending.values()) cb(null);
  pending.clear();
  devices.clear();
  events.length = 0;
  state.profile = null;
  state.broker = null;
}

function fillUser() {
  const p = state.profile;
  const initials = ((p.firstName?.[0] || "") + (p.lastName?.[0] || "")).toUpperCase() || "?";
  $("#avatar-btn").textContent = initials;
  $("#profile-avatar").textContent = initials;
  $("#menu-name").textContent = `${p.firstName || ""} ${p.lastName || ""}`.trim() || p.username;
  $("#menu-email").textContent = p.email || "";
  $("#profile-name").textContent = `${p.firstName || ""} ${p.lastName || ""}`.trim();
  $("#profile-meta").textContent = `@${p.username} · ${p.email}${p.role === "admin" ? " · admin" : ""}`;
}

// Show/hide password
$$(".eye").forEach((b) => b.addEventListener("click", () => {
  const input = b.parentElement.querySelector("input");
  input.type = input.type === "password" ? "text" : "password";
  b.innerHTML = `<i class="fa-regular ${input.type === "password" ? "fa-eye" : "fa-eye-slash"}"></i>`;
}));
// Strength meters
$$('input[name="password"]').forEach((input) => {
  const meter = input.closest(".field")?.querySelector(".strength");
  if (!meter) return;
  input.addEventListener("input", () => {
    const s = passwordStrength(input.value);
    meter.dataset.strength = s;
    meter.querySelector("small").textContent = input.value ? STRENGTH_TEXT[s] : STRENGTH_TEXT[0];
  });
});

$("#form-login").addEventListener("submit", async (ev) => {
  ev.preventDefault();
  const f = ev.target, btn = $('button[type="submit"]', f);
  const identifier = f.identifier.value.trim(), password = f.password.value;
  if (!identifier || !password) return formMsg(f, "Enter your username or email and password.");
  formMsg(f);
  await withBusy(btn, async () => {
    try {
      await setPersistence(auth, f.remember.checked ? browserLocalPersistence : browserSessionPersistence);
      const email = await resolveEmail(identifier);
      state.justSignedIn = true;
      await signInWithEmailAndPassword(auth, email, password);
      f.password.value = "";
    } catch (e) {
      state.justSignedIn = false;
      formMsg(f, friendlyError(e));
    }
  });
});

$("#form-signup").addEventListener("submit", async (ev) => {
  ev.preventDefault();
  const f = ev.target, btn = $('button[type="submit"]', f);
  const first = f.firstName.value.trim(), last = f.lastName.value.trim();
  const username = normUser(f.username.value), email = f.email.value.trim(), pw = f.password.value;
  let err = null;
  if (!first || !last) err = "Enter your first and last name.";
  else if (!USERNAME_RE.test(username)) err = "Username must be 3–20 characters: letters, numbers, _ and .";
  else if (!/^\S+@\S+\.\S+$/.test(email)) err = "Enter a valid email address.";
  else if (pw.length < 8) err = "Password must be at least 8 characters.";
  else if (pw !== f.confirm.value) err = "Passwords don't match.";
  if (err) return formMsg(f, err);
  formMsg(f);

  await withBusy(btn, async () => {
    state.signingUp = true;
    try {
      if ((await getDoc(doc(db, "usernames", username))).exists()) throw userError(`Username "${username}" is already taken`);
      const { user } = await createUserWithEmailAndPassword(auth, email, pw);
      try {
        await runTransaction(db, async (tx) => {
          const nameRef = doc(db, "usernames", username);
          if ((await tx.get(nameRef)).exists()) throw userError(`Username "${username}" is already taken`);
          tx.set(nameRef, { uid: user.uid, email });
          tx.set(doc(db, "users", user.uid), {
            firstName: first, lastName: last, username, email, role: "user",
            emailVerified: false, createdAt: serverTimestamp(),
          });
        });
      } catch (e) {
        await deleteUser(user).catch(() => {}); // Don't leave an account without a profile
        throw e;
      }
      let verifyErr = null;
      try {
        await sendEmailVerification(user);
      } catch (ve) {
        verifyErr = ve;
      }
      logActivity("SIGN_UP", `Account created for ${email} on the web`);
      f.reset();
      showAuth("verify");
      $('#form-verify [data-role="email"]').textContent = email;
      if (verifyErr) formMsg($("#form-verify"), `Account created, but could not send verification email: ${friendlyError(verifyErr)}`);
    } catch (e) {
      formMsg(f, friendlyError(e));
    } finally {
      state.signingUp = false;
    }
  });
});

$("#form-forgot").addEventListener("submit", async (ev) => {
  ev.preventDefault();
  const f = ev.target, btn = $('button[type="submit"]', f);
  if (!f.identifier.value.trim()) return formMsg(f, "Enter your username or email.");
  await withBusy(btn, async () => {
    try {
      await sendPasswordResetEmail(auth, await resolveEmail(f.identifier.value));
      formMsg(f, null, "Reset link sent. Check your inbox (and spam folder).");
    } catch (e) {
      formMsg(f, friendlyError(e));
    }
  });
});

$('#form-verify [data-action="verified"]').addEventListener("click", async (ev) => {
  const card = $("#form-verify");
  await withBusy(ev.currentTarget, async () => {
    try {
      await reload(auth.currentUser);
      if (auth.currentUser.emailVerified) {
        state.justSignedIn = true;
        await auth.currentUser.getIdToken(true);
        await enterApp(auth.currentUser);
      } else {
        formMsg(card, "Not verified yet. Open the link in the email, then try again.");
      }
    } catch (e) { formMsg(card, friendlyError(e)); }
  });
});
$('#form-verify [data-action="resend"]').addEventListener("click", async (ev) => {
  const card = $("#form-verify");
  await withBusy(ev.currentTarget, async () => {
    try {
      await sendEmailVerification(auth.currentUser);
      formMsg(card, null, `Verification email sent to ${auth.currentUser.email}`);
    } catch (e) { formMsg(card, friendlyError(e)); }
  });
});

async function doSignOut() {
  if (state.mode === "app") await logActivity("LOGOUT", "Signed out on the web");
  await signOut(auth);
  history.replaceState(null, "", "#login");
}
$$('[data-action="signout"]').forEach((b) => b.addEventListener("click", (e) => { e.preventDefault(); doSignOut(); }));

// User menu
$("#avatar-btn").onclick = (e) => { e.stopPropagation(); $("#user-menu").classList.toggle("hidden"); };
document.addEventListener("click", (e) => { if (!e.target.closest(".user-menu")) show($("#user-menu"), false); });

// ================================================================ MQTT

const mq = { client: null, status: "unset" };

function setConn(status) {
  mq.status = status;
  const labels = {
    live: ["Live", "live"], connecting: ["Connecting…", "connecting"], offline: ["Offline", "error-state"],
    auth: ["Login rejected", "error-state"], unset: ["Not configured", ""],
  };
  const [label, cls] = labels[status];
  const pill = $("#conn-pill");
  pill.className = `pill ${cls}`;
  pill.lastElementChild.textContent = label;
  $("#conn-label").textContent = label;
  $("#conn-dot").parentElement.className = `conn-card ${cls}`;
  $("#conn-host").textContent = state.broker ? state.broker.host : "Broker not configured";
  const banner = $("#banner");
  if (status === "auth") {
    banner.innerHTML = `<i class="fa-solid fa-triangle-exclamation"></i><span>HiveMQ rejected the saved username/password. <a href="#settings">Update it in Settings</a>.</span>`;
    show(banner);
  } else if (status === "offline" && !navigator.onLine) {
    banner.innerHTML = `<i class="fa-solid fa-wifi"></i><span>You're offline. Live data resumes when your internet connection is back.</span>`;
    show(banner);
  } else show(banner, false);
  renderDashboard();
}

function connectMqtt() {
  disconnectMqtt();
  const b = state.broker;
  if (!b?.username) { setConn("unset"); return; }
  setConn("connecting");
  const client = mqtt.connect(`wss://${b.host}:${wsPort()}${BROKER.wsPath}`, {
    username: b.username,
    password: b.password || "",
    clientId: "web-" + Math.random().toString(16).slice(2, 10),
    keepalive: 30,
    reconnectPeriod: 5000,
    connectTimeout: 10000,
    clean: true,
  });
  mq.client = client;
  const mine = () => mq.client === client; // Ignore events from a replaced client
  client.on("connect", () => {
    if (!mine()) return;
    setConn("live");
    client.subscribe([dataTopic(), topicFor(TOPICS.status, "+"), topicFor(TOPICS.response, "+")], { qos: 1 });
  });
  client.on("reconnect", () => mine() && mq.status !== "auth" && setConn("connecting"));
  client.on("offline", () => mine() && mq.status !== "auth" && setConn(navigator.onLine ? "connecting" : "offline"));
  client.on("error", (err) => {
    if (!mine()) return;
    if (err?.code === 4 || err?.code === 5 || /not authori|bad user/i.test(err?.message || "")) {
      setConn("auth");
      client.end(true); // Retrying with a wrong password is pointless
    }
  });
  client.on("message", (topic, payload) => mine() && onMessage(topic, payload.toString()));
}

function disconnectMqtt() {
  const c = mq.client;
  mq.client = null;
  if (c) c.end(true);
}

// Phones and laptops suspend background tabs: reconnect right away when the page is visible / online again
function nudgeReconnect() {
  if (state.mode !== "app" || !mq.client || mq.status === "auth") return;
  if (!mq.client.connected) mq.client.reconnect();
}
document.addEventListener("visibilitychange", () => document.visibilityState === "visible" && nudgeReconnect());
window.addEventListener("online", () => { if (mq.status === "offline") setConn("connecting"); nudgeReconnect(); });
window.addEventListener("offline", () => { if (mq.status !== "unset" && mq.status !== "auth") setConn("offline"); });

function parseJson(text) {
  try { return JSON.parse(text); } catch { return null; }
}

function onMessage(topic, text) {
  let m;
  if ((m = STATUS_RE.exec(topic))) return onStatus(m[1], parseJson(text));
  if ((m = RESP_RE.exec(topic))) return onResponse(m[1], parseJson(text));
  const p = parseJson(text);
  if (p && p.aqi !== undefined) onReading(p);
}

function onStatus(id, p) {
  if (!p) return; // Cleared retained message
  const d = getDevice(id);
  const was = d.online;
  d.online = !!p.online;
  if (p.name) d.name = p.name;
  if (p.fw) d.fw = p.fw;
  if (p.ip) d.ip = p.ip;
  if (was !== null && was !== d.online) addEvent(d.online ? "good" : "crit", d.online ? "Online" : "Offline", `${devName(d)} ${d.online ? "came online" : "went offline"}`);
  if (!selectedId) selectDevice(id);
  scheduleRender();
}

function onResponse(id, p) {
  if (!p) return;
  const d = getDevice(id);
  if (p.op !== undefined) {
    const key = `${id}|${p.op}`;
    const cb = pending.get(key);
    if (cb) { pending.delete(key); cb(p); }
    else addEvent(p.ok ? "info" : "warn", "Command", `${devName(d)}: ${p.op} → ${p.msg || (p.ok ? "OK" : "failed")}`);
    return;
  }
  if (p.fw) { // Reply to "info": the device-info document
    d.info = p;
    d.fw = p.fw;
    if (p.name) d.name = p.name;
    const cb = pending.get(`${id}|info`);
    if (cb) { pending.delete(`${id}|info`); cb({ ok: true, msg: "Device info received" }); }
    scheduleRender();
    if (drawerId === id) renderDrawer();
  }
}

function gasLevel(r) {
  if (r.warmup) return "warmup";
  return r.aqi > GAS.critical ? "crit" : r.aqi > GAS.warning ? "warn" : "ok";
}

function onReading(p) {
  const d = getDevice(p.device || "legacy");
  const hasTs = typeof p.ts === "number" && p.ts > 0;
  const r = {
    t: typeof p.temperature === "number" ? p.temperature : null,
    h: typeof p.humidity === "number" ? p.humidity : null,
    aqi: Number(p.aqi) || 0,
    mv: typeof p.gas_mv === "number" ? p.gas_mv : null,
    ok: p.sensor_ok ?? typeof p.temperature === "number",
    warmup: !!p.warmup,
    buffered: !!p.buffered,
    ts: hasTs ? p.ts * 1000 : Date.now(),
  };
  // Buffered readings arrive late: keep the list ordered and don't let them override "latest".
  // If a buffered reading was recorded before SNTP synced (no ts), don't treat it as newer than live data.
  const list = d.readings;
  if (r.buffered && !hasTs && list.length) {
    r.ts = list[0].ts - 1;
    list.unshift(r);
  } else if (!list.length || r.ts >= list[list.length - 1].ts) {
    list.push(r);
  } else {
    list.splice(list.findIndex((x) => x.ts > r.ts), 0, r);
  }
  if (list.length > 1500) list.splice(0, list.length - 1500);
  d.lastSeen = Date.now();
  if (!d.latest || ((!r.buffered || hasTs) && r.ts >= d.latest.ts)) {
    d.latest = r;
    // Alerts on transitions only
    const level = gasLevel(r);
    if (level !== d.gas && level !== "warmup") {
      if (level === "crit") addEvent("crit", "Gas", `${devName(d)}: hazardous gas level (${r.aqi})`);
      else if (level === "warn") addEvent("warn", "Gas", `${devName(d)}: elevated gas level (${r.aqi})`);
      else if (d.gas !== "ok") addEvent("good", "Gas", `${devName(d)}: air quality back to normal`);
    }
    if (level !== "warmup") d.gas = level;
    if (r.ok !== d.sensorOk) {
      addEvent(r.ok ? "good" : "warn", "Sensor", r.ok ? `${devName(d)}: temperature sensor recovered` : `${devName(d)}: temperature/humidity sensor not responding`);
      d.sensorOk = r.ok;
    }
  }
  if (!selectedId) selectDevice(d.id);
  scheduleRender();
}

function sendCommand(id, body, timeoutMs = 12000) {
  if (!mq.client?.connected) {
    toast("Not connected to the broker", "warn");
    return Promise.resolve(null);
  }
  return new Promise((resolve) => {
    const key = `${id}|${body.op}`;
    const prev = pending.get(key);
    if (prev) prev(null);
    const timer = setTimeout(() => { pending.delete(key); resolve(null); }, timeoutMs);
    pending.set(key, (r) => { clearTimeout(timer); resolve(r); });
    mq.client.publish(topicFor(TOPICS.command, id), JSON.stringify(body), { qos: 1 });
  });
}

async function runCommand(id, body, btn) {
  const d = getDevice(id);
  if (body.op === "reboot" && !(await confirmDialog(`Restart ${devName(d)}?`, "It will be offline for a few seconds.", "Restart"))) return;
  const exec = async () => {
    const r = await sendCommand(id, body);
    if (!r) toast(`No reply from ${devName(d)}. It may be offline, or use a custom command topic.`, "warn");
    else toast(`${devName(d)}: ${r.msg || (r.ok ? "Done" : "Failed")}`, r.ok ? "good" : "crit");
    if (r?.ok && body.op === "set_interval") logActivity("DEVICE_INTERVAL_CHANGED", `${devName(d)} reports every ${body.sec} s (web)`);
    if (r?.ok && body.op === "set_name") { d.name = body.name; scheduleRender(); }
    return r;
  };
  return btn ? withBusy(btn, exec) : exec();
}

// ================================================================ Events log

function addEvent(kind, label, text) {
  events.unshift({ ts: Date.now(), kind, label, text });
  if (events.length > 200) events.pop();
  if (kind === "crit" || kind === "warn") toast(text, kind);
  renderEvents();
}

function renderEvents() {
  const ul = $("#event-log");
  if (!events.length) { ul.innerHTML = `<li class="log-empty muted">No events yet.</li>`; return; }
  ul.innerHTML = events.map((e) =>
    `<li><time>${fmtTime(e.ts)}</time><span class="tag ${e.kind}">${esc(e.label)}</span><span>${esc(e.text)}</span></li>`).join("");
}
$("#btn-clear-log").onclick = () => { events.length = 0; renderEvents(); };

// ================================================================ Charts

Chart.defaults.color = "#8e9bb5";
Chart.defaults.font.family = "Inter, system-ui, sans-serif";
Chart.defaults.borderColor = "rgba(255,255,255,0.06)";

const METRICS = {
  t: { label: "Temperature", unit: "°C", color: "#fb923c", digits: 1 },
  h: { label: "Humidity", unit: "%", color: "#38bdf8", digits: 1 },
  aqi: { label: "Air quality", unit: "raw", color: "#34d399", digits: 0 },
};

function areaFill(color) {
  return (ctx) => {
    const { chart } = ctx;
    if (!chart.chartArea) return "transparent";
    const g = chart.ctx.createLinearGradient(0, chart.chartArea.top, 0, chart.chartArea.bottom);
    g.addColorStop(0, color + "55");
    g.addColorStop(1, color + "00");
    return g;
  };
}

let metric = "t";
let range = 3600000;
const mainChart = new Chart($("#main-chart"), {
  type: "line",
  data: { datasets: [{ data: [], borderWidth: 2.5, pointRadius: 0, pointHoverRadius: 4, tension: 0.35, fill: true, spanGaps: false }] },
  options: {
    responsive: true, maintainAspectRatio: false, animation: false, parsing: false,
    interaction: { mode: "index", intersect: false },
    scales: {
      x: { type: "linear", ticks: { maxTicksLimit: 7, maxRotation: 0, callback: (v) => fmtTime(v) }, grid: { display: false } },
      y: { grace: "10%", ticks: { maxTicksLimit: 6 } },
    },
    plugins: {
      legend: { display: false },
      tooltip: {
        backgroundColor: "#16213d", borderColor: "rgba(255,255,255,0.14)", borderWidth: 1, padding: 10,
        callbacks: {
          title: (items) => items.length ? `${fmtDate(items[0].parsed.x)} ${fmtTime(items[0].parsed.x)}` : "",
          label: (item) => ` ${fmtNum(item.parsed.y, METRICS[metric].digits)} ${METRICS[metric].unit}`,
        },
      },
    },
  },
});

function makeSpark(canvas, color) {
  return new Chart(canvas, {
    type: "line",
    data: { datasets: [{ data: [], borderColor: color, backgroundColor: areaFill(color), borderWidth: 2, pointRadius: 0, tension: 0.4, fill: true }] },
    options: {
      responsive: true, maintainAspectRatio: false, animation: false, parsing: false,
      scales: { x: { type: "linear", display: false }, y: { display: false, grace: "15%" } },
      plugins: { legend: { display: false }, tooltip: { enabled: false } },
    },
  });
}
const sparks = {
  t: makeSpark($('#kpi-temp [data-role="spark"]'), METRICS.t.color),
  h: makeSpark($('#kpi-hum [data-role="spark"]'), METRICS.h.color),
  aqi: makeSpark($('#kpi-air [data-role="spark"]'), METRICS.aqi.color),
};

$$("#metric-tabs button").forEach((b) => b.onclick = () => {
  metric = b.dataset.metric;
  $$("#metric-tabs button").forEach((x) => x.classList.toggle("active", x === b));
  renderChart();
});
$$("#range-tabs button").forEach((b) => b.onclick = () => {
  range = Number(b.dataset.range);
  $$("#range-tabs button").forEach((x) => x.classList.toggle("active", x === b));
  renderChart();
});

function series(d, key, since = 0) {
  return d.readings.filter((r) => r.ts >= since).map((r) => ({ x: r.ts, y: r[key] }));
}

function renderChart() {
  const d = devices.get(selectedId);
  const m = METRICS[metric];
  const ds = mainChart.data.datasets[0];
  const since = range ? Date.now() - range : 0;
  ds.data = d ? series(d, metric, since) : [];
  // Show exactly the selected window (15 min / 1 h); "All" fits the data
  mainChart.options.scales.x.min = range ? since : undefined;
  mainChart.options.scales.x.max = range ? Date.now() : undefined;
  ds.borderColor = m.color;
  ds.backgroundColor = areaFill(m.color);
  mainChart.update("none");
  const n = ds.data.filter((p) => p.y !== null).length;
  $("#chart-foot").textContent = d ? `${n} readings · ${m.label} (${m.unit})` : "";
}

// ================================================================ Rendering

let renderQueued = false;
function scheduleRender() {
  if (renderQueued) return;
  renderQueued = true;
  requestAnimationFrame(() => {
    renderQueued = false;
    renderDeviceSelect();
    renderDashboard();
    if (!$('.page[data-page="devices"]').classList.contains("hidden")) renderDevices();
  });
}

function selectDevice(id) {
  selectedId = id;
  store.set("wn.selected", id);
  scheduleRender();
}

function renderDeviceSelect() {
  const sel = $("#device-select");
  const list = [...devices.values()];
  $("#nav-device-count").textContent = list.length || "";
  if (!list.length) { sel.innerHTML = `<option value="">Waiting for devices…</option>`; return; }
  if (!devices.has(selectedId)) selectedId = list[0].id;
  sel.innerHTML = list.map((d) =>
    `<option value="${esc(d.id)}" ${d.id === selectedId ? "selected" : ""}>${esc(devName(d))}${d.online === false ? " (offline)" : ""}</option>`).join("");
}
$("#device-select").onchange = (e) => selectDevice(e.target.value);

function comfortLabel(t, h) {
  if (t === null) return ["Sensor fault", "crit"];
  h = h ?? 50;
  if (t >= 32) return ["Hot", "crit"];
  if (t >= 27) return [h > 65 ? "Warm & humid" : "Warm", "warn"];
  if (t >= 18) return [h > 70 ? "Humid" : h < 30 ? "Dry" : "Comfortable", h > 70 || h < 30 ? "info" : "good"];
  if (t >= 10) return ["Cool", "info"];
  return ["Cold", "info"];
}
function humidityLabel(h) {
  if (h === null) return ["Sensor fault", "crit"];
  return h < 30 ? ["Dry", "warn"] : h <= 60 ? ["Ideal", "good"] : ["Humid", "info"];
}
function airLabel(r) {
  if (r.warmup) return ["Warming up", "info"];
  const l = gasLevel(r);
  return l === "crit" ? ["Hazardous", "crit"] : l === "warn" ? ["Elevated", "warn"] : ["Good", "good"];
}

function setKpi(id, value, digits, [label, cls], rangeText) {
  const card = $(id);
  $('[data-role="value"]', card).textContent = fmtNum(value, digits);
  const tag = $('[data-role="label"]', card);
  tag.textContent = label;
  tag.className = `tag ${cls}`;
  $('[data-role="range"]', card).textContent = rangeText || "";
  card.classList.toggle("alert-crit", cls === "crit");
  card.classList.toggle("alert-warn", cls === "warn");
}

function minMax(d, key) {
  const vals = d.readings.map((r) => r[key]).filter((v) => v !== null);
  return vals.length ? [Math.min(...vals), Math.max(...vals)] : null;
}

function renderDashboard() {
  if (state.mode !== "app") return;
  const empty = $("#dash-empty"), body = $("#dash-body");
  const d = devices.get(selectedId);
  if (!state.broker) {
    $('[data-role="title"]', empty).textContent = "Connect your HiveMQ broker";
    $('[data-role="text"]', empty).textContent = "Add the broker login you use in the WeatherNode app to see live data here.";
    show($('[data-role="cta"]', empty));
    show(empty); show(body, false);
    return;
  }
  if (!d) {
    $('[data-role="title"]', empty).textContent = mq.status === "live" ? "Waiting for data" : "Connecting to the broker…";
    $('[data-role="text"]', empty).innerHTML = mq.status === "live"
      ? `Listening on <code>${esc(dataTopic())}</code>. Readings appear as soon as a device publishes.`
      : "Live data appears once the connection is established.";
    show($('[data-role="cta"]', empty), false);
    show(empty); show(body, false);
    return;
  }
  show(empty, false); show(body);

  const r = d.latest;
  const mmT = minMax(d, "t"), mmH = minMax(d, "h"), mmA = minMax(d, "aqi");
  setKpi("#kpi-temp", r?.t ?? null, 1, r ? comfortLabel(r.t, r.h) : ["—", ""], mmT && `${fmtNum(mmT[0])}–${fmtNum(mmT[1])} °C`);
  setKpi("#kpi-hum", r?.h ?? null, 0, r ? humidityLabel(r.h) : ["—", ""], mmH && `${fmtNum(mmH[0], 0)}–${fmtNum(mmH[1], 0)} %`);
  setKpi("#kpi-air", r?.aqi ?? null, 0, r ? airLabel(r) : ["—", ""], r?.mv !== null && r?.mv !== undefined ? `${r.mv} mV` : mmA && `${mmA[0]}–${mmA[1]}`);
  const since = Date.now() - 3600000;
  Object.entries(sparks).forEach(([k, ch]) => { ch.data.datasets[0].data = series(d, k, since).slice(-60); ch.update("none"); });

  const card = $("#kpi-device");
  $('[data-role="name"]', card).textContent = devName(d);
  const online = d.online ?? (d.lastSeen > 0 ? true : null);
  $('[data-role="dot"]', card).className = `status-dot ${online === true ? "on" : online === false ? "off" : ""}`;
  $('[data-role="status"]', card).textContent = online === true ? "Online" : online === false ? "Offline" : "Unknown";
  $('[data-role="seen"]', card).textContent = relTime(d.lastSeen);
  $('[data-role="fw"]', card).textContent = d.fw ? `v${d.fw}` : "—";
  $('[data-role="ip"]', card).textContent = d.ip || "—";

  $("#ctl-topic").textContent = topicFor(TOPICS.command, d.id === "legacy" ? "<id>" : d.id);
  $$("[data-cmd]", $(".controls-card")).forEach((b) => { b.disabled = d.id === "legacy"; });
  renderChart();
}

// Dashboard controls
$$(".controls-card [data-cmd]").forEach((b) => b.onclick = () => {
  const op = b.dataset.cmd;
  const body = op === "set_interval" ? { op, sec: Number($("#ctl-interval").value) } : { op };
  runCommand(selectedId, body, b);
});

function renderDevices() {
  const grid = $("#device-grid");
  const list = [...devices.values()];
  show($("#devices-empty"), !list.length);
  grid.innerHTML = list.map((d) => {
    const r = d.latest;
    const online = d.online ?? (d.lastSeen > 0 ? true : null);
    const pill = online === true ? `<span class="pill sm live"><span class="dot"></span>Online</span>`
      : online === false ? `<span class="pill sm error-state"><span class="dot"></span>Offline</span>` : `<span class="pill sm">Unknown</span>`;
    return `<article class="card device-card ${d.id === selectedId ? "selected" : ""}" data-id="${esc(d.id)}">
      <div class="dc-head"><span class="kpi-icon dev"><i class="fa-solid fa-microchip"></i></span>
        <div><b>${esc(devName(d))}</b><small>${esc(d.id)}</small></div>${pill}</div>
      <div class="dc-stats">
        <div><small>Temp</small><b>${fmtNum(r?.t)}°</b></div>
        <div><small>Humidity</small><b>${fmtNum(r?.h, 0)}%</b></div>
        <div><small>Air</small><b>${r ? r.aqi : "--"}</b></div>
      </div>
      <div class="dc-meta"><span><i class="fa-regular fa-clock"></i> ${relTime(d.lastSeen)}</span>
        ${d.fw ? `<span><i class="fa-solid fa-code-branch"></i> v${esc(d.fw)}</span>` : ""}
        ${d.ip ? `<span><i class="fa-solid fa-network-wired"></i> ${esc(d.ip)}</span>` : ""}</div>
      <div class="dc-actions">
        <button class="btn ghost sm" data-act="view"><i class="fa-solid fa-gauge-high"></i> Dashboard</button>
        <button class="btn ghost sm" data-act="details" ${d.id === "legacy" ? "disabled" : ""}><i class="fa-solid fa-circle-info"></i> Details</button>
      </div></article>`;
  }).join("");
}
$("#device-grid").addEventListener("click", (e) => {
  const btn = e.target.closest("[data-act]");
  if (!btn) return;
  const id = btn.closest(".device-card").dataset.id;
  if (btn.dataset.act === "view") { selectDevice(id); location.hash = "#dashboard"; }
  else openDrawer(id);
});

// ================================================================ Device drawer

let drawerId = null;

function openDrawer(id) {
  drawerId = id;
  renderDrawer();
  show($("#drawer-scrim"));
  $("#drawer").classList.add("open");
  $("#drawer").setAttribute("aria-hidden", "false");
  if (!getDevice(id).info) sendCommand(id, { op: "info" }); // Fetch details in the background
}
function closeDrawer() {
  drawerId = null;
  show($("#drawer-scrim"), false);
  $("#drawer").classList.remove("open");
  $("#drawer").setAttribute("aria-hidden", "true");
}
$("#drawer-close").onclick = closeDrawer;
$("#drawer-scrim").onclick = closeDrawer;
document.addEventListener("keydown", (e) => e.key === "Escape" && closeDrawer());

function uptime(s) {
  const d = Math.floor(s / 86400), h = Math.floor((s % 86400) / 3600), m = Math.floor((s % 3600) / 60);
  return d ? `${d}d ${h}h ${m}m` : h ? `${h}h ${m}m` : `${m}m ${s % 60}s`;
}
const RESET_TEXT = { power_on: "Power on", software: "Restart (app / update)", crash: "Crash (recovered)", task_wdt: "Watchdog (recovered)",
  interrupt_wdt: "Watchdog (recovered)", watchdog: "Watchdog (recovered)", brownout: "Power dip (brownout)", external: "Reset button" };

function renderDrawer() {
  if (!drawerId) return;
  const d = getDevice(drawerId);
  const i = d.info;
  $("#drawer-title").textContent = devName(d);
  $("#drawer-sub").textContent = d.id;
  const row = (k, v, mono) => `<dt>${k}</dt><dd class="${mono ? "mono" : ""}">${esc(v ?? "—")}</dd>`;
  $("#drawer-body").innerHTML = `
    ${i ? `
    <div><div class="section-label">Versions</div><dl class="dl">
      ${row("Firmware", `v${i.fw}`)}${row("Hardware", `v${i.hw}`)}${row("Built", i.build)}${row("ESP-IDF", i.idf)}</dl></div>
    <div><div class="section-label">Identity</div><dl class="dl">
      ${row("Device ID", i.id, true)}${row("Wi-Fi MAC", i.wifi_mac, true)}${row("Bluetooth MAC", i.ble_mac, true)}${row("IP address", d.ip)}</dl></div>
    <div><div class="section-label">Hardware</div><dl class="dl">
      ${row("Chip", `${String(i.chip).toUpperCase()} rev ${i.rev} · ${i.cores} cores`)}${row("Flash", `${i.flash_mb} MB`)}${row("PSRAM", i.psram_mb ? `${i.psram_mb} MB` : "Not detected")}</dl></div>
    <div><div class="section-label">Health</div><dl class="dl">
      ${row("Uptime", uptime(i.uptime || 0))}${row("Last restart", RESET_TEXT[i.reset] || i.reset)}${row("Boot count", i.boots)}
      ${row("Free memory", `${Math.round((i.heap || 0) / 1024)} KB (lowest ${Math.round((i.min_heap || 0) / 1024)} KB)`)}
      ${row("Clock", i.time_sync ? "Synced (NTP)" : "Not synced")}${row("Firmware slot", `${i.slot} · ${String(i.ota_state).replace("_", " ")}`)}
      ${i.rolled_back ? row("Rolled back", `v${i.rolled_back}`) : ""}</dl></div>`
    : `<p class="muted"><i class="fa-solid fa-spinner fa-spin"></i> Requesting device details… (the device must be online)</p>`}
    <div><div class="section-label">Rename</div>
      <div class="row gap"><div class="input grow"><input id="dr-name" maxlength="20" value="${esc(devName(d))}"></div>
      <button class="btn primary sm" id="dr-rename">Save</button></div></div>
    <div><div class="section-label">Report interval</div>
      <div class="row gap"><div class="input grow"><input id="dr-interval" type="number" min="2" max="3600" placeholder="Seconds (2–3600)"></div>
      <button class="btn primary sm" id="dr-interval-btn">Apply</button></div></div>
    <div class="row gap">
      <button class="btn ghost grow" id="dr-identify"><i class="fa-solid fa-lightbulb"></i> Identify</button>
      <button class="btn ghost grow" id="dr-refresh"><i class="fa-solid fa-rotate"></i> Refresh</button>
      <button class="btn ghost danger grow" id="dr-reboot"><i class="fa-solid fa-power-off"></i> Restart</button>
    </div>`;
  $("#dr-rename").onclick = (e) => {
    const name = $("#dr-name").value.trim();
    if (!name || /["\\]/.test(name)) return toast("Enter a name without quotes or backslashes", "warn");
    runCommand(d.id, { op: "set_name", name }, e.currentTarget);
  };
  $("#dr-interval-btn").onclick = (e) => {
    const sec = Number($("#dr-interval").value);
    if (!(sec >= 2 && sec <= 3600)) return toast("Interval must be 2–3600 seconds", "warn");
    runCommand(d.id, { op: "set_interval", sec }, e.currentTarget);
  };
  $("#dr-identify").onclick = (e) => runCommand(d.id, { op: "identify" }, e.currentTarget);
  $("#dr-refresh").onclick = (e) => runCommand(d.id, { op: "info" }, e.currentTarget);
  $("#dr-reboot").onclick = (e) => runCommand(d.id, { op: "reboot" }, e.currentTarget);
}

// ================================================================ CSV export

function downloadCsv(name, rows) {
  const csv = rows.map((r) => r.map((v) => (v === null || v === undefined ? "" : `"${String(v).replace(/"/g, '""')}"`)).join(",")).join("\n");
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([csv], { type: "text/csv" }));
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

$("#btn-export").onclick = () => {
  const d = devices.get(selectedId);
  if (!d?.readings.length) return toast("No readings to export yet", "info");
  downloadCsv(`${d.id}-${new Date().toISOString().slice(0, 10)}.csv`, [
    ["date", "time", "temperature_c", "humidity_pct", "air_quality_raw", "gas_mv", "sensor_ok", "buffered"],
    ...d.readings.map((r) => [fmtDate(r.ts), fmtTime(r.ts), r.t, r.h, r.aqi, r.mv, r.ok, r.buffered]),
  ]);
};

// ================================================================ History (Firestore)

let historyRows = [];
const historyChart = new Chart($("#history-chart"), {
  type: "line",
  data: { datasets: [
    { label: "Temperature (°C)", data: [], borderColor: METRICS.t.color, backgroundColor: METRICS.t.color, borderWidth: 2, pointRadius: 0, tension: 0.3, yAxisID: "y" },
    { label: "Humidity (%)", data: [], borderColor: METRICS.h.color, backgroundColor: METRICS.h.color, borderWidth: 2, pointRadius: 0, tension: 0.3, yAxisID: "y" },
    { label: "Air quality (raw)", data: [], borderColor: METRICS.aqi.color, backgroundColor: METRICS.aqi.color, borderWidth: 2, pointRadius: 0, tension: 0.3, yAxisID: "y1" },
  ] },
  options: {
    responsive: true, maintainAspectRatio: false, animation: false, parsing: false,
    interaction: { mode: "index", intersect: false },
    scales: {
      x: { type: "linear", ticks: { maxTicksLimit: 6, maxRotation: 0, callback: (v) => `${fmtDate(v)}` }, grid: { display: false } },
      y: { position: "left", grace: "10%" },
      y1: { position: "right", grace: "10%", grid: { display: false } },
    },
    plugins: {
      legend: { labels: { usePointStyle: true, boxWidth: 8 } },
      tooltip: { backgroundColor: "#16213d", callbacks: { title: (it) => it.length ? `${fmtDate(it[0].parsed.x)} ${fmtTime(it[0].parsed.x)}` : "" } },
    },
  },
});

async function loadHistory() {
  const uid = auth.currentUser?.uid;
  if (!uid) return;
  const tbody = $("#history-table tbody");
  tbody.innerHTML = `<tr><td colspan="6" class="muted">Loading…</td></tr>`;
  try {
    const n = Number($("#history-limit").value);
    const snap = await getDocs(query(collection(db, "users", uid, "readings"), orderBy("timestamp", "desc"), limit(n)));
    historyRows = snap.docs.map((d) => {
      const x = d.data();
      return { ts: x.timestamp?.toMillis?.() ?? Date.now(), t: x.temperature ?? null, h: x.humidity ?? null, aqi: x.aqi ?? 0, source: x.source || "cloud" };
    });
  } catch (e) {
    tbody.innerHTML = `<tr><td colspan="6">${esc(friendlyError(e))}</td></tr>`;
    return;
  }
  if (!historyRows.length) {
    tbody.innerHTML = `<tr><td colspan="6" class="muted">No saved readings yet. Turn on "Record readings" in the app's Profile tab.</td></tr>`;
  } else {
    tbody.innerHTML = historyRows.map((r) => `<tr>
      <td>${fmtDate(r.ts)}</td><td class="num">${fmtTime(r.ts)}</td>
      <td class="num">${fmtNum(r.t)} °C</td><td class="num">${fmtNum(r.h, 0)} %</td>
      <td><span class="tag ${r.aqi > GAS.critical ? "crit" : r.aqi > GAS.warning ? "warn" : "good"}">${r.aqi}</span></td>
      <td><span class="tag ${r.source === "ble" ? "info" : ""}">${r.source === "ble" ? "Bluetooth" : "Cloud"}</span></td></tr>`).join("");
  }
  const asc = [...historyRows].reverse();
  historyChart.data.datasets[0].data = asc.map((r) => ({ x: r.ts, y: r.t }));
  historyChart.data.datasets[1].data = asc.map((r) => ({ x: r.ts, y: r.h }));
  historyChart.data.datasets[2].data = asc.map((r) => ({ x: r.ts, y: r.aqi }));
  historyChart.update("none");
}
$("#history-limit").onchange = loadHistory;
$("#btn-history-refresh").onclick = loadHistory;
$("#btn-history-export").onclick = () => {
  if (!historyRows.length) return toast("No saved readings to export", "info");
  downloadCsv(`weather-history-${new Date().toISOString().slice(0, 10)}.csv`, [
    ["date", "time", "temperature_c", "humidity_pct", "air_quality_raw", "source"],
    ...historyRows.map((r) => [fmtDate(r.ts), fmtTime(r.ts), r.t, r.h, r.aqi, r.source]),
  ]);
};

// ================================================================ Activity (Firestore)

const ACTIVITY = {
  SIGN_UP: ["fa-user-plus", "Account created"], LOGIN: ["fa-right-to-bracket", "Signed in"], LOGOUT: ["fa-right-from-bracket", "Signed out"],
  PASSWORD_CHANGED: ["fa-key", "Password changed"], PROFILE_UPDATED: ["fa-pen", "Profile updated"], MQTT_UPDATED: ["fa-cloud", "HiveMQ settings changed"],
  BLE_CONNECTED: ["fa-brands fa-bluetooth-b", "Device connected"], BLE_DISCONNECTED: ["fa-brands fa-bluetooth-b", "Device disconnected"],
  WIFI_CONFIGURED: ["fa-wifi", "Device Wi-Fi configured"], WIFI_FORGOTTEN: ["fa-trash", "Device Wi-Fi erased"],
  DEVICE_MQTT_UPDATED: ["fa-tower-broadcast", "Device MQTT settings changed"], DEVICE_INTERVAL_CHANGED: ["fa-clock", "Report interval changed"],
  FIRMWARE_UPDATED: ["fa-upload", "Firmware updated"], FACTORY_RESET: ["fa-rotate-left", "Factory reset"],
};

async function loadActivity() {
  const uid = auth.currentUser?.uid;
  if (!uid) return;
  const ul = $("#activity-list");
  ul.innerHTML = `<li class="muted">Loading…</li>`;
  try {
    const snap = await getDocs(query(collection(db, "users", uid, "activity"), orderBy("timestamp", "desc"), limit(100)));
    if (snap.empty) { ul.innerHTML = `<li class="muted">No activity yet.</li>`; return; }
    ul.innerHTML = snap.docs.map((d) => {
      const x = d.data();
      const [icon, title] = ACTIVITY[x.type] || ["fa-circle-dot", x.type || "Event"];
      const ts = x.timestamp?.toMillis?.() ?? Date.now();
      const cls = icon.startsWith("fa-brands") ? icon : `fa-solid ${icon}`;
      return `<li><span class="t-icon"><i class="${cls}"></i></span>
        <div><b>${esc(title)}</b><span class="muted">${esc(x.message || "")}</span><br><small>${fmtDate(ts)} ${fmtTime(ts)} · ${relTime(ts)}</small></div></li>`;
    }).join("");
  } catch (e) {
    ul.innerHTML = `<li>${esc(friendlyError(e))}</li>`;
  }
}
$("#btn-activity-refresh").onclick = loadActivity;

// ================================================================ Settings

function fillSettings() {
  const f = $("#form-broker"), b = state.broker;
  f.host.value = b?.host || BROKER.defaultHost;
  f.username.value = b?.username || "";
  f.password.value = "";
  f.password.placeholder = b?.password ? "•••••••• (saved, leave empty to keep)" : "";
  f.wsPort.value = wsPort();
  f.dataTopic.value = dataTopic();
  formMsg(f);
  const st = $("#broker-state");
  st.className = `pill sm ${mq.status === "live" ? "live" : mq.status === "auth" ? "error-state" : ""}`;
  st.textContent = mq.status === "live" ? "Connected" : mq.status === "auth" ? "Login rejected" : b ? "Not connected" : "Not set up";
  const p = $("#form-profile");
  p.firstName.value = state.profile?.firstName || "";
  p.lastName.value = state.profile?.lastName || "";
  formMsg(p);
  formMsg($("#form-password"));
}

// Opens a throwaway connection to check a login before saving it
function testBroker(host, port, username, password) {
  return new Promise((resolve, reject) => {
    const c = mqtt.connect(`wss://${host}:${port}${BROKER.wsPath}`, {
      username, password, clientId: "web-test-" + Math.random().toString(16).slice(2, 8), reconnectPeriod: 0, connectTimeout: 10000,
    });
    let settled = false;
    const timer = setTimeout(() => done(userError("Timed out connecting to the broker. Check the host and port.")), 11000);
    const done = (err) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      c.end(true);
      err ? reject(err) : resolve();
    };
    c.on("connect", () => done());
    c.on("error", (e) => done(userError(/not authori|bad user/i.test(e?.message || "") || e?.code === 4 || e?.code === 5
      ? "Wrong username or password" : "Could not reach the broker. Check the host and port.")));
  });
}

$("#form-broker").addEventListener("submit", async (ev) => {
  ev.preventDefault();
  const f = ev.target, btn = $('button[type="submit"]', f);
  const host = f.host.value.trim().replace(/^\w+:\/\//, "").replace(/[:/].*$/, "");
  const username = f.username.value.trim();
  const password = f.password.value || state.broker?.password || "";
  const port = Number(f.wsPort.value) || BROKER.wsPort;
  const topic = f.dataTopic.value.trim() || TOPICS.data;
  if (!host || !username) return formMsg(f, "Enter the cluster host and username.");
  formMsg(f);
  await withBusy(btn, async () => {
    try {
      await testBroker(host, port, username, password);
      const uid = auth.currentUser.uid;
      // Keep the app's TLS port: the website's WebSocket port is stored only in this browser
      await setDoc(doc(db, "users", uid, "private", "mqtt"),
        { host, username, password, port: state.broker?.port || BROKER.appPort }, { merge: true });
      state.broker = { ...(state.broker || {}), host, username, password, port: state.broker?.port || BROKER.appPort };
      store.set("wn.wsPort", port);
      store.set("wn.dataTopic", topic);
      logActivity("MQTT_UPDATED", `HiveMQ user set to ${username} (web)`);
      devices.clear();
      connectMqtt();
      formMsg(f, null, "Connected and saved. The app uses the same login.");
      setTimeout(fillSettings, 1500);
    } catch (e) {
      formMsg(f, friendlyError(e));
    }
  });
});

$("#form-profile").addEventListener("submit", async (ev) => {
  ev.preventDefault();
  const f = ev.target, btn = $('button[type="submit"]', f);
  const firstName = f.firstName.value.trim(), lastName = f.lastName.value.trim();
  if (!firstName || !lastName) return formMsg(f, "Enter your first and last name.");
  await withBusy(btn, async () => {
    try {
      await updateDoc(doc(db, "users", auth.currentUser.uid), { firstName, lastName });
      Object.assign(state.profile, { firstName, lastName });
      fillUser();
      logActivity("PROFILE_UPDATED", `Name changed to ${firstName} ${lastName} (web)`);
      formMsg(f, null, "Name updated.");
    } catch (e) { formMsg(f, friendlyError(e)); }
  });
});

$("#form-password").addEventListener("submit", async (ev) => {
  ev.preventDefault();
  const f = ev.target, btn = $('button[type="submit"]', f);
  if (f.password.value.length < 8) return formMsg(f, "New password must be at least 8 characters.");
  await withBusy(btn, async () => {
    try {
      const user = auth.currentUser;
      try {
        await reauthenticateWithCredential(user, EmailAuthProvider.credential(user.email, f.current.value));
      } catch { throw userError("Current password is incorrect"); }
      await updatePassword(user, f.password.value);
      logActivity("PASSWORD_CHANGED", "Password changed (web)");
      f.reset();
      formMsg(f, null, "Password updated.");
    } catch (e) { formMsg(f, friendlyError(e)); }
  });
});

// Keep "last reading … ago" texts fresh
setInterval(() => { if (state.mode === "app") scheduleRender(); }, 10000);
