import { initializeApp } from "https://www.gstatic.com/firebasejs/10.14.1/firebase-app.js";
import { getAuth } from "https://www.gstatic.com/firebasejs/10.14.1/firebase-auth.js";
import { getFirestore } from "https://www.gstatic.com/firebasejs/10.14.1/firebase-firestore.js";
import { getStorage } from "https://www.gstatic.com/firebasejs/10.14.1/firebase-storage.js";

export const firebaseConfig = {
  apiKey: "AIzaSyD5wIPXwCg0_Cnmln9-WQTi9ePXbQyr_vA",
  authDomain: "asistencia-cloud-saas.firebaseapp.com",
  projectId: "asistencia-cloud-saas",
  storageBucket: "asistencia-cloud-saas.firebasestorage.app",
  messagingSenderId: "1093119259052",
  appId: "1:1093119259052:web:7f3bee6fc9461f9ef3ca09",
  measurementId: "G-N64XNFJJP5"
};

export const app = initializeApp(firebaseConfig);
export const auth = getAuth(app);
export const db = getFirestore(app);
export const storage = getStorage(app);