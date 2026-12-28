// The same row made on two phones before they sync (#117.5, packages/e2ee rebase sentElsewhere): both
// complete one occurrence of a repeating task, or both put a category on a task. Every list then
// failed with CANONICAL_ID_COLLISION. Real encrypted sync, in-memory server, synthetic data only.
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
import { buildModel } from '@/core/model/view';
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
    lists: (): any => session.use((store: any) => adapterFor(store).lists()),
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

test('both phones completing the same occurrence and adding the same category keep one of each', async () => {
  const { a, b } = await twoPhones();
  a.edit('category/createCategory', [{ cid: 'c', title: 'C' }]);
  a.edit('task/addTask', [
    { tid: 'daily', title: 'daily', due_date: due, repeat_period: 'day' },
  ]);
  a.edit('task/createSubtask', [{ sid: 's', title: 'sub' }, 'daily']);
  a.edit('task/addTask', [{ tid: 'plain', title: 'plain' }]);
  await settle(a, b);

  for (const one of [a, b]) {
    one.edit('task/updateTaskDone', ['daily', true]);
    one.edit('task/addTaskCategory', ['plain', 'c']);
  }
  await settle(a, b);
  expect(a.tasks().map(t => [t.title, t.done])).toEqual([
    ['daily', true],
    ['daily', false],
    ['plain', false],
  ]);
  expect(a.lists().subtasks).toHaveLength(2);
  expect(a.lists().relations).toEqual([{ tid: 'plain', cid: 'c' }]);
  expect(b.lists()).toEqual(a.lists());

  // Both go on: one takes the completion back, the other takes the category off.
  b.edit('task/undoRecurringCompletion', [
    'daily',
    { due_date: a.tasks()[0].due_date },
  ]);
  a.edit('task/deleteTaskCategory', ['plain', 'c']);
  await settle(a, b);
  expect(b.tasks().map(t => t.tid)).toEqual(['daily', 'plain']);
  expect(b.lists().relations).toEqual([]);
  expect(b.lists()).toEqual(a.lists());
});

// One phone deletes a task or a category while the other, offline, adds a subtask to that task or puts
// the category on a task: the added row stays without its task or category (entities leftoverRows).
test('rows left without their task or category show nowhere and hold up no edit', async () => {
  const { a, b } = await twoPhones();
  for (const cid of ['c', 'k'])
    a.edit('category/createCategory', [{ cid, title: cid }]);
  a.edit('task/addTask', [{ tid: 'gone', title: 'gone' }]);
  a.edit('task/addTask', [
    { tid: 'daily', title: 'daily', due_date: due, repeat_period: 'day' },
  ]);
  await settle(a, b);

  a.edit('task/deleteTask', ['gone']);
  a.edit('category/deleteCategory', ['c']);
  b.edit('task/createSubtask', [{ sid: 's', title: 'sub' }, 'gone']);
  b.edit('task/addTaskCategory', ['gone', 'k']);
  b.edit('task/addTaskCategory', ['daily', 'c']);
  await settle(a, b);
  expect(b.lists()).toEqual(a.lists());
  expect(a.lists()).toMatchObject({ subtasks: [], relations: [] });
  const model = buildModel(a.lists());
  expect(model.tasks.map(t => [t.tid, t.categories])).toEqual([['daily', []]]);

  // The categories screen deletes "k" (only the deleted task has it), and "daily" is completed.
  a.edit('category/deleteCategory', ['k']);
  a.edit('task/updateTaskDone', ['daily', true]);
  await settle(a, b);
  expect(b.lists()).toEqual(a.lists());
  expect(b.tasks().map(t => [t.title, t.done])).toEqual([
    ['daily', true],
    ['daily', false],
  ]);
  expect(b.lists().categories).toEqual([]);
});
