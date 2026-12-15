import type { ProxyOptions } from "vite";

export function engineProxy(target: string): ProxyOptions {
  return {
    target,
    changeOrigin: true,
    rewrite: (path) => path.replace(/^\/__engine/u, ""),
    configure(proxy) {
      proxy.on("proxyReq", (outgoing, incoming) => {
        const origin = forwardedOrigin(target, incoming.headers.host, incoming.headers.origin);
        if (origin !== undefined) outgoing.setHeader("Origin", origin);
      });
    },
  };
}

/** Only Vite's own loopback origin may be translated to the backend's same-origin request. */
export function forwardedOrigin(target: string, host?: string, origin?: string): string | undefined {
  if (host && /^(?:127\.0\.0\.1|localhost):\d+$/u.test(host) && origin === `http://${host}`)
    return new URL(target).origin;
  return origin;
}
