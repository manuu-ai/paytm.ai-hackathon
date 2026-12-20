import type { NextFunction, Request, Response } from 'express';

const startedAt = Date.now();
export const requestMetrics = {
  total: 0,
  errors5xx: 0,
  latencySumMs: 0,
};

export function correlationAndLogging(req: Request, res: Response, next: NextFunction) {
  const incoming = req.header('x-request-id');
  const reqId = incoming && incoming.length >= 8 && incoming.length <= 128 ? incoming : crypto.randomUUID();
  (req as any).requestId = reqId;
  res.setHeader('x-request-id', reqId);

  const start = performance.now();
  res.on('finish', () => {
    const durationMs = Math.round((performance.now() - start) * 100) / 100;
    requestMetrics.total++;
    requestMetrics.latencySumMs += durationMs;
    if (res.statusCode >= 500) requestMetrics.errors5xx++;
    if (req.path !== '/api/health') {
      console.log(JSON.stringify({
        event: 'http_request',
        reqId,
        method: req.method,
        path: req.path,
        status: res.statusCode,
        durationMs,
      }));
    }
  });
  next();
}

export function obsSnapshot() {
  return {
    uptimeSeconds: Math.floor((Date.now() - startedAt) / 1000),
    requests: {
      total: requestMetrics.total,
      errors5xx: requestMetrics.errors5xx,
      avgLatencyMs: requestMetrics.total ? Math.round((requestMetrics.latencySumMs / requestMetrics.total) * 100) / 100 : 0,
    },
  };
}
