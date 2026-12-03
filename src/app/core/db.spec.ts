import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it } from 'vitest';
import {
  addCategory,
  addTransaction,
  addWallet,
  db,
  exportAllData,
  getAllSettings,
  getTransactionsByDate,
  importAllData,
  resetAllData,
  upsertBudget,
  upsertSetting,
} from './db';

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

  it('shouldResetDatabaseToFreshInstallDefaultsWhenResetAllDataIsCalled', async () => {
    await spend('2026-01-01');
    await addCategory({ id: 'custom-cat', name: 'Custom', icon: '🎯', color: '#123456', type: 'expense', isDefault: false });
    await upsertSetting('currency', 'USD');
    await upsertSetting('currencySymbol', '$');
    await upsertSetting('monthStartDay', 15);
    await upsertSetting('zbbMode', true);
    await upsertBudget('food', 250);
    await addWallet({ name: 'Bank', icon: '🏦', color: '#0000ff' });

    await resetAllData();

    expect(await db.transactions.count()).toBe(0);
    expect(await db.budgets.count()).toBe(0);

    const categories = await db.categories.toArray();
    expect(categories).toHaveLength(10);
    expect(categories.some(c => c.id === 'custom-cat')).toBe(false);
    expect(categories.some(c => c.id === 'food' && c.name === 'Comida')).toBe(true);

    expect(await getAllSettings()).toEqual({
      currency: 'EUR',
      currencySymbol: '€',
      monthStartDay: 1,
    });

    const wallets = await db.wallets.toArray();
    expect(wallets).toHaveLength(1);
    expect(wallets[0].name).toBe('Cash');

    await spend('2026-01-02');
    expect((await getTransactionsByDate('2026-01-02')).length).toBe(1);
  });
});
