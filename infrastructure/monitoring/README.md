# Operational signals

Poll `/api/v1/health` for liveness and `/api/v1/ready` for PostgreSQL/Redis readiness. Readiness failure must remove the instance from the load balancer. Alert on repeated 5xx, increasing save latency, database pool saturation, expired attempts still IN_PROGRESS, disk pressure, and backup/restore age.

The expiry sweeper runs every five seconds while the API is running. After downtime it catches up in batches of 100. Read and write paths also finalize expired attempts transactionally. Redis is currently checked for readiness; durable exam state lives in PostgreSQL. A distributed queue or shared rate limiter is required before scaling API instances.
