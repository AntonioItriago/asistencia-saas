import {
  signInWithEmailAndPassword,
  signOut,
  onAuthStateChanged
} from "https://www.gstatic.com/firebasejs/10.14.1/firebase-auth.js";
import {
  doc,
  getDoc,
  updateDoc,
  collection,
  addDoc,
  query,
  where,
  limit,
  getDocs,
  serverTimestamp,
  GeoPoint
} from "https://www.gstatic.com/firebasejs/10.14.1/firebase-firestore.js";
import {
  ref,
  uploadBytes,
  getDownloadURL
} from "https://www.gstatic.com/firebasejs/10.14.1/firebase-storage.js";
import { auth, db, storage } from "./firebase-config.js";
import { startLivenessLoop, stopLivenessLoop, captureCompressedPhoto } from "./liveness.js";
import { initSuperAdminPanel, cargarEmpresasSaaS } from "./superadmin.js";

const SESSION_KEY = "asistencia_cedula_session";

let loginMode = "cedula"; // "cedula" | "email" (solo SuperAdmin)
let currentUser = null;
let currentProfile = null;
let currentEmpresa = null;
let livenessOk = false;
let stream = null;
let registrosCache = [];

const $ = (id) => document.getElementById(id);

function normalizarCedula(val) {
  return String(val || "").replace(/[^0-9a-zA-Z]/g, "").trim();
}

function getEmpresaCoords(emp) {
  const lat = emp?.ubicacion?.latitude ?? emp?.lat;
  const lng = emp?.ubicacion?.longitude ?? emp?.lng;
  const radio = Number(emp?.radioholgura ?? emp?.radioMetros ?? 100);
  return { lat, lng, radio };
}

function getTiposEmpleado(emp) {
  return Array.isArray(emp?.tiposEmpleado) && emp.tiposEmpleado.length
    ? emp.tiposEmpleado
    : ["admin", "usuario", "supervisor"];
}

function estaDemoVencida(emp) {
  if (!emp || emp.usoIndefinido !== false || !emp.fechaFinDemo) return false;
  const fin = emp.fechaFinDemo.toDate ? emp.fechaFinDemo.toDate() : new Date(emp.fechaFinDemo);
  return !Number.isNaN(fin.getTime()) && Date.now() > fin.getTime();
}

function distanciaMetros(lat1, lon1, lat2, lon2) {
  const R = 6371000;
  const dLat = ((lat2 - lat1) * Math.PI) / 180;
  const dLon = ((lon2 - lon1) * Math.PI) / 180;
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos((lat1 * Math.PI) / 180) *
      Math.cos((lat2 * Math.PI) / 180) *
      Math.sin(dLon / 2) ** 2;
  return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

function obtenerGPS() {
  return new Promise((resolve, reject) => {
    navigator.geolocation.getCurrentPosition(
      (p) => resolve(p.coords),
      (e) => reject(e),
      { enableHighAccuracy: true, timeout: 10000 }
    );
  });
}

function fechaCaracas() {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/Caracas",
    year: "numeric",
    month: "2-digit",
    day: "2-digit"
  }).format(new Date());
}

function setLoginMode(mode) {
  loginMode = mode;
  const isEmail = mode === "email";
  $("mode-cedula-btn")?.classList.toggle("active", !isEmail);
  $("mode-email-btn")?.classList.toggle("active", isEmail);
  $("cedula-fields")?.classList.toggle("hidden", isEmail);
  $("email-fields")?.classList.toggle("hidden", !isEmail);
  if ($("login-cedula")) $("login-cedula").required = !isEmail;
  if ($("login-email")) $("login-email").required = isEmail;
  if ($("login-password")) $("login-password").required = isEmail;
  if ($("login-error")) $("login-error").textContent = "";
}

$("mode-cedula-btn")?.addEventListener("click", () => setLoginMode("cedula"));
$("mode-email-btn")?.addEventListener("click", () => setLoginMode("email"));

$("toggle-password")?.addEventListener("click", () => {
  const input = $("login-password");
  if (input) input.type = input.type === "password" ? "text" : "password";
});

async function abrirSesionConPerfil(profile, authUser = null) {
  const empresaSnap = await getDoc(doc(db, "empresas", profile.empresaId));
  currentEmpresa = empresaSnap.exists()
    ? empresaSnap.data()
    : { nombre: "Empresa", radioholgura: 100, usoIndefinido: true };

  const esSuperAdmin = authUser && profile.rol === "superadmin";
  if (!esSuperAdmin && estaDemoVencida(currentEmpresa)) {
    sessionStorage.removeItem(SESSION_KEY);
    if (authUser) await signOut(auth);
    $("login-error").textContent = "El período demo de esta empresa ha finalizado.";
    return;
  }

  currentProfile = profile;
  currentUser = authUser || { uid: profile.uid || profile.id || `cedula_${profile.cedula}` };

  const { lat, lng, radio } = getEmpresaCoords(currentEmpresa);
  const tipos = getTiposEmpleado(currentEmpresa);

  $("empresa-nombre").textContent = currentEmpresa.nombre || "Empresa";
  $("usuario-info").textContent = `${profile.nombre || profile.cedula} · Cédula: ${profile.cedula || "-"} · ${profile.rol}`;

  if ($("cfg-nombre")) $("cfg-nombre").value = currentEmpresa.nombre || "";
  if ($("cfg-lat")) $("cfg-lat").value = lat ?? "";
  if ($("cfg-lng")) $("cfg-lng").value = lng ?? "";
  if ($("cfg-radio")) $("cfg-radio").value = radio;
  if ($("cfg-tipos")) $("cfg-tipos").value = tipos.join(", ");

  const esAdmin = profile.rol === "admin" || esSuperAdmin;
  $("admin-tab-btn")?.classList.toggle("hidden", !esAdmin);
  document
    .querySelectorAll(".superadmin-only")
    .forEach((el) => el.classList.toggle("hidden", !esSuperAdmin));

  $("login-view").classList.add("hidden");
  $("app-view").classList.remove("hidden");

  if ($("geo-status")) {
    $("geo-status").textContent =
      lat != null && lng != null
        ? `Geocerca: ${radio} m respecto a la sede.`
        : "Geocerca pendiente de configurar.";
  }

  cargarRegistros();
  if (esSuperAdmin) cargarEmpresasSaaS();
}

$("login-form")?.addEventListener("submit", async (e) => {
  e.preventDefault();
  $("login-error").textContent = "";

  try {
    if (loginMode === "email") {
      await signInWithEmailAndPassword(
        auth,
        $("login-email").value.trim(),
        $("login-password").value
      );
      return;
    }

    const cedula = normalizarCedula($("login-cedula").value);
    if (!cedula) {
      $("login-error").textContent = "Ingresa un número de cédula válido.";
      return;
    }

    const q = query(collection(db, "empleados"), where("cedula", "==", cedula), limit(1));
    const snap = await getDocs(q);

    if (snap.empty) {
      $("login-error").textContent = "Cédula no registrada en el sistema.";
      return;
    }

    const docSnap = snap.docs[0];
    const profile = { id: docSnap.id, ...docSnap.data() };
    if (profile.activo === false) {
      $("login-error").textContent = "Este usuario está inactivo.";
      return;
    }

    sessionStorage.setItem(SESSION_KEY, JSON.stringify({ id: profile.id, cedula: profile.cedula }));
    await abrirSesionConPerfil(profile, null);
  } catch (err) {
    $("login-error").textContent =
      loginMode === "email"
        ? "Credenciales de SuperAdmin inválidas."
        : "No se pudo validar la cédula. Verifica conexión o permisos.";
  }
});

$("logout-btn")?.addEventListener("click", async () => {
  stopLivenessLoop();
  stream?.getTracks().forEach((t) => t.stop());
  sessionStorage.removeItem(SESSION_KEY);
  currentUser = null;
  currentProfile = null;
  currentEmpresa = null;
  if (auth.currentUser) await signOut(auth);
  $("app-view").classList.add("hidden");
  $("login-view").classList.remove("hidden");
});

document.querySelectorAll(".tabs .tab-btn").forEach((btn) => {
  btn.addEventListener("click", () => {
    document.querySelectorAll(".tabs .tab-btn").forEach((b) => b.classList.remove("active"));
    document.querySelectorAll(".tab-panel").forEach((p) => p.classList.add("hidden"));
    btn.classList.add("active");
    $(`tab-${btn.dataset.tab}`)?.classList.remove("hidden");
    if (btn.dataset.tab === "registros") cargarRegistros();
    if (btn.dataset.tab === "superadmin") cargarEmpresasSaaS();
  });
});

$("start-camera-btn")?.addEventListener("click", async () => {
  stream = await navigator.mediaDevices.getUserMedia({
    video: { facingMode: "user" },
    audio: false
  });
  $("video").srcObject = stream;
  await $("video").play();
  livenessOk = false;
  startLivenessLoop({
    video: $("video"),
    canvas: $("overlay"),
    onStatus: (msg) => ($("liveness-status").textContent = msg),
    onVerified: (ok) => {
      livenessOk = ok;
      $("mark-in-btn").disabled = !ok;
      $("mark-out-btn").disabled = !ok;
    }
  });
});

async function registrarMarcaje(tipo) {
  if (!livenessOk || !currentProfile || !currentEmpresa) return;

  const { lat, lng, radio } = getEmpresaCoords(currentEmpresa);
  if (lat == null || lng == null) {
    alert("La empresa no tiene coordenadas configuradas.");
    return;
  }

  const coords = await obtenerGPS();
  const dist = distanciaMetros(coords.latitude, coords.longitude, lat, lng);

  if (dist > radio) {
    alert(`Fuera de geocerca (${Math.round(dist)} m / máx ${radio} m).`);
    return;
  }

  const fecha = fechaCaracas();
  const blob = await captureCompressedPhoto($("video"), 0.75);
  const storageRef = ref(
    storage,
    `asistencias/${currentProfile.empresaId}/${fecha}/${currentUser.uid}_${tipo}_${Date.now()}.jpg`
  );
  await uploadBytes(storageRef, blob);
  const fotoUrl = await getDownloadURL(storageRef);

  const payload = {
    empresaId: currentProfile.empresaId,
    uid: currentUser.uid,
    cedula: currentProfile.cedula || "",
    nombre: currentProfile.nombre || "",
    fecha,
    livenessOk: true,
    gps: { lat: coords.latitude, lng: coords.longitude, distanciaM: Math.round(dist) },
    [`foto${tipo === "entrada" ? "Entrada" : "Salida"}Url`]: fotoUrl,
    [tipo]: serverTimestamp(),
    estado: tipo === "entrada" ? "abierta" : "cerrada"
  };

  await addDoc(collection(db, "asistencias"), payload);
  alert(`Marcaje de ${tipo} guardado.`);
  cargarRegistros();
}

$("mark-in-btn")?.addEventListener("click", () => registrarMarcaje("entrada"));
$("mark-out-btn")?.addEventListener("click", () => registrarMarcaje("salida"));

async function cargarRegistros() {
  if (!currentProfile) return;
  const col = collection(db, "asistencias");
  const esAdmin = currentProfile.rol === "admin" || currentProfile.rol === "superadmin";
  const q = esAdmin
    ? query(col, where("empresaId", "==", currentProfile.empresaId))
    : query(
        col,
        where("empresaId", "==", currentProfile.empresaId),
        where("cedula", "==", currentProfile.cedula)
      );

  const snap = await getDocs(q);
  registrosCache = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
  const tbody = $("registros-tbody");
  if (!tbody) return;
  tbody.innerHTML = registrosCache
    .map((r) => {
      const fmt = (ts) => (ts?.toDate ? ts.toDate().toLocaleTimeString("es-VE") : "-");
      return `<tr>
        <td>${r.fecha || "-"}</td>
        <td>${r.nombre || "-"}</td>
        <td>${r.cedula || "-"}</td>
        <td>${fmt(r.entrada)}</td>
        <td>${fmt(r.salida)}</td>
        <td>${r.estado || "-"}</td>
      </tr>`;
    })
    .join("");
}

$("empresa-config-form")?.addEventListener("submit", async (e) => {
  e.preventDefault();
  const updates = {
    nombre: $("cfg-nombre").value.trim(),
    ubicacion: new GeoPoint(Number($("cfg-lat").value), Number($("cfg-lng").value)),
    radioholgura: Number($("cfg-radio").value),
    tiposEmpleado: ($("cfg-tipos")?.value || "")
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean)
  };
  await updateDoc(doc(db, "empresas", currentProfile.empresaId), updates);
  currentEmpresa = { ...currentEmpresa, ...updates };
  $("empresa-nombre").textContent = updates.nombre;
  alert("Geocerca actualizada.");
});

$("export-csv-btn")?.addEventListener("click", () => {
  const filas = [
    ["Fecha", "Empleado", "Cedula", "Estado", "Distancia_m"],
    ...registrosCache.map((r) => [
      r.fecha,
      r.nombre,
      r.cedula,
      r.estado,
      r.gps?.distanciaM ?? ""
    ])
  ];
  const csv = filas
    .map((f) => f.map((v) => `"${String(v ?? "").replace(/"/g, '""')}"`).join(","))
    .join("\n");
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([csv], { type: "text/csv;charset=utf-8;" }));
  a.download = `asistencias_${fechaCaracas()}.csv`;
  a.click();
});

$("print-btn")?.addEventListener("click", () => window.print());

initSuperAdminPanel();
setLoginMode("cedula");

onAuthStateChanged(auth, async (user) => {
  if (user) {
    const empSnap = await getDoc(doc(db, "empleados", user.uid));
    const profile = empSnap.exists()
      ? { id: empSnap.id, ...empSnap.data() }
      : { id: user.uid, empresaId: "demo-1", nombre: user.email, cedula: "-", rol: "superadmin" };
    await abrirSesionConPerfil(profile, user);
    return;
  }

  const saved = sessionStorage.getItem(SESSION_KEY);
  if (saved) {
    try {
      const { cedula } = JSON.parse(saved);
      const q = query(collection(db, "empleados"), where("cedula", "==", cedula), limit(1));
      const snap = await getDocs(q);
      if (!snap.empty) {
        const d = snap.docs[0];
        await abrirSesionConPerfil({ id: d.id, ...d.data() }, null);
        return;
      }
    } catch (_) {
      sessionStorage.removeItem(SESSION_KEY);
    }
  }

  $("app-view").classList.add("hidden");
  $("login-view").classList.remove("hidden");
});