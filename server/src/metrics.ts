/** Process-wide counters, exposed at GET /api/metrics. Cheap to update; no external dependency. */
export const metrics = {
  connectionsTotal: 0,
  connectionsRejected: 0,
  messagesIn: 0,
  messagesOut: 0,
  bytesIn: 0,
  bytesOut: 0,
  malformedMessages: 0,
  /** Presence (awareness) traffic, counted separately from document sync. */
  awarenessMessagesIn: 0,
  awarenessBytesIn: 0,
  awarenessMessagesOut: 0,
  awarenessBytesOut: 0,
  oversizedAwarenessDropped: 0,
  slowConsumersDropped: 0,
  /** Code execution (week 4). */
  runsStarted: 0,
  runsFinished: 0,
  runsTimedOut: 0,
  runsOom: 0,
  roomsCreated: 0,
  roomsLoaded: 0,
  roomsEvicted: 0,
  /** Persistence (week 5). */
  persistRowsWritten: 0,
  persistUpdatesWritten: 0,
  persistBytesWritten: 0,
  persistWriteMsTotal: 0,
  persistCompactions: 0,
  persistErrors: 0,
  /** Multi-instance bus (week 5). */
  busMessagesIn: 0,
  busMessagesOut: 0,
  busBytesIn: 0,
  busBytesOut: 0,
};

export type Metrics = typeof metrics;

export function resetMetrics(): void {
  for (const key of Object.keys(metrics) as (keyof Metrics)[]) metrics[key] = 0;
}
