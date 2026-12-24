import {
  signInWithEmailAndPassword,
  signOut,
  onAuthStateChanged,
  setPersistence,
  browserSessionPersistence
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
const APP_URL = "https://asistencia-saas-omega.vercel.app";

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
let empleadosCache = [];
let mapaEmpresa = null;
let marcadorEmpresa = null;
let circuloGeocerca = null;
let deferredInstallPrompt = null;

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

function normalizarRol(rol) {
  if (Array.isArray(rol)) {
    return String(rol[0] || "usuario").toLowerCase().trim();
  }
  return String(rol || "usuario").toLowerCase().trim();
}

function esDispositivoMovil() {
  const ua = navigator.userAgent || "";
  const porUA = /Android|iPhone|iPad|iPod|Mobile|webOS|BlackBerry|IEMobile|Opera Mini/i.test(ua);
  const porIPadOS = navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1;
  const porViewport = window.matchMedia?.("(pointer: coarse)").matches && window.innerWidth <= 900;
  return porUA || porIPadOS || porViewport;
}

function aplicarRestriccionDispositivoUsuario() {
  const esMovil = esDispositivoMovil();
  const tiposPermitidos = esMovil ? new Set(["entrada", "salida"]) : null;

  document.querySelectorAll("#pantalla-usuario [data-tipo]").forEach((btn) => {
    const tipo = btn.dataset.tipo;
    const permitido = !tiposPermitidos || tiposPermitidos.has(tipo);
    btn.classList.toggle("hidden", !permitido);
    btn.disabled = !permitido;
  });

  const aviso = $("aviso-dispositivo-marcaje");
  if (aviso) {
    aviso.textContent = esMovil
      ? "Modo celular: solo se permiten registros de entrada y salida."
      : "";
  }
}

function esIOS() {
  return /iPhone|iPad|iPod/i.test(navigator.userAgent || "") ||
    (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
}

function estaInstaladaPWA() {
  return window.matchMedia?.("(display-mode: standalone)").matches ||
    window.navigator.standalone === true;
}

function renderBloqueInstalacion() {
  const cont = $("bloque-instalacion-o-slogan");
  if (!cont) return;

  if (estaInstaladaPWA()) {
    cont.innerHTML = "";
    return;
  }

  const nombreEmpresa = (currentEmpresa?.nombre || "").trim();
  const tituloApp = nombreEmpresa
    ? `Control de Asistencia ${nombreEmpresa}`
    : "Control de Asistencia";

  if (deferredInstallPrompt) {
    cont.innerHTML = `
      <button type="button" id="btn-instalar-pwa" class="btn-info" style="width:100%;margin-bottom:12px;">
        📲 Instalar App: ${escHtml(tituloApp)}
      </button>`;

    $("btn-instalar-pwa")?.addEventListener("click", async () => {
      if (!deferredInstallPrompt) return;
      deferredInstallPrompt.prompt();
      const { outcome } = await deferredInstallPrompt.userChoice;
      if (outcome === "accepted") {
        cont.innerHTML = "";
      }
      deferredInstallPrompt = null;
    });
    return;
  }

  if (esIOS()) {
    cont.innerHTML = `
      <p class="help-text" style="text-align:center;color:#0d6efd;">
        📲 Para instalar <strong>${escHtml(tituloApp)}</strong>, toca <strong>Compartir</strong> y luego <strong>Agregar a inicio</strong>.
      </p>`;
  } else {
    cont.innerHTML = `
      <button type="button" id="btn-instalar-manual" class="btn-info" style="width:100%;margin-bottom:12px;">
        📲 Instalar App: ${escHtml(tituloApp)}
      </button>`;

    $("btn-instalar-manual")?.addEventListener("click", () => {
      alert(
        `Para instalar "${tituloApp}":\n\n` +
        `1. Toca el menú de 3 puntos (⋮) arriba a la derecha en Chrome.\n` +
        `2. Elige "Instalar aplicación" o "Agregar a la pantalla principal".`
      );
    });
  }
}

window.addEventListener("beforeinstallprompt", (e) => {
  e.preventDefault();
  deferredInstallPrompt = e;
  renderBloqueInstalacion();
});

window.addEventListener("appinstalled", () => {
  deferredInstallPrompt = null;
  const cont = $("bloque-instalacion-o-slogan");
  if (cont) cont.innerHTML = "";
});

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
  const rawLat = emp?.ubicacion?.latitude ?? emp?.lat;
  const rawLng = emp?.ubicacion?.longitude ?? emp?.lng;
  const lat = Number(rawLat);
  const lng = Number(rawLng);
  const validas =
    rawLat !== undefined &&
    rawLat !== null &&
    rawLat !== "" &&
    rawLng !== undefined &&
    rawLng !== null &&
    rawLng !== "" &&
    Number.isFinite(lat) &&
    Number.isFinite(lng) &&
    !(Math.abs(lat) < 0.01 && Math.abs(lng) < 0.01);

  const radio = Number(emp?.radioholgura ?? emp?.radioMetros ?? 100);
  return {
    lat: validas ? lat : null,
    lng: validas ? lng : null,
    radio: Number.isFinite(radio) && radio > 0 ? radio : 100
  };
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

  const latNum =
    Number.isFinite(Number(lat)) && Math.abs(Number(lat)) > 0.01 ? Number(lat) : 10.2138;
  const lngNum =
    Number.isFinite(Number(lng)) && Math.abs(Number(lng)) > 0.01 ? Number(lng) : -64.6328;
  const radioNum = Number.isFinite(Number(radio)) && Number(radio) > 0 ? Number(radio) : 100;

  if (!mapaEmpresa) {
    mapaEmpresa = L.map("mapa-empresa").setView([latNum, lngNum], 16);
    L.tileLayer("https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png", {
      maxZoom: 19,
      attribution: "&copy; OpenStreetMap"
    }).addTo(mapaEmpresa);

    marcadorEmpresa = L.marker([latNum, lngNum], { draggable: true }).addTo(mapaEmpresa);
    circuloGeocerca = L.circle([latNum, lngNum], { radius: radioNum }).addTo(mapaEmpresa);

    const syncCoords = (pos) => {
      if ($("empresa-latitud")) $("empresa-latitud").value = pos.lat.toFixed(7);
      if ($("empresa-longitud")) $("empresa-longitud").value = pos.lng.toFixed(7);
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

["empresa-latitud", "empresa-longitud", "empresa-radio"].forEach((id) => {
  $(id)?.addEventListener("change", () => {
    renderMapaEmpresa(
      $("empresa-latitud")?.value,
      $("empresa-longitud")?.value,
      $("empresa-radio")?.value
    );
  });
});

$("btn-mi-ubicacion-mapa")?.addEventListener("click", async () => {
  try {
    const coords = await obtenerGPS();
    const lat = Number(coords.latitude.toFixed(7));
    const lng = Number(coords.longitude.toFixed(7));
    if ($("empresa-latitud")) $("empresa-latitud").value = lat;
    if ($("empresa-longitud")) $("empresa-longitud").value = lng;
    renderMapaEmpresa(lat, lng, $("empresa-radio")?.value || 100);
  } catch (err) {
    alert(err.message || "No se pudo obtener tu ubicación.");
  }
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

function aplicarBrandingEmpresa(emp) {
  // El login SIEMPRE queda genérico como "Control de Asistencia"
  if ($("login-titulo")) $("login-titulo").textContent = "🕐 Control de Asistencia";
  if ($("login-direccion")) $("login-direccion").textContent = "";
  if ($("login-slogan")) $("login-slogan").textContent = "";

  const nombreEmp = (emp?.nombre || "").trim();
  const sloganEmp = (emp?.slogan || "").trim();
  const dirEmp = (emp?.direccion || "").trim();

  ["emp-header-nombre-user", "emp-header-nombre-admin"].forEach((id) => {
    if ($(id)) $(id).textContent = nombreEmp;
  });
  ["emp-header-slogan-user", "emp-header-slogan-admin"].forEach((id) => {
    if ($(id)) $(id).textContent = sloganEmp;
  });
  ["emp-footer-dir-user", "emp-footer-dir-admin"].forEach((id) => {
    if ($(id)) $(id).textContent = dirEmp ? `📍 ${dirEmp}` : "";
  });
}

async function abrirSesion(profile, authUser = null) {
  const rol = normalizarRol(profile?.rol);
  const esSuperAdmin = Boolean(authUser && rol === "superadmin");
  const empresaId = typeof profile?.empresaId === "string" ? profile.empresaId.trim() : "";

  currentEmpresa = {
    nombre: "Control de Asistencia",
    radioholgura: 100,
    usoIndefinido: true
  };

  if (empresaId) {
    try {
      const empSnap = await getDoc(doc(db, "empresas", empresaId));
      if (empSnap.exists()) {
        currentEmpresa = { id: empSnap.id, ...empSnap.data() };
      }
    } catch (err) {
      console.warn("No se pudo cargar la empresa:", err);
    }
  }

  if (!esSuperAdmin && estaDemoVencida(currentEmpresa)) {
    sessionStorage.removeItem(SESSION_KEY);
    if (authUser) await signOut(auth);
    if ($("msg-login")) $("msg-login").textContent = "El período demo de esta empresa ha finalizado.";
    mostrarPantalla("pantalla-login");
    return;
  }

  currentProfile = {
    ...profile,
    empresaId,
    rol
  };
  currentUser = authUser || {
    uid: profile.uid || profile.id || `cedula_${normalizarCedula(profile.cedula)}`
  };

  const { lat, lng, radio } = getEmpresaCoords(currentEmpresa);
  aplicarBrandingEmpresa(currentEmpresa);

  const esMovil = esDispositivoMovil();
  const esAdmin = (rol === "admin" || esSuperAdmin) && !esMovil;
  document
    .querySelectorAll(".superadmin-only")
    .forEach((el) => el.classList.toggle("hidden", !esSuperAdmin));
  document
    .querySelectorAll(".tenant-only")
    .forEach((el) => el.classList.toggle("hidden", esSuperAdmin));

  if (esAdmin) {
    if ($("nombre-admin")) {
      $("nombre-admin").textContent =
        profile.nombre || profile.cedula || authUser?.email || "Admin";
    }
    if ($("empresa-nombre")) $("empresa-nombre").value = currentEmpresa.nombre || "";
    if ($("empresa-direccion")) $("empresa-direccion").value = currentEmpresa.direccion || "";
    if ($("empresa-slogan")) $("empresa-slogan").value = currentEmpresa.slogan || "";
    if ($("empresa-latitud")) $("empresa-latitud").value = lat ?? "";
    if ($("empresa-longitud")) $("empresa-longitud").value = lng ?? "";
    if ($("empresa-radio")) $("empresa-radio").value = radio;

    mostrarPantalla("pantalla-admin");
    if (esSuperAdmin) {
      activarSeccionAdmin("sec-empresas-saas");
    } else {
      activarSeccionAdmin("sec-empleados");
      if (empresaId) await cargarTurnosEnSelects();
    }
  } else {
    if ($("nombre-user")) {
      $("nombre-user").textContent = profile.nombre || profile.cedula || "Empleado";
    }
    if ($("user-slogan")) {
      $("user-slogan").textContent = currentEmpresa.slogan ? `"${currentEmpresa.slogan}"` : "";
    }
    mostrarPantalla("pantalla-usuario");
    aplicarRestriccionDispositivoUsuario();
    renderBloqueInstalacion();
    if (empresaId) await cargarMiRegistroHoy();
  }
}

$("btn-login")?.addEventListener("click", async () => {
  const usuario = ($("usuario")?.value || "").trim();
  const password = $("password")?.value || "";
  const msg = $("msg-login");
  if (msg) msg.textContent = "";

  if (!usuario || !password) {
    if (msg) msg.textContent = "Completa usuario y contraseña.";
    return;
  }

  if ($("btn-login")) $("btn-login").disabled = true;
  try {
    if (usuario.includes("@")) {
      await setPersistence(auth, browserSessionPersistence);
      await signInWithEmailAndPassword(auth, usuario.toLowerCase(), password);
      return;
    }

    const cedula = normalizarCedula(usuario);
    const q = query(collection(db, "empleados"), where("cedula", "==", cedula), limit(1));
    const snap = await getDocs(q);
    if (snap.empty) {
      if (msg) msg.textContent = "Credenciales inválidas.";
      return;
    }

    const d = snap.docs[0];
    const profile = { id: d.id, ...d.data() };
    if (profile.activo === false) {
      if (msg) msg.textContent = "Usuario inactivo.";
      return;
    }
    if (profile.clave && profile.clave !== password) {
      if (msg) msg.textContent = "Credenciales inválidas.";
      return;
    }

    sessionStorage.setItem(SESSION_KEY, JSON.stringify({ cedula: profile.cedula }));
    await abrirSesion(profile, null);
  } catch (err) {
    console.error("Error de login:", err);
    if (msg) msg.textContent = "No se pudo iniciar sesión.";
  } finally {
    if ($("btn-login")) $("btn-login").disabled = false;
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
    aplicarBrandingEmpresa(null);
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
  if ($("msg-camara")) $("msg-camara").textContent = "";
  $("foto-preview")?.classList.add("hidden");
  $("btns-confirmar")?.classList.add("hidden");
  document.querySelector(".camara-stage")?.classList.remove("hidden");
  $("liveness-panel")?.classList.remove("hidden");
  $("btn-capturar")?.classList.remove("hidden");
  if ($("btn-capturar")) $("btn-capturar").disabled = true;
  if ($("btn-confirmar-foto")) $("btn-confirmar-foto").disabled = true;

  setCheck("chk-rostro", false, "1 solo rostro");
  setCheck("chk-tamano", false, "Tamaño encuadre");
  setCheck("chk-centrado", false, "Centrado y estable");
  setCheck("chk-parpadeo", false, "Parpadeo en vivo");
  if ($("liveness-estado")) $("liveness-estado").textContent = "⏳ Iniciando cámara y validación facial...";

  streamCamara = await navigator.mediaDevices.getUserMedia({
    video: { facingMode: "user" },
    audio: false
  });
  const video = $("video");
  video.srcObject = streamCamara;
  await video.play();
  if ($("modal-camara")) $("modal-camara").style.display = "block";

  startLivenessLoop({
    video,
    canvas: $("overlay-facial"),
    onStatus: (msg) => {
      if ($("liveness-estado")) $("liveness-estado").textContent = msg;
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
      if ($("btn-capturar")) $("btn-capturar").disabled = !livenessOk;
    }
  });
}

$("btn-capturar")?.addEventListener("click", async () => {
  if (!livenessOk) {
    if ($("msg-camara")) $("msg-camara").textContent = "Completa la prueba de vida antes de capturar.";
    return;
  }
  fotoBlobPendiente = await captureCompressedPhoto($("video"), 0.75);
  fotoPreviewUrl = URL.createObjectURL(fotoBlobPendiente);
  if ($("foto-preview")) {
    $("foto-preview").src = fotoPreviewUrl;
    $("foto-preview").classList.remove("hidden");
  }
  document.querySelector(".camara-stage")?.classList.add("hidden");
  $("liveness-panel")?.classList.add("hidden");
  $("btn-capturar")?.classList.add("hidden");
  $("btns-confirmar")?.classList.remove("hidden");
  if ($("btn-confirmar-foto")) $("btn-confirmar-foto").disabled = false;
});

$("btn-retomar-foto")?.addEventListener("click", abrirModalCamara);
$("btn-cancelar-foto")?.addEventListener("click", () => {
  cerrarCamara();
  if ($("modal-camara")) $("modal-camara").style.display = "none";
});

$("btn-confirmar-foto")?.addEventListener("click", async () => {
  if (!fotoBlobPendiente) return;
  const blob = fotoBlobPendiente;
  if ($("modal-camara")) $("modal-camara").style.display = "none";
  await guardarMarcajeFirestore(tipoRegistroActual, coordsGPSActual, blob);
  cerrarCamara();
});

async function guardarMarcajeFirestore(tipo, coords, fotoBlob) {
  const msg = $("msg-user");
  if (esDispositivoMovil() && tipo !== "entrada" && tipo !== "salida") {
    if (msg) {
      msg.textContent = "❌ Desde celular solo se permiten entrada y salida.";
      msg.style.color = "#dc3545";
    }
    return;
  }

  if (msg) {
    msg.textContent = "⏳ Guardando marcaje...";
    msg.style.color = "#007bff";
  }

  if (!currentProfile?.empresaId) {
    if (msg) {
      msg.textContent = "❌ Usuario sin empresa asignada.";
      msg.style.color = "#dc3545";
    }
    return;
  }

  try {
    const { lat, lng } = getEmpresaCoords(currentEmpresa);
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
    if (msg) {
      msg.textContent = `✅ Marcaje (${tipo}) guardado.`;
      msg.style.color = "#28a745";
    }
    await cargarMiRegistroHoy();
  } catch (err) {
    console.error("Error guardando marcaje:", err);
    if (msg) {
      msg.textContent = `❌ Error al guardar: ${err.code || err.message}`;
      msg.style.color = "#dc3545";
    }
  }
}

document.querySelectorAll("[data-tipo]").forEach((btn) => {
  btn.addEventListener("click", async () => {
    const tipo = btn.dataset.tipo;
    const msg = $("msg-user");

    if (esDispositivoMovil() && tipo !== "entrada" && tipo !== "salida") {
      if (msg) {
        msg.textContent = "❌ Desde celular solo se permiten entrada y salida.";
        msg.style.color = "#dc3545";
      }
      return;
    }

    if (msg) {
      msg.textContent = "📍 Obteniendo GPS...";
      msg.style.color = "#007bff";
    }

    try {
      const coords = await obtenerGPS();
      const { lat, lng, radio } = getEmpresaCoords(currentEmpresa);
      if (lat != null && lng != null) {
        const dist = distanciaMetros(coords.latitude, coords.longitude, lat, lng);
        if (dist > radio) {
          if (msg) {
            msg.textContent = `❌ Fuera de geocerca (${Math.round(dist)} m / máx ${radio} m).`;
            msg.style.color = "#dc3545";
          }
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
      if (msg) {
        msg.textContent = `❌ ${err.message || "Error al validar GPS/cámara."}`;
        msg.style.color = "#dc3545";
      }
    }
  });
});

// ==================== CONSULTAS Y MANTENIMIENTO ====================
async function cargarMiRegistroHoy() {
  const cont = $("mi-registro-hoy");
  if (!cont || !currentProfile?.empresaId) return;
  const hoy = fechaCaracas();
  try {
    const q = query(
      collection(db, "asistencias"),
      where("empresaId", "==", currentProfile.empresaId),
      where("fecha", "==", hoy)
    );
    const snap = await getDocs(q);
    const mios = snap.docs
      .map((d) => d.data())
      .filter((r) =>
        currentProfile.cedula ? r.cedula === currentProfile.cedula : r.uid === currentUser.uid
      );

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
  } catch (err) {
    console.warn("Error cargando registro de hoy:", err);
  }
}

async function cargarTurnosEnSelects() {
  if (!currentProfile?.empresaId) return;
  try {
    const snap = await getDocs(
      query(collection(db, "turnos"), where("empresaId", "==", currentProfile.empresaId))
    );
    turnosCache = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
    const sel = $("emp-turnoId");
    if (!sel) return;
    sel.innerHTML = '<option value="">-- Sin turno --</option>';
    turnosCache.forEach((t) =>
      sel.add(new Option(`${t.nombre} (${t.horaEntrada}-${t.horaSalida})`, t.id))
    );
  } catch (err) {
    console.warn("Error cargando turnos en select:", err);
  }
}

$("btn-crear-turno")?.addEventListener("click", async () => {
  const nombre = ($("turno-nombre")?.value || "").trim();
  if (!nombre || !currentProfile?.empresaId) return;
  await addDoc(collection(db, "turnos"), {
    empresaId: currentProfile.empresaId,
    nombre,
    horaEntrada: $("turno-entrada")?.value || "08:00",
    horaSalida: $("turno-salida")?.value || "17:00",
    toleranciaMinutos: Number($("turno-tolerancia")?.value || 15),
    createdAt: serverTimestamp()
  });
  if ($("msg-turno")) $("msg-turno").textContent = "✅ Turno guardado.";
  await cargarTurnos();
  await cargarTurnosEnSelects();
});

async function cargarTurnos() {
  const wrap = $("tabla-turnos");
  if (!wrap || !currentProfile?.empresaId) return;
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

function abrirWhatsAppEmpleado({ nombre, cedula, clave, celular }) {
  const num = String(celular || "").replace(/\D/g, "");
  if (!num) {
    alert("Este empleado no tiene número de celular registrado.");
    return;
  }
  const texto =
    `Hola ${nombre || ""}, ya tienes acceso al Control de Asistencia.\n\n` +
    `🔗 Enlace: ${APP_URL}\n` +
    `🪪 Usuario (Cédula): ${cedula}\n` +
    `🔑 Contraseña: ${clave || "(la que te indicó el admin)"}\n\n` +
    `Ingresa desde tu celular para registrar tu jornada.`;
  window.open(`https://wa.me/${num}?text=${encodeURIComponent(texto)}`, "_blank");
}

$("btn-crear-empleado")?.addEventListener("click", async () => {
  const cedula = normalizarCedula($("emp-cedula")?.value);
  const nombre = ($("emp-nombre")?.value || "").trim();
  const celular = ($("emp-celular")?.value || "").trim();
  const tieneWhatsapp = Boolean($("emp-whatsapp")?.checked);

  if (!cedula || !nombre || !currentProfile?.empresaId) {
    if ($("msg-crear")) $("msg-crear").textContent = "❌ Cédula, nombre y empresa son obligatorios.";
    return;
  }

  const clave = $("emp-password")?.value || "";
  const empId = `${currentProfile.empresaId}_${cedula}`;
  await setDoc(
    doc(db, "empleados", empId),
    {
      empresaId: currentProfile.empresaId,
      usuario: ($("emp-usuario")?.value || cedula).trim(),
      ...(clave ? { clave } : {}),
      nombre,
      cedula,
      area: ($("emp-area")?.value || "").trim(),
      cargo: ($("emp-cargo")?.value || "").trim(),
      celular,
      tieneWhatsapp,
      rol: $("emp-perfil")?.value || "usuario",
      turnoId: $("emp-turnoId")?.value || "",
      activo: true,
      updatedAt: serverTimestamp()
    },
    { merge: true }
  );

  if ($("msg-crear")) $("msg-crear").textContent = "✅ Empleado guardado.";
  await cargarEmpleados();

  if (tieneWhatsapp && celular) {
    const enviar = confirm("Empleado guardado. ¿Deseas enviarle el enlace de la app por WhatsApp ahora?");
    if (enviar) abrirWhatsAppEmpleado({ nombre, cedula, clave, celular });
  }
});

$("btn-cargar-empleados")?.addEventListener("click", cargarEmpleados);

async function cargarEmpleados() {
  const wrap = $("tabla-empleados");
  if (!wrap || !currentProfile?.empresaId) return;
  const snap = await getDocs(
    query(collection(db, "empleados"), where("empresaId", "==", currentProfile.empresaId))
  );
  empleadosCache = snap.docs.map((d) => ({ id: d.id, ...d.data() }));

  wrap.innerHTML = `<table><thead><tr><th>Cédula</th><th>Nombre</th><th>Área/Cargo</th><th>Rol</th><th>Acciones</th></tr></thead><tbody>${empleadosCache
    .map(
      (e) =>
        `<tr>
          <td>${escHtml(e.cedula || "-")}</td>
          <td>${escHtml(e.nombre || "-")}</td>
          <td>${escHtml(e.area || "")} / ${escHtml(e.cargo || "")}</td>
          <td>${escHtml(normalizarRol(e.rol))}</td>
          <td style="display:flex;gap:6px;flex-wrap:wrap;">
            <button type="button" class="btn-small btn-warning edit-emp" data-id="${escHtml(e.id)}">✏️ Editar</button>
            ${
              e.tieneWhatsapp && e.celular
                ? `<button type="button" class="btn-small btn-success wa-emp" data-id="${escHtml(e.id)}">📲 WhatsApp</button>`
                : ""
            }
          </td>
        </tr>`
    )
    .join("")}</tbody></table>`;

  wrap.querySelectorAll(".edit-emp").forEach((btn) => {
    btn.addEventListener("click", () => {
      const e = empleadosCache.find((x) => x.id === btn.dataset.id);
      if (!e) return;
      if ($("emp-cedula")) $("emp-cedula").value = e.cedula || "";
      if ($("emp-usuario")) $("emp-usuario").value = e.usuario || e.cedula || "";
      if ($("emp-password")) $("emp-password").value = e.clave || "";
      if ($("emp-nombre")) $("emp-nombre").value = e.nombre || "";
      if ($("emp-area")) $("emp-area").value = e.area || "";
      if ($("emp-cargo")) $("emp-cargo").value = e.cargo || "";
      if ($("emp-celular")) $("emp-celular").value = e.celular || "";
      if ($("emp-whatsapp")) $("emp-whatsapp").checked = Boolean(e.tieneWhatsapp);
      if ($("emp-perfil")) $("emp-perfil").value = normalizarRol(e.rol);
      if ($("emp-turnoId")) $("emp-turnoId").value = e.turnoId || "";
      if ($("msg-crear")) {
        $("msg-crear").textContent = `Editando a ${e.nombre}. Modifica los datos y presiona Guardar.`;
      }
      window.scrollTo({ top: 0, behavior: "smooth" });
    });
  });

  wrap.querySelectorAll(".wa-emp").forEach((btn) => {
    btn.addEventListener("click", () => {
      const e = empleadosCache.find((x) => x.id === btn.dataset.id);
      if (!e) return;
      abrirWhatsAppEmpleado(e);
    });
  });
}

$("btn-cargar-asistencias")?.addEventListener("click", cargarAsistencias);
$("btn-filtrar-asistencias")?.addEventListener("click", renderAsistencias);

async function cargarAsistencias() {
  if (!currentProfile?.empresaId) return;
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
  const csv = filas
    .map((f) => f.map((v) => `"${String(v ?? "").replace(/"/g, '""')}"`).join(";"))
    .join("\r\n");
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob(["\uFEFF" + csv], { type: "text/csv;charset=utf-8;" }));
  a.download = `asistencias_${fechaCaracas()}.csv`;
  a.click();
});

$("btn-print-asistencias")?.addEventListener("click", () => window.print());

$("btn-guardar-empresa")?.addEventListener("click", async () => {
  if (!currentProfile?.empresaId) {
    if ($("msg-empresa")) $("msg-empresa").textContent = "❌ No hay empresa activa.";
    return;
  }
  const lat = Number($("empresa-latitud")?.value);
  const lng = Number($("empresa-longitud")?.value);
  const radio = Number($("empresa-radio")?.value || 100);
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) {
    if ($("msg-empresa")) $("msg-empresa").textContent = "❌ Latitud y longitud inválidas.";
    return;
  }
  const updates = {
    nombre: ($("empresa-nombre")?.value || "").trim(),
    direccion: ($("empresa-direccion")?.value || "").trim(),
    slogan: ($("empresa-slogan")?.value || "").trim(),
    ubicacion: new GeoPoint(lat, lng),
    radioholgura: radio
  };
  await updateDoc(doc(db, "empresas", currentProfile.empresaId), updates);
  currentEmpresa = { ...currentEmpresa, ...updates };
  aplicarBrandingEmpresa(currentEmpresa);
  renderMapaEmpresa(lat, lng, radio);
  if ($("msg-empresa")) $("msg-empresa").textContent = "✅ Datos de empresa y geocerca guardados.";
});

// ==================== ARRANQUE ====================
localStorage.removeItem(SESSION_KEY);
initSuperAdminPanel();

if ("serviceWorker" in navigator) {
  window.addEventListener("load", () => {
    navigator.serviceWorker.register("/sw.js").catch((err) => {
      console.warn("SW no registrado:", err);
    });
  });
}

onAuthStateChanged(auth, async (user) => {
  if (user) {
    let profile = {
      id: user.uid,
      empresaId: "",
      nombre: user.email,
      cedula: "-",
      rol: "superadmin"
    };
    try {
      const empSnap = await getDoc(doc(db, "empleados", user.uid));
      if (empSnap.exists()) {
        profile = { id: empSnap.id, ...empSnap.data() };
      }
    } catch (err) {
      console.warn("No se pudo leer perfil de empleado:", err);
    }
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