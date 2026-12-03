import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it } from 'vitest';
import {
  addCategory,
  addTransaction,
  addWallet,
  db,
  exportAllData,
  getAllSettings,
  getAllTransactions,
  getTransactionsByDate,
  importAllData,
  importBankTransactions,
  resetAllData,
  updateTransaction,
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

describe('bank import deduplication', () => {
  let cashId: number;
  let bankId: number;

  const row = (date: string, note: string, amount: number, type: 'expense' | 'income' = 'expense') => ({
    date,
    note,
    amount,
    type,
    categoryId: type === 'expense' ? 'other-exp' : 'other-inc',
  });

  beforeEach(async () => {
    await db.delete();
    await db.open();
    cashId = (await db.wallets.toArray())[0].id!;
    bankId = await addWallet({ name: 'Banco', icon: '🏦', color: '#0000ff' });
  });

  it('imports new rows, skips re-imports, handles overlapping files, and remembers edited imported rows per sketch', async () => {
    const marzo = [
      row('2026-03-01', 'Supermercado', 45.2),
      row('2026-03-02', 'Café', 2.5),
      row('2026-03-03', 'Nómina', 1800, 'income'),
      row('2026-03-04', 'Transporte', 12),
    ];

    // 1st import of marzo.csv (4 rows) -> 4 added
    expect(await importBankTransactions(marzo, cashId)).toBe(4);
    expect(await db.transactions.count()).toBe(4);

    // Same file again -> 0 added
    expect(await importBankTransactions(marzo, cashId)).toBe(0);
    expect(await db.transactions.count()).toBe(4);

    // marzo-ampliado.csv (same 4 + 6 new rows) -> 6 added
    const marzoAmpliado = [
      ...marzo,
      row('2026-03-05', 'Farmacia', 18.5),
      row('2026-03-06', 'Cine', 10),
      row('2026-03-07', 'Panadería', 3.4),
      row('2026-03-08', 'Libro', 22),
      row('2026-03-09', 'Gasolina', 55),
      row('2026-03-10', 'Cena', 34),
    ];
    expect(await importBankTransactions(marzoAmpliado, cashId)).toBe(6);
    expect(await db.transactions.count()).toBe(10);

    // Edit four of them: date, amount, description, wallet
    const allBeforeEdit = await getAllTransactions();
    const byNote = (n: string) => allBeforeEdit.find(t => t.note === n)!;

    await updateTransaction(byNote('Supermercado').id!, { date: '2026-03-15' });
    await updateTransaction(byNote('Café').id!, { amount: 3.0 });
    await updateTransaction(byNote('Farmacia').id!, { note: 'Parafarmacia' });
    await updateTransaction(byNote('Cine').id!, { walletId: bankId });

    // marzo-completo.csv (all original 10 rows + 1 new row) into original wallet -> 1 added, edits preserved
    const marzoCompleto = [
      ...marzoAmpliado,
      row('2026-03-11', 'Gimnasio', 40),
    ];
    expect(await importBankTransactions(marzoCompleto, cashId)).toBe(1);
    expect(await db.transactions.count()).toBe(11);

    const allAfter = await getAllTransactions();
    expect(allAfter.find(t => t.note === 'Supermercado')?.date).toBe('2026-03-15');
    expect(allAfter.find(t => t.note === 'Café')?.amount).toBe(3.0);
    expect(allAfter.find(t => t.note === 'Parafarmacia')).toBeDefined();
    expect(allAfter.find(t => t.note === 'Cine')?.walletId).toBe(bankId);
  });

  it('keeps identical rows within one statement and counts matches one for one', async () => {
    const twoCoffees = [
      row('2026-03-02', 'Café', 2.5),
      row('2026-03-02', 'Café', 2.5),
    ];
    expect(await importBankTransactions(twoCoffees, cashId)).toBe(2);
    expect(await importBankTransactions(twoCoffees, cashId)).toBe(0);

    const threeCoffees = [
      row('2026-03-02', 'Café', 2.5),
      row('2026-03-02', 'Café', 2.5),
      row('2026-03-02', 'Café', 2.5),
    ];
    expect(await importBankTransactions(threeCoffees, cashId)).toBe(1);
    expect(await db.transactions.count()).toBe(3);
  });

  it('matches manual transactions regardless of category, but isolates by target wallet', async () => {
    await addTransaction({
      amount: 15,
      type: 'expense',
      categoryId: 'food',
      note: 'Almuerzo',
      date: '2026-03-05',
      recurring: 'none',
      walletId: cashId,
    });

    // Same wallet, different category -> skipped
    expect(await importBankTransactions([row('2026-03-05', 'Almuerzo', 15)], cashId)).toBe(0);
    // Different wallet -> added
    expect(await importBankTransactions([row('2026-03-05', 'Almuerzo', 15)], bankId)).toBe(1);
  });

  it('does not remember original row for pre-fix transactions without importKey when edited', async () => {
    const id = await addTransaction({
      amount: 20,
      type: 'expense',
      categoryId: 'other-exp',
      note: 'Taxi',
      date: '2026-03-05',
      recurring: 'none',
      walletId: cashId,
    });
    await updateTransaction(id, { note: 'Uber' });

    expect(await importBankTransactions([row('2026-03-05', 'Taxi', 20)], cashId)).toBe(1);
    expect(await db.transactions.count()).toBe(2);
  });

  it('matches legacy transactions whose walletId was stored as a string', async () => {
    await db.transactions.add({
      amount: 45.1,
      type: 'expense',
      categoryId: 'other-exp',
      note: 'Supermercado',
      date: '2025-03-06',
      createdAt: '2025-03-07T10:00:00.000Z',
      recurring: 'none',
      walletId: String(bankId) as unknown as number,
    });

    expect(await importBankTransactions([row('2025-03-06', 'Supermercado', 45.1)], bankId)).toBe(0);
    expect(await db.transactions.count()).toBe(1);
  });

  it('does not re-add an edited import when a newest-first file also has a new purchase on its new date', async () => {
    expect(await importBankTransactions([row('2025-03-05', 'Cafe', 2.5)], cashId)).toBe(1);

    const [tx] = await getAllTransactions();
    await updateTransaction(tx.id!, { date: '2025-03-08' });

    const newestFirst = [
      row('2025-03-08', 'Cafe', 2.5),
      row('2025-03-05', 'Cafe', 2.5),
    ];
    expect(await importBankTransactions(newestFirst, cashId)).toBe(1);

    const all = await getAllTransactions();
    expect(all.map(t => t.date).sort()).toEqual(['2025-03-08', '2025-03-08']);
  });

  it('restores all bank-imported transactions from a backup and skips re-importing them', async () => {
    const rows = [
      row('2025-03-05', 'Cafe', 2.5),
      row('2025-03-05', 'Cafe', 2.5),
      row('2025-03-05', 'Panaderia', 3.2),
      row('2025-03-05', 'Taxi', 14),
      row('2025-03-06', 'Supermercado', 45.1),
      row('2025-03-06', 'Farmacia', 12.3),
      row('2025-03-07', 'Nomina', 1500, 'income'),
    ];
    expect(await importBankTransactions(rows, cashId)).toBe(7);

    const backup = await exportAllData();
    await resetAllData();
    expect(await db.transactions.count()).toBe(0);

    await importAllData(backup);
    expect(await db.transactions.count()).toBe(7);

    // Re-importing the same bank rows after restore adds nothing
    expect(await importBankTransactions(rows, cashId)).toBe(0);
    expect(await db.transactions.count()).toBe(7);

    // Re-importing the same backup again adds nothing
    await importAllData(backup);
    expect(await db.transactions.count()).toBe(7);
  });

  it('restores backup transactions that share the same date and createdAt without dropping any', async () => {
    const sharedTs = '2025-03-05T10:00:00.000Z';
    const backup = await exportAllData();
    backup.transactions = [
      { amount: 2.5, type: 'expense', categoryId: 'other-exp', note: 'Cafe', date: '2025-03-05', createdAt: sharedTs, recurring: 'none', walletId: cashId },
      { amount: 2.5, type: 'expense', categoryId: 'other-exp', note: 'Cafe', date: '2025-03-05', createdAt: sharedTs, recurring: 'none', walletId: cashId },
      { amount: 14, type: 'expense', categoryId: 'other-exp', note: 'Taxi', date: '2025-03-05', createdAt: sharedTs, recurring: 'none', walletId: cashId },
    ];

    await importAllData(backup);
    expect(await db.transactions.count()).toBe(3);

    // Second restore of the same backup should not duplicate
    await importAllData(backup);
    expect(await db.transactions.count()).toBe(3);
  });
});
