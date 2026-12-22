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

let currentUser = null;
let currentProfile = null;
let currentEmpresa = null;
let livenessOk = false;
let stream = null;
let registrosCache = [];

const $ = (id) => document.getElementById(id);

function getEmpresaCoords(emp) {
  const lat = emp?.ubicacion?.latitude ?? emp?.lat;
  const lng = emp?.ubicacion?.longitude ?? emp?.lng;
  const radio = Number(emp?.radioholgura ?? emp?.radioMetros ?? 100);
  return { lat, lng, radio };
}

function getTiposEmpleado(emp) {
  if (Array.isArray(emp?.tiposEmpleado)) return emp.tiposEmpleado;
  return ["admin", "usuario", "supervisor"];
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

// Mostrar/ocultar contraseña (si existe el botón en el HTML)
$("toggle-password")?.addEventListener("click", () => {
  const input = $("login-password");
  if (input) input.type = input.type === "password" ? "text" : "password";
});

$("login-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  $("login-error").textContent = "";
  try {
    await signInWithEmailAndPassword(
      auth,
      $("login-email").value.trim(),
      $("login-password").value
    );
  } catch (err) {
    $("login-error").textContent = "Credenciales inválidas o usuario no registrado.";
  }
});

$("btn-logout").addEventListener("click", async () => {
  stopLivenessLoop();
  stream?.getTracks().forEach((t) => t.stop());
  await signOut(auth);
});

document.querySelectorAll(".tabs button").forEach((btn) => {
  btn.addEventListener("click", () => {
    document.querySelectorAll(".tabs button").forEach((b) => b.classList.remove("active"));
    document.querySelectorAll(".tab-panel").forEach((p) => p.classList.add("hidden"));
    btn.classList.add("active");
    $(`tab-${btn.dataset.tab}`).classList.remove("hidden");
    if (btn.dataset.tab === "historial") cargarRegistros();
  });
});

$("btn-camara").addEventListener("click", async () => {
  stream = await navigator.mediaDevices.getUserMedia({
    video: { facingMode: "user" },
    audio: false
  });
  $("video").srcObject = stream;
  livenessOk = false;
  startLivenessLoop({
    video: $("video"),
    canvas: $("overlay"),
    onStatus: (msg) => ($("liveness-status").textContent = msg),
    onVerified: (ok) => {
      livenessOk = ok;
      $("btn-entrada").disabled = !ok;
      $("btn-salida").disabled = !ok;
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
    nombre: currentProfile.nombre || currentUser.email,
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

$("btn-entrada").addEventListener("click", () => registrarMarcaje("entrada"));
$("btn-salida").addEventListener("click", () => registrarMarcaje("salida"));

async function cargarRegistros() {
  const col = collection(db, "asistencias");
  const esAdmin = currentProfile.rol === "admin" || currentProfile.rol === "superadmin";
  const q = esAdmin
    ? query(col, where("empresaId", "==", currentProfile.empresaId))
    : query(
        col,
        where("empresaId", "==", currentProfile.empresaId),
        where("uid", "==", currentUser.uid)
      );

  const snap = await getDocs(q);
  registrosCache = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
  const tbody = $("registros-tbody");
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

$("empresa-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const lat = Number($("emp-lat").value);
  const lng = Number($("emp-lng").value);
  const radio = Number($("emp-radio").value);

  const updates = {
    nombre: $("emp-nombre").value.trim(),
    ubicacion: new GeoPoint(lat, lng),
    radioholgura: radio
  };

  // Si existe el campo opcional de tipos de empleado en el HTML, también lo guardamos
  const tiposInput = $("emp-tipos");
  if (tiposInput) {
    updates.tiposEmpleado = tiposInput.value
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);
  }

  await updateDoc(doc(db, "empresas", currentProfile.empresaId), updates);
  currentEmpresa = { ...currentEmpresa, ...updates };
  $("empresa-nombre").textContent = updates.nombre;
  alert("Geocerca actualizada.");
});

$("btn-csv").addEventListener("click", () => {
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

$("btn-print").addEventListener("click", () => window.print());

onAuthStateChanged(auth, async (user) => {
  currentUser = user;
  if (!user) {
    $("dashboard-view").classList.add("hidden");
    $("login-view").classList.remove("hidden");
    return;
  }

  const empSnap = await getDoc(doc(db, "empleados", user.uid));
  if (!empSnap.exists()) {
    $("login-error").textContent = "Perfil de empleado no configurado en Firestore.";
    return;
  }
  currentProfile = empSnap.data();

  const empresaSnap = await getDoc(doc(db, "empresas", currentProfile.empresaId));
  currentEmpresa = empresaSnap.exists()
    ? empresaSnap.data()
    : { nombre: "Empresa", radioholgura: 100 };

  const { lat, lng, radio } = getEmpresaCoords(currentEmpresa);
  const tipos = getTiposEmpleado(currentEmpresa);

  $("empresa-nombre").textContent = currentEmpresa.nombre;
  $("usuario-badge").textContent = `${currentProfile.nombre || user.email} · ${currentProfile.rol}`;
  $("emp-nombre").value = currentEmpresa.nombre || "";
  $("emp-lat").value = lat ?? "";
  $("emp-lng").value = lng ?? "";
  $("emp-radio").value = radio;
  if ($("emp-tipos")) $("emp-tipos").value = tipos.join(", ");

  const esAdmin = currentProfile.rol === "admin" || currentProfile.rol === "superadmin";
  document
    .querySelectorAll(".admin-only")
    .forEach((el) => el.classList.toggle("hidden", !esAdmin));

  $("login-view").classList.add("hidden");
  $("dashboard-view").classList.remove("hidden");
  cargarRegistros();
});