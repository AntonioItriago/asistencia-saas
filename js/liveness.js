import { FaceLandmarker, FilesetResolver } from "https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.14";

let landmarker = null;
let rafId = null;

export async function initFaceLandmarker() {
  if (landmarker) return landmarker;
  const vision = await FilesetResolver.forVisionTasks(
    "https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.14/wasm"
  );
  landmarker = await FaceLandmarker.createFromOptions(vision, {
    baseOptions: {
      modelAssetPath:
        "https://storage.googleapis.com/mediapipe-models/face_landmarker/face_landmarker/float16/1/face_landmarker.task",
      delegate: "GPU"
    },
    runningMode: "VIDEO",
    numFaces: 2,
    outputFaceBlendshapes: true
  });
  return landmarker;
}

export function startLivenessLoop({ video, canvas, onStatus, onVerified }) {
  stopLivenessLoop();
  const ctx = canvas.getContext("2d");
  let blinkDetected = false;
  let eyeClosedFrames = 0;

  const tick = async () => {
    if (!video.videoWidth) {
      rafId = requestAnimationFrame(tick);
      return;
    }
    canvas.width = video.videoWidth;
    canvas.height = video.videoHeight;

    const detector = await initFaceLandmarker();
    const res = detector.detectForVideo(video, performance.now());
    ctx.clearRect(0, 0, canvas.width, canvas.height);

    const faces = res.faceLandmarks || [];
    if (faces.length !== 1) {
      onStatus(faces.length === 0 ? "Centra un rostro en cámara." : "Solo se permite 1 rostro.");
      rafId = requestAnimationFrame(tick);
      return;
    }

    const shapes = res.faceBlendshapes?.[0]?.categories || [];
    const leftBlink = shapes.find((c) => c.categoryName === "eyeBlinkLeft")?.score ?? 0;
    const rightBlink = shapes.find((c) => c.categoryName === "eyeBlinkRight")?.score ?? 0;
    const blinkScore = Math.max(leftBlink, rightBlink);

    // Guía visual de encuadre
    ctx.strokeStyle = blinkDetected ? "#22c55e" : "#38bdf8";
    ctx.lineWidth = 3;
    ctx.strokeRect(canvas.width * 0.2, canvas.height * 0.12, canvas.width * 0.6, canvas.height * 0.76);

    if (blinkScore > 0.45) {
      eyeClosedFrames++;
    } else if (eyeClosedFrames >= 1) {
      blinkDetected = true;
    }

    if (blinkDetected) {
      onStatus("Prueba de vida aprobada. Ya puedes marcar.");
      onVerified(true);
    } else {
      onStatus("Parpadea una vez para confirmar presencia.");
      onVerified(false);
    }

    rafId = requestAnimationFrame(tick);
  };

  rafId = requestAnimationFrame(tick);
}

export function stopLivenessLoop() {
  if (rafId) cancelAnimationFrame(rafId);
  rafId = null;
}

export function captureCompressedPhoto(video, quality = 0.75) {
  const c = document.createElement("canvas");
  c.width = 640;
  c.height = 480;
  c.getContext("2d").drawImage(video, 0, 0, c.width, c.height);
  return new Promise((resolve) => c.toBlob((blob) => resolve(blob), "image/jpeg", quality));
}