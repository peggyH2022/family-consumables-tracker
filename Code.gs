/** @OnlyCurrentDoc */
/**
 * 家庭消耗品管理系統 - Google Apps Script 後端 (Code.gs)
 * 僅使用 SpreadsheetApp 與 PropertiesService，不觸發外部連線授權阻擋
 */

const SHEET_CAT = '品類總覽';
const SHEET_SKU = '商品規格';
const SHEET_LOG = '紀錄';
const PROP_KEY_GEMINI = 'GEMINI_API_KEY';

function doGet() {
  return HtmlService.createHtmlOutputFromFile('Index')
    .setTitle('家庭消耗品管理系統')
    .addMetaTag('viewport', 'width=device-width, initial-scale=1, maximum-scale=1, user-scalable=no')
    .setXFrameOptionsMode(HtmlService.XFrameOptionsMode.ALLOWALL);
}

function saveGeminiApiKey(apiKey) {
  const cleanKey = String(apiKey || '').trim();
  if (!cleanKey) {
    PropertiesService.getScriptProperties().deleteProperty(PROP_KEY_GEMINI);
    return { hasKey: false, apiKey: '' };
  }
  PropertiesService.getScriptProperties().setProperty(PROP_KEY_GEMINI, cleanKey);
  return { hasKey: true, apiKey: cleanKey };
}

function getInitialData() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const catSheet = ss.getSheetByName(SHEET_CAT);
  const skuSheet = ss.getSheetByName(SHEET_SKU);
  const logSheet = ss.getSheetByName(SHEET_LOG);

  const savedKey = PropertiesService.getScriptProperties().getProperty(PROP_KEY_GEMINI) || '';

  const catLastRow = catSheet.getLastRow();
  const categories = [];
  if (catLastRow >= 2) {
    const catValues = catSheet.getRange(2, 1, catLastRow - 1, 13).getValues();
    catValues.forEach(row => {
      if (!row[1]) return;
      categories.push({
        id: row[0],
        name: String(row[1]),
        group: String(row[2]),
        mode: String(row[3]),
        unit: String(row[4]),
        safeStock: Number(row[5]) || 0,
        warnDays: Number(row[6]) || 30,
        stockCount: Number(row[7]) || 0,
        stockTotal: Number(row[8]) || 0,
        dailyRate: row[9] === '' ? null : Number(row[9]),
        estDays: row[10] === '-' || row[10] === '' ? '-' : Number(row[10]),
        status: String(row[11] || ''),
        yearSpend: Number(row[12]) || 0
      });
    });
  }

  const skuLastRow = skuSheet.getLastRow();
  const products = [];
  if (skuLastRow >= 2) {
    const skuValues = skuSheet.getRange(2, 1, skuLastRow - 1, 10).getValues();
    skuValues.forEach(row => {
      if (!row[2]) return;
      products.push({
        id: row[0],
        category: String(row[1]),
        name: String(row[2]),
        packType: String(row[3]),
        unitQty: Number(row[4]) || 1,
        inMultiplier: Number(row[5]) || 1,
        currentStock: Number(row[6]) || 0,
        url: String(row[7] || ''),
        targetPrice: row[8] ? String(row[8]) : '',
        rating: String(row[9] || '')
      });
    });
  }

  const logLastRow = logSheet.getLastRow();
  const recentLogs = [];
  const openMap = {};

  if (logLastRow >= 2) {
    const logValues = logSheet.getRange(2, 1, logLastRow - 1, 10).getValues();
    const tz = ss.getSpreadsheetTimeZone();

    logValues.forEach(row => {
      const productName = String(row[2] || '').trim();
      const action = String(row[4] || '').trim();
      if (!productName) return;

      const dateStr = row[1] instanceof Date
        ? Utilities.formatDate(row[1], tz, 'yyyy-MM-dd')
        : String(row[1] || '').trim();

      if (action === '開封使用' && dateStr) {
        if (!openMap[productName]) openMap[productName] = [];
        openMap[productName].push(dateStr);
      } else if (action === '用完') {
        if (openMap[productName] && openMap[productName].length > 0) {
          openMap[productName].shift();
        }
      }

      recentLogs.push({
        id: String(row[0] || ''),
        date: dateStr,
        product: productName,
        category: String(row[3] || ''),
        action: action,
        qty: Number(row[5]) || 0,
        cost: row[7] ? Number(row[7]) : 0,
        note: String(row[9] || '')
      });
    });
  }

  const inUseMap = {};
  Object.keys(openMap).forEach(p => {
    if (openMap[p].length > 0) {
      inUseMap[p] = openMap[p][openMap[p].length - 1];
    }
  });

  return {
    hasApiKey: Boolean(savedKey),
    apiKey: savedKey,
    categories: categories,
    products: products,
    inUseMap: inUseMap,
    recentLogs: recentLogs.reverse().slice(0, 15)
  };
}

function submitBatchStockIn(payload) {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const skuSheet = ss.getSheetByName(SHEET_SKU);
  const logSheet = ss.getSheetByName(SHEET_LOG);

  const items = payload.items || [];
  const dateStr = payload.dateStr || Utilities.formatDate(new Date(), ss.getSpreadsheetTimeZone(), 'yyyy-MM-dd');
  const globalNote = String(payload.globalNote || '').trim();

  const multiplierMap = {};
  const skuLastRow = skuSheet.getLastRow();
  if (skuLastRow >= 2) {
    const skuValues = skuSheet.getRange(2, 3, skuLastRow - 1, 4).getValues();
    skuValues.forEach(r => {
      if (r[0]) multiplierMap[String(r[0])] = Number(r[3]) || 1;
    });
  }

  let insertedCount = 0;
  items.forEach(it => {
    if (!it.productName) return;
    const mult = multiplierMap[it.productName] || 1;
    const actualQty = (Number(it.qty) || 1) * mult;
    const cost = it.twdCost !== '' && it.twdCost !== null ? Number(it.twdCost) : '';
    const mergedNote = [globalNote, it.note].filter(Boolean).join('｜');
    insertLogRow_(logSheet, dateStr, it.productName, '新購入庫', actualQty, cost, false, mergedNote);
    insertedCount++;
  });

  if (insertedCount > 0) {
    recalculateConsumptionRates_();
    SpreadsheetApp.flush();
  }

  return {
    success: true,
    insertedCount: insertedCount,
    data: getInitialData()
  };
}

function submitAction(payload) {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const skuSheet = ss.getSheetByName(SHEET_SKU);
  const logSheet = ss.getSheetByName(SHEET_LOG);

  const actionType = payload.actionType;
  const productName = payload.productName;
  const dateStr = payload.dateStr || Utilities.formatDate(new Date(), ss.getSpreadsheetTimeZone(), 'yyyy-MM-dd');
  const qty = Number(payload.qty) || 1;
  const cost = payload.cost ? Number(payload.cost) : '';
  const excludeAvg = Boolean(payload.excludeAvg);
  const note = String(payload.note || '');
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
    insertLogRow_(logSheet, dateStr, productName, '用完', 1, '', excludeAvg, note);
    insertLogRow_(logSheet, dateStr, nextProductName, '開封使用', 1, '', false, note ? `[接續] ${note}` : '');
  } else if (actionType === '新購入庫') {
    const actualQty = qty * inMultiplier;
    insertLogRow_(logSheet, dateStr, productName, '新購入庫', actualQty, cost, false, note);
  } else {
    insertLogRow_(logSheet, dateStr, productName, actionType, qty, '', excludeAvg, note);
  }

  recalculateConsumptionRates_();
  SpreadsheetApp.flush();

  return {
    success: true,
    data: getInitialData()
  };
}

function insertLogRow_(logSheet, dateStr, productName, action, qty, cost, excludeAvg, note) {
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
  logSheet.getRange(targetRow, 1).setValue(recordId);
  logSheet.getRange(targetRow, 2).setValue(dateStr);
  logSheet.getRange(targetRow, 3).setValue(productName);
  logSheet.getRange(targetRow, 5).setValue(action);
  logSheet.getRange(targetRow, 6).setValue(qty);
  if (cost !== '') {
    logSheet.getRange(targetRow, 8).setValue(cost);
  }
  logSheet.getRange(targetRow, 9).setValue(excludeAvg);
  if (note !== '') {
    logSheet.getRange(targetRow, 10).setValue(note);
  }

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
  const logSheet = ss.getSheetByName(SHEET_LOG);

  const catLastRow = catSheet.getLastRow();
  const logLastRow = logSheet.getLastRow();
  if (catLastRow < 2 || logLastRow < 2) return;

  const catRows = catSheet.getRange(2, 1, catLastRow - 1, 5).getValues();
  const logRows = logSheet.getRange(2, 1, logLastRow - 1, 10).getValues();

  const events = [];
  logRows.forEach(row => {
    const product = String(row[2] || '').trim();
    const category = String(row[3] || '').trim();
    const action = String(row[4] || '').trim();
    const unitTotal = Number(row[6]) || 0;
    const exclude = row[8] === true;
    const rawDate = row[1];

    if (!product || !category || !rawDate || exclude) return;
    if (action !== '開封使用' && action !== '用完') return;

    const dt = rawDate instanceof Date ? new Date(rawDate.getTime()) : new Date(rawDate);
    if (isNaN(dt.getTime())) return;
    dt.setHours(0, 0, 0, 0);

    events.push({ date: dt, product: product, category: category, action: action, unitTotal: unitTotal });
  });

  events.sort((a, b) => a.date.getTime() - b.date.getTime());

  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const msPerDay = 1000 * 60 * 60 * 24;

  catRows.forEach((cRow, idx) => {
    const catName = String(cRow[1] || '').trim();
    const mode = String(cRow[3] || '').trim();
    const targetCell = catSheet.getRange(idx + 2, 10);

    if (!catName || mode === '純數量預警') {
      targetCell.setValue('');
      return;
    }

    const catEvents = events.filter(e => e.category === catName);

    if (mode === '多點領用') {
      const windowStart = new Date(today.getTime() - 180 * msPerDay);
      const opens = catEvents.filter(e => e.action === '開封使用' && e.date >= windowStart);
      if (opens.length < 2) return;

      const firstDate = opens[0].date;
      const spanDays = Math.max(Math.round((today - firstDate) / msPerDay), 1);
      const totalUsed = opens.reduce((sum, e) => sum + e.unitTotal, 0);
      const rate = Math.round((totalUsed / spanDays) * 1000) / 1000;
      targetCell.setValue(rate);
      return;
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

      if (allCycles.length === 0) return;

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
      targetCell.setValue(Math.round(avgRate * 1000) / 1000);
    }
  });
}
