import { BOARD_ID_RE, CLOSE, PROTOCOL_VERSION, encodeMessage } from '@whiteboard/protocol';
import { BoardRoom } from './room';

export { BoardRoom };

export interface Env {
  ROOMS: DurableObjectNamespace<BoardRoom>;
  ASSETS: Fetcher;
  ALLOWED_ORIGINS?: string;
}

const SOCKET_ROUTE = /^\/api\/boards\/([^/]*)\/ws$/;

/** Accept, then close, so that a browser can read why. */
function refuse(code: number, message: string): Response {
  const { 0: client, 1: server } = new WebSocketPair();
  server.accept();
  server.send(encodeMessage({ t: 'error', code, message }));
  server.close(code, message);
  return new Response(null, { status: 101, webSocket: client });
}

function originAllowed(request: Request, url: URL, env: Env): boolean {
  const origin = request.headers.get('Origin');
  if (!origin) return false;
  return origin === url.origin || (env.ALLOWED_ORIGINS?.split(',').includes(origin) ?? false);
}

export default {
  async fetch(request, env): Promise<Response> {
    const url = new URL(request.url);
    if (url.pathname === '/api/health') return Response.json({ ok: true, protocol: PROTOCOL_VERSION });
    const boardId = SOCKET_ROUTE.exec(url.pathname)?.[1];
    if (boardId !== undefined) {
      if (request.headers.get('Upgrade')?.toLowerCase() !== 'websocket') {
        return new Response('Expected a WebSocket', { status: 426 });
      }
      if (!originAllowed(request, url, env)) return new Response('Origin not allowed', { status: 403 });
      if (url.searchParams.get('v') !== String(PROTOCOL_VERSION)) {
        return refuse(CLOSE.unsupportedVersion, 'Unsupported version, please reload');
      }
      if (!BOARD_ID_RE.test(boardId)) return refuse(CLOSE.badMessage, 'Bad board ID');
      return env.ROOMS.get(env.ROOMS.idFromName(boardId)).fetch(request);
    }
    if (url.pathname.startsWith('/api/')) return new Response('Not found', { status: 404 });
    return env.ASSETS.fetch(request);
  },
} satisfies ExportedHandler<Env>;
