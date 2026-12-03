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
});
