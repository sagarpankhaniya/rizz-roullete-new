/** Max width for JPEG frames sent to gender AI (detection does not need 1080p). */
export const VERIFICATION_CAPTURE_MAX_WIDTH = 384;

/**
 * Camera constraints for gender verification. `ideal` alone is ignored on many
 * laptops/tablets, which then decode full HD for every capture — use `max` too.
 */
export function verificationCameraConstraints(
  facing: 'user' | 'environment' = 'user',
): MediaTrackConstraints {
  return {
    facingMode: { ideal: facing },
    width: { ideal: 640, max: 640 },
    height: { ideal: 480, max: 480 },
    frameRate: { ideal: 15, max: 24 },
  };
}

/** Shrink an already-open track (e.g. bootstrapped stream opened before caps existed). */
export async function constrainStreamForVerification(
  stream: MediaStream,
): Promise<void> {
  const track = stream.getVideoTracks()[0];
  if (!track || track.readyState !== 'live') return;
  try {
    await track.applyConstraints({
      width: { max: 640, ideal: 640 },
      height: { max: 480, ideal: 480 },
      frameRate: { max: 24 },
    });
  } catch {
    // Some devices reject max; captureFrame still downscales before upload.
  }
}

function isOverconstrained(error: unknown): boolean {
  return (
    !!error &&
    typeof error === 'object' &&
    'name' in error &&
    (error as { name?: string }).name === 'OverconstrainedError'
  );
}

/** Opens a verification-sized camera stream with relaxed fallback constraints. */
export async function openVerificationCamera(
  facing: 'user' | 'environment' = 'user',
  options?: { exactFacing?: boolean },
): Promise<MediaStream> {
  const attempts: MediaTrackConstraints[] = [];
  if (options?.exactFacing) {
    attempts.push({
      ...verificationCameraConstraints(facing),
      facingMode: { exact: facing },
    });
  }
  attempts.push(verificationCameraConstraints(facing));
  attempts.push({
    facingMode: { ideal: facing },
    width: { ideal: 640 },
    height: { ideal: 480 },
  });

  let lastError: unknown;
  for (const video of attempts) {
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video,
        audio: false,
      });
      await constrainStreamForVerification(stream);
      return stream;
    } catch (error) {
      lastError = error;
      if (!isOverconstrained(error)) break;
    }
  }
  throw lastError;
}