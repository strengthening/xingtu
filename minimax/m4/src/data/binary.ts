/**
 * Typed fetch helpers for the generated sky data.
 *
 * The prepare script writes the catalogue and geometry files under
 * `public/sky/` and the survey tiles under `public/hips/`; `.gitignore` keeps
 * both out of the repository, so the paths here are relative to the deployed
 * base URL.
 */

const ROOT = `${import.meta.env.BASE_URL}sky/`;
const HIPS_ROOT = `${import.meta.env.BASE_URL}hips/`;

export function skyUrl(path: string): string {
  return `${ROOT}${path}`;
}

export function hipsUrl(path: string): string {
  return `${HIPS_ROOT}${path}`;
}

export async function fetchJson<T>(path: string, signal?: AbortSignal): Promise<T> {
  const response = await fetch(skyUrl(path), { signal });
  if (!response.ok) {
    throw new Error(`${path}: HTTP ${response.status}`);
  }
  return (await response.json()) as T;
}

export async function fetchBuffer(path: string, signal?: AbortSignal): Promise<ArrayBuffer> {
  const response = await fetch(skyUrl(path), { signal });
  if (!response.ok) {
    throw new Error(`${path}: HTTP ${response.status}`);
  }
  return response.arrayBuffer();
}

export async function fetchFloat32(path: string, signal?: AbortSignal): Promise<Float32Array> {
  const buffer = await fetchBuffer(path, signal);
  if (buffer.byteLength % 4 !== 0) {
    throw new Error(`${path}: ${buffer.byteLength} bytes is not a whole float32 array`);
  }
  return new Float32Array(buffer);
}

export async function fetchFloat64(path: string, signal?: AbortSignal): Promise<Float64Array> {
  const buffer = await fetchBuffer(path, signal);
  if (buffer.byteLength % 8 !== 0) {
    throw new Error(`${path}: ${buffer.byteLength} bytes is not a whole float64 array`);
  }
  return new Float64Array(buffer);
}

/** True when a fetch was aborted rather than failing for another reason. */
export function isAbort(error: unknown): boolean {
  return error instanceof DOMException && error.name === 'AbortError';
}
