// The shared task order (packages/e2ee model/optimistic) on two phones with a real encrypted
// sync against an in-memory server: both edit offline, then sync. Synthetic data only.
import { installE2eePlatform } from '@/core/e2ee/platform';
import { LocalVault } from '@/core/vault/localVault';
import { VaultSession } from '@/core/vault/session';
import {
  MobileWorkspace,
  VaultActivity,
  vaultIdFor,
} from '@/core/workspace/workspace';
import { SyncService } from '@/core/sync/syncService';
import { adapterFor } from '@/core/app/setup';
import { createTestDatabases } from '../jest/testDatabases';
import { fakeKeychain } from '../jest/fakeKeychain';
import { createFakeThreadServer } from '../jest/fakeThreadServer';

jest.setTimeout(60000);
const flags = require('@thread/e2ee/src/model/deviceNames').flags;
beforeAll(async () => {
  flags.DEVICE_NAMES_WRITE = false;
  await installE2eePlatform().sodium.ready;
});
afterAll(() => {
  flags.DEVICE_NAMES_WRITE = true;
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
type Server = ReturnType<typeof createFakeThreadServer>;

async function phone(server: Server) {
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
  const edit = (topic: string, args: any[]) =>
    session.use((store: any) => adapterFor(store).mutate(topic, args));
  const tasks = (): any[] =>
    session.use((store: any) => adapterFor(store).lists().tasks);
  return {
    workspace,
    sync,
    edit,
    tasks,
    order: () => tasks().map(t => t.title),
    changed: () =>
      sync.replica().pending().at(-1).value.changes.length as number,
  };
}

// Two phones on one account.
async function twoPhones() {
  const server = createFakeThreadServer(scope.vaultId);
  const a = await phone(server);
  await a.workspace.prepareIdentity();
  const kit = a.workspace.recoveryMaterial();
  await a.workspace.confirmRecovery(kit.code, kit.bytes);
  await a.workspace.registerIdentity();
  await a.workspace.activateEmpty();
  await a.sync.syncNow();
  const b = await phone(server);
  await b.workspace.relay('recipientPoll');
  await a.workspace.relay('ownerStart');
  await b.workspace.relay('recipientPoll');
  await a.workspace.relay('ownerPoll');
  await b.workspace.relay('recipientPoll');
  await a.workspace.relay('ownerApprove');
  await b.workspace.relay('recipientConfirm');
  await b.workspace.relay('recipientPoll');
  await b.sync.syncNow();
  return { a, b };
}
type Phone = Awaited<ReturnType<typeof phone>>;
async function settle(a: Phone, b: Phone) {
  for (const one of [a, b, a])
    expect(await one.sync.syncNow()).toMatchObject({
      pending: 0,
      conflicts: 0,
    });
}

const due = Date.parse('2026-10-21T14:59:00Z');

test('two phones adding, completing and moving offline end with the same order', async () => {
  const { a, b } = await twoPhones();
  for (const title of ['one', 'two', 'three', 'four'])
    a.edit('task/addTask', [{ tid: title, title }]);
  a.edit('task/addTask', [
    { tid: 'daily', title: 'daily', due_date: due, repeat_period: 'day' },
  ]);
  a.edit('task/updateTaskOrder', ['daily', 'three', false]);
  await settle(a, b);
  expect(b.order()).toEqual(['one', 'two', 'daily', 'three', 'four']);

  // Offline: both add at the end and move a task to the top (equal ranks), and one of them
  // completes the repeating task.
  a.edit('task/updateTaskDone', ['daily', true]);
  expect(a.changed()).toBe(2);
  a.edit('task/addTask', [{ tid: 'end-b', title: 'end-b' }]);
  a.edit('task/updateTaskOrder', ['four', 'one', false]);
  b.edit('task/addTask', [{ tid: 'end-a', title: 'end-a' }]);
  b.edit('task/updateTaskOrder', ['three', 'one', false]);
  await settle(a, b);
  const rank = (tid: string) =>
    a.tasks().find((t: any) => t.tid === tid).sort_rank;
  expect(rank('four')).toBe(rank('three'));
  expect(rank('end-a')).toBe(rank('end-b'));
  const both = [
    'four',
    'three',
    'one',
    'two',
    'daily',
    'daily',
    'end-a',
    'end-b',
  ];
  expect(a.order()).toEqual(both);
  expect(b.order()).toEqual(both);
  expect(a.tasks()[4].done).toBe(true);

  // The other phone takes the completion back.
  b.edit('task/undoRecurringCompletion', ['daily', { due_date: due }]);
  await settle(b, a);
  expect(a.order()).toEqual(both.filter((_, i) => i !== 4));
  expect(a.tasks()[4]).toMatchObject({ tid: 'daily', due_date: due });
  expect(b.tasks()).toEqual(a.tasks());
});

// With 40 or more tasks off the released numbering an edit also numbers the list again (evenOut in
// optimistic.js): the phones still agree, but of two moves made at once only one keeps its place.
// No screen moves tasks.
test.each([
  [36, true],
  [60, false],
])(
  'both phones making room in the same crowded place still agree (%i tasks)',
  async (count, keepsPlace) => {
    const { a, b } = await twoPhones();
    const titles = Array.from({ length: count }, (_, i) => 'c' + (10 + i));
    const [last, before] = [titles[count - 1], titles[count - 2]];
    // No space between any two of them.
    a.sync.replica().enqueue(
      titles.map((title, i) => ({
        objectId: title,
        baseVersion: '0',
        deleted: false,
        fields: [
          {
            slot: 0,
            value: {
              entityType: 'task',
              entityId: title,
              operation: 'upsert',
              version: '0',
              fields: {
                title,
                done: false,
                due_date: 0,
                sort_rank: String(i + 1),
              },
            },
          },
        ],
      })),
    );
    await settle(a, b);
    expect(b.order()).toEqual(titles);

    a.edit('task/updateTaskOrder', [last, 'c12', false]);
    b.edit('task/updateTaskOrder', [before, 'c15', false]);
    for (const one of [a, b]) {
      expect(one.changed()).toBeGreaterThan(1);
      expect(one.changed()).toBeLessThanOrEqual(100);
    }
    await settle(a, b);
    expect(b.tasks()).toEqual(a.tasks());
    expect([...a.order()].sort()).toEqual(titles);

    // Both can go on editing there.
    a.edit('task/updateTaskOrder', ['c30', 'c12', false]);
    b.edit('task/addTask', [{ tid: 'new', title: 'new' }]);
    await settle(b, a);
    const order = a.order();
    if (keepsPlace) expect(order[order.indexOf('c12') - 1]).toBe('c30');
    expect([...order].sort()).toEqual([...titles, 'new']);
    expect(order[order.length - 1]).toBe('new');
    expect(b.tasks()).toEqual(a.tasks());
  },
);
