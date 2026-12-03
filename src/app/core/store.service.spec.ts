import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { addTransaction, addWallet, db, getAllTransactions } from './db';
import { StoreService } from './store.service';

describe('StoreService recurring series', () => {
  beforeEach(async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    await db.delete();
    await db.open();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('treats recurring transactions with different notes or wallets as separate series', async () => {
    vi.setSystemTime(new Date(2026, 11, 20, 12, 0, 0));
    const cashId = (await db.wallets.toArray())[0].id!;
    const bankId = await addWallet({ name: 'Banco', icon: '🏦', color: '#0000ff' });

    const store = new StoreService();
    await store.init();

    await store.addTransaction({
      amount: 10,
      type: 'expense',
      categoryId: 'leisure',
      note: 'Netflix',
      date: '2026-11-15',
      recurring: 'monthly',
      walletId: cashId,
    });
    await store.addTransaction({
      amount: 10,
      type: 'expense',
      categoryId: 'leisure',
      note: 'Spotify',
      date: '2026-11-20',
      recurring: 'monthly',
      walletId: cashId,
    });
    await store.addTransaction({
      amount: 10,
      type: 'expense',
      categoryId: 'leisure',
      note: 'Spotify',
      date: '2026-11-20',
      recurring: 'monthly',
      walletId: bankId,
    });

    await store.init();

    const txs = await getAllTransactions();
    const decTxs = txs.filter(t => t.date.startsWith('2026-12'));
    expect(decTxs).toHaveLength(3);
    expect(decTxs.map(t => `${t.note}|${t.walletId}|${t.date}`).sort()).toEqual([
      `Netflix|${cashId}|2026-12-15`,
      `Spotify|${bankId}|2026-12-20`,
      `Spotify|${cashId}|2026-12-20`,
    ].sort());
  });

  it('handles legacy v3 data, edits without duplicates, and catch-up rules per sketch', async () => {
    vi.setSystemTime(new Date(2026, 11, 20, 12, 0, 0));
    const cashId = (await db.wallets.toArray())[0].id!;
    const bankId = await addWallet({ name: 'Banco', icon: '🏦', color: '#0000ff' });

    // Seed v3-format transactions (no seriesId)
    await addTransaction({ amount: 10, type: 'expense', categoryId: 'leisure', note: 'Netflix', date: '2026-11-15', recurring: 'monthly', walletId: cashId });
    await addTransaction({ amount: 10, type: 'expense', categoryId: 'leisure', note: 'Gimnasio', date: '2026-08-15', recurring: 'monthly', walletId: cashId });
    await addTransaction({ amount: 10, type: 'expense', categoryId: 'leisure', note: 'Spotify', date: '2026-08-20', recurring: 'monthly', walletId: cashId });
    await addTransaction({ amount: 10, type: 'expense', categoryId: 'leisure', note: 'Gimnasio', date: '2026-08-20', recurring: 'monthly', walletId: bankId });
    await addTransaction({ amount: 25, type: 'expense', categoryId: 'home', note: 'Seguro', date: '2026-10-10', recurring: 'monthly', walletId: cashId });
    await addTransaction({ amount: 25, type: 'expense', categoryId: 'home', note: 'Seguro hogar', date: '2026-11-10', recurring: 'monthly', walletId: cashId });
    await addTransaction({ amount: 50, type: 'expense', categoryId: 'leisure', note: 'Club', date: '2026-10-05', recurring: 'monthly', walletId: cashId });

    // First start on 2026-12-20
    const store1 = new StoreService();
    await store1.init();

    const summarize = (txs: Awaited<ReturnType<typeof getAllTransactions>>) =>
      txs.map(t => `${t.amount}|${t.note}|${t.walletId}|${t.date}`).sort();

    const afterFirstStart = await getAllTransactions();
    expect(summarize(afterFirstStart)).toEqual([
      `10|Gimnasio|${bankId}|2026-08-20`,
      `10|Gimnasio|${bankId}|2026-12-20`,
      `10|Gimnasio|${cashId}|2026-08-15`,
      `10|Netflix|${cashId}|2026-11-15`,
      `10|Spotify|${cashId}|2026-08-20`,
      `10|Spotify|${cashId}|2026-12-20`,
      `25|Seguro hogar|${cashId}|2026-11-10`,
      `25|Seguro|${cashId}|2026-10-10`,
      `50|Club|${cashId}|2026-10-05`,
      `50|Club|${cashId}|2026-11-05`,
      `50|Club|${cashId}|2026-12-05`,
    ].sort());

    // Same day edits: move Spotify (2026-12-20) to Banco, rename Gimnasio (Banco, 2026-12-20) to Pilates
    const spotifyDec = afterFirstStart.find(t => t.note === 'Spotify' && t.date === '2026-12-20')!;
    const gimnasioBankDec = afterFirstStart.find(t => t.note === 'Gimnasio' && t.walletId === bankId && t.date === '2026-12-20')!;
    await store1.updateTransaction(spotifyDec.id!, { walletId: bankId });
    await store1.updateTransaction(gimnasioBankDec.id!, { note: 'Pilates' });

    // Second start on 2027-01-22
    vi.setSystemTime(new Date(2027, 0, 22, 12, 0, 0));
    const store2 = new StoreService();
    await store2.init();

    const afterJanStart = await getAllTransactions();
    expect(summarize(afterJanStart)).toEqual([
      `10|Gimnasio|${bankId}|2026-08-20`,
      `10|Gimnasio|${cashId}|2026-08-15`,
      `10|Gimnasio|${cashId}|2027-01-15`,
      `10|Netflix|${cashId}|2026-11-15`,
      `10|Netflix|${cashId}|2027-01-15`,
      `10|Pilates|${bankId}|2026-12-20`,
      `10|Pilates|${bankId}|2027-01-20`,
      `10|Spotify|${bankId}|2026-12-20`,
      `10|Spotify|${bankId}|2027-01-20`,
      `10|Spotify|${cashId}|2026-08-20`,
      `25|Seguro hogar|${cashId}|2026-11-10`,
      `25|Seguro hogar|${cashId}|2027-01-10`,
      `25|Seguro|${cashId}|2026-10-10`,
      `25|Seguro|${cashId}|2027-01-10`,
      `50|Club|${cashId}|2026-10-05`,
      `50|Club|${cashId}|2026-11-05`,
      `50|Club|${cashId}|2026-12-05`,
      `50|Club|${cashId}|2027-01-05`,
    ].sort());

    // Reopen on 2027-01-22: nothing created twice
    const store3 = new StoreService();
    await store3.init();
    const afterReopen = await getAllTransactions();
    expect(summarize(afterReopen)).toEqual(summarize(afterJanStart));
  });

  it('stops a recurring series only when its newest entry is set to none or deleted', async () => {
    vi.setSystemTime(new Date(2026, 2, 10, 12, 0, 0)); // 2026-03-10
    const cashId = (await db.wallets.toArray())[0].id!;

    const store1 = new StoreService();
    await store1.init();

    for (const note of ['Gym', 'Netflix', 'Control', 'Spotify', 'Agua']) {
      await store1.addTransaction({
        amount: 13,
        type: 'expense',
        categoryId: 'leisure',
        note,
        date: '2026-03-09',
        recurring: 'daily',
        walletId: cashId,
      });
    }

    // Reload on 2026-03-10 -> creates 2026-03-10 entries
    const store2 = new StoreService();
    await store2.init();

    const onMar10 = await getAllTransactions();
    const findTx = (note: string, date: string) =>
      onMar10.find(t => t.note === note && t.date === date)!;

    await store2.updateTransaction(findTx('Spotify', '2026-03-10').id!, { amount: 24, recurring: 'daily' });
    await store2.updateTransaction(findTx('Agua', '2026-03-10').id!, { amount: 25, recurring: 'daily' });

    // Gym: 10 Mar (newest) set to "No"
    await store2.updateTransaction(findTx('Gym', '2026-03-10').id!, { recurring: 'none' });
    // Netflix: 10 Mar (newest) deleted
    await store2.deleteTransaction(findTx('Netflix', '2026-03-10').id!);
    // Spotify: 9 Mar (older) deleted
    await store2.deleteTransaction(findTx('Spotify', '2026-03-09').id!);
    // Agua: 9 Mar (older) set to "No"
    await store2.updateTransaction(findTx('Agua', '2026-03-09').id!, { recurring: 'none' });

    // Advance to 2026-03-11 and reload
    vi.setSystemTime(new Date(2026, 2, 11, 12, 0, 0));
    const store3 = new StoreService();
    await store3.init();

    const allAfter = await getAllTransactions();
    const mar11 = allAfter.filter(t => t.date === '2026-03-11');
    expect(mar11.map(t => `${t.note}|${t.amount}|${t.recurring}`).sort()).toEqual([
      'Agua|25|daily',
      'Control|13|daily',
      'Spotify|24|daily',
    ]);

    const datesFor = (note: string) =>
      allAfter.filter(t => t.note === note).map(t => t.date).sort();

    expect(datesFor('Gym')).toEqual(['2026-03-09', '2026-03-10']);
    expect(datesFor('Netflix')).toEqual(['2026-03-09']);
    expect(datesFor('Spotify')).toEqual(['2026-03-10', '2026-03-11']);
    expect(datesFor('Agua')).toEqual(['2026-03-09', '2026-03-10', '2026-03-11']);
  });

  it('resumes a stopped series on undo-delete or re-enabling recurring, and stays stopped when editing older entry', async () => {
    vi.setSystemTime(new Date(2026, 2, 10, 12, 0, 0));
    const cashId = (await db.wallets.toArray())[0].id!;

    const store1 = new StoreService();
    await store1.init();

    await store1.addTransaction({
      amount: 10, type: 'expense', categoryId: 'leisure', note: 'UndoMe',
      date: '2026-03-09', recurring: 'daily', walletId: cashId,
    });
    await store1.addTransaction({
      amount: 10, type: 'expense', categoryId: 'leisure', note: 'StayStopped',
      date: '2026-03-09', recurring: 'daily', walletId: cashId,
    });

    const store2 = new StoreService();
    await store2.init();

    const txs = await getAllTransactions();
    const undoNewest = txs.find(t => t.note === 'UndoMe' && t.date === '2026-03-10')!;
    const stayNewest = txs.find(t => t.note === 'StayStopped' && t.date === '2026-03-10')!;
    const stayOlder = txs.find(t => t.note === 'StayStopped' && t.date === '2026-03-09')!;

    // Delete newest of UndoMe, then undo by re-adding with same seriesId
    const { id: _id, createdAt: _ca, ...undoPayload } = undoNewest;
    await store2.deleteTransaction(undoNewest.id!);
    await store2.addTransaction(undoPayload);

    // Delete newest of StayStopped, then edit older entry's amount (without changing recurring)
    await store2.deleteTransaction(stayNewest.id!);
    await store2.updateTransaction(stayOlder.id!, { amount: 99, recurring: 'daily' });

    vi.setSystemTime(new Date(2026, 2, 11, 12, 0, 0));
    const store3 = new StoreService();
    await store3.init();

    const mar11 = (await getAllTransactions()).filter(t => t.date === '2026-03-11');
    expect(mar11.map(t => t.note)).toEqual(['UndoMe']);
  });
});
