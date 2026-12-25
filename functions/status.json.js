// Cloudflare Pages Function: machine-readable JSON readiness probe at `/status.json`.
import { handleStatusRequest } from './status.js';

export const onRequest = async ({ request, env }) => handleStatusRequest({ request, env, forceJson: true });
