declare namespace Cloudflare {
  interface Env {
    ROOMS: DurableObjectNamespace<import('../src/room').BoardRoom>;
    ASSETS: Fetcher;
    ALLOWED_ORIGINS?: string;
  }
  interface GlobalProps {
    mainModule: typeof import('../src/index');
    durableNamespaces: 'BoardRoom';
  }
}
