import { Socket } from 'node:net';
import { setTimeout as delay } from 'node:timers/promises';
import { stripVTControlCharacters } from 'node:util';

const localHosts = new Set(['localhost', '127.0.0.1', '[::1]', '::1']);

export function composeEndpoint(output) {
  const endpoints = stripVTControlCharacters(output)
    .trim()
    .split(/\r?\n/)
    .flatMap((line) => {
      const match = /^(127\.0\.0\.1|0\.0\.0\.0|\[::1\]|\[::\]):(\d+)$/.exec(line.trim());
      if (!match) return [];
      const port = Number(match[2]);
      if (!Number.isInteger(port) || port < 1 || port > 65535) return [];
      return [{ host: match[1].includes(':') ? '::1' : '127.0.0.1', port }];
    });
  const endpoint = endpoints.find((item) => item.host === '127.0.0.1') ?? endpoints[0];
  if (!endpoint)
    throw new Error(
      'Docker returned no usable published loopback port. Check docker compose port db 5432.',
    );
  return endpoint;
}

export function inspectedEndpoint(output, containerPort) {
  let ports;
  try {
    ports = JSON.parse(output);
  } catch {
    throw new Error('Docker returned invalid port-mapping JSON.');
  }
  if (ports !== null && (typeof ports !== 'object' || Array.isArray(ports)))
    throw new Error('Docker returned invalid port-mapping JSON.');
  const bindings = ports?.[`${containerPort}/tcp`];
  if (!Array.isArray(bindings) || bindings.length === 0)
    throw Object.assign(
      new Error(
        `Container has no published TCP binding for port ${containerPort}. Its internal health check does not verify host connectivity. Check docker compose ps and the service ports configuration; do not delete database volumes.`,
      ),
      { code: 'NO_PUBLISHED_PORT' },
    );
  const published = bindings.flatMap((binding) => {
    if (!binding || typeof binding.HostIp !== 'string' || typeof binding.HostPort !== 'string')
      return [];
    const host =
      binding.HostIp === '::' || binding.HostIp === '::1' ? `[${binding.HostIp}]` : binding.HostIp;
    return [`${host}:${binding.HostPort}`];
  });
  return composeEndpoint(published.join('\n'));
}

export function persistentDataVolume(output, service) {
  const destination = { db: '/var/lib/postgresql/data', redis: '/data' }[service];
  if (!destination)
    throw new Error('Container repair is restricted to local db and redis services.');
  let mounts;
  try {
    mounts = JSON.parse(output);
  } catch {
    throw new Error('Cannot verify the existing data volume. Container was not recreated.');
  }
  const dataMounts = Array.isArray(mounts)
    ? mounts.filter((mount) => mount?.Destination === destination)
    : [];
  const mount = dataMounts[0];
  if (
    dataMounts.length !== 1 ||
    mount?.Type !== 'volume' ||
    typeof mount.Name !== 'string' ||
    !/^[a-zA-Z0-9][a-zA-Z0-9_.-]*$/.test(mount.Name)
  )
    throw new Error(
      `Cannot verify a named data volume at ${destination}. Refusing automatic container repair.`,
    );
  return mount.Name;
}

export function localServiceUrl(raw, { endpoint, database } = {}) {
  let url;
  try {
    url = new URL(raw);
  } catch {
    throw new Error('Invalid local service URL. Check the local environment configuration.');
  }
  if (!['postgres:', 'postgresql:', 'redis:', 'rediss:'].includes(url.protocol))
    throw new Error('Unsupported local service protocol.');
  if (!localHosts.has(url.hostname))
    throw new Error(
      'Local verification requires a loopback service URL. Remote services are not modified.',
    );
  if (endpoint) {
    if (
      !['127.0.0.1', '::1'].includes(endpoint.host) ||
      !Number.isInteger(endpoint.port) ||
      endpoint.port < 1 ||
      endpoint.port > 65535
    )
      throw new Error('Invalid published loopback endpoint.');
    url.hostname = endpoint.host === '::1' ? '[::1]' : endpoint.host;
    url.port = String(endpoint.port);
  } else if (url.hostname === 'localhost') {
    url.hostname = '127.0.0.1';
  }
  if (database) url.pathname = `/${database}`;
  return url;
}

export function serviceEndpoint(url) {
  return {
    host: url.hostname.replace(/^\[|\]$/g, ''),
    port: Number(url.port || (url.protocol.startsWith('postgres') ? 5432 : 6379)),
  };
}

export async function waitForServiceTcp(endpoint, label, timeoutMs = 15000) {
  const deadline = performance.now() + timeoutMs;
  let code = 'ETIMEDOUT';
  while (performance.now() < deadline) {
    const error = await new Promise((resolve) => {
      const socket = new Socket();
      let finished = false;
      const finish = (value) => {
        if (finished) return;
        finished = true;
        socket.destroy();
        resolve(value);
      };
      socket.once('connect', () => finish(null));
      socket.once('error', finish);
      socket.setTimeout(Math.min(1000, Math.max(1, deadline - performance.now())), () =>
        finish({ code: 'ETIMEDOUT' }),
      );
      try {
        socket.connect(endpoint);
      } catch (error) {
        finish(error);
      }
    });
    if (!error) return;
    code =
      typeof error.code === 'string' && /^[A-Z0-9_]+$/.test(error.code) ? error.code : 'TCP_ERROR';
    if (['EACCES', 'EPERM', 'EINVAL', 'EAFNOSUPPORT'].includes(code)) break;
    await delay(Math.min(300, Math.max(0, deadline - performance.now())));
  }
  throw new Error(
    `${label}: host TCP connection to ${endpoint.host}:${endpoint.port} failed (${code}). Container Healthy checks run inside Docker; check the published port and Docker Desktop forwarding. No volume or credentials were reset.`,
  );
}
