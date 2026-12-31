import { apiUrl } from '../utils/api';
import { authHeaders } from '../utils/auth';
import { deviceNeedsCameraGesture } from '../utils/cameraBootstrap';
import { VERIFICATION_CAPTURE_MAX_WIDTH } from '../utils/verificationCamera';

export type GenderVerificationResponse = {
  faceDetected: boolean;
  multipleFaces?: boolean;
  gender?: 'male' | 'female';
  confidence?: number;
  expectedGender: 'male' | 'female';
  matchesProfile: boolean | null;
  confidenceAccepted: boolean;
  verificationPassed: boolean;
  accountBanned: boolean;
};

export type GenderVerificationBatchResponse = {
  frames: GenderVerificationResponse[];
  verificationPassed: boolean;
  accountBanned: boolean;
  matchingFrames: number;
  mismatchingFrames: number;
  sawMultipleFaces: boolean;
};

const VIDEO_READY_TIMEOUT_MS = 10_000;
const FRAME_WARMUP_TIMEOUT_MS_MOBILE = 5_000;
const FRAME_WARMUP_TIMEOUT_MS_DESKTOP = 1_500;
const INTER_FRAME_DELAY_MS_MOBILE = 280;
const INTER_FRAME_DELAY_MS_DESKTOP = 80;
const GENDER_FRAME_COUNT = 2;

function nestErrorMessage(
  body: { error?: string; message?: string | string[]; code?: string },
  fallback: string,
): string {
  const msg = body.message;
  if (typeof msg === 'string' && msg.trim()) return msg;
  if (Array.isArray(msg) && msg.length > 0) return msg.map(String).join(' ');
  if (typeof body.error === 'string' && body.error.trim()) return body.error;
  return fallback;
}

function prefersFastVerificationTiming(): boolean {
  return !deviceNeedsCameraGesture();
}

function waitForVideo(video: HTMLVideoElement): Promise<void> {
  if (video.readyState >= 2 && video.videoWidth > 0 && video.videoHeight > 0) {
    return Promise.resolve();
  }

  return new Promise((resolve, reject) => {
    const timeout = window.setTimeout(() => {
      cleanup();
      reject(new Error('Camera did not become ready in time.'));
    }, VIDEO_READY_TIMEOUT_MS);

    const onReady = () => {
      if (video.videoWidth <= 0 || video.videoHeight <= 0) return;
      cleanup();
      resolve();
    };

    const cleanup = () => {
      window.clearTimeout(timeout);
      video.removeEventListener('loadeddata', onReady);
      video.removeEventListener('playing', onReady);
      video.removeEventListener('resize', onReady);
    };

    video.addEventListener('loadeddata', onReady);
    video.addEventListener('playing', onReady);
    video.addEventListener('resize', onReady);
  });
}

/** Avoid capturing the black first frames common on iOS/Android after getUserMedia. */
async function waitForUsableFrame(video: HTMLVideoElement): Promise<void> {
  await video.play().catch(() => undefined);

  const fast = prefersFastVerificationTiming();
  if (fast && video.readyState >= 2 && video.videoWidth > 0) {
    return;
  }

  const canvas = document.createElement('canvas');
  canvas.width = 32;
  canvas.height = 32;
  const context = canvas.getContext('2d', { willReadFrequently: true });
  if (!context) return;

  const deadline =
    Date.now() +
    (fast ? FRAME_WARMUP_TIMEOUT_MS_DESKTOP : FRAME_WARMUP_TIMEOUT_MS_MOBILE);
  const pollMs = fast ? 50 : 100;

  while (Date.now() < deadline) {
    if (video.videoWidth > 0 && video.videoHeight > 0) {
      context.drawImage(video, 0, 0, 32, 32);
      const { data } = context.getImageData(0, 0, 32, 32);
      let sum = 0;
      for (let i = 0; i < data.length; i += 4) {
        sum += data[i] + data[i + 1] + data[i + 2];
      }
      const average = sum / ((data.length / 4) * 3);
      if (average > 12) return;
    }
    await new Promise((resolve) => window.setTimeout(resolve, pollMs));
  }
}

function captureFrame(
  video: HTMLVideoElement,
  canvas: HTMLCanvasElement,
): string {
  const maxWidth = VERIFICATION_CAPTURE_MAX_WIDTH;
  const scale = Math.min(1, maxWidth / video.videoWidth);
  const width = Math.max(1, Math.round(video.videoWidth * scale));
  const height = Math.max(1, Math.round(video.videoHeight * scale));
  canvas.width = width;
  canvas.height = height;

  const context = canvas.getContext('2d', { willReadFrequently: false });
  if (!context) {
    throw new Error('Unable to capture a camera frame.');
  }
  context.imageSmoothingEnabled = true;
  context.imageSmoothingQuality = 'low';
  context.drawImage(video, 0, 0, width, height);
  return canvas.toDataURL('image/jpeg', 0.68);
}

export async function verifyVideoFrame(
  video: HTMLVideoElement,
  options?: { waitForReady?: boolean },
): Promise<GenderVerificationResponse> {
  const batch = await verifyVideoFramesBatch(video, {
    waitForReady: options?.waitForReady !== false,
    frameCount: 1,
  });
  const frame = batch.frames[0];
  if (!frame) {
    throw new Error('Gender verification did not return a result.');
  }
  return frame;
}

/**
 * Capture multiple frames locally, send one HTTP request — cuts production
 * latency on laptop (fewer round trips to API + AI service).
 */
export async function verifyVideoFramesBatch(
  video: HTMLVideoElement,
  options?: { waitForReady?: boolean; frameCount?: number },
): Promise<GenderVerificationBatchResponse> {
  const frameCount = Math.min(
    3,
    Math.max(1, options?.frameCount ?? GENDER_FRAME_COUNT),
  );

  if (options?.waitForReady !== false) {
    await waitForVideo(video);
    await waitForUsableFrame(video);
  } else if (video.videoWidth <= 0 || video.videoHeight <= 0) {
    throw new Error('Camera frame is not ready.');
  }

  const canvas = document.createElement('canvas');
  const images: string[] = [];
  const delayMs = prefersFastVerificationTiming()
    ? INTER_FRAME_DELAY_MS_DESKTOP
    : INTER_FRAME_DELAY_MS_MOBILE;

  for (let index = 0; index < frameCount; index += 1) {
    images.push(captureFrame(video, canvas));
    if (index < frameCount - 1) {
      await new Promise((resolve) => window.setTimeout(resolve, delayMs));
    }
  }

  const response = await fetch(apiUrl('/api/gender-verification/batch'), {
    method: 'POST',
    headers: authHeaders({ 'Content-Type': 'application/json' }),
    body: JSON.stringify({ images }),
    signal: AbortSignal.timeout(60_000),
  });
  const body = (await response.json().catch(() => ({}))) as
    | GenderVerificationBatchResponse
    | { error?: string; message?: string | string[]; code?: string };

  if (!response.ok) {
    const err = new Error(
      nestErrorMessage(
        body as { error?: string; message?: string | string[] },
        `Gender verification failed (${response.status}).`,
      ),
    ) as Error & { code?: string };
    if ('code' in body && typeof body.code === 'string') {
      err.code = body.code;
    }
    throw err;
  }

  return body as GenderVerificationBatchResponse;
}