import { PROTOCOL_VERSION } from '@whiteboard/protocol';
import { BoardRoom } from './room';

export { BoardRoom };

export interface Env {
  ROOMS: DurableObjectNamespace<BoardRoom>;
  ASSETS: Fetcher;
  ALLOWED_ORIGINS?: string;
}

export default {
  async fetch(request, env): Promise<Response> {
    const url = new URL(request.url);
    if (url.pathname === '/api/health') return Response.json({ ok: true, protocol: PROTOCOL_VERSION });
    if (url.pathname.startsWith('/api/')) return new Response('Not found', { status: 404 });
    return env.ASSETS.fetch(request);
  },
} satisfies ExportedHandler<Env>;
