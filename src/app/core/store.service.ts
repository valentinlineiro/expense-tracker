import { Injectable, signal, computed } from '@angular/core';
import { parseISO } from 'date-fns';
import {
  Transaction, Category, Budget, RecurringInterval, Wallet,
  addTransaction, updateTransaction, deleteTransaction, getTransactionById, assignSeriesIds,
  getAllCategories, addCategory, deleteCategory,
  getAllSettings, upsertSetting,
  getAllBudgets, upsertBudget, deleteBudget,
  getAllWallets, addWallet, updateWallet, deleteWallet,
  getTransactionsByDate, getTransactionsByMonth, getTransactionsLast6Months, getAllTransactions,
  getRecurringTransactions, getTransactionsBySeriesId,
} from './db';
import { today, toDateStr } from './utils';

@Injectable({ providedIn: 'root' })
export class StoreService {
  // ── Signals ───────────────────────────────────────────────────────────────

  readonly transactions = signal<Transaction[]>([]);
  readonly categories = signal<Category[]>([]);
  readonly settings = signal<Record<string, unknown>>({});
  readonly budgets = signal<Budget[]>([]);
  readonly wallets = signal<Wallet[]>([]);
  readonly netBalance = signal(0);

  // Derived
  readonly currencySymbol = computed(() => (this.settings()['currencySymbol'] as string) ?? '€');
  readonly todayTransactions = computed(() =>
    this.transactions().filter(t => t.date === today()).sort(
      (a, b) => b.createdAt.localeCompare(a.createdAt)
    )
  );
  readonly expenseCategories = computed(() =>
    this.categories().filter(c => c.type === 'expense' || c.type === 'both')
  );
  readonly incomeCategories = computed(() =>
    this.categories().filter(c => c.type === 'income' || c.type === 'both')
  );
  readonly budgetMap = computed(() =>
    new Map(this.budgets().map(b => [b.categoryId, b.monthlyLimit]))
  );
  readonly zbbMode = computed(() => Boolean(this.settings()['zbbMode']));

  // ── Init ──────────────────────────────────────────────────────────────────

  private recurringTimer?: ReturnType<typeof setTimeout>;
  private recurringCheckPromise: Promise<void> | null = null;

  async init(): Promise<void> {
    const [txs, cats, settings, budgets, wallets] = await Promise.all([
      getTransactionsByDate(today()),
      getAllCategories(),
      getAllSettings(),
      getAllBudgets(),
      getAllWallets(),
    ]);
    this.transactions.set(txs);
    this.categories.set(cats);
    this.settings.set(settings);
    this.budgets.set(budgets);
    this.wallets.set(wallets);

    await this.refreshNetBalance();
    await this.checkRecurring();
    this.scheduleRecurringCheck();
  }

  // ── Recurring auto-create ─────────────────────────────────────────────────

  private async checkRecurring(): Promise<void> {
    if (this.recurringCheckPromise) return this.recurringCheckPromise;
    this.recurringCheckPromise = this.runRecurringCheck().finally(() => {
      this.recurringCheckPromise = null;
    });
    return this.recurringCheckPromise;
  }

  private async runRecurringCheck(): Promise<void> {
    const recurring = await getRecurringTransactions();
    if (!recurring.length) return;

    const todayStr = today();
    await this.migrateLegacySeries(recurring, todayStr);

    const stoppedSeries = this.getStoppedSeriesMap();
    const templates = new Map<string, Transaction>();
    for (const tx of recurring) {
      const sid = tx.seriesId!;
      if (stoppedSeries[sid]) continue;
      const existing = templates.get(sid);
      if (!existing || this.isNewerTx(tx, existing)) {
        templates.set(sid, tx);
      }
    }

    const skipBeforeMap =
      (this.settings()['recurringSkipBefore'] as Record<string, string> | undefined) ?? {};
    const todayDate = parseISO(todayStr);
    let createdCount = 0;
    let createdForToday = false;

    for (const template of templates.values()) {
      const dueDates = this.getDueDates(template, todayDate, skipBeforeMap[template.seriesId!]);
      for (const date of dueDates) {
        await addTransaction({
          amount: template.amount,
          type: template.type,
          categoryId: template.categoryId,
          note: template.note,
          date,
          recurring: template.recurring as RecurringInterval,
          recurringEndDate: template.recurringEndDate,
          walletId: template.walletId,
          seriesId: template.seriesId,
        });
        createdCount++;
        if (date === todayStr) createdForToday = true;
      }
    }

    if (createdCount > 0) {
      if (createdForToday) {
        this.transactions.set(await getTransactionsByDate(todayStr));
      }
      await this.refreshNetBalance();
    }
  }

  /**
   * Assigns seriesId to pre-fix recurring transactions that lack one.
   * Series that previously collided under the old (type, category, amount, recurring)
   * key get a skipBefore cutoff of todayStr so past missed dates are not backfilled.
   */
  private async migrateLegacySeries(recurring: Transaction[], todayStr: string): Promise<void> {
    const legacy = recurring.filter(tx => !tx.seriesId);
    if (!legacy.length) return;

    const oldKeyOf = (tx: Transaction) =>
      JSON.stringify([tx.type, tx.categoryId, tx.amount, tx.recurring]);
    const newKeyOf = (tx: Transaction) =>
      JSON.stringify([tx.type, tx.categoryId, tx.amount, tx.recurring, tx.note ?? '', tx.walletId ?? null]);

    const newKeyGroups = new Map<string, { oldKey: string; txs: Transaction[] }>();
    const newKeysPerOldKey = new Map<string, Set<string>>();

    for (const tx of legacy) {
      const oldKey = oldKeyOf(tx);
      const newKey = newKeyOf(tx);
      let group = newKeyGroups.get(newKey);
      if (!group) {
        group = { oldKey, txs: [] };
        newKeyGroups.set(newKey, group);
      }
      group.txs.push(tx);

      let set = newKeysPerOldKey.get(oldKey);
      if (!set) {
        set = new Set<string>();
        newKeysPerOldKey.set(oldKey, set);
      }
      set.add(newKey);
    }

    const existingSkipBefore =
      (this.settings()['recurringSkipBefore'] as Record<string, string> | undefined) ?? {};
    const skipBeforeMap: Record<string, string> = { ...existingSkipBefore };
    let skipBeforeChanged = false;
    const updates: { id: number; seriesId: string }[] = [];

    for (const { oldKey, txs } of newKeyGroups.values()) {
      const seriesId = this.generateSeriesId();
      const wasMerged = (newKeysPerOldKey.get(oldKey)?.size ?? 0) > 1;
      if (wasMerged && !skipBeforeMap[seriesId]) {
        skipBeforeMap[seriesId] = todayStr;
        skipBeforeChanged = true;
      }
      for (const tx of txs) {
        tx.seriesId = seriesId;
        if (tx.id !== undefined) {
          updates.push({ id: tx.id, seriesId });
        }
      }
    }

    await assignSeriesIds(updates);
    if (skipBeforeChanged) {
      await this.updateSetting('recurringSkipBefore', skipBeforeMap);
    }
  }

  private generateSeriesId(): string {
    if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
      return crypto.randomUUID();
    }
    return `s-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
  }

  private getDueDates(template: Transaction, todayDate: Date, skipBefore?: string): string[] {
    if (template.recurring === 'none') return [];
    const dates: string[] = [];
    let cursor = this.addInterval(parseISO(template.date), template.recurring);
    while (cursor <= todayDate) {
      const dateStr = toDateStr(cursor);
      if (template.recurringEndDate && dateStr > template.recurringEndDate) break;
      if (!skipBefore || dateStr >= skipBefore) {
        dates.push(dateStr);
      }
      cursor = this.addInterval(cursor, template.recurring);
    }
    return dates;
  }

  private addInterval(date: Date, interval: RecurringInterval): Date {
    const next = new Date(date);
    switch (interval) {
      case 'daily':
        next.setDate(next.getDate() + 1);
        break;
      case 'weekly':
        next.setDate(next.getDate() + 7);
        break;
      case 'monthly': {
        const day = date.getDate();
        next.setDate(1);
        next.setMonth(next.getMonth() + 1);
        const lastDay = new Date(next.getFullYear(), next.getMonth() + 1, 0).getDate();
        next.setDate(Math.min(day, lastDay));
        break;
      }
    }
    return next;
  }

  private scheduleRecurringCheck(): void {
    if (typeof window === 'undefined') return;
    if (this.recurringTimer) clearTimeout(this.recurringTimer);
    const now = new Date();
    const next = new Date(now);
    next.setHours(24, 0, 10, 0);
    const delay = next.getTime() - now.getTime();
    this.recurringTimer = window.setTimeout(() => {
      void this.checkRecurring().finally(() => this.scheduleRecurringCheck());
    }, delay);
  }

  private isNewerTx(a: Transaction, b: Transaction): boolean {
    return a.date > b.date || (a.date === b.date && (a.id ?? 0) > (b.id ?? 0));
  }

  private isNewestInSeries(tx: Transaction, seriesTxs: Transaction[]): boolean {
    return !seriesTxs.some(other => other.id !== tx.id && this.isNewerTx(other, tx));
  }

  private getStoppedSeriesMap(): Record<string, true> {
    return (this.settings()['recurringStoppedSeries'] as Record<string, true> | undefined) ?? {};
  }

  private async setSeriesStopped(seriesId: string, stopped: boolean): Promise<void> {
    const current = this.getStoppedSeriesMap();
    if (stopped) {
      if (current[seriesId]) return;
      await this.updateSetting('recurringStoppedSeries', { ...current, [seriesId]: true });
    } else if (current[seriesId]) {
      const next = { ...current };
      delete next[seriesId];
      await this.updateSetting('recurringStoppedSeries', next);
    }
  }

  // ── Transactions ──────────────────────────────────────────────────────────

  async addTransaction(data: Omit<Transaction, 'id' | 'createdAt'>): Promise<void> {
    if (data.recurring !== 'none' && data.seriesId) {
      await this.setSeriesStopped(data.seriesId, false);
    }
    const payload =
      data.recurring !== 'none' && !data.seriesId
        ? { ...data, seriesId: this.generateSeriesId() }
        : data;
    const createdAt = new Date().toISOString();
    const id = await addTransaction(payload);
    const tx: Transaction = { ...payload, id, createdAt };
    if (payload.date === today()) {
      this.transactions.update(ts => [tx, ...ts]);
    }
    await this.refreshNetBalance();
  }

  async updateTransaction(id: number, data: Partial<Omit<Transaction, 'id'>>): Promise<void> {
    let payload = data;
    if (data.recurring !== undefined) {
      const existing = await getTransactionById(id);
      if (existing) {
        if (data.recurring !== 'none' && !data.seriesId && !existing.seriesId) {
          payload = { ...data, seriesId: this.generateSeriesId() };
        }
        if (existing.seriesId) {
          if (data.recurring === 'none' && existing.recurring !== 'none') {
            const seriesTxs = await getTransactionsBySeriesId(existing.seriesId);
            if (this.isNewestInSeries(existing, seriesTxs)) {
              await this.setSeriesStopped(existing.seriesId, true);
            }
          } else if (data.recurring !== 'none' && existing.recurring === 'none') {
            const seriesTxs = await getTransactionsBySeriesId(existing.seriesId);
            if (this.isNewestInSeries(existing, seriesTxs)) {
              await this.setSeriesStopped(existing.seriesId, false);
            }
          }
        }
      }
    }
    await updateTransaction(id, payload);
    this.transactions.update(ts =>
      ts.map(t => (t.id === id ? { ...t, ...payload } : t))
        .filter(t => t.date === today())
    );
    await this.refreshNetBalance();
  }

  async deleteTransaction(id: number): Promise<void> {
    const existing = await getTransactionById(id);
    if (existing?.seriesId) {
      const seriesTxs = await getTransactionsBySeriesId(existing.seriesId);
      if (this.isNewestInSeries(existing, seriesTxs)) {
        await this.setSeriesStopped(existing.seriesId, true);
      }
    }
    await deleteTransaction(id);
    this.transactions.update(ts => ts.filter(t => t.id !== id));
    await this.refreshNetBalance();
  }

  // ── Categories ────────────────────────────────────────────────────────────

  async addCategory(data: Omit<Category, 'createdAt'>): Promise<void> {
    await addCategory(data);
    this.categories.update(cs => [...cs, { ...data, createdAt: new Date().toISOString() }]);
  }

  async deleteCategory(id: string): Promise<void> {
    await deleteCategory(id);
    this.categories.update(cs => cs.filter(c => c.id !== id));
  }

  getCategoryById(id: string): Category | undefined {
    return this.categories().find(c => c.id === id);
  }

  // ── Wallets ───────────────────────────────────────────────────────────────

  async addWallet(data: Omit<Wallet, 'id' | 'createdAt'>): Promise<void> {
    const id = await addWallet(data);
    this.wallets.update(ws => [...ws, { ...data, id, createdAt: new Date().toISOString() }]);
  }

  async updateWallet(id: number, data: Partial<Omit<Wallet, 'id'>>): Promise<void> {
    await updateWallet(id, data);
    this.wallets.update(ws => ws.map(w => w.id === id ? { ...w, ...data } : w));
  }

  async deleteWallet(id: number): Promise<void> {
    await deleteWallet(id);
    this.wallets.update(ws => ws.filter(w => w.id !== id));
  }

  getWalletById(id: number): Wallet | undefined {
    return this.wallets().find(w => w.id === id);
  }

  // ── Budgets ───────────────────────────────────────────────────────────────

  async upsertBudget(categoryId: string, monthlyLimit: number): Promise<void> {
    await upsertBudget(categoryId, monthlyLimit);
    this.budgets.update(bs => {
      const rest = bs.filter(b => b.categoryId !== categoryId);
      return monthlyLimit > 0 ? [...rest, { categoryId, monthlyLimit }] : rest;
    });
  }

  async deleteBudget(categoryId: string): Promise<void> {
    await deleteBudget(categoryId);
    this.budgets.update(bs => bs.filter(b => b.categoryId !== categoryId));
  }

  // ── Settings ──────────────────────────────────────────────────────────────

  async updateSetting(key: string, value: unknown): Promise<void> {
    await upsertSetting(key, value);
    this.settings.update(s => ({ ...s, [key]: value }));
  }

  // ── Queries (not cached) ──────────────────────────────────────────────────

  getTransactionsByMonth = getTransactionsByMonth;
  getTransactionsLast6Months = getTransactionsLast6Months;
  getAllTransactions = getAllTransactions;

  private async refreshNetBalance(): Promise<void> {
    const txs = await getAllTransactions();
    this.netBalance.set(this.calculateBalance(txs));
  }

  private calculateBalance(transactions: Transaction[]): number {
    return transactions.reduce((sum, tx) => {
      return sum + (tx.type === 'income' ? tx.amount : -tx.amount);
    }, 0);
  }
}
