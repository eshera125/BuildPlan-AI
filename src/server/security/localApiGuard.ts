import type express from 'express';
import {
  detectRuntimeEnvironment,
  type RuntimeEnvironmentKind,
} from '../storage/storageAdapter.js';

const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '::1', '[::1]']);

function extractHostname(hostHeader: string): { hostname: string; port: string | null } | null {
  const trimmed = hostHeader.trim();
  if (!trimmed) return null;
  try {
    const parsed = new URL(`http://${trimmed}`);
    return {
      hostname: parsed.hostname.toLowerCase(),
      port: parsed.port || null,
    };
  } catch {
    return null;
  }
}

function isAllowedLoopbackOrigin(
  originValue: string,
  expectedHostPort: string | null,
  extraAllowedOrigins: Set<string>,
): boolean {
  const trimmed = originValue.trim();
  if (!trimmed || trimmed === 'null') return false;
  if (extraAllowedOrigins.has(trimmed)) return true;

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return false;
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return false;
  }
  const hostname = parsed.hostname.toLowerCase();
  if (!LOOPBACK_HOSTS.has(hostname)) {
    return false;
  }
  if (expectedHostPort && parsed.port && parsed.port !== expectedHostPort) {
    return false;
  }
  return true;
}

export interface LocalApiGuardOptions {
  runtimeEnvironment?: RuntimeEnvironmentKind;
  extraAllowedOrigins?: string[];
}

/**
 * Protects local BuildPlan AI API endpoints against cross-origin requests,
 * CSRF form submissions, and DNS rebinding from third-party websites while
 * preserving full compatibility with Google AI Studio Cloud Preview.
 */
export function createLocalApiGuardMiddleware(
  options?: LocalApiGuardOptions,
): express.RequestHandler {
  const runtimeEnv = options?.runtimeEnvironment ?? detectRuntimeEnvironment();
  const extraAllowedOrigins = new Set(options?.extraAllowedOrigins ?? []);

  return (req, res, next) => {
    // Only enforce strict loopback/origin isolation in local desktop mode;
    // Cloud Preview runs behind Google's proxy inside an iframe.
    if (runtimeEnv !== 'local') {
      next();
      return;
    }

    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');

    // 1. Validate Host header (blocks DNS rebinding from external domains)
    const rawHost = req.headers.host;
    let hostPort: string | null = null;
    if (typeof rawHost === 'string' && rawHost.trim().length > 0) {
      const parsedHost = extractHostname(rawHost);
      if (!parsedHost || !LOOPBACK_HOSTS.has(parsedHost.hostname)) {
        res.status(403).json({
          code: 'FORBIDDEN_HOST',
          message: 'Доступ к локальному API BuildPlan AI разрешён только через 127.0.0.1 / localhost.',
        });
        return;
      }
      hostPort = parsedHost.port;
    }

    // 2. Reject browser cross-site fetches/forms via Sec-Fetch-Site
    const secFetchSite = req.headers['sec-fetch-site'];
    if (typeof secFetchSite === 'string') {
      const normalized = secFetchSite.trim().toLowerCase();
      if (normalized && normalized !== 'same-origin' && normalized !== 'none') {
        res.status(403).json({
          code: 'FORBIDDEN_CROSS_SITE',
          message: 'Запросы со сторонних веб-страниц к локальному API BuildPlan AI заблокированы.',
        });
        return;
      }
    }

    // 3. Validate Origin header when present (never allow wildcard or third-party origins)
    const originHeader = req.headers.origin;
    if (typeof originHeader === 'string' && originHeader.trim().length > 0) {
      if (!isAllowedLoopbackOrigin(originHeader, hostPort, extraAllowedOrigins)) {
        res.status(403).json({
          code: 'FORBIDDEN_ORIGIN',
          message: 'Запросы со стороннего источника (Origin) к локальному API BuildPlan AI заблокированы.',
        });
        return;
      }
      // Explicitly reflect only verified same-origin loopback origin
      res.setHeader('Access-Control-Allow-Origin', originHeader.trim());
      res.setHeader('Vary', 'Origin');
    }

    // 4. For state-changing requests without Origin, verify Referer if provided
    const isMutating =
      req.method === 'POST' ||
      req.method === 'PUT' ||
      req.method === 'PATCH' ||
      req.method === 'DELETE';
    if (isMutating && !originHeader) {
      const referer = req.headers.referer;
      if (typeof referer === 'string' && referer.trim().length > 0) {
        try {
          const refOrigin = new URL(referer).origin;
          if (!isAllowedLoopbackOrigin(refOrigin, hostPort, extraAllowedOrigins)) {
            res.status(403).json({
              code: 'FORBIDDEN_REFERER',
              message: 'Запросы со сторонней страницы (Referer) к локальному API BuildPlan AI заблокированы.',
            });
            return;
          }
        } catch {
          res.status(403).json({
            code: 'FORBIDDEN_REFERER',
            message: 'Некорректный заголовок Referer для локального API.',
          });
          return;
        }
      }
    }

    if (req.method === 'OPTIONS') {
      res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, PATCH, DELETE, OPTIONS');
      res.setHeader('Access-Control-Allow-Headers', 'Content-Type, X-BuildPlan-Instance-Token');
      res.status(204).end();
      return;
    }

    next();
  };
}

export function isLoopbackBindHost(host: string): boolean {
  const normalized = host.trim().toLowerCase();
  return LOOPBACK_HOSTS.has(normalized);
}
