import { proxyOAuthRoute } from '../../cloudflare/worker/mcp-oauth-proxy.mjs';

export const onRequest = (context) => proxyOAuthRoute(context);
