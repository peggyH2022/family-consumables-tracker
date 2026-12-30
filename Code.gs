/** @OnlyCurrentDoc */
/**
 * 家庭消耗品管理系統 - Google Apps Script 後端 (Code.gs)
 * 支援：單筆操作、報廢/送出、動態消耗率、保存期限與庫存過量預警
 */

const SHEET_CAT = '品類總覽';
const SHEET_SKU = '商品規格';
const SHEET_LOG = '紀錄';
const SHEET_ALERT = '通知紀錄';
const PROP_KEY_GEMINI_LEGACY = 'GEMINI_API_KEY';
const PROP_KEY_GEMINI_FREE = 'GEMINI_API_KEY_FREE';
const PROP_KEY_GEMINI_PAID = 'GEMINI_API_KEY_PAID';
const PROP_KEY_USE_PAID_FALLBACK = 'USE_PAID_FALLBACK';
const PROP_KEY_TIER = 'TIER_MODE';
const PROP_KEY_SCANNER = 'SCANNER_URL';

function doGet(e) {
  const tpl = HtmlService.createTemplateFromFile('Index');
  tpl.initialBarcode = (e && e.parameter && e.parameter.barcode) ? String(e.parameter.barcode).trim() : '';
  return tpl.evaluate()
    .setTitle('家庭消耗品管理系統')
    .addMetaTag('viewport', 'width=device-width, initial-scale=1, maximum-scale=1, user-scalable=no')
    .setXFrameOptionsMode(HtmlService.XFrameOptionsMode.ALLOWALL);
}

function getAppSettings_() {
  const props = PropertiesService.getScriptProperties();
  const freeKey = String(props.getProperty(PROP_KEY_GEMINI_FREE) || props.getProperty(PROP_KEY_GEMINI_LEGACY) || '').trim();
  const paidKey = String(props.getProperty(PROP_KEY_GEMINI_PAID) || '').trim();
  const usePaidFallback = String(props.getProperty(PROP_KEY_USE_PAID_FALLBACK) || 'false').trim().toLowerCase() === 'true';
  const rawTier = String(props.getProperty(PROP_KEY_TIER) || 'FREE').trim().toUpperCase();
  const tierMode = rawTier === 'PRO' ? 'PRO' : 'FREE';
  const scannerUrl = String(props.getProperty(PROP_KEY_SCANNER) || '').trim();
  return {
    scannerUrl: scannerUrl,
    geminiApiKeyFree: freeKey,
    geminiApiKeyPaid: paidKey,
    hasGeminiKeyFree: Boolean(freeKey),
    hasGeminiKeyPaid: Boolean(paidKey),
    usePaidFallback: usePaidFallback,
    tierMode: tierMode
  };
}

function saveScannerUrl(url) {
  const props = PropertiesService.getScriptProperties();
  const clean = String(url || '').trim();
  if (!clean) {
    props.deleteProperty(PROP_KEY_SCANNER);
  } else {
    props.setProperty(PROP_KEY_SCANNER, clean);
  }
  return { scannerUrl: clean };
}

function saveGeminiApiKey(apiKey) {
  const props = PropertiesService.getScriptProperties();
  const cleanKey = String(apiKey || '').trim();
  if (!cleanKey) {
    props.deleteProperty(PROP_KEY_GEMINI_FREE);
    props.deleteProperty(PROP_KEY_GEMINI_LEGACY);
    return { hasKey: false, apiKey: '' };
  }
  props.setProperty(PROP_KEY_GEMINI_FREE, cleanKey);
  props.deleteProperty(PROP_KEY_GEMINI_LEGACY);
  return { hasKey: true, apiKey: cleanKey };
}

function saveTierMode(mode) {
  const cleanMode = String(mode || 'FREE').trim().toUpperCase() === 'PRO' ? 'PRO' : 'FREE';
  PropertiesService.getScriptProperties().setProperty(PROP_KEY_TIER, cleanMode);
  return { tierMode: cleanMode };
}

function saveAppSettings(cfg) {
  const input = cfg || {};
  const props = PropertiesService.getScriptProperties();

  const scannerUrl = String(input.scannerUrl || '').trim();
  if (scannerUrl) {
    props.setProperty(PROP_KEY_SCANNER, scannerUrl);
  } else {
    props.deleteProperty(PROP_KEY_SCANNER);
  }

  const freeKey = String(input.geminiApiKeyFree || '').trim();
  if (freeKey) {
    props.setProperty(PROP_KEY_GEMINI_FREE, freeKey);
    props.deleteProperty(PROP_KEY_GEMINI_LEGACY);
  } else {
    props.deleteProperty(PROP_KEY_GEMINI_FREE);
    props.deleteProperty(PROP_KEY_GEMINI_LEGACY);
  }

  const paidKey = String(input.geminiApiKeyPaid || '').trim();
  if (paidKey) {
    props.setProperty(PROP_KEY_GEMINI_PAID, paidKey);
  } else {
    props.deleteProperty(PROP_KEY_GEMINI_PAID);
  }

  const usePaidFallback = Boolean(input.usePaidFallback);
  props.setProperty(PROP_KEY_USE_PAID_FALLBACK, usePaidFallback ? 'true' : 'false');

  const tierMode = String(input.tierMode || 'FREE').trim().toUpperCase() === 'PRO' ? 'PRO' : 'FREE';
  props.setProperty(PROP_KEY_TIER, tierMode);

  return {
    success: true,
    settings: getAppSettings_()
  };
}

const JAPAN_PLATFORMS = [
  { key: 'AMAZON_JP', label: 'Amazon JP', domain: 'amazon.co.jp' },
  { key: 'SUGI', label: 'SUGI 藥妝', domain: 'tw.sugisugi-store.com' },
  { key: 'DAIKOKU', label: '大國藥妝', domain: 'dkglobal-daikokudrug.com' }
];

function formatDateYmd_(dateObj, tz) {
  return Utilities.formatDate(dateObj, tz, 'yyyy-MM-dd');
}

function parseLocalDate_(val) {
  if (val instanceof Date) {
    const d = new Date(val.getTime());
    d.setHours(0, 0, 0, 0);
    return d;
  }
  const s = String(val || '').trim().replace(/\//g, '-');
  const m = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/);
  if (m) return new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  const dt = new Date(val);
  if (isNaN(dt.getTime())) return null;
  dt.setHours(0, 0, 0, 0);
  return dt;
}

function normalizeDateStr_(val, tz) {
  if (!val) return '';
  if (val instanceof Date) return Utilities.formatDate(val, tz, 'yyyy-MM-dd');
  const s = String(val).trim().replace(/\//g, '-');
  const m = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/);
  if (!m) return '';
  return m[1] + '-' + ('0' + m[2]).slice(-2) + '-' + ('0' + m[3]).slice(-2);
}

function addMonthsStr_(dateStr, months, tz) {
  if (!dateStr || !months) return '';
  const parts = String(dateStr).split('-');
  if (parts.length !== 3) return '';
  const d = new Date(Number(parts[0]), Number(parts[1]) - 1 + Number(months), Number(parts[2]));
  return Utilities.formatDate(d, tz, 'yyyy-MM-dd');
}

function getReliableDaysPerUnit_(prod, catRateMap, catGroupMap) {
  if (!prod) return null;
  const rate = catRateMap[prod.category] || 0;
  if (rate > 0 && prod.unitQty > 0) {
    return { days: Math.max(1, Math.round(prod.unitQty / rate)), source: '歷史耗速' };
  }
  const group = catGroupMap[prod.category] || '';
  if (group === '食物與保健') {
    const name = String(prod.name || '');
    const mDay = name.match(/(\d+)\s*日分/);
    if (mDay && Number(mDay[1]) > 0) return { days: Number(mDay[1]), source: '品名日分' };
    const mPack = name.match(/(\d+)\s*[包份入]/);
    if (mPack && Number(mPack[1]) > 0) return { days: Number(mPack[1]), source: '品名份數' };
  }
  return null;
}

function estimateDaysPerUnit_(prod, catRateMap, catGroupMap) {
  const reliable = getReliableDaysPerUnit_(prod, catRateMap, catGroupMap);
  return reliable ? reliable.days : 90;
}

function extractUrls_(rawUrl) {
  if (!rawUrl) return [];
  return String(rawUrl)
    .split(/[\n,\s]+/)
    .map(function(u) { return u.trim(); })
    .filter(function(u) { return u.indexOf('http') === 0; });
}

function getInitialData() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const tz = ss.getSpreadsheetTimeZone();
  const catSheet = ss.getSheetByName(SHEET_CAT);
  const skuSheet = ss.getSheetByName(SHEET_SKU);
  const logSheet = ss.getSheetByName(SHEET_LOG);

  const catLastRow = catSheet.getLastRow();
  const categories = [];
  const catRateMap = {};
  const catGroupMap = {};
  if (catLastRow >= 2) {
    const catValues = catSheet.getRange(2, 1, catLastRow - 1, 13).getValues();
    catValues.forEach(function(row) {
      if (!row[1]) return;
      const catName = String(row[1]);
      const dailyRate = row[9] === '' ? null : Number(row[9]);
      catRateMap[catName] = dailyRate && dailyRate > 0 ? dailyRate : 0;
      catGroupMap[catName] = String(row[2] || '');
      categories.push({
        id: row[0],
        name: catName,
        group: String(row[2]),
        mode: String(row[3]),
        unit: String(row[4]),
        safeStock: Number(row[5]) || 0,
        warnDays: Number(row[6]) || 30,
        stockCount: Number(row[7]) || 0,
        stockTotal: Number(row[8]) || 0,
        dailyRate: dailyRate,
        estDays: row[10] === '-' || row[10] === '' ? '-' : Number(row[10]),
        status: String(row[11] || ''),
        yearSpend: Number(row[12]) || 0
      });
    });
  }

  const skuLastRow = skuSheet.getLastRow();
  const products = [];
  const skuMap = {};
  if (skuLastRow >= 2) {
    const skuValues = skuSheet.getRange(2, 1, skuLastRow - 1, 13).getValues();
    skuValues.forEach(function(row) {
      if (!row[2]) return;
      const pName = String(row[2]).trim();
      const prodObj = {
        id: row[0],
        category: String(row[1]),
        name: pName,
        packType: String(row[3]),
        unitQty: Number(row[4]) || 1,
        inMultiplier: Number(row[5]) || 1,
        currentStock: Number(row[6]) || 0,
        url: String(row[7] || ''),
        targetPrice: row[8] ? String(row[8]) : '',
        rating: String(row[9] || ''),
        unopenedMonths: Number(row[10]) || 0,
        openedMonths: Number(row[11]) || 0,
        barcode: String(row[12] || '')
      };
      products.push(prodObj);
      skuMap[pName] = prodObj;
    });
  }

  const logLastRow = logSheet.getLastRow();
  const recentLogs = [];
  const openQueueMap = {};
  const stockBatches = {};

  if (logLastRow >= 2) {
    const logValues = logSheet.getRange(2, 1, logLastRow - 1, 11).getValues();
    const events = [];

    logValues.forEach(function(row) {
      const productName = String(row[2] || '').trim();
      const action = String(row[4] || '').trim();
      if (!productName) return;

      const dateStr = normalizeDateStr_(row[1], tz);
      const explicitExp = normalizeDateStr_(row[10], tz);
      const qty = Number(row[5]) || 0;

      events.push({
        dateStr: dateStr,
        productName: productName,
        action: action,
        qty: qty,
        explicitExp: explicitExp
      });

      recentLogs.push({
        id: String(row[0] || ''),
        date: dateStr,
        product: productName,
        category: String(row[3] || ''),
        action: action,
        qty: qty,
        cost: row[7] ? Number(row[7]) : 0,
        note: String(row[9] || ''),
        expiryDate: explicitExp
      });
    });

    events.sort(function(a, b) { return a.dateStr.localeCompare(b.dateStr); });
    events.forEach(function(ev) {
      const pName = ev.productName;
      const prod = skuMap[pName];
      if (ev.action === '開封使用') {
        if (ev.dateStr || ev.explicitExp) {
          if (!openQueueMap[pName]) openQueueMap[pName] = [];
          const calcExp = ev.explicitExp || (prod && prod.openedMonths > 0 ? addMonthsStr_(ev.dateStr, prod.openedMonths, tz) : '');
          const expNote = ev.explicitExp
            ? '明確過期日'
            : (prod && prod.openedMonths > 0 ? ('開封後 ' + prod.openedMonths + ' 個月') : '');
          openQueueMap[pName].push({
            openDate: ev.dateStr,
            expDate: calcExp,
            expNote: expNote
          });
        }
      } else if (ev.action === '用完' || ev.action === '報廢') {
        if (openQueueMap[pName] && openQueueMap[pName].length > 0) openQueueMap[pName].shift();
      }

      if ((ev.action === '新購入庫' || ev.action === '初始盤點') && ev.qty > 0) {
        const expDate = ev.explicitExp || (prod && prod.unopenedMonths > 0 ? addMonthsStr_(ev.dateStr, prod.unopenedMonths, tz) : '');
        if (!stockBatches[pName]) stockBatches[pName] = [];
        stockBatches[pName].push({ qty: ev.qty, expDate: expDate });
      } else if ((ev.action === '開封使用' || ev.action === '送出' || ev.action === '報廢') && ev.qty > 0) {
        let remain = ev.qty;
        const queue = stockBatches[pName] || [];
        while (remain > 0 && queue.length > 0) {
          if (queue[0].qty <= remain) {
            remain -= queue[0].qty;
            queue.shift();
          } else {
            queue[0].qty -= remain;
            remain = 0;
          }
        }
      }
    });
  }

  const inUseMap = {};
  const inUseExpMap = {};
  Object.keys(openQueueMap).forEach(function(p) {
    const q = openQueueMap[p];
    if (!q || q.length === 0) return;
    const latestWithDate = q.filter(function(item) { return Boolean(item.openDate); });
    if (latestWithDate.length > 0) {
      inUseMap[p] = latestWithDate[latestWithDate.length - 1].openDate;
    }
    let earliestExpItem = null;
    q.forEach(function(item) {
      if (!item.expDate) return;
      if (!earliestExpItem || item.expDate < earliestExpItem.expDate) {
        earliestExpItem = item;
      }
    });
    if (earliestExpItem) {
      inUseExpMap[p] = {
        expDate: earliestExpItem.expDate,
        note: earliestExpItem.expNote || ''
      };
    }
  });

  // 4. 分層效期與過量評估
  const expiryAlerts = [];
  const todayStr = Utilities.formatDate(new Date(), tz, 'yyyy-MM-dd');
  const todayMs = new Date(todayStr + 'T00:00:00').getTime();

  // A) 未開封庫存：結合「使用中剩餘天數 + 實際耗速(無則食品依標題日分，其餘預設 90 天/件)」推算是否過量
  Object.keys(stockBatches).forEach(function(pName) {
    const prod = skuMap[pName];
    if (!prod || prod.currentStock <= 0) return;

    const daysPerUnit = estimateDaysPerUnit_(prod, catRateMap, catGroupMap);

    let inUseRemDays = 0;
    if (inUseMap[pName]) {
      const openedDays = Math.max(0, Math.round((todayMs - new Date(inUseMap[pName] + 'T00:00:00').getTime()) / 86400000));
      inUseRemDays = Math.max(0, daysPerUnit - openedDays);
    }

    let cumDays = inUseRemDays;
    (stockBatches[pName] || []).forEach(function(b) {
      if (b.qty <= 0) return;
      cumDays += b.qty * daysPerUnit;
      if (!b.expDate) return;

      const expMs = new Date(b.expDate + 'T00:00:00').getTime();
      const daysLeft = Math.round((expMs - todayMs) / 86400000);
      const overDays = Math.round(cumDays - daysLeft);

      if (daysLeft < 0) {
        expiryAlerts.push({
          productName: pName,
          type: '未開封已過期',
          level: 'EXPIRED',
          expiryDate: b.expDate,
          daysLeft: daysLeft,
          badge: '🔴 已過期 ' + Math.abs(daysLeft) + ' 天',
          message: pName + '（未開封 ' + b.qty + ' 件，到期日 ' + b.expDate + '）'
        });
      } else if (daysLeft <= 30) {
        expiryAlerts.push({
          productName: pName,
          type: '未開封臨期',
          level: 'URGENT',
          expiryDate: b.expDate,
          daysLeft: daysLeft,
          badge: '🟠 剩 ' + daysLeft + ' 天到期',
          message: pName + '（未開封 ' + b.qty + ' 件，到期日 ' + b.expDate + '）'
        });
      } else if (overDays > 0) {
        expiryAlerts.push({
          productName: pName,
          type: '囤貨過量風險',
          level: 'OVERSTOCK',
          expiryDate: b.expDate,
          daysLeft: daysLeft,
          badge: '🟡 預估超期 ' + overDays + ' 天',
          message: pName + '（未開封 ' + b.qty + ' 件，以每件 ' + daysPerUnit + ' 天估恐用不完，到期日 ' + b.expDate + '）'
        });
      }
    });
  });

  // B) 已開封商品效期（含明確過期日與開封後效期）：15 天內才提醒
  Object.keys(openQueueMap).forEach(function(pName) {
    (openQueueMap[pName] || []).forEach(function(item) {
      if (!item || !item.expDate) return;
      const expMs = new Date(item.expDate + 'T00:00:00').getTime();
      const daysLeft = Math.round((expMs - todayMs) / 86400000);
      if (daysLeft <= 15) {
        const noteLabel = item.expNote || '效期';
        expiryAlerts.push({
          productName: pName,
          type: noteLabel === '明確過期日' ? '已開封明確過期日' : '已開封效期',
          level: daysLeft < 0 ? 'EXPIRED' : 'URGENT',
          expiryDate: item.expDate,
          daysLeft: daysLeft,
          badge: daysLeft < 0 ? '🔴 已過期 ' + Math.abs(daysLeft) + ' 天' : '🟠 剩 ' + daysLeft + ' 天到期',
          message: pName + '（使用中，' + noteLabel + '，到期日 ' + item.expDate + '）'
        });
      }
    });
  });

  const earliestExpMap = {};
  Object.keys(stockBatches).forEach(function(pName) {
    const prod = skuMap[pName];
    if (!prod || prod.currentStock <= 0) return;
    let minExp = '';
    (stockBatches[pName] || []).forEach(function(b) {
      if (b.qty > 0 && b.expDate) {
        if (!minExp || b.expDate < minExp) {
          minExp = b.expDate;
        }
      }
    });
    if (minExp) {
      const expMs = new Date(minExp + 'T00:00:00').getTime();
      const daysLeft = Math.round((expMs - todayMs) / 86400000);
      earliestExpMap[pName] = {
        expDate: minExp,
        daysLeft: daysLeft
      };
    }
  });

  return {
    categories: categories,
    products: products,
    inUseMap: inUseMap,
    inUseExpMap: inUseExpMap,
    earliestExpMap: earliestExpMap,
    recentLogs: recentLogs.reverse().slice(0, 15),
    expiryAlerts: expiryAlerts,
    settings: getAppSettings_()
  };
}

function submitAction(payload) {
  const lock = LockService.getScriptLock();
  lock.waitLock(15000);
  try {
    const ss = SpreadsheetApp.getActiveSpreadsheet();
    const skuSheet = ss.getSheetByName(SHEET_SKU);
    const logSheet = ss.getSheetByName(SHEET_LOG);

    const actionType = payload.actionType;
    const productName = payload.productName;
    const dateStr = payload.dateStr || formatDateYmd_(new Date(), ss.getSpreadsheetTimeZone());
    const isBackfill = Boolean(payload.isBackfill) && actionType === '開封使用';
    const qty = isBackfill ? 0 : (Number(payload.qty) || 1);
    const cost = payload.cost ? Number(payload.cost) : '';
    const expDate = String(payload.expiryDate || '').trim();
    const excludeAvg = Boolean(payload.excludeAvg);
    const note = String(payload.note || '');
    const finalNote = isBackfill ? (note ? `[補登] ${note}` : '[補登]') : note;
    const nextProductName = payload.nextProductName || productName;

    const skuLastRow = skuSheet.getLastRow();
    let inMultiplier = 1;
    if (skuLastRow >= 2) {
      const skuValues = skuSheet.getRange(2, 3, skuLastRow - 1, 4).getValues();
      for (let i = 0; i < skuValues.length; i++) {
        if (String(skuValues[i][0]) === productName) {
          inMultiplier = Number(skuValues[i][3]) || 1;
          break;
        }
      }
    }

    if (actionType === '用完並開新') {
      insertLogRow_(logSheet, dateStr, productName, '用完', 1, '', excludeAvg, note, '');
      insertLogRow_(logSheet, dateStr, nextProductName, '開封使用', 1, '', false, note ? `[接續] ${note}` : '', '');
    } else if (actionType === '新購入庫') {
      const actualQty = qty * inMultiplier;
      insertLogRow_(logSheet, dateStr, productName, '新購入庫', actualQty, cost, false, note, expDate);
    } else if (actionType === '報廢' || actionType === '送出') {
      insertLogRow_(logSheet, dateStr, productName, actionType, qty, '', true, note, '');
    } else {
      insertLogRow_(logSheet, dateStr, productName, actionType, qty, '', excludeAvg, finalNote, '');
    }

    const bindBarcode = String(payload.bindBarcode || '').trim();
    if (bindBarcode) appendBarcodeToProduct_(skuSheet, productName, bindBarcode);

    recalculateConsumptionRates_();
    SpreadsheetApp.flush();

    return {
      success: true,
      data: getInitialData()
    };
  } finally {
    lock.releaseLock();
  }
}

function submitBatchActions(items) {
  if (!Array.isArray(items) || items.length === 0) {
    throw new Error('批次入庫項目為空');
  }

  const lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    const ss = SpreadsheetApp.getActiveSpreadsheet();
    const tz = ss.getSpreadsheetTimeZone();
    const skuSheet = ss.getSheetByName(SHEET_SKU);
    const logSheet = ss.getSheetByName(SHEET_LOG);
    const defaultDateStr = formatDateYmd_(new Date(), tz);

    const inMultiplierMap = {};
    const skuLastRow = skuSheet.getLastRow();
    if (skuLastRow >= 2) {
      const skuValues = skuSheet.getRange(2, 3, skuLastRow - 1, 4).getValues();
      skuValues.forEach(function(r) {
        const pName = String(r[0] || '').trim();
        if (pName) inMultiplierMap[pName] = Number(r[3]) || 1;
      });
    }

    let writtenCount = 0;
    items.forEach(function(item) {
      if (!item) return;
      const productName = String(item.productName || '').trim();
      if (!productName) return;

      const actionType = String(item.actionType || '新購入庫').trim();
      const dateStr = item.dateStr || defaultDateStr;
      const qty = Number(item.qty) || 1;
      const cost = item.cost ? Number(item.cost) : '';
      const expDate = String(item.expiryDate || '').trim();
      const excludeAvg = Boolean(item.excludeAvg);
      const note = String(item.note || '');
      const inMultiplier = inMultiplierMap[productName] || 1;
      const actualQty = actionType === '新購入庫' ? (qty * inMultiplier) : qty;

      insertLogRow_(logSheet, dateStr, productName, actionType, actualQty, cost, excludeAvg, note, expDate);

      const bindBarcode = String(item.bindBarcode || '').trim();
      if (bindBarcode) appendBarcodeToProduct_(skuSheet, productName, bindBarcode);
      writtenCount++;
    });

    if (writtenCount === 0) {
      throw new Error('沒有可寫入的有效品項');
    }

    recalculateConsumptionRates_();
    SpreadsheetApp.flush();

    return {
      success: true,
      count: writtenCount,
      data: getInitialData()
    };
  } finally {
    lock.releaseLock();
  }
}

function insertLogRow_(logSheet, dateStr, productName, action, qty, cost, excludeAvg, note, expiryDate) {
  const maxRows = logSheet.getMaxRows();
  const colC = logSheet.getRange(2, 3, Math.max(maxRows - 1, 1), 1).getValues();
  let targetRow = maxRows + 1;

  for (let i = 0; i < colC.length; i++) {
    if (String(colC[i][0]).trim() === '') {
      targetRow = i + 2;
      break;
    }
  }

  if (targetRow > maxRows) {
    logSheet.insertRowAfter(maxRows);
  }

  const recordId = 'R' + String(targetRow - 1).padStart(4, '0');
  logSheet.getRange(targetRow, 1, 1, 3).setValues([[recordId, dateStr, productName]]);
  logSheet.getRange(targetRow, 5, 1, 2).setValues([[action, qty]]);
  logSheet.getRange(targetRow, 8, 1, 4).setValues([[
    cost !== '' ? cost : '',
    excludeAvg,
    note !== '' ? note : '',
    expiryDate || ''
  ]]);

  const formulaD = logSheet.getRange(targetRow, 4).getFormula();
  if (!formulaD) {
    logSheet.getRange(targetRow, 4).setFormula(`=IF($C${targetRow}="", "", XLOOKUP($C${targetRow}, 商品規格!$C:$C, 商品規格!$B:$B, ""))`);
  }
  const formulaG = logSheet.getRange(targetRow, 7).getFormula();
  if (!formulaG) {
    logSheet.getRange(targetRow, 7).setFormula(`=IF($C${targetRow}="", "", $F${targetRow} * XLOOKUP($C${targetRow}, 商品規格!$C:$C, 商品規格!$E:$E, 0))`);
  }
  logSheet.getRange(targetRow, 9).insertCheckboxes();
}

function recalculateConsumptionRates_() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const catSheet = ss.getSheetByName(SHEET_CAT);
  const skuSheet = ss.getSheetByName(SHEET_SKU);
  const logSheet = ss.getSheetByName(SHEET_LOG);

  const catLastRow = catSheet.getLastRow();
  const logLastRow = logSheet.getLastRow();
  if (catLastRow < 2 || logLastRow < 2) return;

  const skuUnitQtyMap = {};
  const skuLastRow = skuSheet.getLastRow();
  if (skuLastRow >= 2) {
    const skuRows = skuSheet.getRange(2, 3, skuLastRow - 1, 3).getValues();
    skuRows.forEach(r => {
      const pName = String(r[0] || '').trim();
      if (pName) skuUnitQtyMap[pName] = Number(r[2]) || 1;
    });
  }

  const catRows = catSheet.getRange(2, 1, catLastRow - 1, 10).getValues();
  const logRows = logSheet.getRange(2, 1, logLastRow - 1, 10).getValues();

  const events = [];
  logRows.forEach(row => {
    const product = String(row[2] || '').trim();
    const category = String(row[3] || '').trim();
    const action = String(row[4] || '').trim();
    let unitTotal = Number(row[6]) || 0;
    const exclude = row[8] === true;
    const rawDate = row[1];

    if (!product || !category || !rawDate || exclude) return;
    if (action !== '開封使用' && action !== '用完') return;

    if (action === '開封使用' && unitTotal === 0) {
      unitTotal = skuUnitQtyMap[product] || 1;
    }

    const dt = parseLocalDate_(rawDate);
    if (!dt) return;

    events.push({ date: dt, product: product, category: category, action: action, unitTotal: unitTotal });
  });

  events.sort((a, b) => a.date.getTime() - b.date.getTime());

  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const msPerDay = 1000 * 60 * 60 * 24;

  const rateColValues = catRows.map(cRow => {
    const catName = String(cRow[1] || '').trim();
    const mode = String(cRow[3] || '').trim();

    if (!catName || mode === '純數量預警') {
      return [''];
    }

    const catEvents = events.filter(e => e.category === catName);

    if (mode === '多點領用') {
      const windowStart = new Date(today.getTime() - 180 * msPerDay);
      const opens = catEvents.filter(e => e.action === '開封使用' && e.date >= windowStart);
      if (opens.length < 2) {
        return [''];
      }

      const firstDate = opens[0].date;
      const spanDays = Math.max(Math.round((today - firstDate) / msPerDay), 1);
      const totalUsed = opens.reduce((sum, e) => sum + e.unitTotal, 0);
      const rate = Math.round((totalUsed / spanDays) * 1000) / 1000;
      return [rate];
    }

    if (mode === '單線週期') {
      const openQueue = {};
      const cyclesByProduct = {};
      const allCycles = [];

      catEvents.forEach(e => {
        if (e.action === '開封使用') {
          if (!openQueue[e.product]) openQueue[e.product] = [];
          openQueue[e.product].push(e);
        } else if (e.action === '用完') {
          if (openQueue[e.product] && openQueue[e.product].length > 0) {
            const startEvt = openQueue[e.product].shift();
            const days = Math.round((e.date - startEvt.date) / msPerDay);
            if (days >= 1 && startEvt.unitTotal > 0) {
              const rate = startEvt.unitTotal / days;
              if (!cyclesByProduct[e.product]) cyclesByProduct[e.product] = [];
              cyclesByProduct[e.product].push(rate);
              allCycles.push(rate);
            }
          }
        }
      });

      if (allCycles.length === 0) {
        return [''];
      }

      let targetRates = allCycles;
      const activeProducts = Object.keys(openQueue).filter(p => openQueue[p].length > 0);
      if (activeProducts.length > 0) {
        const activeP = activeProducts[activeProducts.length - 1];
        if (cyclesByProduct[activeP] && cyclesByProduct[activeP].length > 0) {
          targetRates = cyclesByProduct[activeP];
        }
      }

      const recent3 = targetRates.slice(-3);
      const avgRate = recent3.reduce((s, r) => s + r, 0) / recent3.length;
      return [Math.round(avgRate * 1000) / 1000];
    }

    return [cRow[9]];
  });

  if (rateColValues.length > 0) {
    catSheet.getRange(2, 10, rateColValues.length, 1).setValues(rateColValues);
  }
}


function appendBarcodeToProduct_(skuSheet, productName, newCode) {
  const cleanName = String(productName || '').trim();
  const cleanCode = String(newCode || '').trim();
  if (!cleanName || !cleanCode) return '';
  const skuLastRow = skuSheet.getLastRow();
  if (skuLastRow < 2) return '';
  const skuValues = skuSheet.getRange(2, 3, skuLastRow - 1, 11).getValues(); // C~M
  for (let i = 0; i < skuValues.length; i++) {
    if (String(skuValues[i][0]) === cleanName) {
      const existing = String(skuValues[i][10] || '').trim(); // M欄
      const list = existing ? existing.split(/[\s,，;；]+/).map(s => s.trim()).filter(Boolean) : [];
      if (list.indexOf(cleanCode) === -1) list.push(cleanCode);
      const merged = list.join(', ');
      skuSheet.getRange(i + 2, 13).setNumberFormat('@').setValue(merged);
      return merged;
    }
  }
  return '';
}

function bindBarcodeOnly(productName, barcode) {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const skuSheet = ss.getSheetByName(SHEET_SKU);
  const merged = appendBarcodeToProduct_(skuSheet, productName, barcode);
  if (!merged) throw new Error('找不到對應商品：' + productName);
  SpreadsheetApp.flush();
  return { success: true, productName: productName, barcode: merged };
}

// ============================================================================
// 每日自動巡檢與 Email 提醒模組（做法 A：寫入「通知紀錄」工作表防重複）
// ============================================================================

/**
 * 取得或自動建立「通知紀錄」工作表（預設隱藏以維持試算表版面整潔）
 */
function getOrCreateAlertSheet_(ss) {
  let sheet = ss.getSheetByName(SHEET_ALERT);
  if (!sheet) {
    sheet = ss.insertSheet(SHEET_ALERT);
    sheet.getRange(1, 1, 1, 5).setValues([
      ['事件識別碼(AlertKey)', '通知日期', '商品名稱', '提醒類型', '摘要內容']
    ]);
    sheet.getRange(1, 1, 1, 5).setFontWeight('bold').setBackground('#f3f4f6');
    sheet.setFrozenRows(1);
    sheet.hideSheet();
  }
  return sheet;
}

/**
 * 主排程函式：每日檢查「未開封過期/臨期」、「已開封過期」、「無庫存且使用中快見底」
 * 同一事件只會寄信提醒一次，並彙整為單封 Email 發送給試算表擁有者
 */
function checkAndSendDailyAlerts() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const tz = ss.getSpreadsheetTimeZone();
  const catSheet = ss.getSheetByName(SHEET_CAT);
  const skuSheet = ss.getSheetByName(SHEET_SKU);
  const logSheet = ss.getSheetByName(SHEET_LOG);
  if (!catSheet || !skuSheet || !logSheet) return;

  const alertSheet = getOrCreateAlertSheet_(ss);

  // 1. 讀取已發送過的事件識別碼（確保只提醒一次）
  const sentKeys = {};
  const alertLastRow = alertSheet.getLastRow();
  if (alertLastRow >= 2) {
    const keyVals = alertSheet.getRange(2, 1, alertLastRow - 1, 1).getValues();
    keyVals.forEach(function(r) {
      const k = String(r[0] || '').trim();
      if (k) sentKeys[k] = true;
    });
  }

  // 2. 讀取品類總覽
  const catRateMap = {};
  const catGroupMap = {};
  const catWarnDaysMap = {};
  const catStockCountMap = {};
  const catLastRow = catSheet.getLastRow();
  if (catLastRow >= 2) {
    const catValues = catSheet.getRange(2, 1, catLastRow - 1, 10).getValues();
    catValues.forEach(function(row) {
      const catName = String(row[1] || '').trim();
      if (!catName) return;
      catGroupMap[catName] = String(row[2] || '');
      catWarnDaysMap[catName] = Number(row[6]) || 30;
      catStockCountMap[catName] = Number(row[7]) || 0;
      const dailyRate = row[9] === '' ? 0 : Number(row[9]);
      catRateMap[catName] = dailyRate > 0 ? dailyRate : 0;
    });
  }

  // 3. 讀取商品規格（若購買網址 / 目標價不在第 8、9 欄，請調整下方 row[7] / row[8] 索引）
  const skuMap = {};
  const skuLastRow = skuSheet.getLastRow();
  if (skuLastRow >= 2) {
    const skuCols = Math.max(12, skuSheet.getLastColumn());
    const skuValues = skuSheet.getRange(2, 1, skuLastRow - 1, skuCols).getValues();
    skuValues.forEach(function(row) {
      const pName = String(row[2] || '').trim();
      if (!pName) return;
      skuMap[pName] = {
        id: String(row[0] || ''),
        category: String(row[1] || '').trim(),
        name: pName,
        unitQty: Number(row[4]) || 1,
        inMultiplier: Math.max(1, Number(row[5]) || 1),
        currentStock: Number(row[6]) || 0,
        purchaseUrl: String(row[7] || '').trim(),
        targetPrice: Number(row[8]) || 0,
        unopenedMonths: Number(row[10]) || 0,
        openedMonths: Number(row[11]) || 0
      };
    });
  }

  function findPlatformUrl_(prod, domain) {
    const urls = extractUrls_(prod.purchaseUrl || '');
    const targetDomain = String(domain || '').toLowerCase();
    for (let i = 0; i < urls.length; i++) {
      if (urls[i].toLowerCase().indexOf(targetDomain) !== -1) {
        return urls[i];
      }
    }
    return '';
  }

  // 4. 重播紀錄（H 欄 row[7] 為整筆購買金額，累計「新購入庫」總金額與總件數）
  const openQueueMap = {};
  const stockBatches = {};
  const purchaseStatsMap = {}; // pName -> { totalAmount, totalQty, count }
  const logLastRow = logSheet.getLastRow();
  if (logLastRow >= 2) {
    const logCols = Math.max(11, logSheet.getLastColumn());
    const logValues = logSheet.getRange(2, 1, logLastRow - 1, logCols).getValues();
    const events = [];
    logValues.forEach(function(row) {
      const productName = String(row[2] || '').trim();
      const action = String(row[4] || '').trim();
      if (!productName) return;
      events.push({
        recordId: String(row[0] || '').trim(),
        dateStr: normalizeDateStr_(row[1], tz),
        productName: productName,
        action: action,
        qty: Number(row[5]) || 0,
        amount: Number(row[7]) || 0,
        explicitExp: normalizeDateStr_(row[10], tz)
      });
    });

    events.sort(function(a, b) { return a.dateStr.localeCompare(b.dateStr); });
    events.forEach(function(ev) {
      const pName = ev.productName;
      const prod = skuMap[pName];
      if (ev.action === '開封使用') {
        if (!openQueueMap[pName]) openQueueMap[pName] = [];
        const calcOpenExp = ev.explicitExp || (prod && prod.openedMonths > 0 ? addMonthsStr_(ev.dateStr, prod.openedMonths, tz) : '');
        openQueueMap[pName].push({
          recordId: ev.recordId || ev.dateStr,
          openDate: ev.dateStr,
          expDate: calcOpenExp
        });
      } else if (ev.action === '用完' || ev.action === '報廢') {
        if (openQueueMap[pName] && openQueueMap[pName].length > 0) {
          openQueueMap[pName].shift();
        }
      }

      if ((ev.action === '新購入庫' || ev.action === '初始盤點') && ev.qty > 0) {
        const expDate = ev.explicitExp || (prod && prod.unopenedMonths > 0 ? addMonthsStr_(ev.dateStr, prod.unopenedMonths, tz) : '');
        if (!stockBatches[pName]) stockBatches[pName] = [];
        stockBatches[pName].push({
          recordId: ev.recordId || ev.dateStr,
          qty: ev.qty,
          expDate: expDate
        });

        if (ev.action === '新購入庫' && ev.amount > 0) {
          if (!purchaseStatsMap[pName]) {
            purchaseStatsMap[pName] = { totalAmount: 0, totalQty: 0, count: 0 };
          }
          purchaseStatsMap[pName].totalAmount += ev.amount;
          purchaseStatsMap[pName].totalQty += ev.qty;
          purchaseStatsMap[pName].count += 1;
        }
      } else if ((ev.action === '開封使用' || ev.action === '送出' || ev.action === '報廢') && ev.qty > 0) {
        let remain = ev.qty;
        const queue = stockBatches[pName] || [];
        while (remain > 0 && queue.length > 0) {
          if (queue[0].qty <= remain) {
            remain -= queue[0].qty;
            queue.shift();
          } else {
            queue[0].qty -= remain;
            remain = 0;
          }
        }
      }
    });
  }

  // 取得有效目標價：優先使用手動設定 targetPrice；未填則改用「歷史單件均價 × 入庫換算倍數」還原整組均價後 + 10%
  function getEffectiveTargetPrice_(prod) {
    const manualTarget = Number(prod.targetPrice || 0);
    if (manualTarget > 0) {
      return { price: Math.round(manualTarget), isEstimated: false };
    }

    const stat = purchaseStatsMap[prod.name];
    if (!stat || stat.count <= 0 || stat.totalQty <= 0 || stat.totalAmount <= 0) {
      return null;
    }

    const avgUnitPrice = stat.totalAmount / stat.totalQty;
    const packMultiplier = Math.max(1, Number(prod.inMultiplier) || 1);
    const avgPackPrice = avgUnitPrice * packMultiplier;
    const estimatedTarget = Math.round(avgPackPrice * 1.1);
    return estimatedTarget > 0 ? { price: estimatedTarget, isEstimated: true } : null;
  }

  // 安全抓價並比對目標價：僅在有網址與有效目標價、且成功達標時回傳資訊；抓不到或被擋則回傳 null
  function findMatchedTargetPrice_(prod) {
    const targetInfo = getEffectiveTargetPrice_(prod);
    const urls = extractUrls_(prod.purchaseUrl || '');
    if (!targetInfo || !targetInfo.price || urls.length === 0) return null;

    for (let i = 0; i < urls.length; i++) {
      const url = urls[i];
      if (url.indexOf('amazon.co.jp') === -1) continue;

      try {
        const page = fetchHtmlSafely(url, 'ja-JP,ja;q=0.9,en-US;q=0.8');
        if (!page || !page.ok) continue;

        const info = parseAmazonJpPriceInfo(page.html);
        const curr = info ? String(info.currency || '').toUpperCase() : '';
        if (!info || (curr !== 'USD' && curr !== 'JPY')) continue;

        const fx = getFxRatesToTwd_(33.07, 0.22);
        const rate = curr === 'JPY' ? fx.jpyToTwd : fx.usdToTwd;
        const twdPrice = Math.round(info.amount * rate);
        if (twdPrice <= targetInfo.price) {
          return {
            url: url,
            foreignText: curr + ' ' + info.amount,
            twdPrice: twdPrice,
            targetPrice: targetInfo.price,
            isEstimated: targetInfo.isEstimated,
            rate: rate
          };
        }
      } catch (e) {
        // 抓價失敗時安靜略過，不影響原本提醒信
      }
    }
    return null;
  }

  const todayStr = Utilities.formatDate(new Date(), tz, 'yyyy-MM-dd');
  const todayMs = new Date(todayStr + 'T00:00:00').getTime();
  const newAlerts = [];
  const lowStockProductSet = {};
  const catSupplyCache = {};

  function pushIfNew_(alertKey, productName, alertType, summary) {
    if (sentKeys[alertKey]) return;
    sentKeys[alertKey] = true;
    newAlerts.push({
      key: alertKey,
      date: todayStr,
      productName: productName,
      type: alertType,
      summary: summary
    });
  }

  function getCategorySupplyInfo_(catName) {
    const key = String(catName || '').trim() || '未分類';
    if (catSupplyCache[key]) return catSupplyCache[key];

    let totalStock = 0;
    let totalRemDays = 0;
    let hasAnyDays = false;

    Object.keys(skuMap).forEach(function(otherName) {
      const otherProd = skuMap[otherName];
      if (!otherProd || otherProd.category !== catName) return;

      if (getReliableDaysPerUnit_(otherProd, catRateMap, catGroupMap)) {
        hasAnyDays = true;
      }
      const otherDaysPerUnit = estimateDaysPerUnit_(otherProd, catRateMap, catGroupMap);
      let otherInUseRem = 0;
      (openQueueMap[otherName] || []).forEach(function(item) {
        if (!item.openDate) return;
        const openedDays = Math.max(0, Math.round((todayMs - new Date(item.openDate + 'T00:00:00').getTime()) / 86400000));
        otherInUseRem += Math.max(0, otherDaysPerUnit - openedDays);
      });

      const prodStock = Math.max(0, Number(otherProd.currentStock) || 0);
      totalStock += prodStock;
      totalRemDays += otherInUseRem + prodStock * otherDaysPerUnit;
    });

    const info = {
      stockCount: totalStock,
      sortScore: totalRemDays,
      supplyText: hasAnyDays
        ? ('品類庫存 ' + totalStock + ' 件｜預估可用約 ' + totalRemDays + ' 天')
        : ('品類庫存 ' + totalStock + ' 件')
    };
    catSupplyCache[key] = info;
    return info;
  }

  function getHoardCapText_(prod) {
    const MAX_HOARD_DAYS = 120;
    const EXPIRY_BUFFER_DAYS = 30;
    const daysPerUnit = estimateDaysPerUnit_(prod, catRateMap, catGroupMap);
    const packMultiplier = Math.max(1, Number(prod.inMultiplier) || 1);
    const packDays = daysPerUnit * packMultiplier;
    const catSupply = getCategorySupplyInfo_(prod.category);
    const catTotalRemDays = catSupply.sortScore;

    let expCapDays = Infinity;
    let capDays = MAX_HOARD_DAYS;
    let limitReason = '囤貨上限 120 天';
    if (prod.unopenedMonths > 0) {
      expCapDays = Math.max(0, prod.unopenedMonths * 30 - EXPIRY_BUFFER_DAYS);
      if (expCapDays < MAX_HOARD_DAYS) {
        capDays = expCapDays;
        limitReason = '效期 ' + prod.unopenedMonths + ' 個月扣 30 天緩衝';
      }
    }

    const availDaysToBuy = Math.max(0, capDays - catTotalRemDays);
    const maxUnits = Math.floor(availDaysToBuy / daysPerUnit);
    const maxPacks = Math.floor(maxUnits / packMultiplier);

    if (maxPacks >= 1) {
      if (packMultiplier > 1) {
        return '｜🛡️ 囤貨上限：最多 ' + maxPacks + ' 組（' + (maxPacks * packMultiplier) + ' 件，' + limitReason + '）';
      }
      return '｜🛡️ 囤貨上限：最多 ' + maxPacks + ' 件（' + limitReason + '）';
    }

    if (catTotalRemDays < MAX_HOARD_DAYS && (catTotalRemDays + packDays) <= expCapDays) {
      const afterDays = catTotalRemDays + packDays;
      if (packMultiplier > 1) {
        return '｜🛡️ 囤貨上限：最多 1 組（' + packMultiplier + ' 件，買完約 ' + afterDays + ' 天，僅限 1 組）';
      }
      return '｜🛡️ 囤貨上限：最多 1 件（買完約 ' + afterDays + ' 天，僅限 1 件）';
    }

    return '｜🛡️ 囤貨上限：0 組（已達' + limitReason + '，暫不建議囤貨）';
  }

  function buildPlatformBundleLines_() {
    const triggeredNames = Object.keys(lowStockProductSet);
    if (triggeredNames.length === 0) return [];

    const platforms = JAPAN_PLATFORMS;

    const triggeredPlatforms = {};
    triggeredNames.forEach(function(pName) {
      const prod = skuMap[pName];
      if (!prod) return;
      platforms.forEach(function(plat) {
        if (findPlatformUrl_(prod, plat.domain)) {
          triggeredPlatforms[plat.key] = true;
        }
      });
    });

    const bundleLines = [];
    platforms.forEach(function(plat) {
      if (!triggeredPlatforms[plat.key]) return;

      // 先依所屬品類分組，避免同品類多款商品重複佔用名額
      const catCandidatesMap = {};
      Object.keys(skuMap).forEach(function(pName) {
        const prod = skuMap[pName];
        const platUrl = findPlatformUrl_(prod, plat.domain);
        if (!platUrl) return;

        const catKey = prod.category || pName;
        const targetInfo = getEffectiveTargetPrice_(prod);
        if (!catCandidatesMap[catKey]) catCandidatesMap[catKey] = [];
        catCandidatesMap[catKey].push({
          name: pName,
          category: catKey,
          isLowStock: Boolean(lowStockProductSet[pName]),
          hasPrice: Boolean(targetInfo && targetInfo.price > 0),
          targetInfo: targetInfo,
          url: platUrl
        });
      });

      const candidates = [];
      Object.keys(catCandidatesMap).forEach(function(catKey) {
        const list = catCandidatesMap[catKey];
        list.sort(function(a, b) {
          if (a.isLowStock !== b.isLowStock) return a.isLowStock ? -1 : 1;
          if (a.hasPrice !== b.hasPrice) return a.hasPrice ? -1 : 1;
          return a.name.localeCompare(b.name);
        });
        const rep = list[0];
        const supplyInfo = getCategorySupplyInfo_(catKey);
        candidates.push({
          name: rep.name,
          category: catKey,
          isLowStock: rep.isLowStock,
          stockCount: supplyInfo.stockCount,
          sortScore: supplyInfo.sortScore,
          supplyText: supplyInfo.supplyText,
          targetInfo: rep.targetInfo,
          url: rep.url,
          altCount: list.length - 1
        });
      });

      if (candidates.length === 0) return;

      candidates.sort(function(a, b) {
        if (a.isLowStock !== b.isLowStock) return a.isLowStock ? -1 : 1;
        if (a.sortScore !== b.sortScore) return a.sortScore - b.sortScore;
        if (a.stockCount !== b.stockCount) return a.stockCount - b.stockCount;
        return a.name.localeCompare(b.name);
      });

      const topList = candidates.slice(0, 8);
      bundleLines.push('');
      bundleLines.push('📦 ' + plat.label + ' 湊免運建議清單（依品類總剩餘天數與庫存由少至多，同品類不重複，最多 8 項）：');
      topList.forEach(function(item, idx) {
        const tag = item.isLowStock ? '[本次缺貨] ' : '';
        const priceTxt = item.targetInfo
          ? ((item.targetInfo.isEstimated ? '參考價 NT$' : '目標價 NT$') + item.targetInfo.price)
          : '未設定目標價';
        const altTxt = item.altCount > 0 ? ('｜同類另有 ' + item.altCount + ' 款可選') : '';
        bundleLines.push(
          '  ' + (idx + 1) + '. ' + tag + item.name +
          '（' + item.supplyText + '｜' + priceTxt + altTxt + '）'
        );
        bundleLines.push('     連結：' + item.url);
      });
    });

    return bundleLines;
  }

  // 檢查 A：未開封庫存品過期 / 30 天內臨期風險
  Object.keys(stockBatches).forEach(function(pName) {
    const prod = skuMap[pName];
    if (!prod || prod.currentStock <= 0) return;
    (stockBatches[pName] || []).forEach(function(b) {
      if (b.qty <= 0 || !b.expDate) return;
      const expMs = new Date(b.expDate + 'T00:00:00').getTime();
      const daysLeft = Math.round((expMs - todayMs) / 86400000);
      if (daysLeft < 0) {
        const key = 'UNOPENED_EXP|' + pName + '|' + b.recordId + '|' + b.expDate;
        pushIfNew_(key, pName, '未開封已過期', pName + '（未開封 ' + b.qty + ' 件，已過期 ' + Math.abs(daysLeft) + ' 天，到期日 ' + b.expDate + '）');
      } else if (daysLeft <= 30) {
        const key = 'UNOPENED_SOON|' + pName + '|' + b.recordId + '|' + b.expDate;
        pushIfNew_(key, pName, '未開封即將到期', pName + '（未開封 ' + b.qty + ' 件，剩 ' + daysLeft + ' 天到期，到期日 ' + b.expDate + '）');
      }
    });
  });

  // 檢查 B：已開封用品過期風險（15 天內） & C：無庫存且使用中快用完補貨提醒（＋目標價達標通知）
  Object.keys(openQueueMap).forEach(function(pName) {
    const prod = skuMap[pName];
    const activeList = openQueueMap[pName] || [];
    if (!prod || activeList.length === 0) return;

    const daysPerUnit = estimateDaysPerUnit_(prod, catRateMap, catGroupMap);
    const warnDays = catWarnDaysMap[prod.category] || 30;
    const isOutOfStock = (prod.currentStock <= 0) && ((catStockCountMap[prod.category] || 0) <= 0);

    activeList.forEach(function(item) {
      // B. 已開封過期風險
      if (item.expDate) {
        const expMs = new Date(item.expDate + 'T00:00:00').getTime();
        const daysLeft = Math.round((expMs - todayMs) / 86400000);
        if (daysLeft <= 15) {
          const statusTxt = daysLeft < 0 ? ('已過期 ' + Math.abs(daysLeft) + ' 天') : ('剩 ' + daysLeft + ' 天過期');
          const key = 'OPENED_EXP|' + pName + '|' + item.recordId + '|' + item.expDate;
          pushIfNew_(key, pName, '已開封過期風險', pName + '（使用中，' + statusTxt + '，效期 ' + item.expDate + '）');
        }
      }

      // C. 無庫存且快用完補貨提醒 + 兩段式目標價通知
      if (isOutOfStock && item.openDate) {
        const openedDays = Math.max(0, Math.round((todayMs - new Date(item.openDate + 'T00:00:00').getTime()) / 86400000));
        const remDays = daysPerUnit - openedDays;
        if (remDays <= warnDays) {
          const remTxt = remDays <= 0 ? '預估已達建議用完天數' : ('預估約剩 ' + remDays + ' 天用完');
          const lowStockKey = 'LOW_STOCK_SOON|' + pName + '|' + item.recordId;
          const hoardCapTxt = getHoardCapText_(prod);

          if (!sentKeys[lowStockKey]) {
            const hit = findMatchedTargetPrice_(prod);
            const priceLabel = hit
              ? (hit.isEstimated ? ('參考價（均價+10%）≤ NT$' + hit.targetPrice) : ('目標 ≤ NT$' + hit.targetPrice))
              : '';
            const hitTxt = hit
              ? ('｜🎯 符合' + priceLabel + '！約 NT$' + hit.twdPrice + '（' + hit.foreignText + '，匯率 ' + hit.rate + '）')
              : '';
            lowStockProductSet[pName] = true;
            pushIfNew_(
              lowStockKey,
              pName,
              '無庫存快用完補貨',
              pName + '（未拆封庫存為 0，' + item.openDate + ' 開封，' + remTxt + '，該買新品囉！' + hitTxt + hoardCapTxt + '）'
            );
          } else {
            const hit = findMatchedTargetPrice_(prod);
            if (hit) {
              const priceLabel = hit.isEstimated ? ('參考價（均價+10%）NT$' + hit.targetPrice) : ('目標價 NT$' + hit.targetPrice);
              const dealKey = 'TARGET_PRICE_HIT|' + pName + '|' + item.recordId + '|' + hit.twdPrice;
              pushIfNew_(
                dealKey,
                pName,
                '符合目標入手價',
                pName + '（目前約 NT$' + hit.twdPrice + '，' + hit.foreignText + '，匯率 ' + hit.rate + '，已低於或等於' + priceLabel + hoardCapTxt + '）'
              );
            }
          }
        }
      }
    });
  });

  // 5. 若有新警報，寄出一封彙整通知信並寫入「通知紀錄」
  if (newAlerts.length === 0) return;

  const recipient = Session.getEffectiveUser().getEmail();
  if (!recipient) return;

  const subject = '【居家管家提醒】共有 ' + newAlerts.length + ' 項消耗品需要注意效期或補貨（' + todayStr + '）';
  const lines = [
    '您好，居家管家在每日例行檢查中發現以下需要留意的項目（每項事件僅主動提醒一次）：',
    ''
  ];

  newAlerts.forEach(function(a, idx) {
    lines.push((idx + 1) + '. 【' + a.type + '】' + a.summary);
  });

  const bundleLines = buildPlatformBundleLines_();
  if (bundleLines.length > 0) {
    bundleLines.forEach(function(line) {
      lines.push(line);
    });
  }

  lines.push('');
  lines.push('---');
  lines.push('試算表連結：' + ss.getUrl());

  MailApp.sendEmail({
    to: recipient,
    subject: subject,
    body: lines.join('\n')
  });

  const rowsToAppend = newAlerts.map(function(a) {
    return [a.key, a.date, a.productName, a.type, a.summary];
  });
  alertSheet.getRange(alertSheet.getLastRow() + 1, 1, rowsToAppend.length, 5).setValues(rowsToAppend);
  SpreadsheetApp.flush();
}

/**
 * 【只需手動執行一次】建立每天早上 09:00 自動執行 checkAndSendDailyAlerts 的常駐排程
 */
function setupDailyAlertTrigger() {
  const triggers = ScriptApp.getProjectTriggers();
  triggers.forEach(function(t) {
    if (t.getHandlerFunction() === 'checkAndSendDailyAlerts') {
      ScriptApp.deleteTrigger(t);
    }
  });
  ScriptApp.newTrigger('checkAndSendDailyAlerts')
    .timeBased()
    .everyDays(1)
    .atHour(9)
    .create();
  Logger.log('✅ 已成功設定每天早上 09:00 常駐自動檢查與寄信提醒！');
}

/**
 * 【測試用】手動發送一封測試信，確認收件信箱與權限正常（不會寫入通知紀錄）
 */
function testSendAlertEmail() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const recipient = Session.getEffectiveUser().getEmail();
  MailApp.sendEmail({
    to: recipient,
    subject: '【居家管家】自動提醒功能測試信',
    body: '這是一封測試信！代表您的居家管家已具備自動寄送效期與補貨提醒的權限。\n\n試算表：' + ss.getUrl()
  });
  Logger.log('✅ 測試信已寄送至：' + recipient);
}
// ============================================================================
// 價格抓取、匯率轉換與多站測試模組（整理版）
// ============================================================================

let FX_RATES_MEM_CACHE_ = null;

/**
 * 取得即時 USD/JPY -> TWD 匯率（6 小時 ScriptCache + 單次執行記憶體快取 + 多來源備援）
 */
function getFxRatesToTwd_(fallbackUsd, fallbackJpy) {
  const backupUsd = Number(fallbackUsd) > 0 ? Number(fallbackUsd) : 33.07;
  const backupJpy = Number(fallbackJpy) > 0 ? Number(fallbackJpy) : 0.22;
  const CACHE_KEY = 'FX_RATES_TWD_V1';

  if (FX_RATES_MEM_CACHE_ && FX_RATES_MEM_CACHE_.usdToTwd > 0 && FX_RATES_MEM_CACHE_.jpyToTwd > 0) {
    return FX_RATES_MEM_CACHE_;
  }

  try {
    const cachedStr = CacheService.getScriptCache().get(CACHE_KEY);
    if (cachedStr) {
      const cached = JSON.parse(cachedStr);
      if (cached && cached.usdToTwd > 20 && cached.usdToTwd < 50 && cached.jpyToTwd > 0.1 && cached.jpyToTwd < 0.5) {
        FX_RATES_MEM_CACHE_ = cached;
        return cached;
      }
    }
  } catch (eCache) {}

  function saveFxCache_(obj) {
    FX_RATES_MEM_CACHE_ = obj;
    try {
      CacheService.getScriptCache().put(CACHE_KEY, JSON.stringify(obj), 21600);
    } catch (ePut) {}
    return obj;
  }

  // 1. 主要來源：open.er-api.com（一次同時取得 TWD 與 JPY）
  try {
    const res = UrlFetchApp.fetch('https://open.er-api.com/v6/latest/USD', {
      method: 'get',
      muteHttpExceptions: true
    });
    if (res.getResponseCode() === 200) {
      const json = JSON.parse(res.getContentText('UTF-8'));
      const usdToTwd = json && json.rates ? Number(json.rates.TWD) : 0;
      const usdToJpy = json && json.rates ? Number(json.rates.JPY) : 0;
      if (usdToTwd > 20 && usdToTwd < 50) {
        const jpyToTwd = (usdToJpy > 80 && usdToJpy < 250)
          ? Math.round((usdToTwd / usdToJpy) * 10000) / 10000
          : backupJpy;
        return saveFxCache_({ usdToTwd: usdToTwd, jpyToTwd: jpyToTwd, source: 'open.er-api.com' });
      }
    }
  } catch (e) {}

  // 2. 備援來源：tw.rter.info
  try {
    const res2 = UrlFetchApp.fetch('https://tw.rter.info/capi.php', {
      method: 'get',
      muteHttpExceptions: true
    });
    if (res2.getResponseCode() === 200) {
      const data2 = JSON.parse(res2.getContentText('UTF-8'));
      const usdToTwd2 = data2 && data2.USDTWD ? Number(data2.USDTWD.Exrate) : 0;
      const usdToJpy2 = data2 && data2.USDJPY ? Number(data2.USDJPY.Exrate) : 0;
      if (usdToTwd2 > 20 && usdToTwd2 < 50) {
        const jpyToTwd2 = (usdToJpy2 > 80 && usdToJpy2 < 250)
          ? Math.round((usdToTwd2 / usdToJpy2) * 10000) / 10000
          : backupJpy;
        return saveFxCache_({ usdToTwd: usdToTwd2, jpyToTwd: jpyToTwd2, source: 'tw.rter.info' });
      }
    }
  } catch (e2) {}

  return { usdToTwd: backupUsd, jpyToTwd: backupJpy, source: 'fallback' };
}

/**
 * 取得即時 USD -> TWD 匯率（向後相容介面，內部共用 6 小時快取）
 */
function getUsdToTwdRate(fallbackRate) {
  return getFxRatesToTwd_(fallbackRate).usdToTwd;
}

/**
 * 安全抓取網頁 HTML（含防擋/驗證頁初步檢查）
 */
function fetchHtmlSafely(targetUrl, acceptLang) {
  const url = String(targetUrl || '').trim();
  if (!url) {
    return { ok: false, status: 0, html: '', blocked: false, reason: '網址為空' };
  }

  try {
    const res = UrlFetchApp.fetch(url, {
      method: 'get',
      muteHttpExceptions: true,
      followRedirects: true,
      headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
        'Accept-Language': acceptLang || 'ja-JP,ja;q=0.9,en-US;q=0.8'
      }
    });

    const code = res.getResponseCode();
    const html = res.getContentText('UTF-8');
    const blocked = /captcha|validateCaptcha|ロボット|自動化されたアクセス/i.test(html);

    if (code !== 200 || blocked) {
      return {
        ok: false,
        status: code,
        html: html,
        blocked: blocked,
        reason: blocked ? '疑似驗證頁' : ('HTTP ' + code)
      };
    }

    return { ok: true, status: code, html: html, blocked: false, reason: 'OK' };
  } catch (err) {
    return {
      ok: false,
      status: 0,
      html: '',
      blocked: false,
      reason: '例外：' + (err && err.message ? err.message : err)
    };
  }
}

/**
 * 解析 Amazon JP 價格（支援 USD 與 JPY：優先抓 priceAmount / currencySymbol，次要備援 priceToPay）
 */
function parseAmazonJpPriceInfo(html) {
  const text = String(html || '');
  if (!text) return null;

  function normalizeCurrency_(raw) {
    const s = String(raw || '').trim();
    const u = s.toUpperCase();
    if (u === 'USD' || s === '$' || u === 'US$') return 'USD';
    if (u === 'JPY' || s === '¥' || s === '￥' || s === '円') return 'JPY';
    return u || 'UNKNOWN';
  }

  const amountMatch = text.match(/"priceAmount"\s*:\s*"?([0-9,]+(?:\.[0-9]+)?)"?/);
  const currMatch = text.match(/"currencySymbol"\s*:\s*"([^"]+)"/);

  if (amountMatch && amountMatch[1]) {
    const amount = Number(String(amountMatch[1]).replace(/,/g, ''));
    const currency = normalizeCurrency_(currMatch && currMatch[1] ? currMatch[1] : '');
    if (amount > 0) {
      return {
        source: 'priceAmount',
        amount: amount,
        currency: currency
      };
    }
  }

  const offscreenMatch = text.match(/priceToPay[\s\S]{0,300}?class="aok-offscreen"[^>]*>([\s\S]{1,80}?)<\/span>/i);
  if (offscreenMatch && offscreenMatch[1]) {
    const cleanText = offscreenMatch[1].replace(/&nbsp;/g, ' ').replace(/<[^>]+>/g, ' ').trim();
    const usdMatch = cleanText.match(/(?:USD|US\$|\$)\s*([0-9,]+(?:\.[0-9]+)?)/i);
    if (usdMatch && usdMatch[1]) {
      const val = Number(usdMatch[1].replace(/,/g, ''));
      if (val > 0) {
        return { source: 'aok-offscreen-USD', amount: val, currency: 'USD' };
      }
    }
    const jpyMatch = cleanText.match(/(?:JPY|￥|¥)\s*([0-9,]+(?:\.[0-9]+)?)|([0-9,]+)\s*円/i);
    if (jpyMatch && (jpyMatch[1] || jpyMatch[2])) {
      const val = Number(String(jpyMatch[1] || jpyMatch[2]).replace(/,/g, ''));
      if (val > 0) {
        return { source: 'aok-offscreen-JPY', amount: val, currency: 'JPY' };
      }
    }
  }

  return null;
}

// ============================================================================
// 獨立測試區（單站測試 + 未來統合多站測試骨架）
// ============================================================================
function testAmazonJpWithTwd(targetUrl, targetPriceTwd, fallbackUsdRate) {
  const page = fetchHtmlSafely(targetUrl, 'ja-JP,ja;q=0.9,en-US;q=0.8');
  Logger.log('網址：' + targetUrl + '｜狀態：' + page.reason);
  if (!page.ok) return null;

  const info = parseAmazonJpPriceInfo(page.html);
  if (!info) {
    Logger.log('⚠️ 未找到可用價格欄位，略過');
    return null;
  }

  let twdPrice = null;
  let rateUsed = null;
  const curr = String(info.currency || '').toUpperCase();
  if (curr === 'USD' || curr === 'JPY') {
    const fx = getFxRatesToTwd_(fallbackUsdRate || 33.07, 0.22);
    rateUsed = curr === 'JPY' ? fx.jpyToTwd : fx.usdToTwd;
    twdPrice = Math.round(info.amount * rateUsed);
  }

  const isHit = (typeof targetPriceTwd === 'number' && targetPriceTwd > 0 && twdPrice !== null)
    ? (twdPrice <= targetPriceTwd)
    : false;

  Logger.log(
    '抓到價格：' + info.currency + ' ' + info.amount +
    '（來源：' + info.source + '）' +
    (twdPrice !== null ? '｜匯率：' + rateUsed + '｜換算台幣：NT$' + twdPrice : '') +
    (targetPriceTwd ? '｜目標價：NT$' + targetPriceTwd + '｜是否達標：' + isHit : '')
  );

  return { info: info, twdPrice: twdPrice, isHit: isHit };
}

function runAmazonJpTwdTest() {
  testAmazonJpWithTwd('https://www.amazon.co.jp/dp/B0825984SB', 360, 33.07);
}

/**
 * 統合多站抓價測試函式（目前先測 Amazon JP，後續新增其他網站只需加一筆設定）
 */
function runAllSitePriceTests() {
  const testCases = [
    {
      site: 'Amazon JP',
      url: 'https://www.amazon.co.jp/dp/B0825984SB',
      targetPriceTwd: 360
    }
    // 後續其他網站測試穩定後，可在此新增：
    // { site: '其他網站', url: 'https://...', targetPriceTwd: 500 }
  ];

  Logger.log('=== 開始執行多站抓價測試（共 ' + testCases.length + ' 筆）===');
  for (let i = 0; i < testCases.length; i++) {
    const item = testCases[i];
    Logger.log('--- [' + (i + 1) + '] ' + item.site + ' ---');
    if (item.url.indexOf('amazon.co.jp') !== -1) {
      testAmazonJpWithTwd(item.url, item.targetPriceTwd, 33.07);
    } else {
      Logger.log('尚未實作該網站解析規則：' + item.url);
    }
  }
}

// ============================================================================
// 赴日旅遊採購估算模組（以所屬品類彙總庫存＋同品類擇一採購方案）
// ============================================================================

function getJapanTripPurchasePlan(targetDays) {
  const daysGoal = Math.max(1, Number(targetDays) || 180);
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const tz = ss.getSpreadsheetTimeZone();
  const catSheet = ss.getSheetByName(SHEET_CAT);
  const skuSheet = ss.getSheetByName(SHEET_SKU);
  const logSheet = ss.getSheetByName(SHEET_LOG);
  if (!catSheet || !skuSheet || !logSheet) {
    throw new Error('找不到必要的工作表（品類總覽 / 商品規格 / 紀錄）');
  }

  const japanDomains = JAPAN_PLATFORMS;

  // 1. 讀取品類總覽
  const catRateMap = {};
  const catGroupMap = {};
  const catLastRow = catSheet.getLastRow();
  if (catLastRow >= 2) {
    const catValues = catSheet.getRange(2, 1, catLastRow - 1, 10).getValues();
    catValues.forEach(function(row) {
      const catName = String(row[1] || '').trim();
      if (!catName) return;
      catGroupMap[catName] = String(row[2] || '');
      const dailyRate = row[9] === '' ? 0 : Number(row[9]);
      catRateMap[catName] = dailyRate > 0 ? dailyRate : 0;
    });
  }

  function parseRating_(val) {
    if (val === '' || val === null || val === undefined) return 0;
    const num = Number(val);
    if (!isNaN(num) && num > 0) return num;
    const str = String(val);
    const stars = (str.match(/[★⭐]/g) || []).length;
    if (stars > 0) return stars;
    const m = str.match(/([0-9]+(?:\.[0-9]+)?)/);
    return m ? (Number(m[1]) || 0) : 0;
  }

  // 2. 讀取商品規格
  const products = [];
  const skuLastRow = skuSheet.getLastRow();
  if (skuLastRow >= 2) {
    const skuCols = Math.max(12, skuSheet.getLastColumn());
    const skuValues = skuSheet.getRange(2, 1, skuLastRow - 1, skuCols).getValues();
    skuValues.forEach(function(row) {
      const pName = String(row[2] || '').trim();
      if (!pName) return;
      products.push({
        category: String(row[1] || '').trim() || '未分類',
        name: pName,
        unitQty: Number(row[4]) || 1,
        inMultiplier: Math.max(1, Number(row[5]) || 1),
        currentStock: Math.max(0, Number(row[6]) || 0),
        purchaseUrl: String(row[7] || '').trim(),
        targetPrice: Number(row[8]) || 0,
        rating: parseRating_(row[9]),
        unopenedMonths: Number(row[10]) || 0
      });
    });
  }

  function extractJapanUrls_(rawUrl) {
    const urls = extractUrls_(rawUrl);
    const matched = [];
    urls.forEach(function(u) {
      const lower = u.toLowerCase();
      for (let i = 0; i < japanDomains.length; i++) {
        if (lower.indexOf(japanDomains[i].domain) !== -1) {
          matched.push({ site: japanDomains[i].label, url: u });
          break;
        }
      }
    });
    return matched;
  }

  // 3. 重播紀錄（計算目前開封剩餘天數 & 歷史單件均價）
  const openQueueMap = {};
  const purchaseStatsMap = {};
  const logLastRow = logSheet.getLastRow();
  if (logLastRow >= 2) {
    const logCols = Math.max(11, logSheet.getLastColumn());
    const logValues = logSheet.getRange(2, 1, logLastRow - 1, logCols).getValues();
    const events = [];
    logValues.forEach(function(row) {
      const productName = String(row[2] || '').trim();
      const action = String(row[4] || '').trim();
      if (!productName) return;
      events.push({
        dateStr: normalizeDateStr_(row[1], tz),
        productName: productName,
        action: action,
        qty: Number(row[5]) || 0,
        amount: Number(row[7]) || 0
      });
    });

    events.sort(function(a, b) { return a.dateStr.localeCompare(b.dateStr); });
    events.forEach(function(ev) {
      const pName = ev.productName;
      if (ev.action === '開封使用' && ev.dateStr) {
        if (!openQueueMap[pName]) openQueueMap[pName] = [];
        openQueueMap[pName].push(ev.dateStr);
      } else if (ev.action === '用完' || ev.action === '報廢') {
        if (openQueueMap[pName] && openQueueMap[pName].length > 0) {
          openQueueMap[pName].shift();
        }
      }

      if (ev.action === '新購入庫' && ev.qty > 0 && ev.amount > 0) {
        if (!purchaseStatsMap[pName]) {
          purchaseStatsMap[pName] = { totalAmount: 0, totalQty: 0, count: 0 };
        }
        purchaseStatsMap[pName].totalAmount += ev.amount;
        purchaseStatsMap[pName].totalQty += ev.qty;
        purchaseStatsMap[pName].count += 1;
      }
    });
  }

  function getPackReferencePrice_(prod) {
    const manualTarget = Number(prod.targetPrice || 0);
    if (manualTarget > 0) {
      return { price: Math.round(manualTarget), isEstimated: false };
    }
    const stat = purchaseStatsMap[prod.name];
    if (!stat || stat.count <= 0 || stat.totalQty <= 0 || stat.totalAmount <= 0) {
      return null;
    }
    const avgUnitPrice = stat.totalAmount / stat.totalQty;
    const avgPackPrice = avgUnitPrice * prod.inMultiplier;
    const estimated = Math.round(avgPackPrice * 1.1);
    return estimated > 0 ? { price: estimated, isEstimated: true } : null;
  }

  const todayStr = Utilities.formatDate(new Date(), tz, 'yyyy-MM-dd');
  const todayMs = new Date(todayStr + 'T00:00:00').getTime();

  // 4. 依所屬品類彙總所有商品庫存（含非日本購買商品），並篩出含日本電商的商品選項
  const categoryMap = {};
  products.forEach(function(prod) {
    if (!categoryMap[prod.category]) {
      categoryMap[prod.category] = {
        category: prod.category,
        allProducts: [],
        jpProducts: []
      };
    }
    const jpUrls = extractJapanUrls_(prod.purchaseUrl);
    prod._jpUrls = jpUrls;
    categoryMap[prod.category].allProducts.push(prod);
    if (jpUrls.length > 0) {
      categoryMap[prod.category].jpProducts.push(prod);
    }
  });

  const buyCategories = [];
  const sufficientCategories = [];
  const unknownCategories = [];
  let totalEstimatedTwd = 0;
  let pricedBuyCount = 0;

  Object.keys(categoryMap).forEach(function(catName) {
    const group = categoryMap[catName];
    if (group.jpProducts.length === 0) return;

    let catTotalStock = 0;
    let catTotalRemDays = 0;
    let hasAnyReliableRate = false;
    let fallbackRateInfo = null;

    group.allProducts.forEach(function(prod) {
      catTotalStock += prod.currentStock;
      const rateInfo = getReliableDaysPerUnit_(prod, catRateMap, catGroupMap);
      if (!rateInfo) return;

      hasAnyReliableRate = true;
      if (!fallbackRateInfo) fallbackRateInfo = rateInfo;

      const daysPerUnit = rateInfo.days;
      let inUseRemDays = 0;
      (openQueueMap[prod.name] || []).forEach(function(openDateStr) {
        const openedDays = Math.max(0, Math.round((todayMs - new Date(openDateStr + 'T00:00:00').getTime()) / 86400000));
        inUseRemDays += Math.max(0, daysPerUnit - openedDays);
      });

      catTotalRemDays += inUseRemDays + prod.currentStock * daysPerUnit;
    });

    if (!hasAnyReliableRate) {
      if (catTotalStock > 0) {
        unknownCategories.push({
          category: catName,
          totalStock: catTotalStock,
          jpNames: group.jpProducts.map(function(p) { return p.name; })
        });
        return;
      }

      // 暫無耗速但全品類庫存為 0：納入採購清單並預設建議至少補 1 組
      const zeroOptions = [];
      group.jpProducts.forEach(function(prod) {
        const priceInfo = getPackReferencePrice_(prod);
        const subtotalTwd = priceInfo ? priceInfo.price : 0;
        zeroOptions.push({
          name: prod.name,
          rating: prod.rating,
          daysPerUnit: 0,
          rateSource: '暫無耗速',
          inMultiplier: prod.inMultiplier,
          unopenedMonths: prod.unopenedMonths,
          rawBuyUnits: prod.inMultiplier,
          suggestedUnits: prod.inMultiplier,
          suggestedPacks: 1,
          cappedByExpiry: false,
          priceInfo: priceInfo,
          subtotalTwd: subtotalTwd,
          urls: prod._jpUrls
        });
      });

      zeroOptions.sort(function(a, b) {
        if (b.rating !== a.rating) return b.rating - a.rating;
        const aHasPrice = a.subtotalTwd > 0 ? 1 : 0;
        const bHasPrice = b.subtotalTwd > 0 ? 1 : 0;
        if (bHasPrice !== aHasPrice) return bHasPrice - aHasPrice;
        if (a.subtotalTwd !== b.subtotalTwd) return a.subtotalTwd - b.subtotalTwd;
        return a.name.localeCompare(b.name);
      });

      const primaryZero = zeroOptions[0];
      if (primaryZero && primaryZero.subtotalTwd > 0) {
        totalEstimatedTwd += primaryZero.subtotalTwd;
        pricedBuyCount += 1;
      }

      buyCategories.push({
        category: catName,
        totalStock: 0,
        totalRemDays: 0,
        needDays: 0,
        isUnknownRateZeroStock: true,
        options: zeroOptions
      });
      return;
    }

    const needDays = Math.max(0, daysGoal - catTotalRemDays);
    if (needDays <= 0) {
      sufficientCategories.push({
        category: catName,
        totalStock: catTotalStock,
        totalRemDays: catTotalRemDays,
        jpNames: group.jpProducts.map(function(p) { return p.name; })
      });
      return;
    }

    // 針對此品類內各日本商品計算「若選買此款需買幾組」
    const options = [];
    group.jpProducts.forEach(function(prod) {
      const rateInfo = getReliableDaysPerUnit_(prod, catRateMap, catGroupMap) || fallbackRateInfo;
      const daysPerUnit = rateInfo.days;
      const rawBuyUnits = Math.ceil(needDays / daysPerUnit);
      let maxSafeUnits = rawBuyUnits;
      let cappedByExpiry = false;

      if (prod.unopenedMonths > 0) {
        const maxValidDays = prod.unopenedMonths * 30;
        const safeRemDays = Math.max(0, maxValidDays - catTotalRemDays);
        maxSafeUnits = Math.floor(safeRemDays / daysPerUnit);
        if (maxSafeUnits < rawBuyUnits) {
          cappedByExpiry = true;
        }
      }

      const suggestedUnits = Math.max(0, Math.min(rawBuyUnits, maxSafeUnits));
      const suggestedPacks = cappedByExpiry
        ? Math.floor(suggestedUnits / prod.inMultiplier)
        : Math.ceil(suggestedUnits / prod.inMultiplier);

      const priceInfo = getPackReferencePrice_(prod);
      const subtotalTwd = (priceInfo && suggestedPacks > 0) ? (priceInfo.price * suggestedPacks) : 0;

      options.push({
        name: prod.name,
        rating: prod.rating,
        daysPerUnit: daysPerUnit,
        rateSource: rateInfo.source,
        inMultiplier: prod.inMultiplier,
        unopenedMonths: prod.unopenedMonths,
        rawBuyUnits: rawBuyUnits,
        suggestedUnits: suggestedUnits,
        suggestedPacks: suggestedPacks,
        cappedByExpiry: cappedByExpiry,
        priceInfo: priceInfo,
        subtotalTwd: subtotalTwd,
        urls: prod._jpUrls
      });
    });

    options.sort(function(a, b) {
      const aCanBuy = a.suggestedPacks > 0 ? 1 : 0;
      const bCanBuy = b.suggestedPacks > 0 ? 1 : 0;
      if (bCanBuy !== aCanBuy) return bCanBuy - aCanBuy;
      if (b.rating !== a.rating) return b.rating - a.rating;
      const aHasPrice = a.subtotalTwd > 0 ? 1 : 0;
      const bHasPrice = b.subtotalTwd > 0 ? 1 : 0;
      if (bHasPrice !== aHasPrice) return bHasPrice - aHasPrice;
      if (a.subtotalTwd !== b.subtotalTwd) return a.subtotalTwd - b.subtotalTwd;
      return a.name.localeCompare(b.name);
    });

    const primaryOption = options[0];
    if (primaryOption && primaryOption.subtotalTwd > 0) {
      totalEstimatedTwd += primaryOption.subtotalTwd;
      pricedBuyCount += 1;
    }

    buyCategories.push({
      category: catName,
      totalStock: catTotalStock,
      totalRemDays: catTotalRemDays,
      needDays: needDays,
      isUnknownRateZeroStock: false,
      options: options
    });
  });

  buyCategories.sort(function(a, b) {
    const aUnknown = a.isUnknownRateZeroStock ? 1 : 0;
    const bUnknown = b.isUnknownRateZeroStock ? 1 : 0;
    if (aUnknown !== bUnknown) return aUnknown - bUnknown;
    if (b.needDays !== a.needDays) return b.needDays - a.needDays;
    return a.category.localeCompare(b.category);
  });

  return {
    generatedDate: todayStr,
    targetDays: daysGoal,
    buyCategories: buyCategories,
    sufficientCategories: sufficientCategories,
    unknownCategories: unknownCategories,
    totalEstimatedTwd: totalEstimatedTwd,
    pricedBuyCount: pricedBuyCount
  };
}

function sendJapanTripPurchasePlanEmail(targetDays) {
  const plan = getJapanTripPurchasePlan(targetDays || 180);
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const recipient = Session.getEffectiveUser().getEmail();
  if (!recipient) {
    throw new Error('無法取得收件者 Email，請確認執行帳號權限。');
  }

  const subject = '【赴日採購估算】未來 ' + plan.targetDays + ' 天日本電商消耗品建議清單（' + plan.generatedDate + '）';
  const lines = [
    '您好，以下為依據「所屬品類總庫存、日均耗速與未開封效期限制」估算的未來 ' + plan.targetDays + ' 天赴日採購建議（僅納入含 Amazon JP / SUGI 藥妝 / 大國藥妝網址之品類，同品類多款商品採擇一選購）：',
    ''
  ];

  if (plan.buyCategories.length === 0) {
    lines.push('✅ 目前日本採購品類庫存皆已足夠支撐 ' + plan.targetDays + ' 天！');
  } else {
    lines.push('🛒 建議採購品類清單（共 ' + plan.buyCategories.length + ' 類）：');
    plan.buyCategories.forEach(function(catItem, idx) {
      lines.push('');
      if (catItem.isUnknownRateZeroStock) {
        lines.push((idx + 1) + '. 【' + catItem.category + '】目前庫存 0 件（暫無耗速資料，建議至少先補貨 1 組）');
      } else {
        lines.push(
          (idx + 1) + '. 【' + catItem.category + '】缺口約 ' + catItem.needDays + ' 天' +
          '（全品類現有庫存 ' + catItem.totalStock + ' 件，含使用中預估可用 ' + catItem.totalRemDays + ' 天）'
        );
      }

      catItem.options.forEach(function(opt, optIdx) {
        const prefix = catItem.options.length > 1
          ? (optIdx === 0 ? '   ★ 主推方案：' : '   ↪ 或改買（擇一）：')
          : '   - ';
        let packLabel = '';
        if (catItem.isUnknownRateZeroStock) {
          packLabel = opt.inMultiplier > 1
            ? ('建議至少買 1 組（每組 ' + opt.inMultiplier + ' 件，暫無耗速請依習慣酌量）')
            : ('建議至少買 1 件（暫無耗速請依習慣酌量）');
        } else {
          packLabel = opt.inMultiplier > 1
            ? ('建議買 ' + opt.suggestedPacks + ' 組（每組 ' + opt.inMultiplier + ' 件，每件約 ' + opt.daysPerUnit + ' 天 [' + opt.rateSource + ']）')
            : ('建議買 ' + opt.suggestedPacks + ' 件（每件約 ' + opt.daysPerUnit + ' 天 [' + opt.rateSource + ']）');
        }
        const expNote = opt.cappedByExpiry
          ? ('｜⚠️ 受限未開封效期 ' + opt.unopenedMonths + ' 個月，已壓低上限免過期')
          : '';
        const priceNote = opt.priceInfo
          ? ('｜' + (opt.priceInfo.isEstimated ? '參考價' : '目標價') + ' NT$' + opt.priceInfo.price + '/組，小計約 NT$' + opt.subtotalTwd)
          : '｜尚無價格資料';
        const urlText = opt.urls.map(function(u) { return u.site + ': ' + u.url; }).join(' ； ');

        lines.push(prefix + opt.name + ' — ' + packLabel + expNote + priceNote);
        lines.push('     連結：' + urlText);
      });
    });

    lines.push('');
    lines.push('💰 預估總預算（依各品類主推方案計算，不重複加總）：約 NT$' + plan.totalEstimatedTwd + '（共 ' + plan.pricedBuyCount + ' / ' + plan.buyCategories.length + ' 類有價格資料）');
  }

  if (plan.sufficientCategories.length > 0) {
    lines.push('');
    lines.push('📦 庫存已足夠 ' + plan.targetDays + ' 天的品類（' + plan.sufficientCategories.length + ' 類）：');
    plan.sufficientCategories.forEach(function(catItem) {
      lines.push('  - 【' + catItem.category + '】全品類庫存 ' + catItem.totalStock + ' 件，預估可用 ' + catItem.totalRemDays + ' 天');
    });
  }

  if (plan.unknownCategories.length > 0) {
    lines.push('');
    lines.push('❓ 尚有庫存但暫無耗速／日分資料，建議行前人工確認（' + plan.unknownCategories.length + ' 類）：');
    plan.unknownCategories.forEach(function(catItem) {
      lines.push('  - 【' + catItem.category + '】全品類庫存 ' + catItem.totalStock + ' 件（含：' + catItem.jpNames.join('、') + '）');
    });
  }

  lines.push('');
  lines.push('試算表連結：' + ss.getUrl());

  MailApp.sendEmail({
    to: recipient,
    subject: subject,
    body: lines.join('\n')
  });

  return {
    success: true,
    email: recipient,
    plan: plan
  };
}