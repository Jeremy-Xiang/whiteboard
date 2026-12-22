import { env, exports } from 'cloudflare:workers';
import { evictDurableObject, runInDurableObject } from 'cloudflare:test';
import { expect, it } from 'vitest';

it('serves health', async () => {
  const response = await exports.default.fetch('https://example.com/api/health');
  expect(await response.json()).toEqual({ ok: true, protocol: 1 });
});

it('reads Durable Object SQLite back after eviction', async () => {
  const stub = env.ROOMS.get(env.ROOMS.idFromName('toolchain-proof'));
  await runInDurableObject(stub, (room, state) => {
    (room as { marker?: string }).marker = 'in memory';
    state.storage.sql.exec('INSERT INTO log (data) VALUES (?)', new Uint8Array([1, 2, 3]));
  });
  await evictDurableObject(stub);
  await runInDurableObject(stub, (room, state) => {
    expect((room as { marker?: string }).marker).toBeUndefined();
    const [row] = state.storage.sql.exec<{ data: ArrayBuffer }>('SELECT data FROM log').toArray();
    expect([...new Uint8Array(row!.data)]).toEqual([1, 2, 3]);
  });
});
