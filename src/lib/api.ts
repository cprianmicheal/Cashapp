export class ApiError extends Error {
  status: number;
  constructor(message: string, status: number) {
    super(message);
    this.status = status;
  }
}

export function resolveApiUrl(path: string): string {
  if (/^https?:\/\//i.test(path)) return path;
  const base = (import.meta.env.BASE_URL || '/').replace(/\/+$/, '');
  const normalizedPath = path.startsWith('/') ? path : `/${path}`;
  return `${base}${normalizedPath}`;
}

export async function apiRequest<T>(
  path: string,
  options: {
    method?: string;
    body?: unknown;
    token?: string | null;
  } = {}
): Promise<T> {
  const headers: Record<string, string> = {};
  if (options.body !== undefined) {
    headers['Content-Type'] = 'application/json';
  }
  if (options.token) {
    headers['Authorization'] = `Bearer ${options.token}`;
  }

  const response = await fetch(resolveApiUrl(path), {
    method: options.method || 'GET',
    headers,
    body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
  });

  let data: Record<string, unknown> = {};
  const rawText = await response.text().catch(() => '');
  if (rawText) {
    try {
      data = JSON.parse(rawText) as Record<string, unknown>;
    } catch {
      data = {};
    }
  }

  if (!response.ok) {
    const message =
      typeof data.error === 'string' && data.error.length > 0
        ? data.error
        : response.status === 404
          ? 'Login service endpoint not found (404). Please refresh the page or restart the app server.'
          : `Request failed (${response.status})`;
    throw new ApiError(message, response.status);
  }

  return data as T;
}

export function connectRealtimeSocket(
  token: string,
  onEvent: (eventName: string, payload?: unknown) => void
): () => void {
  let closedByCaller = false;
  let ws: WebSocket | null = null;
  let reconnectTimer: number | null = null;
  let attempt = 0;

  const connect = () => {
    if (closedByCaller) return;
    const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    const base = (import.meta.env.BASE_URL || '/').replace(/\/+$/, '');
    const url = `${protocol}//${window.location.host}${base}/ws`;

    ws = new WebSocket(url);

    ws.onopen = () => {
      attempt = 0;
      ws?.send(JSON.stringify({ type: 'auth', token }));
    };

    ws.onmessage = (event) => {
      try {
        const parsed = JSON.parse(event.data as string) as { event?: string; payload?: unknown };
        if (parsed.event && parsed.event !== 'ws:ready') {
          onEvent(parsed.event, parsed.payload);
        }
      } catch {
        // Ignore invalid frames
      }
    };

    ws.onclose = () => {
      if (closedByCaller) return;
      attempt += 1;
      const delay = Math.min(10_000, 1000 * Math.pow(1.5, attempt));
      reconnectTimer = window.setTimeout(connect, delay);
    };

    ws.onerror = () => {
      ws?.close();
    };
  };

  connect();

  return () => {
    closedByCaller = true;
    if (reconnectTimer !== null) {
      window.clearTimeout(reconnectTimer);
    }
    if (ws) {
      ws.close();
    }
  };
}
