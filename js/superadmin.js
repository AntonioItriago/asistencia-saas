import {
  collection,
  doc,
  getDocs,
  setDoc,
  updateDoc,
  Timestamp,
  serverTimestamp
} from "https://www.gstatic.com/firebasejs/10.14.1/firebase-firestore.js";
import { db } from "./firebase-config.js";

const $ = (id) => document.getElementById(id);
let empresasCache = [];
let editingId = null;

function normalizarCedula(val) {
  return String(val || "").replace(/[^0-9a-zA-Z]/g, "").trim();
}

function toggleDemoDateInput() {
  const indefinido = $("sa-uso-indefinido")?.checked ?? true;
  $("sa-fecha-demo-wrap")?.classList.toggle("hidden", indefinido);
  if ($("sa-fecha-fin-demo")) $("sa-fecha-fin-demo").required = !indefinido;
}

function toInputDate(ts) {
  if (!ts) return "";
  const d = ts.toDate ? ts.toDate() : new Date(ts);
  if (Number.isNaN(d.getTime())) return "";
  return d.toISOString().slice(0, 10);
}

export function resetEmpresaForm() {
  editingId = null;
  $("superadmin-empresa-form")?.reset();
  if ($("sa-empresa-id")) $("sa-empresa-id").disabled = false;
  if ($("sa-uso-indefinido")) $("sa-uso-indefinido").checked = true;
  if ($("sa-save-btn")) $("sa-save-btn").textContent = "Guardar empresa";
  toggleDemoDateInput();
}

export async function cargarEmpresasSaaS() {
  const wrap = $("sa-empresas-tbody-wrap");
  if (!wrap) return;

  try {
    const snap = await getDocs(collection(db, "empresas"));
    empresasCache = snap.docs.map((d) => ({ id: d.id, ...d.data() }));

    wrap.innerHTML = `<table>
      <thead>
        <tr>
          <th>ID</th>
          <th>Empresa</th>
          <th>Compra</th>
          <th>Vigencia</th>
          <th>Vencimiento</th>
          <th>Acciones</th>
        </tr>
      </thead>
      <tbody>
        ${empresasCache
          .map((emp) => {
            const indefinido = emp.usoIndefinido !== false;
            const compra = toInputDate(emp.fechaCompra) || "-";
            const finDemo = indefinido ? "-" : toInputDate(emp.fechaFinDemo) || "-";
            return `<tr>
              <td>${emp.id}</td>
              <td>${emp.nombre || "-"}</td>
              <td>${compra}</td>
              <td>${indefinido ? "Indefinido" : "Con vencimiento"}</td>
              <td>${finDemo}</td>
              <td>
                <button type="button" class="btn-small btn-warning sa-edit" data-id="${emp.id}">Editar</button>
              </td>
            </tr>`;
          })
          .join("")}
      </tbody>
    </table>`;

    wrap.querySelectorAll(".sa-edit").forEach((btn) => {
      btn.addEventListener("click", () => {
        const emp = empresasCache.find((x) => x.id === btn.dataset.id);
        if (!emp) return;
        editingId = emp.id;
        $("sa-empresa-id").value = emp.id;
        $("sa-empresa-id").disabled = true;
        $("sa-nombre").value = emp.nombre || "";
        $("sa-fecha-compra").value = toInputDate(emp.fechaCompra);
        const indefinido = emp.usoIndefinido !== false;
        $("sa-uso-indefinido").checked = indefinido;
        $("sa-fecha-fin-demo").value = indefinido ? "" : toInputDate(emp.fechaFinDemo);
        $("sa-save-btn").textContent = "Actualizar empresa";
        toggleDemoDateInput();
      });
    });
  } catch (err) {
    wrap.innerHTML = `<p class="error">No se pudieron cargar las empresas: ${err.message}</p>`;
  }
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
      const nombre = $("sa-nombre").value.trim();
      const fechaCompraRaw = $("sa-fecha-compra").value;
      const usoIndefinido = $("sa-uso-indefinido").checked;
      const fechaDemoRaw = $("sa-fecha-fin-demo").value;

      const adminUsuario = $("sa-admin-usuario").value.trim();
      const adminPass = $("sa-admin-password").value;
      const adminNombre = $("sa-admin-nombre").value.trim();
      const adminCedula = normalizarCedula($("sa-admin-cedula").value);

      if (!empresaId || !nombre || !fechaCompraRaw) {
        status.textContent = "❌ Completa ID, Nombre comercial y Fecha de compra.";
        return;
      }

      if (!editingId && (!adminUsuario || !adminPass || !adminNombre || !adminCedula)) {
        status.textContent = "❌ Todos los datos del administrador del sistema son obligatorios.";
        return;
      }

      let fechaFinDemo = null;
      if (!usoIndefinido) {
        if (!fechaDemoRaw) {
          status.textContent = "❌ Selecciona una fecha de vencimiento.";
          return;
        }
        fechaFinDemo = Timestamp.fromDate(new Date(`${fechaDemoRaw}T23:59:59`));
      }

      const payload = {
        nombre,
        fechaCompra: Timestamp.fromDate(new Date(`${fechaCompraRaw}T12:00:00`)),
        usoIndefinido,
        fechaFinDemo,
        updatedAt: serverTimestamp()
      };

      if (editingId) {
        await updateDoc(doc(db, "empresas", empresaId), payload);
      } else {
        await setDoc(doc(db, "empresas", empresaId), {
          ...payload,
          radioholgura: 100,
          tiposEmpleado: ["admin", "usuario", "supervisor"],
          createdAt: serverTimestamp()
        });
      }

      // Crea o actualiza el administrador obligatorio de la empresa
      if (adminUsuario && adminPass && adminNombre && adminCedula) {
        await setDoc(doc(db, "empleados", `${empresaId}_${adminCedula}`), {
          empresaId,
          usuario: adminUsuario,
          clave: adminPass,
          nombre: adminNombre,
          cedula: adminCedula,
          rol: "admin",
          activo: true,
          createdAt: serverTimestamp()
        });
      }

      status.textContent = editingId
        ? `✅ Empresa "${empresaId}" actualizada.`
        : `✅ Empresa "${empresaId}" y administrador "${adminNombre}" creados.`;

      await cargarEmpresasSaaS();
      if (!editingId) resetEmpresaForm();
    } catch (err) {
      status.textContent = `❌ Error: ${err.message || "no se pudo guardar."}`;
    }
  });
}