import { Fragment, useEffect, useMemo, useRef, useState } from "react";
import { ACTIVE_VIEW_KEY, APP_VERSION, BACKUP_NOTICE_KEY, HINTS_DISMISSED_KEY, NEW_CATEGORY_VALUE, NEW_GROUP_VALUE, NO_GROUP_VALUE, STORAGE_KEY, WEEKDAY_LABELS } from "./constants";
import { addDaysKey, dateKeyFromDate, diffDays, formatDateWithWeekday, formatShortDate, genId, isDeepNightHour, nowLocalStamp, periodOf, type PeriodKind } from "./dateUtils";
import { aiMarkdownFileName, buildAiPeriodMarkdown, buildMarkdownExport, downloadTextFile } from "./exporters";
import { buildStatCategories, doneDateOf, inventoryDates, isDeletedItem, isInventoryItem, isLiveItem, isRemainingDiscarded, isRepeatStockItem, isSingleStockItem, itemStatusLabel, latestCompletionAmong, recentCompletionsOf } from "./itemLogic";
import { Icon, type IconName } from "./Icon";
import { convertOldBackup } from "./legacyImport";
import { RecordButton } from "./RecordButton";
import { loadActiveView, loadData, loadDismissedHints, normalizeAppData } from "./storage";
import type { AppData, Completion, DatePickTarget, EnrichTarget, ImportPreview, InventoryEntry, Item, ItemDraft, NightConfirmTarget, RepeatType, SettingsStockFilter, StockEntry, Tab, Weekday } from "./types";

// ---------------------------------------------------------------------------
// かぞえ帳：「いつから？いくつ？」に一瞬で答える行動台帳
// - Googleカレンダー＝原本（時刻つきの事実）、Keep＝詳細、本アプリ＝索引
// - 入れていいのは「やりたいこと」だけ。締切・義務・時間分数は持たない
// ---------------------------------------------------------------------------


// ----------------------------- 本体 -----------------------------

export default function App() {
  const [data, setData] = useState<AppData>(loadData);
  const [activeTab, setActiveTab] = useState<Tab>(loadActiveView);
  // 画面下に出すお知らせ。undoId があるときは「取り消す」を一緒に出す
  const [message, setMessage] = useState<{ type: "success" | "error"; text: string; undoId?: string } | null>(null);

  // 記録直後の「メモ・数量を足せる」ダイアログ
  const [enrichTarget, setEnrichTarget] = useState<EnrichTarget | null>(null);
  const [enrichNote, setEnrichNote] = useState("");
  const [enrichCount, setEnrichCount] = useState("");

  // 長押し→過去日選択ダイアログ
  const [datePickTarget, setDatePickTarget] = useState<DatePickTarget | null>(null);
  const [pickedDate, setPickedDate] = useState("");

  // 深夜（0:00〜5:00）のワンタップ記録だけ「昨日／今日」を確認する（2026-09-20・暦日統一とセットで追加）
  const [nightConfirmTarget, setNightConfirmTarget] = useState<NightConfirmTarget | null>(null);

  // 単発在庫：箱ごとの「積む」入力欄
  const [stockDrafts, setStockDrafts] = useState<Record<string, string>>({});

  // 在庫タブ：グループカードごとの「在庫なし N件」の開閉（キー＝グループ名。null群は空文字）
  const [openZeroGroups, setOpenZeroGroups] = useState<Set<string>>(new Set());

  // 記録の取り消し（誤タップの救済）。在庫タブの前回1行・前回タブの直近3回から開く
  const [undoTargetId, setUndoTargetId] = useState<string | null>(null);
  // 積んだもの（StockEntry）の取り下げ（＝記録を作らず積みから消す）
  const [withdrawTarget, setWithdrawTarget] = useState<{ entryId: string; label: string } | null>(null);

  // 初回だけ見せる説明のうち、閉じたもの
  const [dismissedHints, setDismissedHints] = useState<Set<string>>(loadDismissedHints);
  // 項目を押すと出る「これまでの記録」
  const [historyItemId, setHistoryItemId] = useState<string | null>(null);
  // 削除済み項目の「残りを在庫から消す」の確認中か
  const [discardConfirm, setDiscardConfirm] = useState(false);

  const [backupNoticeVisible, setBackupNoticeVisible] = useState(() => localStorage.getItem(BACKUP_NOTICE_KEY) === "pending");

  // 設定タブ：項目フォーム
  const [editingItemId, setEditingItemId] = useState<string | null>(null);
  const [draft, setDraft] = useState<ItemDraft | null>(null);
  const [deleteTargetId, setDeleteTargetId] = useState<string | null>(null);
  const [itemSearch, setItemSearch] = useState("");
  const [itemCategoryFilter, setItemCategoryFilter] = useState("");
  const [itemGroupFilter, setItemGroupFilter] = useState("");
  const [itemStockFilter, setItemStockFilter] = useState<SettingsStockFilter>("all");

  // 設定タブ：グループ管理
  const [newGroupName, setNewGroupName] = useState("");
  const [deleteGroupTarget, setDeleteGroupTarget] = useState<string | null>(null);

  // 設定タブ：「項目」「グループ」欄の開閉。前回タブと違い永続化しない（毎回閉じた状態で開く）
  const [itemsSectionOpen, setItemsSectionOpen] = useState(false);
  const [groupsSectionOpen, setGroupsSectionOpen] = useState(false);

  // インポート
  const [importPreview, setImportPreview] = useState<ImportPreview | null>(null);
  const importInputRef = useRef<HTMLInputElement | null>(null);

  // 集計ビュー
  const [statsMode, setStatsMode] = useState<"weekly" | "monthly">("weekly");
  const [statsOffset, setStatsOffset] = useState(0);

  // 設定タブ：AI用Markdown（週・月）の期間選択（集計タブの選択とは独立）
  const [aiKind, setAiKind] = useState<PeriodKind>("week");
  const [aiOffset, setAiOffset] = useState(0);

  useEffect(() => {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(data));
  }, [data]);

  useEffect(() => {
    localStorage.setItem(ACTIVE_VIEW_KEY, activeTab);
  }, [activeTab]);

  useEffect(() => {
    localStorage.setItem(HINTS_DISMISSED_KEY, JSON.stringify(Array.from(dismissedHints)));
  }, [dismissedHints]);

  // お知らせは少し待って自動で消す（取り消しができるものとエラーは長めに出す）
  useEffect(() => {
    if (!message) return;
    const timer = window.setTimeout(() => setMessage(null), message.undoId || message.type === "error" ? 7000 : 3200);
    return () => window.clearTimeout(timer);
  }, [message]);

  function dismissHint(key: string) {
    setDismissedHints((current) => new Set(current).add(key));
  }

  // 2026-09-20：日付境界（生活日付）の丸めを廃止し、暦日（0時〜24時で区切る実際のカレンダー日）にそろえた
  const todayLife = dateKeyFromDate(new Date());

  const completedKeys = useMemo(
    () => new Set(data.completions.map((completion) => `${completion.itemId}:${completion.targetDate}`)),
    [data.completions],
  );

  // 在庫タブ：グループ1つ＝カード1枚（v3.1）。繰り返し在庫と単発在庫を同じグループにまとめる。
  // 在庫がある項目を上、在庫0の項目はグループカードの中の「在庫なし」に畳む（並べ替え機能は付けない）
  const inventoryGroups = useMemo(() => {
    // 停止中・削除済みの項目も、残件（未消化の対象日・積み）が1件でもあれば出す。残件0なら自然に消える
    const stockItems = data.items.filter((item) => isInventoryItem(item));
    const byGroup = new Map<string, InventoryEntry[]>();
    for (const item of stockItems) {
      const entry: InventoryEntry = isSingleStockItem(item)
        ? {
            type: "single",
            item,
            entries: isRemainingDiscarded(item)
              ? []
              : data.stockEntries.filter((stock) => stock.itemId === item.id).sort((a, b) => a.addedAt.localeCompare(b.addedAt)),
          }
        : { type: "repeat", item, dates: inventoryDates(item, completedKeys, todayLife) };
      if (!isLiveItem(item) && (entry.type === "repeat" ? entry.dates.length === 0 : entry.entries.length === 0)) continue;
      const key = item.group ?? "";
      const list = byGroup.get(key) ?? [];
      list.push(entry);
      byGroup.set(key, list);
    }
    const listIndex = (list: string[], value: string) => {
      const index = list.indexOf(value);
      return index === -1 ? list.length : index;
    };
    const hasStock = (entry: InventoryEntry) => (entry.type === "repeat" ? entry.dates.length > 0 : entry.entries.length > 0);
    const groups = Array.from(byGroup.entries()).map(([key, entries]) => {
      // v2踏襲：繰り返し在庫→単発在庫、各群内はタイトル順
      entries.sort((a, b) => (a.type === b.type ? a.item.title.localeCompare(b.item.title, "ja") : a.type === "repeat" ? -1 : 1));
      const stocked = entries.filter(hasStock);
      const zero = entries.filter((entry) => !hasStock(entry));
      const totalDates = entries.reduce((sum, entry) => sum + (entry.type === "repeat" ? entry.dates.length : 0), 0);
      const totalItems = entries.reduce((sum, entry) => sum + (entry.type === "single" ? entry.entries.length : 0), 0);
      const itemIds = new Set(entries.map((entry) => entry.item.id));
      return {
        key,
        group: key === "" ? null : key,
        stocked,
        zero,
        totalDates,
        totalItems,
        hasRepeat: entries.some((entry) => entry.type === "repeat"),
        hasSingle: entries.some((entry) => entry.type === "single"),
        latest: latestCompletionAmong(data.completions, itemIds),
        hasAnyStock: stocked.length > 0,
      };
    });
    // 在庫があるグループを上、空のグループを下。各区画内は設定のグループ順→名前順。（グループなし）は末尾
    groups.sort((a, b) => {
      if (a.hasAnyStock !== b.hasAnyStock) return a.hasAnyStock ? -1 : 1;
      if ((a.group === null) !== (b.group === null)) return a.group === null ? 1 : -1;
      if (a.group === null || b.group === null) return 0;
      return listIndex(data.settings.groups, a.group) - listIndex(data.settings.groups, b.group) || a.group.localeCompare(b.group, "ja");
    });
    return groups;
  }, [data.items, data.stockEntries, data.completions, completedKeys, todayLife, data.settings.groups]);

  const inventoryTotal = inventoryGroups.reduce((sum, group) => sum + group.totalDates + group.totalItems, 0);
  const recurringInventoryTotal = inventoryGroups.reduce((sum, group) => sum + group.totalDates, 0);
  const scheduledSingleItemIds = useMemo(
    () => new Set(data.items.filter((item) => isSingleStockItem(item) && (item.group === "予定" || item.group === "音楽")).map((item) => item.id)),
    [data.items],
  );
  const scheduledInventoryTotal = data.stockEntries.filter((entry) => scheduledSingleItemIds.has(entry.itemId)).length;

  // 削除済みの項目は設定の項目一覧・件数・絞り込みの対象にしない（残件が在庫に出るだけ）
  const visibleItems = useMemo(() => data.items.filter((item) => !isDeletedItem(item)), [data.items]);

  const filteredSettingsItems = useMemo(() => {
    const query = itemSearch.trim().toLocaleLowerCase("ja");
    return visibleItems.filter((item) => {
      const matchesQuery =
        query === "" ||
        item.title.toLocaleLowerCase("ja").includes(query) ||
        item.category.toLocaleLowerCase("ja").includes(query) ||
        (item.group ?? "").toLocaleLowerCase("ja").includes(query);
      const matchesCategory = itemCategoryFilter === "" || item.category === itemCategoryFilter;
      const matchesGroup =
        itemGroupFilter === "" ||
        (itemGroupFilter === NO_GROUP_VALUE ? item.group === null : item.group === itemGroupFilter);
      const matchesStock =
        itemStockFilter === "all" ||
        (itemStockFilter === "repeat" && (item.repeatType === "weekly" || item.repeatType === "monthly")) ||
        (itemStockFilter === "single" && item.repeatType === "single") ||
        (itemStockFilter === "none" && !item.isStock);
      return matchesQuery && matchesCategory && matchesGroup && matchesStock;
    });
  }, [visibleItems, itemSearch, itemCategoryFilter, itemGroupFilter, itemStockFilter]);

  const lastItems = useMemo(
    () =>
      data.items
        .filter((item) => isLiveItem(item) && !isInventoryItem(item))
        .map((item) => ({ item, recent: recentCompletionsOf(data.completions, item.id, 3) })),
    [data.items, data.completions],
  );

  // 前回タブ：カテゴリ＞グループ＞項目 の3階層。グループ未設定（null）の項目はカテゴリ直下に並ぶ。
  // 空グループ・空カテゴリは項目由来で組み立てるため自然に表示されない
  const lastCategories = useMemo(() => {
    const byCategory = new Map<string, Map<string, typeof lastItems>>();
    for (const entry of lastItems) {
      const groups = byCategory.get(entry.item.category) ?? new Map<string, typeof lastItems>();
      const groupKey = entry.item.group ?? "";
      const list = groups.get(groupKey) ?? [];
      list.push(entry);
      groups.set(groupKey, list);
      byCategory.set(entry.item.category, groups);
    }
    const listIndex = (list: string[], value: string) => {
      const index = list.indexOf(value);
      return index === -1 ? list.length : index;
    };
    return Array.from(byCategory.entries())
      .map(([category, groups]) => ({
        category,
        groups: Array.from(groups.entries())
          .map(([groupKey, entries]) => ({
            group: groupKey === "" ? null : groupKey,
            entries: entries.sort((a, b) => a.item.title.localeCompare(b.item.title, "ja")),
          }))
          .sort((a, b) => {
            if (a.group === null) return b.group === null ? 0 : -1;
            if (b.group === null) return 1;
            return listIndex(data.settings.groups, a.group) - listIndex(data.settings.groups, b.group) || a.group.localeCompare(b.group, "ja");
          }),
      }))
      .sort(
        (a, b) =>
          listIndex(data.settings.categories, a.category) - listIndex(data.settings.categories, b.category) ||
          a.category.localeCompare(b.category, "ja"),
      );
  }, [lastItems, data.settings.categories, data.settings.groups]);

  // ----------------------------- 記録 -----------------------------

  function recordCompletion(item: Item, targetDate: string, doneDate: string | null) {
    const completion: Completion = {
      id: genId(),
      itemId: item.id,
      targetDate,
      // 過去日記録・深夜タップの確認で選んだ日は正午扱いにして、確実に選んだ暦日に集計されるようにする
      completedAt: doneDate ? `${doneDate}T12:00:00` : nowLocalStamp(),
      titleSnapshot: item.title,
      categorySnapshot: item.category,
      groupSnapshot: item.group,
      note: "",
      count: null,
    };
    setData((current) => ({ ...current, completions: [completion, ...current.completions] }));
    // 繰り返し在庫はワンタップ完了（長押し→日付選択でも同じ）。対象日が固有名と単位を兼ねるため、
    // 記録直後ダイアログを開かない。押し間違いは、直後のお知らせの「取り消す」で戻せる
    if (isRepeatStockItem(item)) {
      setMessage({ type: "success", text: `${item.title} ${formatShortDate(targetDate)}ぶんを楽しんだ`, undoId: completion.id });
      return;
    }
    setMessage(null);
    // ここに到達するのは前回日型のみ（単発在庫は consumeStockEntry を通る）
    setEnrichTarget({ completionId: completion.id, title: item.title, dateLabel: formatDateWithWeekday(doneDate ?? targetDate) });
    setEnrichNote("");
    setEnrichCount("");
  }

  // 単発在庫に1件積む。名前は任意（空でも積める）
  function addStockEntry(item: Item) {
    const label = (stockDrafts[item.id] ?? "").trim();
    const entry: StockEntry = { id: genId(), itemId: item.id, label, addedAt: nowLocalStamp() };
    setData((current) => ({ ...current, stockEntries: [...current.stockEntries, entry] }));
    setStockDrafts((current) => ({ ...current, [item.id]: "" }));
    setMessage(null);
  }

  // 単発在庫の消化：積みから外して完了ログへ。titleSnapshotは積んだ名前（空なら箱の名前）
  function consumeStockEntry(item: Item, entry: StockEntry, doneDate: string | null) {
    const completion: Completion = {
      id: genId(),
      itemId: item.id,
      targetDate: doneDate ?? todayLife,
      completedAt: doneDate ? `${doneDate}T12:00:00` : nowLocalStamp(),
      titleSnapshot: entry.label || item.title,
      categorySnapshot: item.category,
      groupSnapshot: item.group,
      note: "",
      count: null,
    };
    setData((current) => ({
      ...current,
      completions: [completion, ...current.completions],
      stockEntries: current.stockEntries.filter((stock) => stock.id !== entry.id),
    }));
    setEnrichTarget({
      completionId: completion.id,
      title: completion.titleSnapshot,
      dateLabel: formatDateWithWeekday(doneDate ?? todayLife),
      consumedStockEntry: entry,
    });
    setEnrichNote("");
    setEnrichCount("");
    setMessage(null);
  }

  // ----------------------------- 深夜タップの確認（A2） -----------------------------
  // その場のワンタップ（onTap）だけが対象。長押しの日付選択（openDatePick）は既に日付を選ぶ導線なので通さない。
  // 0:00〜4:59にタップしたときだけ「昨日／今日」を1回確認し、選んだ日を既存の日付指定と同じ経路
  // （recordCompletion / consumeStockEntry の doneDate 引数）に乗せる。新しい保存フィールドは増やさない

  function tapRepeatStock(item: Item, date: string) {
    if (isDeepNightHour(new Date())) {
      setNightConfirmTarget({ kind: "repeat", item, date });
      return;
    }
    recordCompletion(item, date, null);
  }

  function tapSingleStock(item: Item, entry: StockEntry) {
    if (isDeepNightHour(new Date())) {
      setNightConfirmTarget({ kind: "single", item, stockEntry: entry });
      return;
    }
    consumeStockEntry(item, entry, null);
  }

  function tapLastItem(item: Item) {
    if (isDeepNightHour(new Date())) {
      setNightConfirmTarget({ kind: "last", item });
      return;
    }
    recordCompletion(item, todayLife, null);
  }

  // 確認ダイアログで「昨日」「今日」のどちらかを選んだあとに呼ぶ。doneDateに選んだ日を渡す
  function resolveNightConfirm(doneDate: string) {
    if (!nightConfirmTarget) return;
    const target = nightConfirmTarget;
    setNightConfirmTarget(null);
    if (target.kind === "repeat") {
      recordCompletion(target.item, target.date, doneDate);
    } else if (target.kind === "single") {
      consumeStockEntry(target.item, target.stockEntry, doneDate);
    } else {
      recordCompletion(target.item, doneDate, doneDate);
    }
  }

  function saveEnrichment() {
    if (!enrichTarget) return;
    const trimmedNote = enrichNote.trim();
    const parsedCount = enrichCount.trim() === "" ? null : Number(enrichCount);
    if (parsedCount !== null && (!Number.isFinite(parsedCount) || parsedCount <= 0)) {
      setMessage({ type: "error", text: "数量は1以上の数字で入れてください" });
      return;
    }
    setData((current) => ({
      ...current,
      completions: current.completions.map((completion) =>
        completion.id === enrichTarget.completionId ? { ...completion, note: trimmedNote, count: parsedCount } : completion,
      ),
    }));
    setEnrichTarget(null);
  }

  function undoEnrichTarget() {
    if (!enrichTarget) return;
    const restoredEntry = enrichTarget.consumedStockEntry;
    setData((current) => ({
      ...current,
      completions: current.completions.filter((completion) => completion.id !== enrichTarget.completionId),
      // 単発在庫の消化を取り消したら、積みに戻す（表示はaddedAt順なので元の位置に戻る）
      stockEntries: restoredEntry ? [...current.stockEntries, restoredEntry] : current.stockEntries,
    }));
    setEnrichTarget(null);
    setMessage({ type: "success", text: "記録を取り消しました" });
  }

  // 記録の取り消し（誤タップの救済）。画面に出ている記録だけが対象。
  // 繰り返し在庫→対象日が在庫に戻る（ログを消せば自動で戻る）。単発在庫→積みに戻す。前回日型→前回が縮む
  function undoCompletion(completionId: string) {
    setData((current) => {
      const completion = current.completions.find((entry) => entry.id === completionId);
      if (!completion) return current;
      const item = current.items.find((entry) => entry.id === completion.itemId);
      const completions = current.completions.filter((entry) => entry.id !== completionId);
      let stockEntries = current.stockEntries;
      if (item && isSingleStockItem(item)) {
        // 消化した積みを戻す（元エントリのid/addedAtは失われるので、消化時刻を積み時刻として復元）
        const label = completion.titleSnapshot === item.title ? "" : completion.titleSnapshot;
        stockEntries = [...current.stockEntries, { id: genId(), itemId: item.id, label, addedAt: completion.completedAt }];
      }
      return { ...current, completions, stockEntries };
    });
    setUndoTargetId(null);
    setMessage({ type: "success", text: "記録を取り消しました" });
  }

  // 積んだもの（StockEntry）の取り下げ。完了ログは作らず、積みから消えるだけ（「楽しんだ」とは別操作）
  function withdrawEntry(entryId: string) {
    setData((current) => ({ ...current, stockEntries: current.stockEntries.filter((entry) => entry.id !== entryId) }));
    setWithdrawTarget(null);
    setMessage({ type: "success", text: "積みから取り下げました" });
  }

  // 在庫タブ：グループカードごとの「在庫なし」開閉
  function toggleZeroGroup(key: string) {
    setOpenZeroGroups((current) => {
      const next = new Set(current);
      if (next.has(key)) {
        next.delete(key);
      } else {
        next.add(key);
      }
      return next;
    });
  }

  function openDatePick(item: Item, slotDate: string | null, stockEntry?: StockEntry) {
    setDatePickTarget({ item, slotDate, stockEntry });
    setPickedDate(addDaysKey(todayLife, -1));
  }

  function confirmDatePick() {
    if (!datePickTarget || !pickedDate) return;
    const { item, slotDate, stockEntry } = datePickTarget;
    setDatePickTarget(null);
    if (stockEntry) {
      consumeStockEntry(item, stockEntry, pickedDate);
      return;
    }
    recordCompletion(item, slotDate ?? pickedDate, pickedDate);
  }

  // ----------------------------- 項目フォーム -----------------------------

  function emptyDraft(): ItemDraft {
    return {
      title: "",
      category: data.settings.categories[0] ?? "その他",
      newCategory: "",
      group: NO_GROUP_VALUE,
      newGroup: "",
      isStock: false,
      repeatType: "weekly",
      weekday: "1",
      monthDay: "1",
      inventoryStartDate: "",
      memo: "",
      isActive: true,
    };
  }

  function draftFromItem(item: Item): ItemDraft {
    return {
      title: item.title,
      category: item.category,
      newCategory: "",
      group: item.group ?? NO_GROUP_VALUE,
      newGroup: "",
      isStock: item.isStock,
      // 在庫にしない項目を編集中にONへ切り替えたとき、繰り返しの初期値が毎週になるようにしておく
      repeatType: item.repeatType === "none" ? "weekly" : item.repeatType,
      weekday: item.weekday === null ? "1" : String(item.weekday),
      monthDay: item.monthDay === null ? "1" : String(item.monthDay),
      inventoryStartDate: item.inventoryStartDate ?? "",
      memo: item.memo,
      isActive: item.isActive,
    };
  }

  function saveDraft() {
    if (!draft) return;
    const title = draft.title.trim();
    if (!title) {
      setMessage({ type: "error", text: "タイトルを入れてください" });
      return;
    }
    const category = draft.category === NEW_CATEGORY_VALUE ? draft.newCategory.trim() : draft.category;
    if (!category) {
      setMessage({ type: "error", text: "カテゴリ名を入れてください" });
      return;
    }
    if (draft.group === NEW_GROUP_VALUE && !draft.newGroup.trim()) {
      setMessage({ type: "error", text: "グループ名を入れてください" });
      return;
    }
    const group = draft.group === NEW_GROUP_VALUE ? draft.newGroup.trim() : draft.group === NO_GROUP_VALUE ? null : draft.group;
    // 在庫にしない項目は repeatType=none 固定（曜日・日にち・起点日は持たない）
    const isStock = draft.isStock;
    const repeatType: RepeatType = isStock ? draft.repeatType : "none";
    const weekday = repeatType === "weekly" ? (Number(draft.weekday) as Weekday) : null;
    const monthDayNumber = Number(draft.monthDay);
    const monthDay = repeatType === "monthly" ? Math.min(Math.max(Math.round(monthDayNumber) || 1, 1), 31) : null;
    const inventoryStartDate =
      (repeatType === "weekly" || repeatType === "monthly") && /^\d{4}-\d{2}-\d{2}$/.test(draft.inventoryStartDate)
        ? draft.inventoryStartDate
        : undefined;
    const stamp = nowLocalStamp();

    setData((current) => {
      const categories = current.settings.categories.includes(category)
        ? current.settings.categories
        : [...current.settings.categories, category];
      const groups = group && !current.settings.groups.includes(group) ? [...current.settings.groups, group] : current.settings.groups;
      if (editingItemId) {
        return {
          ...current,
          settings: { ...current.settings, categories, groups },
          items: current.items.map((item) =>
            item.id === editingItemId
              ? {
                  ...item,
                  title,
                  category,
                  group,
                  isStock,
                  repeatType,
                  weekday,
                  monthDay,
                  inventoryStartDate,
                  memo: draft.memo.trim(),
                  isActive: draft.isActive,
                  // 停止にして保存した時点を停止日にする。停止のまま保存し直しても停止日は動かさず、有効に戻したら消す
                  stoppedAt: draft.isActive ? null : (item.isActive ? stamp : (item.stoppedAt ?? item.updatedAt)),
                  updatedAt: stamp,
                }
              : item,
          ),
        };
      }
      const item: Item = {
        id: genId(),
        title,
        category,
        group,
        isStock,
        repeatType,
        weekday,
        monthDay,
        isActive: draft.isActive,
        stoppedAt: draft.isActive ? null : stamp,
        deletedAt: null,
        remainingDiscardedAt: null,
        inventoryStartDate,
        memo: draft.memo.trim(),
        createdAt: stamp,
        updatedAt: stamp,
      };
      return { ...current, settings: { ...current.settings, categories, groups }, items: [...current.items, item] };
    });
    setDraft(null);
    setEditingItemId(null);
    setMessage({ type: "success", text: editingItemId ? "項目を更新しました" : "項目を追加しました" });
  }

  // 設定タブ：グループの追加（空でも「受け皿」として選択肢に残る）
  function addGroup() {
    const name = newGroupName.trim();
    if (!name) {
      setMessage({ type: "error", text: "グループ名を入れてください" });
      return;
    }
    if (data.settings.groups.includes(name)) {
      setMessage({ type: "error", text: "同じ名前のグループがあります" });
      return;
    }
    setData((current) => ({ ...current, settings: { ...current.settings, groups: [...current.settings.groups, name] } }));
    setNewGroupName("");
    setMessage({ type: "success", text: `グループ「${name}」を追加しました` });
  }

  // グループ削除：項目が1件でも入っているグループは削除しない（UIで無効化済み）。空グループを選択肢から外すだけ
  function deleteGroup(name: string) {
    if (visibleItems.some((item) => item.group === name)) return;
    setData((current) => ({
      ...current,
      settings: { ...current.settings, groups: current.settings.groups.filter((group) => group !== name) },
    }));
    setDeleteGroupTarget(null);
    setMessage({ type: "success", text: `グループ「${name}」を削除しました` });
  }

  function dismissBackupNotice() {
    localStorage.removeItem(BACKUP_NOTICE_KEY);
    setBackupNoticeVisible(false);
  }

  function deleteItem(itemId: string, discardRemaining: boolean) {
    // ソフト削除：deletedAt を入れるだけで、項目も完了ログも消さない。以後は新しい対象日を増やさない。
    // 残件（未消化の積み・対象日）は、残すなら在庫タブで完了まで出る（残件0で自然に消える）。
    // 消すなら remainingDiscardedAt を入れて在庫に出さない（楽しんでいない分を「楽しんだ」で消さなくて済むように）
    const stamp = nowLocalStamp();
    setData((current) => ({
      ...current,
      items: current.items.map((item) =>
        item.id === itemId ? { ...item, deletedAt: stamp, remainingDiscardedAt: discardRemaining ? stamp : null, updatedAt: stamp } : item,
      ),
    }));
    setDeleteTargetId(null);
    setMessage({
      type: "success",
      text: discardRemaining ? "項目を削除しました（残りも消しました。記録は残ります）" : "項目を削除しました（残りは在庫に出ます。記録は残ります）",
    });
  }

  // すでに削除した項目の残件を、あとから在庫から消す
  function discardRemaining(itemId: string) {
    const stamp = nowLocalStamp();
    setData((current) => ({
      ...current,
      items: current.items.map((item) => (item.id === itemId && item.deletedAt !== null ? { ...item, remainingDiscardedAt: stamp, updatedAt: stamp } : item)),
    }));
    setDiscardConfirm(false);
    setHistoryItemId(null);
    setMessage({ type: "success", text: "残りを在庫から消しました（記録は残ります）" });
  }

  // ----------------------------- 入出力 -----------------------------

  function exportJson() {
    const payload = { app: "kazoe-cho", exportedAt: nowLocalStamp(), ...data };
    downloadTextFile(`kazoe-cho-backup-${todayLife}.json`, JSON.stringify(payload, null, 2), "application/json");
    setMessage({ type: "success", text: "バックアップを保存しました" });
  }

  function exportMarkdown() {
    downloadTextFile(`kazoe-cho-export-${todayLife}.md`, buildMarkdownExport(data, todayLife), "text/markdown");
    setMessage({ type: "success", text: "テキストで書き出しました" });
  }

  // 設定タブ：AI用Markdown（週・月）。集計タブと同じ期間計算・週開始曜日設定に従い、明細つきで書き出す
  function exportAiMarkdown() {
    const text = buildAiPeriodMarkdown({
      period: aiPeriod,
      completions: data.completions,
      exportedAt: nowLocalStamp(),
      weekStartDayLabel: WEEKDAY_LABELS[data.settings.weekStartDay],
      categoriesOrder: data.settings.categories,
      groupsOrder: data.settings.groups,
    });
    downloadTextFile(aiMarkdownFileName(aiPeriod), text, "text/markdown");
    setMessage({ type: "success", text: "AIに渡す用に書き出しました" });
  }

  function handleImportFile(file: File) {
    const reader = new FileReader();
    reader.onload = () => {
      try {
        const raw = JSON.parse(String(reader.result)) as Record<string, unknown>;
        let incomingItems: Item[] = [];
        let incomingCompletions: Completion[] = [];
        let incomingStockEntries: StockEntry[] = [];
        let incomingCategories: string[] = [];
        let incomingGroups: string[] = [];
        let adoptDayBoundary: string | null = null;
        let sourceLabel = "";

        const asNew = normalizeAppData(raw);
        if (asNew) {
          incomingItems = asNew.items;
          incomingCompletions = asNew.completions;
          incomingStockEntries = asNew.stockEntries;
          // 空のカテゴリ・グループも「受け皿」なので設定ごと取り込む（シードJSON対応）
          incomingCategories = asNew.settings.categories;
          incomingGroups = asNew.settings.groups;
          sourceLabel = "かぞえ帳バックアップ";
        } else {
          const asOld = convertOldBackup(raw);
          if (!asOld) {
            setMessage({ type: "error", text: "対応していない形式のファイルです" });
            return;
          }
          incomingItems = asOld.items;
          incomingCompletions = asOld.completions;
          incomingCategories = asOld.items.map((item) => item.category);
          adoptDayBoundary = asOld.dayBoundaryTime;
          sourceLabel = "旧ゆるたすくバックアップ（変換して取り込み）";
        }

        const existingItemIds = new Set(data.items.map((item) => item.id));
        const existingCompletionIds = new Set(data.completions.map((completion) => completion.id));
        const existingStockEntryIds = new Set(data.stockEntries.map((entry) => entry.id));
        const addedItems = incomingItems.filter((item) => !existingItemIds.has(item.id));
        const addedCompletions = incomingCompletions.filter((completion) => !existingCompletionIds.has(completion.id));
        const addedStockEntries = incomingStockEntries.filter((entry) => !existingStockEntryIds.has(entry.id));

        setImportPreview({
          sourceLabel,
          incomingItems: addedItems,
          incomingCompletions: addedCompletions,
          incomingStockEntries: addedStockEntries,
          incomingCategories,
          incomingGroups,
          adoptDayBoundary,
          counts: [
            { label: "項目", loaded: incomingItems.length, added: addedItems.length, skipped: incomingItems.length - addedItems.length },
            { label: "完了ログ", loaded: incomingCompletions.length, added: addedCompletions.length, skipped: incomingCompletions.length - addedCompletions.length },
            { label: "積んだもの（未消化）", loaded: incomingStockEntries.length, added: addedStockEntries.length, skipped: incomingStockEntries.length - addedStockEntries.length },
          ],
        });
      } catch {
        setMessage({ type: "error", text: "バックアップを読み込めませんでした" });
      }
    };
    reader.readAsText(file);
  }

  function applyImport() {
    if (!importPreview) return;
    setData((current) => {
      const categories = [...current.settings.categories];
      for (const category of [...importPreview.incomingCategories, ...importPreview.incomingItems.filter((item) => !isDeletedItem(item)).map((item) => item.category)]) {
        if (!categories.includes(category)) categories.push(category);
      }
      const groups = [...current.settings.groups];
      for (const group of [...importPreview.incomingGroups, ...importPreview.incomingItems.filter((item) => !isDeletedItem(item)).map((item) => item.group)]) {
        if (group && !groups.includes(group)) groups.push(group);
      }
      return {
        ...current,
        items: [...current.items, ...importPreview.incomingItems],
        completions: [...importPreview.incomingCompletions, ...current.completions],
        stockEntries: [...current.stockEntries, ...importPreview.incomingStockEntries],
        settings: {
          ...current.settings,
          categories,
          groups,
          dayBoundaryTime: importPreview.adoptDayBoundary ?? current.settings.dayBoundaryTime,
        },
      };
    });
    setImportPreview(null);
    setMessage({ type: "success", text: "バックアップから追加しました" });
  }

  // ----------------------------- 集計 -----------------------------

  const statsPeriod = useMemo(
    () => periodOf(statsMode === "weekly" ? "week" : "month", statsOffset, todayLife, data.settings.weekStartDay),
    [statsMode, statsOffset, todayLife, data.settings.weekStartDay],
  );
  const aiPeriod = useMemo(
    () => periodOf(aiKind, aiOffset, todayLife, data.settings.weekStartDay),
    [aiKind, aiOffset, todayLife, data.settings.weekStartDay],
  );

  const statsCompletions = useMemo(
    () => data.completions.filter((completion) => statsPeriod.contains(doneDateOf(completion))),
    [data.completions, statsPeriod],
  );

  const statCategories = useMemo(
    () => buildStatCategories(statsCompletions, data.settings.categories, data.settings.groups),
    [statsCompletions, data.settings.categories, data.settings.groups],
  );

  const statsTotalCount = statCategories.reduce((sum, category) => sum + category.count, 0);
  const statsTotalQuantity = statCategories.reduce((sum, category) => sum + category.quantity, 0);

  // ----------------------------- 描画 -----------------------------

  const tabLabels: { key: Tab; label: string; title: string; icon: IconName }[] = [
    { key: "home", label: "在庫", title: "在庫", icon: "layers" },
    { key: "last", label: "前回", title: "前回いつ？", icon: "history" },
    { key: "stats", label: "集計", title: "集計", icon: "chart" },
    { key: "settings", label: "設定", title: "設定", icon: "settings" },
  ];
  const currentTab = tabLabels.find((tab) => tab.key === activeTab) ?? tabLabels[0];

  // 項目を押すと出る「これまでの記録」。過去の記録の取り消しはここから行う
  const historyItem = historyItemId ? data.items.find((item) => item.id === historyItemId) ?? null : null;
  const historyList = historyItem ? recentCompletionsOf(data.completions, historyItem.id, 30) : [];
  // 削除済みで、まだ在庫に出ている残件の数（あとから在庫から消せる）
  const historyRemaining =
    historyItem && isDeletedItem(historyItem) && !isRemainingDiscarded(historyItem) && isInventoryItem(historyItem)
      ? isSingleStockItem(historyItem)
        ? data.stockEntries.filter((stock) => stock.itemId === historyItem.id).length
        : inventoryDates(historyItem, completedKeys, todayLife).length
      : 0;

  return (
    <div className="app-shell">
      <header className="app-bar">
        <h1 className="app-bar-title">{currentTab.title}</h1>
        <span className="spacer" />
        {activeTab === "home" && inventoryTotal > 0 && <span className="count">いま{inventoryTotal}個</span>}
      </header>

      <main className="screen-body" key={activeTab}>
        {backupNoticeVisible && (
          <div className="notice-banner">
            <p>データの形を新しくしました。念のためバックアップを保存しておくのがおすすめです（更新前のデータはこの端末の中に残してあります）</p>
            <div className="button-row">
              <button type="button" className="primary-button" onClick={() => { exportJson(); dismissBackupNotice(); }}>バックアップを保存</button>
              <button type="button" onClick={dismissBackupNotice}>あとで</button>
            </div>
          </div>
        )}

        {activeTab === "home" && (
          <>
            {inventoryGroups.length === 0 && (
              <div className="empty-state">
                <p>在庫にする項目がまだありません。</p>
                <p className="small-note">「在庫にする」項目（毎週・毎月・手で積む）をつくると、ここにたまっていきます。</p>
                <button type="button" className="primary-button" onClick={() => { setActiveTab("settings"); setItemsSectionOpen(true); }}>項目をつくる</button>
              </div>
            )}
            {inventoryTotal > 0 && (
              <p className="summary-line">継続 {recurringInventoryTotal}回ぶん・予定 {scheduledInventoryTotal}件</p>
            )}
            {/* グループ1つ＝カード1枚。在庫がある項目を上、在庫0はカード内の「在庫なし」に畳む */}
            {inventoryGroups.map((group) => {
              // 在庫がある分だけ数える。0の側は「在庫なし」の畳みが伝えるのでチップに出さない
              const countParts: string[] = [];
              if (group.totalDates > 0) countParts.push(`${group.totalDates}回ぶん`);
              if (group.totalItems > 0) countParts.push(`${group.totalItems}件`);
              const groupLabel = group.group ?? "（グループなし）";
              const zeroOpen = openZeroGroups.has(group.key);
              return (
                <section key={group.key} className="list-section">
                  <div className="section-head">
                    <h2 className="section-title">{groupLabel}</h2>
                    {countParts.length > 0 && <span className="count-chip">{countParts.join("・")}</span>}
                  </div>
                  <div className="card list-rows">
                    {group.stocked.map((entry) => {
                      const status = itemStatusLabel(entry.item);
                      if (entry.type === "repeat") {
                        // 繰り返し在庫は古い対象日から順に消化するので、1行にまとめて「いちばん古い分」を楽しんだにする
                        const oldest = entry.dates[0];
                        return (
                          <div key={entry.item.id} className="row">
                            <button type="button" className="row-main" onClick={() => setHistoryItemId(entry.item.id)}>
                              <span className="row-title">
                                {entry.item.title}
                                {status && <span className="status-badge">{status}</span>}
                              </span>
                              <span className="row-sub">
                                {entry.dates.length === 1
                                  ? `${formatDateWithWeekday(oldest)}ぶん`
                                  : `${entry.dates.length}回ぶん・いちばん古いのは${formatDateWithWeekday(oldest)}`}
                              </span>
                            </button>
                            <RecordButton
                              label="楽しんだ"
                              className="pill-btn enjoy"
                              onTap={() => tapRepeatStock(entry.item, oldest)}
                              onLongPress={() => openDatePick(entry.item, oldest)}
                            />
                          </div>
                        );
                      }
                      // 単発在庫（手で積む）は、どれを楽しんだかを選ぶので1件ずつ並べる
                      return (
                        <div key={entry.item.id} className="stack-block">
                          <button type="button" className="row-main stack-head" onClick={() => setHistoryItemId(entry.item.id)}>
                            <span className="row-title">
                              {entry.item.title}
                              {status && <span className="status-badge">{status}</span>}
                            </span>
                            <span className="row-sub">積んでいるもの {entry.entries.length}件</span>
                          </button>
                          {entry.entries.map((stock) => (
                            <div key={stock.id} className="row sub-row">
                              <span className="row-label">{stock.label || "（名前なし）"}</span>
                              <button
                                type="button"
                                className="ghost-btn"
                                onClick={() => setWithdrawTarget({ entryId: stock.id, label: stock.label || "（名前なし）" })}
                              >
                                取り下げる
                              </button>
                              <RecordButton
                                label="楽しんだ"
                                className="pill-btn enjoy"
                                onTap={() => tapSingleStock(entry.item, stock)}
                                onLongPress={() => openDatePick(entry.item, null, stock)}
                              />
                            </div>
                          ))}
                          {/* 停止中・削除済みは新しく積めない（残件を消化するだけ） */}
                          {isLiveItem(entry.item) && (
                            <div className="add-row">
                              <input
                                aria-label={`${entry.item.title}に積むものの名前`}
                                value={stockDrafts[entry.item.id] ?? ""}
                                onChange={(event) => setStockDrafts((current) => ({ ...current, [entry.item.id]: event.target.value }))}
                                placeholder="積むものの名前（例：国宝）"
                              />
                              <button type="button" className="pill-btn solid" onClick={() => addStockEntry(entry.item)}>積む</button>
                            </div>
                          )}
                        </div>
                      );
                    })}
                    {/* 在庫0の項目はこのカードの中に畳む（展開時も1件1行の軽い表示） */}
                    {group.zero.length > 0 && (
                      <button type="button" className="row fold-row" aria-expanded={zeroOpen} onClick={() => toggleZeroGroup(group.key)}>
                        <span className="row-sub">在庫なし {group.zero.length}件</span>
                        <span className={zeroOpen ? "fold-caret open" : "fold-caret"}>
                          <Icon name="chevron-down" size={18} />
                        </span>
                      </button>
                    )}
                    {zeroOpen &&
                      group.zero.map((entry) =>
                        entry.type === "repeat" ? (
                          <div key={entry.item.id} className="row">
                            <button type="button" className="row-main" onClick={() => setHistoryItemId(entry.item.id)}>
                              <span className="row-title quiet">{entry.item.title}</span>
                              <span className="row-sub">ぜんぶ楽しみ済み</span>
                            </button>
                          </div>
                        ) : (
                          <div key={entry.item.id} className="stack-block">
                            <button type="button" className="row-main stack-head" onClick={() => setHistoryItemId(entry.item.id)}>
                              <span className="row-title quiet">{entry.item.title}</span>
                            </button>
                            <div className="add-row">
                              <input
                                aria-label={`${entry.item.title}に積むものの名前`}
                                value={stockDrafts[entry.item.id] ?? ""}
                                onChange={(event) => setStockDrafts((current) => ({ ...current, [entry.item.id]: event.target.value }))}
                                placeholder="積むものの名前"
                              />
                              <button type="button" className="pill-btn solid" onClick={() => addStockEntry(entry.item)}>積む</button>
                            </div>
                          </div>
                        ),
                      )}
                  </div>
                  {group.latest && (
                    <p className="section-foot">
                      前回：{formatShortDate(doneDateOf(group.latest))}（{group.latest.titleSnapshot}）
                    </p>
                  )}
                </section>
              );
            })}
          </>
        )}

        {activeTab === "last" && (
          <>
            {!dismissedHints.has("last") && lastCategories.length > 0 && (
              <div className="hint">
                <p>事実だけを並べる棚です。目標も達成率もありません。「やった」を長押しすると過去の日付で記録でき、項目名を押すとこれまでの記録が見られます。</p>
                <button type="button" className="icon-btn" aria-label="この説明を閉じる" title="この説明を閉じる" onClick={() => dismissHint("last")}>
                  <Icon name="x" size={18} />
                </button>
              </div>
            )}
            {lastCategories.length === 0 && (
              <div className="empty-state">
                <p>「前回いつ？」を見る項目がまだありません。</p>
                <p className="small-note">「在庫にしない」項目（洗濯・サウナ・記事執筆など）をつくると、ここに並びます。</p>
                <button type="button" className="primary-button" onClick={() => { setActiveTab("settings"); setItemsSectionOpen(true); }}>項目をつくる</button>
              </div>
            )}
            {/* カテゴリ＞グループ＞項目 の3階層。開閉はせず、上から下へスクロールして見る */}
            {lastCategories.map((categoryBlock) => (
              <section key={categoryBlock.category} className="list-section">
                <h2 className="category-title">{categoryBlock.category}</h2>
                {categoryBlock.groups.map((groupBlock) => (
                  <div key={`${categoryBlock.category}|${groupBlock.group ?? ""}`} className="group-block">
                    {/* グループ未設定（null）はカテゴリ直下の項目なので見出しを持たない */}
                    {groupBlock.group !== null && <h3 className="section-title">{groupBlock.group}</h3>}
                    <div className="card list-rows">
                      {groupBlock.entries.map(({ item, recent }) => {
                        const latest = recent[0] ?? null;
                        const latestDoneDate = latest ? doneDateOf(latest) : null;
                        const elapsed = latestDoneDate === null ? null : diffDays(latestDoneDate, todayLife);
                        return (
                          <div key={item.id} className="row">
                            <button type="button" className="row-main" onClick={() => setHistoryItemId(item.id)}>
                              <span className="row-title">{item.title}</span>
                              <span className="row-sub">
                                {latest && latestDoneDate ? (
                                  <>
                                    {formatDateWithWeekday(latestDoneDate)}
                                    {latest.note ? `（${latest.note}）` : ""}
                                    {/* 2回前・3回前は補助情報として淡く。主役は前回日と経過日数 */}
                                    {recent.length > 1 && (
                                      <span className="row-history">
                                        {" ／ "}
                                        {recent.slice(1).map((completion) => formatShortDate(doneDateOf(completion))).join("・")}
                                      </span>
                                    )}
                                  </>
                                ) : (
                                  "記録はこれから"
                                )}
                              </span>
                            </button>
                            {elapsed !== null && <span className="elapsed">{elapsed === 0 ? "今日" : `${elapsed}日前`}</span>}
                            <RecordButton
                              label="やった"
                              className="pill-btn did"
                              onTap={() => tapLastItem(item)}
                              onLongPress={() => openDatePick(item, null)}
                            />
                          </div>
                        );
                      })}
                    </div>
                  </div>
                ))}
              </section>
            ))}
          </>
        )}

        {activeTab === "stats" && (
          <>
            {!dismissedHints.has("stats") && (
              <div className="hint">
                <p>充実してる度を見えるようにする画面です。採点ではありません（週は{WEEKDAY_LABELS[data.settings.weekStartDay]}曜始まり）。</p>
                <button type="button" className="icon-btn" aria-label="この説明を閉じる" title="この説明を閉じる" onClick={() => dismissHint("stats")}>
                  <Icon name="x" size={18} />
                </button>
              </div>
            )}
            <div className="card pad">
              <div className="segmented">
                <button type="button" className={statsMode === "weekly" ? "active" : ""} onClick={() => { setStatsMode("weekly"); setStatsOffset(0); }}>週</button>
                <button type="button" className={statsMode === "monthly" ? "active" : ""} onClick={() => { setStatsMode("monthly"); setStatsOffset(0); }}>月</button>
              </div>
              <div className="period-nav">
                <button type="button" className="icon-btn" aria-label="前の期間" title="前の期間" onClick={() => setStatsOffset((value) => value + 1)}>
                  <Icon name="chevron-left" />
                </button>
                <span className="period-label">{statsPeriod.label}</span>
                <button type="button" className="icon-btn" aria-label="次の期間" title="次の期間" disabled={statsOffset === 0} onClick={() => setStatsOffset((value) => Math.max(0, value - 1))}>
                  <Icon name="chevron-right" />
                </button>
              </div>
              <p className="stats-total">合計 {statsTotalCount}件・数量 {statsTotalQuantity}</p>
            </div>
            {statCategories.length === 0 && <p className="empty-text center">この期間の記録はまだありません。</p>}
            {statCategories.map((category) => (
              <section key={category.category} className="list-section">
                <div className="section-head">
                  <h2 className="section-title">{category.category}</h2>
                  <span className="count-chip">{category.count}件・数量{category.quantity}</span>
                </div>
                <div className="card">
                  <table className="stat-table">
                    <thead>
                      <tr><th>項目</th><th>件数</th><th>数量</th></tr>
                    </thead>
                    <tbody>
                      {/* グループは見出し行だけ。合計行は出さない（重みの違う行動を足した数に意味がないため） */}
                      {category.groups.map((group) => (
                        <Fragment key={group.group ?? "__direct__"}>
                          {group.group !== null && (
                            <tr className="stat-group-row">
                              <td colSpan={3}>{group.group}</td>
                            </tr>
                          )}
                          {group.rows.map((row) => (
                            <tr key={`${group.group ?? ""}|${row.title}`} className={group.group !== null ? "stat-grouped-row" : undefined}>
                              <td>{row.title}</td>
                              <td className="num">{row.count}</td>
                              <td className="num">{row.quantity}</td>
                            </tr>
                          ))}
                        </Fragment>
                      ))}
                    </tbody>
                  </table>
                </div>
              </section>
            ))}
          </>
        )}

        {activeTab === "settings" && (
          <>
            <section className="list-section">
              <h2 className="section-title">項目とグループ</h2>
              <div className="card fold">
                <button type="button" className="fold-head" aria-expanded={itemsSectionOpen} onClick={() => setItemsSectionOpen((value) => !value)}>
                  <span className="fold-title">項目</span>
                  <span className="fold-status">{visibleItems.length}件</span>
                  <span className={itemsSectionOpen ? "fold-caret open" : "fold-caret"}>
                    <Icon name="chevron-down" size={18} />
                  </span>
                </button>
                {itemsSectionOpen && (
                  <div className="fold-body">
                    <button type="button" className="primary-button add-item-button" onClick={() => { setDraft(emptyDraft()); setEditingItemId(null); }}>
                      <Icon name="plus" size={18} />
                      項目をつくる
                    </button>
                    <div className="item-filters">
                      <label className="item-search-field">
                        項目を検索
                        <input
                          type="search"
                          value={itemSearch}
                          onChange={(event) => setItemSearch(event.target.value)}
                          placeholder="タイトル・カテゴリ・グループ"
                        />
                      </label>
                      <div className="item-filter-grid">
                        <label>
                          カテゴリ
                          <select value={itemCategoryFilter} onChange={(event) => setItemCategoryFilter(event.target.value)}>
                            <option value="">すべて</option>
                            {data.settings.categories.map((category) => <option key={category} value={category}>{category}</option>)}
                          </select>
                        </label>
                        <label>
                          グループ
                          <select value={itemGroupFilter} onChange={(event) => setItemGroupFilter(event.target.value)}>
                            <option value="">すべて</option>
                            <option value={NO_GROUP_VALUE}>（なし）</option>
                            {data.settings.groups.map((group) => <option key={group} value={group}>{group}</option>)}
                          </select>
                        </label>
                        <label>
                          在庫の種類
                          <select value={itemStockFilter} onChange={(event) => setItemStockFilter(event.target.value as SettingsStockFilter)}>
                            <option value="all">すべて</option>
                            <option value="repeat">継続</option>
                            <option value="single">単発</option>
                            <option value="none">在庫にしない</option>
                          </select>
                        </label>
                      </div>
                      <p className="item-filter-count">{filteredSettingsItems.length} / {visibleItems.length}件</p>
                    </div>
                    <div className="list-rows inset">
                      {filteredSettingsItems.map((item) => {
                        const repeatLabel =
                          item.repeatType === "weekly" && item.weekday !== null
                            ? `毎週${WEEKDAY_LABELS[item.weekday]}`
                            : item.repeatType === "monthly" && item.monthDay !== null
                              ? `毎月${item.monthDay}日`
                              : item.repeatType === "single"
                                ? "手で積む"
                                : "随時";
                        return (
                          <div key={item.id} className={`row item-row ${item.isActive ? "" : "inactive"}`}>
                            <div className="row-main static">
                              <span className="row-title">{item.title}</span>
                              <span className="row-sub">
                                {isSingleStockItem(item) ? "単発在庫" : isInventoryItem(item) ? "在庫" : "前回いつ？"}・{item.category}{item.group ? `＞${item.group}` : ""}・{repeatLabel}
                                {item.isActive ? "" : "・停止中"}
                              </span>
                            </div>
                            <button type="button" className="icon-btn" aria-label={`${item.title}を編集`} title="編集" onClick={() => { setDraft(draftFromItem(item)); setEditingItemId(item.id); }}>
                              <Icon name="pencil" size={18} />
                            </button>
                            <button type="button" className="icon-btn danger" aria-label={`${item.title}を削除`} title="削除" onClick={() => setDeleteTargetId(item.id)}>
                              <Icon name="trash" size={18} />
                            </button>
                          </div>
                        );
                      })}
                      {visibleItems.length === 0 && <p className="empty-text">項目はまだありません。</p>}
                      {visibleItems.length > 0 && filteredSettingsItems.length === 0 && <p className="empty-text">条件に合う項目はありません。</p>}
                    </div>
                  </div>
                )}
              </div>

              <div className="card fold">
                <button type="button" className="fold-head" aria-expanded={groupsSectionOpen} onClick={() => setGroupsSectionOpen((value) => !value)}>
                  <span className="fold-title">グループ</span>
                  <span className="fold-status">{data.settings.groups.length}件</span>
                  <span className={groupsSectionOpen ? "fold-caret open" : "fold-caret"}>
                    <Icon name="chevron-down" size={18} />
                  </span>
                </button>
                {groupsSectionOpen && (
                  <div className="fold-body">
                    <p className="small-note">カテゴリと項目のあいだの中分類です（アニメ、開発垢、家事…）。項目が入っているグループは削除できません（先に項目を移すか削除してください）。</p>
                    <div className="add-row plain">
                      <input
                        aria-label="新しいグループの名前"
                        value={newGroupName}
                        onChange={(event) => setNewGroupName(event.target.value)}
                        placeholder="例：アニメ、開発垢、家事"
                      />
                      <button type="button" className="pill-btn solid" onClick={addGroup}>追加</button>
                    </div>
                    <div className="list-rows inset">
                      {data.settings.groups.map((group) => {
                        const hasMembers = visibleItems.some((item) => item.group === group);
                        return (
                          <div key={group} className="row item-row">
                            <div className="row-main static">
                              <span className="row-title">{group}</span>
                              {hasMembers && <span className="row-sub">項目が入っています</span>}
                            </div>
                            <button type="button" className="icon-btn danger" aria-label={`グループ「${group}」を削除`} title="削除" disabled={hasMembers} onClick={() => setDeleteGroupTarget(group)}>
                              <Icon name="trash" size={18} />
                            </button>
                          </div>
                        );
                      })}
                      {data.settings.groups.length === 0 && <p className="empty-text">グループはまだありません。項目をつくるときにも追加できます。</p>}
                    </div>
                  </div>
                )}
              </div>
            </section>

            <section className="list-section">
              <h2 className="section-title">バックアップ</h2>
              <div className="card list-rows">
                <button type="button" className="row-btn" onClick={exportJson}>
                  <Icon name="download" />
                  <span className="row-main static">
                    <span className="row-title">バックアップを保存</span>
                    <span className="row-sub">控えを取るときと、別の端末へ移すときに使います</span>
                  </span>
                </button>
                <button type="button" className="row-btn" onClick={() => importInputRef.current?.click()}>
                  <Icon name="upload" />
                  <span className="row-main static">
                    <span className="row-title">バックアップから追加</span>
                    <span className="row-sub">追加する前に件数を確認できます。ゆるたすくのバックアップにも対応</span>
                  </span>
                </button>
                <input
                  ref={importInputRef}
                  type="file"
                  accept="application/json,.json"
                  style={{ display: "none" }}
                  onChange={(event) => {
                    const file = event.target.files?.[0];
                    if (file) handleImportFile(file);
                    event.target.value = "";
                  }}
                />
                <button type="button" className="row-btn" onClick={exportMarkdown}>
                  <Icon name="text" />
                  <span className="row-main static">
                    <span className="row-title">全記録をテキストで書き出す</span>
                    <span className="row-sub">全期間の項目・週と月の件数・記録の一覧。読み返す用です</span>
                  </span>
                </button>
              </div>
            </section>

            <section className="list-section">
              <h2 className="section-title">AIに渡す書き出し</h2>
              <div className="card pad">
                <p className="small-note">選んだ週または月の集計に加えて、記録を1件ずつ（日付・記録時刻・対象日・メモ付き）書き出します（週は{WEEKDAY_LABELS[data.settings.weekStartDay]}曜始まり）。</p>
                <div className="segmented">
                  <button type="button" className={aiKind === "week" ? "active" : ""} onClick={() => { setAiKind("week"); setAiOffset(0); }}>週</button>
                  <button type="button" className={aiKind === "month" ? "active" : ""} onClick={() => { setAiKind("month"); setAiOffset(0); }}>月</button>
                </div>
                <div className="period-nav">
                  <button type="button" className="icon-btn" aria-label="前の期間" title="前の期間" onClick={() => setAiOffset((value) => value + 1)}>
                    <Icon name="chevron-left" />
                  </button>
                  <span className="period-label">{aiPeriod.label}</span>
                  <button type="button" className="icon-btn" aria-label="次の期間" title="次の期間" disabled={aiOffset === 0} onClick={() => setAiOffset((value) => Math.max(0, value - 1))}>
                    <Icon name="chevron-right" />
                  </button>
                </div>
                <button type="button" className="primary-button" onClick={exportAiMarkdown}>この期間を書き出す</button>
              </div>
            </section>

            <section className="list-section">
              <h2 className="section-title">週の区切り</h2>
              <div className="card pad">
                <label>
                  週の始まりの曜日
                  <select
                    value={data.settings.weekStartDay}
                    onChange={(event) => setData((current) => ({ ...current, settings: { ...current.settings, weekStartDay: Number(event.target.value) as Weekday } }))}
                  >
                    {WEEKDAY_LABELS.map((label, index) => (
                      <option key={label} value={index}>{label}曜日</option>
                    ))}
                  </select>
                </label>
              </div>
            </section>

            <section className="list-section">
              <h2 className="section-title">このアプリについて</h2>
              <div className="card pad">
                <p>バージョン {APP_VERSION}</p>
                <p>アクセス数を数えるため、Cloudflare Web Analytics を使っています。Cookieは使わず、入力したデータは送りません。</p>
              </div>
            </section>
          </>
        )}
      </main>

      {/* 記録直後などのお知らせ。繰り返し在庫の「楽しんだ」は、ここから押し間違いを取り消せる */}
      {message && (
        <div className={`toast ${message.type}`} role="status">
          <span className="toast-text">{message.text}</span>
          {message.undoId && (
            <button type="button" className="toast-btn" onClick={() => undoCompletion(message.undoId!)}>取り消す</button>
          )}
          <button type="button" className="toast-btn close" aria-label="閉じる" onClick={() => setMessage(null)}>
            <Icon name="x" size={16} />
          </button>
        </div>
      )}

      <nav className="bottom-tabs" aria-label="画面切り替え">
        {tabLabels.map((tab) => (
          <button
            key={tab.key}
            type="button"
            aria-current={activeTab === tab.key ? "page" : undefined}
            className={activeTab === tab.key ? "tab active" : "tab"}
            onClick={() => setActiveTab(tab.key)}
          >
            <span className="tab-icon">
              <Icon name={tab.icon} size={22} />
            </span>
            <span>{tab.label}</span>
          </button>
        ))}
      </nav>

      {/* 項目を押すと出る「これまでの記録」。過去の記録の取り消しはここから */}
      {historyItem && (
        <div className="dialog-backdrop sheet-backdrop" onClick={() => { setHistoryItemId(null); setDiscardConfirm(false); }}>
          <div className="sheet" role="dialog" aria-modal="true" aria-label={`${historyItem.title}の記録`} onClick={(event) => event.stopPropagation()}>
            <div className="sheet-head">
              <h3>{historyItem.title}</h3>
              <button type="button" className="icon-btn" aria-label="閉じる" title="閉じる" onClick={() => { setHistoryItemId(null); setDiscardConfirm(false); }}>
                <Icon name="x" />
              </button>
            </div>
            {historyRemaining > 0 && (
              <div className="discard-box">
                <p className="small-note">
                  {discardConfirm
                    ? `楽しんだ記録は付けずに、残り ${historyRemaining}件 を在庫から消します。これまでの記録は残ります。`
                    : `削除済みの項目です。在庫に残り ${historyRemaining}件 があります。`}
                </p>
                {discardConfirm ? (
                  <div className="button-row">
                    <button type="button" className="danger-button" onClick={() => discardRemaining(historyItem.id)}>消す</button>
                    <button type="button" onClick={() => setDiscardConfirm(false)}>やめる</button>
                  </div>
                ) : (
                  <button type="button" className="ghost-btn" onClick={() => setDiscardConfirm(true)}>残りを在庫から消す</button>
                )}
              </div>
            )}
            {historyList.length === 0 ? (
              <p className="empty-text">記録はこれから</p>
            ) : (
              <>
                <p className="small-note">これまでの記録（新しい順・最大30件）。押し間違いは「取り消す」で戻せます。</p>
                <div className="list-rows inset">
                  {historyList.map((completion) => {
                    const details = [
                      completion.titleSnapshot !== historyItem.title ? completion.titleSnapshot : "",
                      completion.note,
                      completion.count ? `数量${completion.count}` : "",
                    ].filter(Boolean);
                    return (
                      <div key={completion.id} className="row">
                        <div className="row-main static">
                          <span className="row-title">{formatDateWithWeekday(doneDateOf(completion))}</span>
                          {details.length > 0 && <span className="row-sub">{details.join("・")}</span>}
                        </div>
                        <button type="button" className="ghost-btn" onClick={() => setUndoTargetId(completion.id)}>取り消す</button>
                      </div>
                    );
                  })}
                </div>
              </>
            )}
          </div>
        </div>
      )}

      {/* 項目の新規・編集モーダル（v3.1で常設フォームから移行。閉じても設定リストのスクロール位置が保たれる） */}
      {draft && (
        <div className="dialog-backdrop">
          <div className="dialog item-form-dialog">
            <h3>{editingItemId ? "項目を編集" : "新しい項目"}</h3>
            <label>
              タイトル（必須）
              <input value={draft.title} onChange={(event) => setDraft({ ...draft, title: event.target.value })} placeholder="例：週刊少年ジャンプ、サウナ、記事執筆" />
            </label>
            <div className="form-grid-2">
              <label>
                カテゴリ
                <select value={draft.category} onChange={(event) => setDraft({ ...draft, category: event.target.value })}>
                  {data.settings.categories.map((category) => (
                    <option key={category} value={category}>{category}</option>
                  ))}
                  <option value={NEW_CATEGORY_VALUE}>＋新しいカテゴリ</option>
                </select>
              </label>
              <label>
                グループ（任意）
                <select value={draft.group} onChange={(event) => setDraft({ ...draft, group: event.target.value })}>
                  <option value={NO_GROUP_VALUE}>（なし）</option>
                  {data.settings.groups.map((group) => (
                    <option key={group} value={group}>{group}</option>
                  ))}
                  <option value={NEW_GROUP_VALUE}>＋新しいグループ</option>
                </select>
              </label>
            </div>
            {draft.category === NEW_CATEGORY_VALUE && (
              <label>
                新しいカテゴリ名
                <input value={draft.newCategory} onChange={(event) => setDraft({ ...draft, newCategory: event.target.value })} />
              </label>
            )}
            {draft.group === NEW_GROUP_VALUE && (
              <label>
                新しいグループ名
                <input value={draft.newGroup} onChange={(event) => setDraft({ ...draft, newGroup: event.target.value })} placeholder="例：アニメ、開発垢、家事" />
              </label>
            )}
            <div className="form-grid-2">
              <label>
                在庫にする
                <select
                  value={draft.isStock ? "yes" : "no"}
                  onChange={(event) => setDraft({ ...draft, isStock: event.target.value === "yes" })}
                >
                  <option value="no">在庫にしない</option>
                  <option value="yes">在庫にする</option>
                </select>
                <span className="field-help">オンにすると、やっていない分が在庫としてたまります</span>
              </label>
              {draft.isStock && (
                <label>
                  繰り返し
                  <select value={draft.repeatType} onChange={(event) => setDraft({ ...draft, repeatType: event.target.value as RepeatType })}>
                    <option value="weekly">毎週</option>
                    <option value="monthly">毎月</option>
                    <option value="single">単発在庫（手で積む）</option>
                  </select>
                </label>
              )}
            </div>
            {/* 在庫にしない項目には繰り返し・曜日・起点日を出さない（死んだUIを置かない） */}
            {draft.isStock && (draft.repeatType === "weekly" || draft.repeatType === "monthly") && (
              <div className="form-grid-2">
                {draft.repeatType === "weekly" ? (
                  <label>
                    曜日
                    <select value={draft.weekday} onChange={(event) => setDraft({ ...draft, weekday: event.target.value })}>
                      {WEEKDAY_LABELS.map((label, index) => (
                        <option key={label} value={index}>{label}曜日</option>
                      ))}
                    </select>
                  </label>
                ) : (
                  <label>
                    日にち
                    <input type="number" min={1} max={31} value={draft.monthDay} onChange={(event) => setDraft({ ...draft, monthDay: event.target.value })} />
                  </label>
                )}
                <label>
                  この日から数え始める（任意）
                  <input type="date" value={draft.inventoryStartDate} onChange={(event) => setDraft({ ...draft, inventoryStartDate: event.target.value })} />
                  <span className="field-help">この日以降の対象日だけを在庫として数えます。未入力なら作成日から</span>
                </label>
              </div>
            )}
            <label className="check-label">
              <input type="checkbox" checked={draft.isActive} onChange={(event) => setDraft({ ...draft, isActive: event.target.checked })} />
              有効にする
            </label>
            <div className="button-row dialog-actions">
              <button type="button" className="primary-button" onClick={saveDraft}>保存する</button>
              <button type="button" onClick={() => { setDraft(null); setEditingItemId(null); }}>やめる</button>
            </div>
          </div>
        </div>
      )}

      {enrichTarget && (
        <div className="dialog-backdrop">
          <div className="dialog">
            <h3>記録しました</h3>
            <p>
              {enrichTarget.title}（{enrichTarget.dateLabel}）
            </p>
            <p className="small-note">{enrichTarget.consumedStockEntry ? "よければメモを足せます。空のままで大丈夫" : "よければメモや数量を足せます。どちらも空のままで大丈夫"}</p>
            <label>
              メモ1行（作品名・場所・具体）
              <input value={enrichNote} onChange={(event) => setEnrichNote(event.target.value)} placeholder="例：国宝、〇〇温泉" />
            </label>
            {/* 単発在庫は1件1タイトル前提なので数量は出さない（確定仕様） */}
            {!enrichTarget.consumedStockEntry && (
              <label>
                数量（未入力なら1）
                <input type="number" min={1} inputMode="numeric" value={enrichCount} onChange={(event) => setEnrichCount(event.target.value)} placeholder="例：4" />
              </label>
            )}
            <div className="button-row dialog-actions">
              <button type="button" className="primary-button" onClick={saveEnrichment}>とじる</button>
              <button type="button" className="subtle-button" onClick={undoEnrichTarget}>記録を取り消す</button>
            </div>
          </div>
        </div>
      )}

      {datePickTarget && (
        <div className="dialog-backdrop">
          <div className="dialog">
            <h3>過去の日付で記録</h3>
            <p>
              {datePickTarget.item.title}
              {datePickTarget.slotDate ? `（${formatDateWithWeekday(datePickTarget.slotDate)}ぶん）` : ""}
              {datePickTarget.stockEntry?.label ? `（${datePickTarget.stockEntry.label}）` : ""}
            </p>
            <label>
              やった日
              <input type="date" value={pickedDate} max={todayLife} onChange={(event) => setPickedDate(event.target.value)} />
            </label>
            <div className="button-row dialog-actions">
              <button type="button" className="primary-button" onClick={confirmDatePick}>記録する</button>
              <button type="button" onClick={() => setDatePickTarget(null)}>やめる</button>
            </div>
          </div>
        </div>
      )}

      {/* 記録の取り消し（誤タップの救済）。編集機能ではないのでラベルは「取り消す」で統一 */}
      {undoTargetId && (() => {
        const completion = data.completions.find((entry) => entry.id === undoTargetId);
        if (!completion) return null;
        const item = data.items.find((entry) => entry.id === completion.itemId);
        const backNote =
          item && isSingleStockItem(item)
            ? "取り消すと、積みに戻ります。"
            : item && isInventoryItem(item)
              ? "取り消すと、対象日が在庫に戻ります。"
              : "取り消すと、前回の記録が消えます。";
        return (
          <div className="dialog-backdrop">
            <div className="dialog">
              <h3>この記録を取り消しますか？</h3>
              <p>
                {completion.titleSnapshot}（{formatShortDate(doneDateOf(completion))}）
              </p>
              <p className="small-note">{backNote}記録を整える機能ではなく、押し間違いを戻すためのものです。</p>
              <div className="button-row dialog-actions">
                <button type="button" className="danger-button" onClick={() => undoCompletion(undoTargetId)}>取り消す</button>
                <button type="button" onClick={() => setUndoTargetId(null)}>やめる</button>
              </div>
            </div>
          </div>
        );
      })()}

      {/* 積んだものの取り下げ（記録を作らずに積みから消す） */}
      {withdrawTarget && (
        <div className="dialog-backdrop">
          <div className="dialog">
            <h3>積みから取り下げますか？</h3>
            <p>「{withdrawTarget.label}」を積みから外します。</p>
            <p className="small-note">「楽しんだ」とは違い、完了ログは作られません。読まずにやめたものを、記録を汚さずに消せます。</p>
            <div className="button-row dialog-actions">
              <button type="button" className="danger-button" onClick={() => withdrawEntry(withdrawTarget.entryId)}>取り下げる</button>
              <button type="button" onClick={() => setWithdrawTarget(null)}>やめる</button>
            </div>
          </div>
        </div>
      )}

      {/* 深夜タップの確認（A2）。既定の選択は置かない（押し間違いでそのまま日付が入るのを避けるため） */}
      {nightConfirmTarget && (() => {
        const yesterdayKey = addDaysKey(todayLife, -1);
        const title =
          nightConfirmTarget.kind === "single"
            ? nightConfirmTarget.stockEntry.label || nightConfirmTarget.item.title
            : nightConfirmTarget.item.title;
        return (
          <div className="dialog-backdrop">
            <div className="dialog">
              <h3>昨日と今日、どちらの記録にしますか？</h3>
              <p>{title}</p>
              <p className="small-note">深夜0時〜5時のタップだけ、念のため確認しています。</p>
              <div className="button-row dialog-actions">
                <button type="button" onClick={() => resolveNightConfirm(yesterdayKey)}>昨日（{formatShortDate(yesterdayKey)}）</button>
                <button type="button" onClick={() => resolveNightConfirm(todayLife)}>今日（{formatShortDate(todayLife)}）</button>
              </div>
              <div className="button-row dialog-actions">
                <button type="button" onClick={() => setNightConfirmTarget(null)}>やめる</button>
              </div>
            </div>
          </div>
        );
      })()}

      {deleteTargetId && (() => {
        const item = data.items.find((entry) => entry.id === deleteTargetId);
        const stockCount = data.stockEntries.filter((entry) => entry.itemId === deleteTargetId).length;
        const logCount = data.completions.filter((entry) => entry.itemId === deleteTargetId).length;
        return (
          <div className="dialog-backdrop">
            <div className="dialog">
              <h3>「{item?.title ?? "この項目"}」を削除します</h3>
              <p>これ以降、新しい対象日や積みは増えません。設定の項目一覧と前回タブからも消えます。</p>
              <p>まだ消化していない分{stockCount > 0 ? `（積んだもの ${stockCount}件 を含む）` : ""}をどうするか選んでください。残すと、完了するまで在庫タブに「削除済み」として出ます。</p>
              <p>完了ログ {logCount}件 は、どちらでも残ります（集計にも出ます）。</p>
              <div className="button-row dialog-actions stacked">
                <button type="button" className="danger-button" onClick={() => deleteItem(deleteTargetId, true)}>残りも消して削除</button>
                <button type="button" onClick={() => deleteItem(deleteTargetId, false)}>残りは在庫に残して削除</button>
                <button type="button" onClick={() => setDeleteTargetId(null)}>やめる</button>
              </div>
            </div>
          </div>
        );
      })()}

      {deleteGroupTarget && (
        <div className="dialog-backdrop">
          <div className="dialog">
            <h3>グループ「{deleteGroupTarget}」を削除しますか？</h3>
            <p>このグループには項目が入っていません。選択肢から取り除くだけで、これまでの記録（完了ログ・集計）には影響しません。</p>
            <div className="button-row dialog-actions">
              <button type="button" className="danger-button" onClick={() => deleteGroup(deleteGroupTarget)}>削除する</button>
              <button type="button" onClick={() => setDeleteGroupTarget(null)}>やめる</button>
            </div>
          </div>
        </div>
      )}

      {importPreview && (
        <div className="dialog-backdrop">
          <div className="dialog append-import-dialog">
            <h3>追加する前の確認</h3>
            <p>{importPreview.sourceLabel}</p>
            <div className="import-preview-list">
              {importPreview.counts.map((count) => (
                <div key={count.label} className="import-preview-item">
                  <h3>{count.label}</h3>
                  <dl>
                    <div><dt>読み込み</dt><dd>{count.loaded}</dd></div>
                    <div><dt>追加</dt><dd>{count.added}</dd></div>
                    <div><dt>すでにある</dt><dd>{count.skipped}</dd></div>
                  </dl>
                </div>
              ))}
            </div>
            {importPreview.adoptDayBoundary && (
              <p className="small-note">日付境界 {importPreview.adoptDayBoundary} も引き継ぎます</p>
            )}
            <div className="button-row dialog-actions">
              <button type="button" className="primary-button" onClick={applyImport}>追加する</button>
              <button type="button" onClick={() => setImportPreview(null)}>やめる</button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
