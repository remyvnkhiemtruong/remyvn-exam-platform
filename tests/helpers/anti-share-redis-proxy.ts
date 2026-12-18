import {
  createConnection,
  createServer,
  type AddressInfo,
  type Server,
  type Socket,
} from 'node:net';

export type RedisProxyMode = 'PASS_THROUGH' | 'REFUSE' | 'BLACKHOLE' | 'RESET_ON_DATA';

export interface RedisProxyOptions {
  /** Upstream host (default 127.0.0.1). */
  targetHost?: string;
  /** Upstream port (default 56379, matching docker-compose Redis test service). */
  targetPort?: number;
  /** Optional Redis URL to parse host/port/auth/db from (overrides targetHost/targetPort). */
  targetUrl?: string;
  /** Initial proxy operating mode (default PASS_THROUGH). */
  initialMode?: RedisProxyMode;
  /** Optional artificial latency (ms) applied when forwarding client->upstream chunks. */
  latencyMs?: number;
}

export interface RedisProxyStats {
  mode: RedisProxyMode;
  totalConnections: number;
  activeConnections: number;
  droppedConnections: number;
  bytesToUpstream: number;
  bytesToClient: number;
}

interface SocketPair {
  client: Socket;
  upstream: Socket | null;
}

/**
 * Local TCP proxy for simulating deterministic Redis outages, network blackholes, and
 * mid-command TCP resets (Ca 10) without touching system Redis/Memurai services.
 */
export class AntiShareRedisProxy {
  private server: Server | null = null;
  private port = 0;
  private targetHost: string;
  private targetPort: number;
  private authPrefix = '';
  private dbPath = '';
  private mode: RedisProxyMode;
  private latencyMs: number;
  private pairs = new Set<SocketPair>();

  private totalConnections = 0;
  private droppedConnections = 0;
  private bytesToUpstream = 0;
  private bytesToClient = 0;

  constructor(options: RedisProxyOptions = {}) {
    this.mode = options.initialMode ?? 'PASS_THROUGH';
    this.latencyMs = options.latencyMs ?? 0;
    if (options.targetUrl) {
      const parsed = new URL(options.targetUrl);
      this.targetHost = parsed.hostname === 'localhost' ? '127.0.0.1' : parsed.hostname;
      this.targetPort = parsed.port ? Number(parsed.port) : 6379;
      if (parsed.username || parsed.password) {
        this.authPrefix = `${parsed.username}:${parsed.password}@`;
      }
      this.dbPath = parsed.pathname && parsed.pathname !== '/' ? parsed.pathname : '';
    } else {
      this.targetHost = options.targetHost ?? '127.0.0.1';
      this.targetPort = options.targetPort ?? 56379;
    }
  }

  get listenPort(): number {
    if (!this.server) throw new Error('Redis proxy has not been started.');
    return this.port;
  }

  get url(): string {
    return `redis://${this.authPrefix}127.0.0.1:${this.listenPort}${this.dbPath}`;
  }

  getMode(): RedisProxyMode {
    return this.mode;
  }

  setLatencyMs(ms: number): void {
    this.latencyMs = Math.max(0, ms);
  }

  getStats(): RedisProxyStats {
    return {
      mode: this.mode,
      totalConnections: this.totalConnections,
      activeConnections: this.pairs.size,
      droppedConnections: this.droppedConnections,
      bytesToUpstream: this.bytesToUpstream,
      bytesToClient: this.bytesToClient,
    };
  }

  async start(): Promise<void> {
    if (this.server) return;
    const srv = createServer((clientSocket) => {
      this.handleConnection(clientSocket);
    });
    await new Promise<void>((resolve, reject) => {
      srv.once('error', reject);
      srv.listen(0, '127.0.0.1', () => {
        srv.off('error', reject);
        const addr = srv.address() as AddressInfo;
        this.port = addr.port;
        this.server = srv;
        resolve();
      });
    });
  }

  /**
   * Switches proxy behavior immediately:
   * - PASS_THROUGH: normal bidirectional TCP forwarding.
   * - REFUSE: drops all active sockets and immediately closes new connections.
   * - BLACKHOLE: stops forwarding data (triggers client command/connect timeouts).
   * - RESET_ON_DATA: resets connection when the next client command arrives.
   */
  setMode(nextMode: RedisProxyMode): void {
    this.mode = nextMode;
    if (nextMode === 'REFUSE') {
      this.disconnectAll();
    } else if (nextMode === 'BLACKHOLE') {
      for (const pair of this.pairs) {
        pair.client.pause();
        pair.upstream?.pause();
      }
    } else if (nextMode === 'PASS_THROUGH') {
      for (const pair of this.pairs) {
        pair.client.resume();
        pair.upstream?.resume();
      }
    }
  }

  /** Forcefully closes all currently active connections while keeping the listener up. */
  disconnectAll(): void {
    for (const pair of Array.from(this.pairs)) {
      this.destroyPair(pair, true);
    }
  }

  async close(): Promise<void> {
    this.disconnectAll();
    if (!this.server) return;
    const srv = this.server;
    this.server = null;
    await new Promise<void>((resolve) => {
      srv.close(() => resolve());
    });
  }

  private destroyPair(pair: SocketPair, countAsDropped: boolean): void {
    if (!this.pairs.delete(pair)) return;
    if (countAsDropped) this.droppedConnections += 1;
    if (!pair.client.destroyed) pair.client.destroy();
    if (pair.upstream && !pair.upstream.destroyed) pair.upstream.destroy();
  }

  private handleConnection(client: Socket): void {
    this.totalConnections += 1;
    client.setNoDelay(true);

    if (this.mode === 'REFUSE') {
      this.droppedConnections += 1;
      client.destroy();
      return;
    }

    const pair: SocketPair = { client, upstream: null };
    this.pairs.add(pair);

    const cleanup = () => {
      this.destroyPair(pair, false);
    };

    client.on('error', cleanup);
    client.on('close', cleanup);

    if (this.mode === 'BLACKHOLE') {
      client.pause();
      return;
    }

    const upstream = createConnection({
      host: this.targetHost,
      port: this.targetPort,
    });
    upstream.setNoDelay(true);
    pair.upstream = upstream;

    upstream.on('error', () => {
      this.destroyPair(pair, true);
    });
    upstream.on('close', cleanup);

    client.on('data', (chunk: Buffer) => {
      if (this.mode === 'REFUSE') {
        this.destroyPair(pair, true);
        return;
      }
      if (this.mode === 'RESET_ON_DATA') {
        this.droppedConnections += 1;
        this.pairs.delete(pair);
        if (typeof client.resetAndDestroy === 'function') {
          client.resetAndDestroy();
        } else {
          client.destroy();
        }
        if (pair.upstream && !pair.upstream.destroyed) {
          pair.upstream.destroy();
        }
        return;
      }
      if (this.mode === 'BLACKHOLE') {
        return;
      }
      this.bytesToUpstream += chunk.length;
      const forward = () => {
        if (!upstream.destroyed && this.mode === 'PASS_THROUGH') {
          upstream.write(chunk);
        }
      };
      if (this.latencyMs > 0) {
        setTimeout(forward, this.latencyMs);
      } else {
        forward();
      }
    });

    upstream.on('data', (chunk: Buffer) => {
      if (this.mode !== 'PASS_THROUGH') return;
      this.bytesToClient += chunk.length;
      if (!client.destroyed) {
        client.write(chunk);
      }
    });
  }
}
