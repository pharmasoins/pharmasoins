import { proxyWellKnown } from '../../../cloudflare/worker/mcp-oauth-proxy.mjs';

export const onRequest = (context) => proxyWellKnown(context, '/.well-known/oauth-protected-resource/mcp');
