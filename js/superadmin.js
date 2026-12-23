import { initializeApp, getApps } from "https://www.gstatic.com/firebasejs/10.14.1/firebase-app.js";
import {
  getAuth,
  createUserWithEmailAndPassword,
  signOut as signOutSecondary
} from "https://www.gstatic.com/firebasejs/10.14.1/firebase-auth.js";
import {
  collection,
  doc,
  getDocs,
  setDoc,
  updateDoc,
  GeoPoint,
  Timestamp,
  serverTimestamp
} from "https://www.gstatic.com/firebasejs/10.14.1/firebase-firestore.js";
import { firebaseConfig, db } from "./firebase-config.js";

const $ = (id) => document.getElementById(id);
let empresasCache = [];
let editingId = null;

function getSecondaryAuth() {
  const existing = getApps().find((a) => a.name === "SecondaryAdminApp");
  const secondaryApp = existing || initializeApp(firebaseConfig, "SecondaryAdminApp");
  return getAuth(secondaryApp);
}

function toggleDemoDateInput() {
  const indefinido = $("sa-uso-indefinido").checked;
  $("sa-fecha-demo-wrap").classList.toggle("hidden", indefinido);
  $("sa-fecha-fin-demo").required = !indefinido;
}

function toInputDate(ts) {
  if (!ts) return "";
  const d = ts.toDate ? ts.toDate() : new Date(ts);
  if (Number.isNaN(d.getTime())) return "";
  return d.toISOString().slice(0, 10);
}

export function resetEmpresaForm() {
  editingId = null;
  $("superadmin-empresa-form").reset();
  $("sa-empresa-id").disabled = false;
  $("sa-radio").value = 100;
  $("sa-tipos").value = "admin, usuario, supervisor";
  $("sa-uso-indefinido").checked = true;
  $("sa-save-btn").textContent = "Guardar empresa";
  toggleDemoDateInput();
}

export async function cargarEmpresasSaaS() {
  const snap = await getDocs(collection(db, "empresas"));
  empresasCache = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
  const tbody = $("sa-empresas-tbody");

  tbody.innerHTML = empresasCache
    .map((emp) => {
      const indefinido = emp.usoIndefinido !== false;
      const finDemo = indefinido ? "-" : toInputDate(emp.fechaFinDemo) || "-";
      return `<tr>
        <td>${emp.id}</td>
        <td>${emp.nombre || "-"}</td>
        <td>${indefinido ? "Indefinido" : "Demo"}</td>
        <td>${finDemo}</td>
        <td>
          <button type="button" class="btn btn-outline sa-edit" data-id="${emp.id}">Editar</button>
        </td>
      </tr>`;
    })
    .join("");

  tbody.querySelectorAll(".sa-edit").forEach((btn) => {
    btn.addEventListener("click", () => {
      const emp = empresasCache.find((x) => x.id === btn.dataset.id);
      if (!emp) return;
      editingId = emp.id;
      $("sa-empresa-id").value = emp.id;
      $("sa-empresa-id").disabled = true;
      $("sa-nombre").value = emp.nombre || "";
      $("sa-lat").value = emp.ubicacion?.latitude ?? emp.lat ?? "";
      $("sa-lng").value = emp.ubicacion?.longitude ?? emp.lng ?? "";
      $("sa-radio").value = emp.radioholgura ?? emp.radioMetros ?? 100;
      $("sa-tipos").value = Array.isArray(emp.tiposEmpleado)
        ? emp.tiposEmpleado.join(", ")
        : "admin, usuario, supervisor";
      const indefinido = emp.usoIndefinido !== false;
      $("sa-uso-indefinido").checked = indefinido;
      $("sa-fecha-fin-demo").value = indefinido ? "" : toInputDate(emp.fechaFinDemo);
      $("sa-save-btn").textContent = "Actualizar empresa";
      toggleDemoDateInput();
    });
  });
}

export function initSuperAdminPanel() {
  $("sa-uso-indefinido")?.addEventListener("change", toggleDemoDateInput);
  $("sa-reset-btn")?.addEventListener("click", resetEmpresaForm);
  toggleDemoDateInput();

  $("superadmin-empresa-form")?.addEventListener("submit", async (e) => {
    e.preventDefault();
    const status = $("sa-status");
    status.textContent = "Guardando...";

    try {
      const empresaId = (editingId || $("sa-empresa-id").value)
        .trim()
        .toLowerCase()
        .replace(/[^a-z0-9-_]/g, "-");
      const usoIndefinido = $("sa-uso-indefinido").checked;
      const fechaDemoRaw = $("sa-fecha-fin-demo").value;

      let fechaFinDemo = null;
      if (!usoIndefinido) {
        if (!fechaDemoRaw) {
          status.textContent = "Selecciona una fecha fin demo.";
          return;
        }
        fechaFinDemo = Timestamp.fromDate(new Date(`${fechaDemoRaw}T23:59:59`));
      }

      const payload = {
        nombre: $("sa-nombre").value.trim(),
        ubicacion: new GeoPoint(Number($("sa-lat").value), Number($("sa-lng").value)),
        radioholgura: Number($("sa-radio").value || 100),
        tiposEmpleado: $("sa-tipos")
          .value.split(",")
          .map((s) => s.trim())
          .filter(Boolean),
        usoIndefinido,
        fechaFinDemo,
        updatedAt: serverTimestamp()
      };

      if (editingId) {
        await updateDoc(doc(db, "empresas", empresaId), payload);
      } else {
        await setDoc(doc(db, "empresas", empresaId), {
          ...payload,
          createdAt: serverTimestamp()
        });
      }

      const adminEmail = $("sa-admin-email").value.trim();
      const adminPass = $("sa-admin-password").value;

      if (adminEmail && adminPass) {
        const secAuth = getSecondaryAuth();
        const cred = await createUserWithEmailAndPassword(secAuth, adminEmail, adminPass);
        await setDoc(doc(db, "empleados", cred.user.uid), {
          empresaId,
          nombre: $("sa-admin-nombre").value.trim() || `Admin ${payload.nombre}`,
          cedula: $("sa-admin-cedula").value.trim() || "",
          email: adminEmail,
          rol: "admin",
          activo: true,
          createdAt: serverTimestamp()
        });
        await signOutSecondary(secAuth);
      }

      status.textContent = editingId
        ? `Empresa "${empresaId}" actualizada.`
        : `Empresa "${empresaId}" creada${adminEmail ? " con usuario admin." : "."}`;

      await cargarEmpresasSaaS();
      if (!editingId) resetEmpresaForm();
    } catch (err) {
      status.textContent = `Error: ${err.message || "no se pudo guardar."}`;
    }
  });
}