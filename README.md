# Asistencia Cloud SaaS

Plataforma web **multi-empresa** (multi-tenant) para el control de asistencia de empleados en la nube. Permite gestionar múltiples organizaciones de forma aislada utilizando Firebase, validación facial en tiempo real (prueba de vida por parpadeo) y geocerca GPS configurable por sede.

## Características principales

- **Arquitectura multi-empresa:** Aislamiento estricto de datos y archivos por `empresaId` mediante reglas de seguridad en Cloud Firestore y Firebase Storage.
- **Prueba de vida facial (Liveness):** Detección en tiempo real en el navegador usando **MediaPipe Face Landmarker** (validación de parpadeo) para evitar suplantaciones con fotos.
- **Geocerca GPS:** Validación de ubicación respecto a las coordenadas de la empresa (`ubicacion` como `geopoint`) con un radio de holgura configurable (`radioholgura`, por defecto 100 m).
- **Evidencia fotográfica:** Captura y almacenamiento seguro de fotos de marcaje en Firebase Storage.
- **Reportes:** Exportación de registros en formato CSV y vista preparada para impresión.

## Stack tecnológico

- **Frontend:** HTML5, CSS3, JavaScript (ES Modules).
- **Backend / Cloud:** Firebase (Authentication, Cloud Firestore, Storage).
- **Visión por computadora:** MediaPipe Face Landmarker.
- **Despliegue:** Vercel (integrado con la rama `main`).

## Estructura del proyecto

```text
asistencia-saas/
├── index.html
├── css/
│   └── styles.css
├── js/
│   ├── firebase-config.js
│   ├── liveness.js
│   ├── auth.js
│   └── app.js
├── firestore.rules
├── storage.rules
└── README.md