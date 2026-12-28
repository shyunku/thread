// A large edit split by size (#117.5) on the phone's store, crypto and sync, with a second
// phone editing the same task in between. Synthetic data and an in-memory server.
import { Buffer } from 'buffer';
import { installE2eePlatform } from '@/core/e2ee/platform';
import { LocalVault } from '@/core/vault/localVault';
import { VaultSession } from '@/core/vault/session';
import {
  MobileWorkspace,
  VaultActivity,
  vaultIdFor,
} from '@/core/workspace/workspace';
import { SyncService } from '@/core/sync/syncService';
import { createTestDatabases } from '../jest/testDatabases';
import { fakeKeychain } from '../jest/fakeKeychain';
import { createFakeThreadServer } from '../jest/fakeThreadServer';

const { ApplicationAdapter } = require('@thread/e2ee/src/applicationAdapter');
const nameFlags = require('@thread/e2ee/src/model/deviceNames').flags;

beforeAll(async () => {
  await installE2eePlatform().sodium.ready;
  nameFlags.DEVICE_NAMES_WRITE = false;
});
afterAll(() => {
  nameFlags.DEVICE_NAMES_WRITE = true;
});
const cleanups: (() => void)[] = [];
afterEach(() =>
  cleanups
    .splice(0)
    .reverse()
    .forEach(cleanup => cleanup()),
);

installE2eePlatform();
const scope = {
  environment: 'development' as const,
  accountId: 'u1',
  vaultId: vaultIdFor('development', 'u1'),
};

async function device(server: ReturnType<typeof createFakeThreadServer>) {
  const dbs = createTestDatabases();
  cleanups.push(dbs.cleanup);
  const vault = new LocalVault(scope, {
    openDatabase: dbs.openDatabase,
    keychain: fakeKeychain().keychain,
    bootId: () => 'count:1',
  });
  const session = new VaultSession(vault);
  await session.create();
  cleanups.push(() => {
    session.lock().catch(() => {});
  });
  const activity = new VaultActivity();
  const transport = () => server.transport;
  const workspace = new MobileWorkspace({
    session,
    transport,
    reauthenticate: async () => true,
    activity,
    onKeysChanged: () => sync.reset(),
  });
  const sync = new SyncService({ session, transport, activity });
  cleanups.push(() => sync.close());
  return {
    workspace,
    sync,
    app: () => new ApplicationAdapter(sync.replica()),
  };
}

test('a large edit reaches the server in parts and merges with another phone', async () => {
  const server = createFakeThreadServer(scope.vaultId);
  const a = await device(server);
  await a.workspace.prepareIdentity();
  const kit = a.workspace.recoveryMaterial();
  await a.workspace.confirmRecovery(kit.code, kit.bytes);
  await a.workspace.registerIdentity();
  await a.workspace.activateEmpty();
  await a.sync.syncNow();
  const memo = '가'.repeat(10000);
  const count = 25;
  for (let i = 0; i < count; i++)
    a.app().mutate('task/addTask', [{ tid: `t${i}`, title: `T${i}`, memo }]);
  expect(await a.sync.syncNow()).toMatchObject({ pending: 0, conflicts: 0 });

  const b = await device(server);
  await b.workspace.relay('recipientPoll');
  await a.workspace.relay('ownerStart');
  await b.workspace.relay('recipientPoll');
  await a.workspace.relay('ownerPoll');
  await b.workspace.relay('recipientPoll');
  await a.workspace.relay('ownerApprove');
  await b.workspace.relay('recipientConfirm');
  await b.workspace.relay('recipientPoll');
  await b.sync.syncNow();
  expect(b.app().lists().tasks).toHaveLength(count);

  // Offline on A: every task is marked done in one edit. B renames one of them first.
  const replica = a.sync.replica();
  const changes = replica.store
    .entries('visible', '', 256)
    .filter((item: any) => item.value.fields[0].value.entityType === 'task')
    .map(({ value }: any) => {
      const row = value.fields[0].value;
      return {
        objectId: value.objectId,
        baseVersion: value.version,
        deleted: false,
        fields: [
          { slot: 0, value: { ...row, fields: { ...row.fields, done: true } } },
        ],
      };
    });
  const drafts = replica.enqueueSplit(changes);
  expect(drafts.length).toBeGreaterThan(1);
  const first = changes[0].fields[0].value.entityId;
  b.app().mutate('task/updateTaskTitle', [first, '다른 폰 제목']);
  expect(await b.sync.syncNow()).toMatchObject({ pending: 0, conflicts: 0 });

  const sent = server.accepted.length;
  expect(await a.sync.syncNow()).toMatchObject({ pending: 0, conflicts: 0 });
  expect(server.accepted.length - sent).toBeGreaterThan(1);
  for (const { record } of server.accepted)
    expect(Buffer.from(record, 'base64').length).toBeLessThan(1024 * 1024);
  await b.sync.syncNow();
  const shown = (d: typeof a) =>
    d
      .app()
      .lists()
      .tasks.map((t: any) => [t.tid, t.title, t.done, t.memo === memo]);
  expect(shown(a)).toEqual(shown(b));
  expect(shown(a).every((t: any[]) => t[2] && t[3])).toBe(true);
  expect(shown(a).find((t: any[]) => t[0] === first)[1]).toBe('다른 폰 제목');
});
