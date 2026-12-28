/** Shared microphone selection remembered across voice UI and voice mode. */
export const MIC_DEVICE_KEY = "oss-ui.mic.deviceId";

export function readMicDeviceId(): string {
  try {
    return localStorage.getItem(MIC_DEVICE_KEY) ?? "";
  } catch {
    return "";
  }
}

export function saveMicDeviceId(deviceId: string): void {
  try {
    if (deviceId) localStorage.setItem(MIC_DEVICE_KEY, deviceId);
    else localStorage.removeItem(MIC_DEVICE_KEY);
  } catch {
    // storage unavailable; selection still applies this session
  }
}

export function micAudioConstraints(deviceId = readMicDeviceId()): MediaTrackConstraints {
  return {
    ...(deviceId ? { deviceId: { ideal: deviceId } } : {}),
    echoCancellation: true,
    noiseSuppression: true,
    autoGainControl: true,
  };
}
