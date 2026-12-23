import {
  signInWithEmailAndPassword,
  signOut,
  onAuthStateChanged
} from "https://www.gstatic.com/firebasejs/10.14.1/firebase-auth.js";
import {
  doc,
  getDoc,
  setDoc,
  updateDoc,
  deleteDoc,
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

let currentUser = null;
let currentProfile = null;
let currentEmpresa = null;
let streamCamara = null;
let livenessOk = false;
let fotoBlobPendiente = null;
let fotoPreviewUrl = null;
let tipoRegistroActual = null;
let coordsGPSActual = null;
let registrosCache = [];
let turnosCache = [];
let mapaEmpresa = null;
let marcadorEmpresa = null;
let circuloGeocerca = null;

const $ = (id) => document.getElementById(id);

function escHtml(str) {
  return String(str ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function normalizarCedula(val) {
  return String(val || "").replace(/[^0-9a-zA-Z]/g, "").trim();
}

function fechaCaracas() {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/Caracas",
    year: "numeric",
    month: "2-digit",
    day: "2-digit"
  }).format(new Date());
}

function formatHora(ts) {
  if (!ts) return "-";
  const d = ts.toDate ? ts.toDate() : new Date(ts);
  if (Number.isNaN(d.getTime())) return "-";
  return d.toLocaleTimeString("es-VE", { timeZone: "America/Caracas" });
}

function getEmpresaCoords(emp) {
  const lat = emp?.ubicacion?.latitude ?? emp?.lat;
  const lng = emp?.ubicacion?.longitude ?? emp?.lng;
  const radio = Number(emp?.radioholgura ?? emp?.radioMetros ?? 100);
  return { lat, lng, radio };
}

function estaDemoVencida(emp) {
  if (!emp || emp.usoIndefinido !== false || !emp.fechaFinDemo) return false;
  const fin = emp.fechaFinDemo.toDate ? emp.fechaFinDemo.toDate() : new Date(emp.fechaFinDemo);
  return !Number.isNaN(fin.getTime()) && Date.now() > fin.getTime();
}

function distanciaMetros(lat1, lon1, lat2, lon2) {
  const R = 6371000;
  const toRad = (d) => (d * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLon = toRad(lon2 - lon1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) ** 2;
  return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

function obtenerGPS() {
  return new Promise((resolve, reject) => {
    if (!navigator.geolocation) {
      reject(new Error("Geolocalización no soportada en este dispositivo."));
      return;
    }
    navigator.geolocation.getCurrentPosition(
      (p) => resolve(p.coords),
      () => reject(new Error("Debes autorizar el GPS para registrar asistencia.")),
      { enableHighAccuracy: true, timeout: 15000, maximumAge: 0 }
    );
  });
}

// ==================== MAPA LEAFLET ====================
function renderMapaEmpresa(lat, lng, radio) {
  const mapEl = $("mapa-empresa");
  if (!mapEl || typeof L === "undefined") return;

  const latNum = Number.isFinite(Number(lat)) ? Number(lat) : 10.4806;
  const lngNum = Number.isFinite(Number(lng)) ? Number(lng) : -66.9036;
  const radioNum = Number(radio) || 100;

  if (!mapaEmpresa) {
    mapaEmpresa = L.map("mapa-empresa").setView([latNum, lngNum], 16);
    L.tileLayer("https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png", {
      maxZoom: 19,
      attribution: "&copy; OpenStreetMap"
    }).addTo(mapaEmpresa);

    marcadorEmpresa = L.marker([latNum, lngNum], { draggable: true }).addTo(mapaEmpresa);
    circuloGeocerca = L.circle([latNum, lngNum], { radius: radioNum }).addTo(mapaEmpresa);

    const syncCoords = (pos) => {
      $("empresa-latitud").value = pos.lat.toFixed(7);
      $("empresa-longitud").value = pos.lng.toFixed(7);
      circuloGeocerca?.setLatLng(pos);
    };

    marcadorEmpresa.on("dragend", (e) => syncCoords(e.target.getLatLng()));
    mapaEmpresa.on("click", (e) => {
      marcadorEmpresa.setLatLng(e.latlng);
      syncCoords(e.latlng);
    });
  } else {
    mapaEmpresa.setView([latNum, lngNum], 16);
    marcadorEmpresa?.setLatLng([latNum, lngNum]);
    circuloGeocerca?.setLatLng([latNum, lngNum]).setRadius(radioNum);
  }

  setTimeout(() => mapaEmpresa?.invalidateSize(), 200);
}

$("empresa-latitud")?.addEventListener("change", () => {
  renderMapaEmpresa($("empresa-latitud").value, $("empresa-longitud").value, $("empresa-radio").value);
});
$("empresa-longitud")?.addEventListener("change", () => {
  renderMapaEmpresa($("empresa-latitud").value, $("empresa-longitud").value, $("empresa-radio").value);
});
$("empresa-radio")?.addEventListener("change", () => {
  renderMapaEmpresa($("empresa-latitud").value, $("empresa-longitud").value, $("empresa-radio").value);
});

// ==================== LOGIN Y NAVEGACIÓN ====================
$("btn-ojo")?.addEventListener("click", () => {
  const input = $("password");
  if (!input) return;
  const mostrar = input.type === "password";
  input.type = mostrar ? "text" : "password";
  $("btn-ojo").textContent = mostrar ? "🙈" : "👁️";
});

function mostrarPantalla(id) {
  ["pantalla-login", "pantalla-usuario", "pantalla-admin"].forEach((pid) => {
    $(pid)?.classList.toggle("activa", pid === id);
  });
  $("main-container")?.classList.toggle("login-container", id === "pantalla-login");
}

function activarSeccionAdmin(secId) {
  document.querySelectorAll(".seccion-admin").forEach((s) => s.classList.remove("activa"));
  document.querySelectorAll(".nav-tab").forEach((t) => t.classList.remove("activa"));
  $(secId)?.classList.add("activa");
  document.querySelector(`.nav-tab[data-sec="${secId}"]`)?.classList.add("activa");

  if (secId === "sec-empresa") {
    const { lat, lng, radio } = getEmpresaCoords(currentEmpresa);
    renderMapaEmpresa(lat, lng, radio);
  } else if (secId === "sec-turnos") {
    cargarTurnos();
  } else if (secId === "sec-asistencias") {
    cargarAsistencias();
  } else if (secId === "sec-empleados") {
    cargarEmpleados();
  } else if (secId === "sec-empresas-saas") {
    cargarEmpresasSaaS();
  }
}

document.querySelectorAll(".nav-tab").forEach((tab) => {
  tab.addEventListener("click", () => activarSeccionAdmin(tab.dataset.sec));
});

async function abrirSesion(profile, authUser = null) {
  const empSnap = await getDoc(doc(db, "empresas", profile.empresaId));
  currentEmpresa = empSnap.exists()
    ? empSnap.data()
    : { nombre: "Control de Asistencia", radioholgura: 100, usoIndefinido: true };

  const esSuperAdmin = Boolean(authUser && profile.rol === "superadmin");
  if (!esSuperAdmin && estaDemoVencida(currentEmpresa)) {
    sessionStorage.removeItem(SESSION_KEY);
    if (authUser) await signOut(auth);
    $("msg-login").textContent = "El período demo de esta empresa ha finalizado.";
    return;
  }

  currentProfile = profile;
  currentUser = authUser || { uid: profile.uid || profile.id || `cedula_${profile.cedula}` };

  const { lat, lng, radio } = getEmpresaCoords(currentEmpresa);
  const tipos = Array.isArray(currentEmpresa.tiposEmpleado)
    ? currentEmpresa.tiposEmpleado
    : ["admin", "usuario", "supervisor"];

  if (currentEmpresa.nombre) $("login-titulo").textContent = `🏢 ${currentEmpresa.nombre}`;
  if (currentEmpresa.direccion) $("login-direccion").textContent = currentEmpresa.direccion;

  const esAdmin = profile.rol === "admin" || esSuperAdmin;
  document
    .querySelectorAll(".superadmin-only")
    .forEach((el) => el.classList.toggle("hidden", !esSuperAdmin));

  if (esAdmin) {
    $("nombre-admin").textContent = profile.nombre || profile.cedula || authUser?.email || "Admin";
    $("empresa-nombre").value = currentEmpresa.nombre || "";
    $("empresa-direccion").value = currentEmpresa.direccion || "";
    $("empresa-slogan").value = currentEmpresa.slogan || "";
    $("empresa-latitud").value = lat ?? "";
    $("empresa-longitud").value = lng ?? "";
    $("empresa-radio").value = radio;
    $("empresa-tipos").value = tipos.join(", ");
    mostrarPantalla("pantalla-admin");
    activarSeccionAdmin("sec-empleados");
    await cargarTurnosEnSelects();
  } else {
    $("nombre-user").textContent = profile.nombre || profile.cedula || "Empleado";
    $("user-slogan").textContent = currentEmpresa.slogan ? `"${currentEmpresa.slogan}"` : "";
    mostrarPantalla("pantalla-usuario");
    await cargarMiRegistroHoy();
  }
}

$("btn-login")?.addEventListener("click", async () => {
  const usuario = ($("usuario")?.value || "").trim();
  const password = $("password")?.value || "";
  const msg = $("msg-login");
  msg.textContent = "";

  if (!usuario || !password) {
    msg.textContent = "Completa usuario y contraseña.";
    return;
  }

  $("btn-login").disabled = true;
  try {
    if (usuario.includes("@")) {
      await signInWithEmailAndPassword(auth, usuario.toLowerCase(), password);
      return;
    }

    const cedula = normalizarCedula(usuario);
    const q = query(collection(db, "empleados"), where("cedula", "==", cedula), limit(1));
    const snap = await getDocs(q);
    if (snap.empty) {
      msg.textContent = "Credenciales inválidas.";
      return;
    }

    const d = snap.docs[0];
    const profile = { id: d.id, ...d.data() };
    if (profile.activo === false) {
      msg.textContent = "Usuario inactivo.";
      return;
    }
    if (profile.clave && profile.clave !== password) {
      msg.textContent = "Credenciales inválidas.";
      return;
    }

    sessionStorage.setItem(SESSION_KEY, JSON.stringify({ cedula: profile.cedula }));
    await abrirSesion(profile, null);
  } catch (err) {
    msg.textContent = "No se pudo iniciar sesión.";
  } finally {
    $("btn-login").disabled = false;
  }
});

$("password")?.addEventListener("keypress", (e) => {
  if (e.key === "Enter") $("btn-login")?.click();
});

document.querySelectorAll("[data-logout]").forEach((btn) => {
  btn.addEventListener("click", async () => {
    cerrarCamara();
    sessionStorage.removeItem(SESSION_KEY);
    localStorage.removeItem(SESSION_KEY);
    currentUser = null;
    currentProfile = null;
    currentEmpresa = null;
    if ($("usuario")) $("usuario").value = "";
    if ($("password")) $("password").value = "";
    if (auth.currentUser) await signOut(auth);
    mostrarPantalla("pantalla-login");
  });
});

// ==================== CÁMARA + LIVENESS + 4 MARCAJES ====================
function setCheck(id, ok, text) {
  const el = $(id);
  if (!el) return;
  el.className = ok ? "ok" : "fail";
  el.textContent = `${ok ? "✅" : "❌"} ${text}`;
}

function cerrarCamara() {
  stopLivenessLoop();
  streamCamara?.getTracks().forEach((t) => t.stop());
  streamCamara = null;
  if (fotoPreviewUrl) {
    URL.revokeObjectURL(fotoPreviewUrl);
    fotoPreviewUrl = null;
  }
  fotoBlobPendiente = null;
  livenessOk = false;
}

async function abrirModalCamara() {
  cerrarCamara();
  $("msg-camara").textContent = "";
  $("foto-preview").classList.add("hidden");
  $("btns-confirmar").classList.add("hidden");
  document.querySelector(".camara-stage")?.classList.remove("hidden");
  $("liveness-panel")?.classList.remove("hidden");
  $("btn-capturar").classList.remove("hidden");
  $("btn-capturar").disabled = true;
  $("btn-confirmar-foto").disabled = true;

  setCheck("chk-rostro", false, "1 solo rostro");
  setCheck("chk-tamano", false, "Tamaño encuadre");
  setCheck("chk-centrado", false, "Centrado y estable");
  setCheck("chk-parpadeo", false, "Parpadeo en vivo");
  $("liveness-estado").textContent = "⏳ Iniciando cámara y validación facial...";

  streamCamara = await navigator.mediaDevices.getUserMedia({
    video: { facingMode: "user" },
    audio: false
  });
  const video = $("video");
  video.srcObject = streamCamara;
  await video.play();
  $("modal-camara").style.display = "block";

  startLivenessLoop({
    video,
    canvas: $("overlay-facial"),
    onStatus: (msg) => {
      $("liveness-estado").textContent = msg;
      if (msg.toLowerCase().includes("rostro")) setCheck("chk-rostro", true, "1 solo rostro");
      if (msg.toLowerCase().includes("parpadeo") || msg.toLowerCase().includes("valid")) {
        setCheck("chk-parpadeo", true, "Parpadeo OK");
        setCheck("chk-tamano", true, "Encuadre OK");
        setCheck("chk-centrado", true, "Centrado y estable");
      }
    },
    onVerified: (ok) => {
      livenessOk = Boolean(ok);
      setCheck("chk-rostro", livenessOk, "1 solo rostro");
      setCheck("chk-tamano", livenessOk, "Encuadre OK");
      setCheck("chk-centrado", livenessOk, "Centrado y estable");
      setCheck("chk-parpadeo", livenessOk, "Parpadeo OK");
      $("btn-capturar").disabled = !livenessOk;
    }
  });
}

$("btn-capturar")?.addEventListener("click", async () => {
  if (!livenessOk) {
    $("msg-camara").textContent = "Completa la prueba de vida antes de capturar.";
    return;
  }
  fotoBlobPendiente = await captureCompressedPhoto($("video"), 0.75);
  fotoPreviewUrl = URL.createObjectURL(fotoBlobPendiente);
  $("foto-preview").src = fotoPreviewUrl;
  $("foto-preview").classList.remove("hidden");
  document.querySelector(".camara-stage")?.classList.add("hidden");
  $("liveness-panel")?.classList.add("hidden");
  $("btn-capturar").classList.add("hidden");
  $("btns-confirmar").classList.remove("hidden");
  $("btn-confirmar-foto").disabled = false;
});

$("btn-retomar-foto")?.addEventListener("click", abrirModalCamara);
$("btn-cancelar-foto")?.addEventListener("click", () => {
  cerrarCamara();
  $("modal-camara").style.display = "none";
});

$("btn-confirmar-foto")?.addEventListener("click", async () => {
  if (!fotoBlobPendiente) return;
  const blob = fotoBlobPendiente;
  $("modal-camara").style.display = "none";
  await guardarMarcajeFirestore(tipoRegistroActual, coordsGPSActual, blob);
  cerrarCamara();
});

async function guardarMarcajeFirestore(tipo, coords, fotoBlob) {
  const msg = $("msg-user");
  msg.textContent = "⏳ Guardando marcaje...";
  msg.style.color = "#007bff";

  const { lat, lng, radio } = getEmpresaCoords(currentEmpresa);
  const dist =
    lat != null && lng != null
      ? Math.round(distanciaMetros(coords.latitude, coords.longitude, lat, lng))
      : 0;

  const fecha = fechaCaracas();
  let fotoUrl = "";
  if (fotoBlob) {
    const storageRef = ref(
      storage,
      `asistencias/${currentProfile.empresaId}/${fecha}/${currentUser.uid}_${tipo}_${Date.now()}.jpg`
    );
    await uploadBytes(storageRef, fotoBlob);
    fotoUrl = await getDownloadURL(storageRef);
  }

  const campoMap = {
    entrada: { ts: "entrada", foto: "fotoEntradaUrl", estado: "abierta" },
    "comida-in": { ts: "comidaIn", foto: null, estado: "comida" },
    "comida-out": { ts: "comidaOut", foto: null, estado: "abierta" },
    salida: { ts: "salida", foto: "fotoSalidaUrl", estado: "cerrada" }
  };
  const cfg = campoMap[tipo] || campoMap.entrada;

  const payload = {
    empresaId: currentProfile.empresaId,
    uid: currentUser.uid,
    cedula: currentProfile.cedula || "",
    nombre: currentProfile.nombre || "",
    tipo,
    fecha,
    livenessOk: tipo === "entrada" || tipo === "salida",
    gps: { lat: coords.latitude, lng: coords.longitude, distanciaM: dist },
    [cfg.ts]: serverTimestamp(),
    estado: cfg.estado
  };
  if (cfg.foto && fotoUrl) payload[cfg.foto] = fotoUrl;

  await addDoc(collection(db, "asistencias"), payload);
  msg.textContent = `✅ Marcaje (${tipo}) guardado.`;
  msg.style.color = "#28a745";
  await cargarMiRegistroHoy();
}

document.querySelectorAll("[data-tipo]").forEach((btn) => {
  btn.addEventListener("click", async () => {
    const tipo = btn.dataset.tipo;
    const msg = $("msg-user");
    msg.textContent = "📍 Obteniendo GPS...";
    msg.style.color = "#007bff";

    try {
      const coords = await obtenerGPS();
      const { lat, lng, radio } = getEmpresaCoords(currentEmpresa);
      if (lat != null && lng != null) {
        const dist = distanciaMetros(coords.latitude, coords.longitude, lat, lng);
        if (dist > radio) {
          msg.textContent = `❌ Fuera de geocerca (${Math.round(dist)} m / máx ${radio} m).`;
          msg.style.color = "#dc3545";
          return;
        }
      }

      tipoRegistroActual = tipo;
      coordsGPSActual = coords;

      if (tipo === "entrada" || tipo === "salida") {
        await abrirModalCamara();
      } else {
        await guardarMarcajeFirestore(tipo, coords, null);
      }
    } catch (err) {
      msg.textContent = `❌ ${err.message || "Error al validar GPS/cámara."}`;
      msg.style.color = "#dc3545";
    }
  });
});

// ==================== CONSULTAS Y MANTENIMIENTO ====================
async function cargarMiRegistroHoy() {
  const cont = $("mi-registro-hoy");
  if (!cont || !currentProfile) return;
  const hoy = fechaCaracas();
  const q = query(
    collection(db, "asistencias"),
    where("empresaId", "==", currentProfile.empresaId),
    where("fecha", "==", hoy)
  );
  const snap = await getDocs(q);
  const mios = snap.docs
    .map((d) => d.data())
    .filter((r) => (currentProfile.cedula ? r.cedula === currentProfile.cedula : r.uid === currentUser.uid));

  if (!mios.length) {
    cont.innerHTML = `<p class="loading">No has registrado asistencia hoy (${escHtml(hoy)}).</p>`;
    return;
  }

  const pick = (campo) => {
    const item = [...mios].reverse().find((r) => r[campo]);
    return item ? formatHora(item[campo]) : "-";
  };

  cont.innerHTML = `<table><tbody>
    <tr><td><strong>Entrada:</strong></td><td>${pick("entrada")}</td></tr>
    <tr><td><strong>Comida In:</strong></td><td>${pick("comidaIn")}</td></tr>
    <tr><td><strong>Comida Out:</strong></td><td>${pick("comidaOut")}</td></tr>
    <tr><td><strong>Salida:</strong></td><td>${pick("salida")}</td></tr>
  </tbody></table>`;
}

async function cargarTurnosEnSelects() {
  const snap = await getDocs(
    query(collection(db, "turnos"), where("empresaId", "==", currentProfile.empresaId))
  );
  turnosCache = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
  const sel = $("emp-turnoId");
  if (!sel) return;
  sel.innerHTML = '<option value="">-- Sin turno --</option>';
  turnosCache.forEach((t) => sel.add(new Option(`${t.nombre} (${t.horaEntrada}-${t.horaSalida})`, t.id)));
}

$("btn-crear-turno")?.addEventListener("click", async () => {
  const nombre = ($("turno-nombre")?.value || "").trim();
  if (!nombre) return;
  await addDoc(collection(db, "turnos"), {
    empresaId: currentProfile.empresaId,
    nombre,
    horaEntrada: $("turno-entrada").value || "08:00",
    horaSalida: $("turno-salida").value || "17:00",
    toleranciaMinutos: Number($("turno-tolerancia").value || 15),
    createdAt: serverTimestamp()
  });
  $("msg-turno").textContent = "✅ Turno guardado.";
  await cargarTurnos();
  await cargarTurnosEnSelects();
});

async function cargarTurnos() {
  const wrap = $("tabla-turnos");
  if (!wrap || !currentProfile) return;
  const snap = await getDocs(
    query(collection(db, "turnos"), where("empresaId", "==", currentProfile.empresaId))
  );
  const rows = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
  wrap.innerHTML = `<table><thead><tr><th>Nombre</th><th>Entrada</th><th>Salida</th><th>Acción</th></tr></thead><tbody>${rows
    .map(
      (t) =>
        `<tr><td>${escHtml(t.nombre)}</td><td>${escHtml(t.horaEntrada)}</td><td>${escHtml(t.horaSalida)}</td><td><button type="button" class="btn-small btn-danger del-turno" data-id="${t.id}">🗑️</button></td></tr>`
    )
    .join("")}</tbody></table>`;
  wrap.querySelectorAll(".del-turno").forEach((b) => {
    b.addEventListener("click", async () => {
      await deleteDoc(doc(db, "turnos", b.dataset.id));
      await cargarTurnos();
      await cargarTurnosEnSelects();
    });
  });
}

$("btn-crear-empleado")?.addEventListener("click", async () => {
  const cedula = normalizarCedula($("emp-cedula")?.value);
  const nombre = ($("emp-nombre")?.value || "").trim();
  if (!cedula || !nombre) {
    $("msg-crear").textContent = "❌ Cédula y nombre son obligatorios.";
    return;
  }
  const empId = `${currentProfile.empresaId}_${cedula}`;
  await setDoc(doc(db, "empleados", empId), {
    empresaId: currentProfile.empresaId,
    usuario: ($("emp-usuario")?.value || cedula).trim(),
    clave: $("emp-password")?.value || "",
    nombre,
    cedula,
    area: ($("emp-area")?.value || "").trim(),
    cargo: ($("emp-cargo")?.value || "").trim(),
    rol: $("emp-perfil")?.value || "usuario",
    turnoId: $("emp-turnoId")?.value || "",
    activo: true,
    createdAt: serverTimestamp()
  });
  $("msg-crear").textContent = "✅ Empleado guardado.";
  await cargarEmpleados();
});

$("btn-cargar-empleados")?.addEventListener("click", cargarEmpleados);

async function cargarEmpleados() {
  const wrap = $("tabla-empleados");
  if (!wrap || !currentProfile) return;
  const snap = await getDocs(
    query(collection(db, "empleados"), where("empresaId", "==", currentProfile.empresaId))
  );
  const emps = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
  wrap.innerHTML = `<table><thead><tr><th>Cédula</th><th>Nombre</th><th>Área/Cargo</th><th>Rol</th></tr></thead><tbody>${emps
    .map(
      (e) =>
        `<tr><td>${escHtml(e.cedula || "-")}</td><td>${escHtml(e.nombre || "-")}</td><td>${escHtml(e.area || "")} / ${escHtml(e.cargo || "")}</td><td>${escHtml(e.rol || "usuario")}</td></tr>`
    )
    .join("")}</tbody></table>`;
}

$("btn-cargar-asistencias")?.addEventListener("click", cargarAsistencias);
$("btn-filtrar-asistencias")?.addEventListener("click", renderAsistencias);

async function cargarAsistencias() {
  const snap = await getDocs(
    query(collection(db, "asistencias"), where("empresaId", "==", currentProfile.empresaId))
  );
  registrosCache = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
  const sel = $("filtro-trabajador");
  if (sel) {
    const actual = sel.value;
    sel.innerHTML = '<option value="todos">Todos los trabajadores</option>';
    [...new Set(registrosCache.map((r) => r.cedula || r.nombre).filter(Boolean))].forEach((v) =>
      sel.add(new Option(v, v))
    );
    sel.value = actual || "todos";
  }
  renderAsistencias();
}

function getRegistrosFiltrados() {
  const trab = $("filtro-trabajador")?.value || "todos";
  const desde = $("filtro-desde")?.value || "";
  const hasta = $("filtro-hasta")?.value || "";
  return registrosCache.filter((r) => {
    if (trab !== "todos" && (r.cedula || r.nombre) !== trab) return false;
    if (desde && r.fecha < desde) return false;
    if (hasta && r.fecha > hasta) return false;
    return true;
  });
}

function renderAsistencias() {
  const wrap = $("tabla-asistencias");
  if (!wrap) return;
  const rows = getRegistrosFiltrados();
  wrap.innerHTML = `<table><thead><tr><th>Fecha</th><th>Cédula</th><th>Nombre</th><th>Tipo</th><th>Hora</th><th>Dist.</th></tr></thead><tbody>${rows
    .map(
      (r) =>
        `<tr><td>${escHtml(r.fecha || "-")}</td><td>${escHtml(r.cedula || "-")}</td><td>${escHtml(r.nombre || "-")}</td><td>${escHtml(r.tipo || "-")}</td><td>${formatHora(r.entrada || r.salida || r.comidaIn || r.comidaOut)}</td><td>${escHtml(r.gps?.distanciaM ?? "-")} m</td></tr>`
    )
    .join("")}</tbody></table>`;
}

$("btn-export-csv")?.addEventListener("click", () => {
  const rows = getRegistrosFiltrados();
  const filas = [["Fecha", "Cedula", "Nombre", "Tipo", "Distancia_m"]].concat(
    rows.map((r) => [r.fecha, r.cedula, r.nombre, r.tipo, r.gps?.distanciaM ?? ""])
  );
  const csv = filas.map((f) => f.map((v) => `"${String(v ?? "").replace(/"/g, '""')}"`).join(";")).join("\r\n");
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob(["\uFEFF" + csv], { type: "text/csv;charset=utf-8;" }));
  a.download = `asistencias_${fechaCaracas()}.csv`;
  a.click();
});

$("btn-print-asistencias")?.addEventListener("click", () => window.print());

$("btn-guardar-empresa")?.addEventListener("click", async () => {
  const lat = Number($("empresa-latitud").value);
  const lng = Number($("empresa-longitud").value);
  const radio = Number($("empresa-radio").value || 100);
  const updates = {
    nombre: ($("empresa-nombre").value || "").trim(),
    direccion: ($("empresa-direccion").value || "").trim(),
    slogan: ($("empresa-slogan").value || "").trim(),
    ubicacion: new GeoPoint(lat, lng),
    radioholgura: radio,
    tiposEmpleado: ($("empresa-tipos").value || "")
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean)
  };
  await updateDoc(doc(db, "empresas", currentProfile.empresaId), updates);
  currentEmpresa = { ...currentEmpresa, ...updates };
  renderMapaEmpresa(lat, lng, radio);
  $("msg-empresa").textContent = "✅ Datos de empresa y geocerca guardados.";
});

// ==================== ARRANQUE ====================
localStorage.removeItem(SESSION_KEY);
initSuperAdminPanel();

onAuthStateChanged(auth, async (user) => {
  if (user) {
    const empSnap = await getDoc(doc(db, "empleados", user.uid));
    const profile = empSnap.exists()
      ? { id: empSnap.id, ...empSnap.data() }
      : { id: user.uid, empresaId: "demo-1", nombre: user.email, cedula: "-", rol: "superadmin" };
    await abrirSesion(profile, user);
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
        await abrirSesion({ id: d.id, ...d.data() }, null);
        return;
      }
    } catch (_) {
      sessionStorage.removeItem(SESSION_KEY);
    }
  }

  mostrarPantalla("pantalla-login");
});