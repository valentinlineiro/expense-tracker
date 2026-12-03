import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it } from 'vitest';
import { addTransaction, db, exportAllData, getTransactionsByDate, importAllData } from './db';

const spend = (date: string) =>
  addTransaction({ amount: 10, type: 'expense', categoryId: 'food', note: '', date, recurring: 'none' });

describe('database', () => {
  beforeEach(async () => {
    await db.delete();
    await db.open();
  });

  it('shouldSeedDefaultCategoriesAndAWalletWhenTheDatabaseIsNew', async () => {
    expect(await db.categories.count()).toBe(10);
    expect(await db.wallets.count()).toBe(1);
  });

  it('shouldListOnlyThatDaysTransactionsWhenAskedByDate', async () => {
    await spend('2026-01-01');
    await spend('2026-01-02');
    expect((await getTransactionsByDate('2026-01-02')).map((t) => t.date)).toEqual(['2026-01-02']);
  });

  it('shouldNotDuplicateTransactionsWhenTheSameBackupIsImportedTwice', async () => {
    await spend('2026-01-01');
    const backup = await exportAllData();
    await importAllData(backup);
    await importAllData(backup);
    expect(await db.transactions.count()).toBe(1);
  });
});
