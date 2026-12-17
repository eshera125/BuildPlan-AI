import type {
  ApiErrorResponse,
  DemoBootstrapResponse,
  HealthResponse,
  P0CalculationInput,
  P0CalculationSnapshot,
  SavedP0Scenario,
} from '../shared/contracts';

export class ApiClientError extends Error {
  readonly status: number;
  readonly payload?: ApiErrorResponse;

  constructor(message: string, status: number, payload?: ApiErrorResponse) {
    super(message);
    this.name = 'ApiClientError';
    this.status = status;
    this.payload = payload;
  }
}

async function parseJsonOrThrow<T>(res: Response): Promise<T> {
  if (!res.ok) {
    let payload: ApiErrorResponse | undefined;
    try {
      payload = (await res.json()) as ApiErrorResponse;
    } catch {
      payload = undefined;
    }
    throw new ApiClientError(
      payload?.message || `Ошибка сервера (код ${res.status})`,
      res.status,
      payload,
    );
  }
  return (await res.json()) as T;
}

export async function fetchHealth(signal?: AbortSignal): Promise<HealthResponse> {
  const res = await fetch('/api/v1/health', { signal });
  return parseJsonOrThrow<HealthResponse>(res);
}

export async function fetchDemoBootstrap(
  signal?: AbortSignal,
): Promise<DemoBootstrapResponse> {
  const res = await fetch('/api/v1/demo/p0', { signal });
  return parseJsonOrThrow<DemoBootstrapResponse>(res);
}

export async function calculateP0(
  input: P0CalculationInput,
  signal?: AbortSignal,
): Promise<P0CalculationSnapshot> {
  const res = await fetch('/api/v1/demo/p0/calculate', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(input),
    signal,
  });
  return parseJsonOrThrow<P0CalculationSnapshot>(res);
}

export async function saveP0Scenario(
  name: string,
  input: P0CalculationInput,
): Promise<SavedP0Scenario> {
  const res = await fetch('/api/v1/demo/p0/scenarios', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name, input }),
  });
  return parseJsonOrThrow<SavedP0Scenario>(res);
}

export async function deleteP0Scenario(id: string): Promise<void> {
  const res = await fetch(`/api/v1/demo/p0/scenarios/${encodeURIComponent(id)}`, {
    method: 'DELETE',
  });
  if (!res.ok) {
    await parseJsonOrThrow<never>(res);
  }
}
