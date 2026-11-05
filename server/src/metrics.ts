/** Process-wide counters, exposed at GET /api/metrics. Cheap to update; no external dependency. */
export const metrics = {
  connectionsTotal: 0,
  connectionsRejected: 0,
  messagesIn: 0,
  messagesOut: 0,
  bytesIn: 0,
  bytesOut: 0,
  malformedMessages: 0,
  slowConsumersDropped: 0,
  roomsCreated: 0,
  roomsEvicted: 0,
};

export type Metrics = typeof metrics;

export function resetMetrics(): void {
  for (const key of Object.keys(metrics) as (keyof Metrics)[]) metrics[key] = 0;
}
