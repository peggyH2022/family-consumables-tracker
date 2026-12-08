/** @OnlyCurrentDoc */
/**
 * 家庭消耗品管理系統 - Google Apps Script 後端 (Code.gs)
 * 支援：單筆操作、報廢/送出、動態消耗率、保存期限與庫存過量預警
 */

const SHEET_CAT = '品類總覽';
const SHEET_SKU = '商品規格';
const SHEET_LOG = '紀錄';
const PROP_KEY_GEMINI = 'GEMINI_API_KEY';
const PROP_KEY_SCANNER = 'SCANNER_URL';

function doGet(e) {
  const tpl = HtmlService.createTemplateFromFile('Index');
  tpl.initialBarcode = (e && e.parameter && e.parameter.barcode) ? String(e.parameter.barcode).trim() : '';
  return tpl.evaluate()
    .setTitle('家庭消耗品管理系統')
    .addMetaTag('viewport', 'width=device-width, initial-scale=1, maximum-scale=1, user-scalable=no')
    .setXFrameOptionsMode(HtmlService.XFrameOptionsMode.ALLOWALL);
}

function saveScannerUrl(url) {
  const clean = String(url || '').trim();
  PropertiesService.getScriptProperties().setProperty(PROP_KEY_SCANNER, clean);
  return { scannerUrl: clean };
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

function addMonths_(dateObj, months) {
  const d = new Date(dateObj.getTime());
  d.setMonth(d.getMonth() + months);
  return d;
}

function formatDateYmd_(dateObj, tz) {
  return Utilities.formatDate(dateObj, tz, 'yyyy-MM-dd');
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
  if (catLastRow >= 2) {
    const catValues = catSheet.getRange(2, 1, catLastRow - 1, 13).getValues();
    catValues.forEach(function(row) {
      if (!row[1]) return;
      const catName = String(row[1]);
      const dailyRate = row[9] === '' ? null : Number(row[9]);
      catRateMap[catName] = dailyRate && dailyRate > 0 ? dailyRate : 0;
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
  const openMap = {};
  const openExpMap = {};
  const stockBatches = {};

  function normalizeDateStr_(val) {
    if (!val) return '';
    if (val instanceof Date) return Utilities.formatDate(val, tz, 'yyyy-MM-dd');
    const s = String(val).trim().replace(/\//g, '-');
    const m = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/);
    if (!m) return '';
    return m[1] + '-' + ('0' + m[2]).slice(-2) + '-' + ('0' + m[3]).slice(-2);
  }

  function addMonthsStr_(dateStr, months) {
    if (!dateStr || !months) return '';
    const parts = String(dateStr).split('-');
    if (parts.length !== 3) return '';
    const d = new Date(Number(parts[0]), Number(parts[1]) - 1 + Number(months), Number(parts[2]));
    return Utilities.formatDate(d, tz, 'yyyy-MM-dd');
  }

  if (logLastRow >= 2) {
    const logValues = logSheet.getRange(2, 1, logLastRow - 1, 11).getValues();
    const events = [];

    logValues.forEach(function(row) {
      const productName = String(row[2] || '').trim();
      const action = String(row[4] || '').trim();
      if (!productName) return;

      const dateStr = normalizeDateStr_(row[1]);
      const explicitExp = normalizeDateStr_(row[10]);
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
        if (ev.dateStr) {
          if (!openMap[pName]) openMap[pName] = [];
          openMap[pName].push(ev.dateStr);
        }
        if (ev.explicitExp) {
          if (!openExpMap[pName]) openExpMap[pName] = [];
          openExpMap[pName].push(ev.explicitExp);
        }
      } else if (ev.action === '用完' || ev.action === '報廢') {
        if (openMap[pName] && openMap[pName].length > 0) openMap[pName].shift();
        if (openExpMap[pName] && openExpMap[pName].length > 0) openExpMap[pName].shift();
      }

      if ((ev.action === '新購入庫' || ev.action === '初始盤點') && ev.qty > 0) {
        const expDate = ev.explicitExp || (prod && prod.unopenedMonths > 0 ? addMonthsStr_(ev.dateStr, prod.unopenedMonths) : '');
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
  Object.keys(openMap).forEach(function(p) {
    if (openMap[p].length > 0) {
      inUseMap[p] = openMap[p][openMap[p].length - 1];
    }
  });

  // 4. 分層效期與過量評估
  const expiryAlerts = [];
  const todayStr = Utilities.formatDate(new Date(), tz, 'yyyy-MM-dd');
  const todayMs = new Date(todayStr + 'T00:00:00').getTime();

  // A) 未開封庫存：結合「使用中剩餘天數 + 實際耗速(無則 90 天/件)」推算是否過量
  Object.keys(stockBatches).forEach(function(pName) {
    const prod = skuMap[pName];
    if (!prod || prod.currentStock <= 0) return;

    const rate = catRateMap[prod.category] || 0;
    const daysPerUnit = rate > 0 && prod.unitQty > 0 ? Math.max(1, Math.round(prod.unitQty / rate)) : 90;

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

  // B) 已開封明確過期日：15 天內才提醒
  Object.keys(openExpMap).forEach(function(pName) {
    (openExpMap[pName] || []).forEach(function(expDate) {
      if (!expDate) return;
      const expMs = new Date(expDate + 'T00:00:00').getTime();
      const daysLeft = Math.round((expMs - todayMs) / 86400000);
      if (daysLeft <= 15) {
        expiryAlerts.push({
          productName: pName,
          type: '已開封明確過期日',
          level: daysLeft < 0 ? 'EXPIRED' : 'URGENT',
          expiryDate: expDate,
          daysLeft: daysLeft,
          badge: daysLeft < 0 ? '🔴 已過期 ' + Math.abs(daysLeft) + ' 天' : '🟠 剩 ' + daysLeft + ' 天到期',
          message: pName + '（使用中，明確過期日 ' + expDate + '）'
        });
      }
    });
  });

  return {
    categories: categories,
    products: products,
    inUseMap: inUseMap,
    recentLogs: recentLogs.reverse().slice(0, 15),
    expiryAlerts: expiryAlerts
  };
}

function submitAction(payload) {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const skuSheet = ss.getSheetByName(SHEET_SKU);
  const logSheet = ss.getSheetByName(SHEET_LOG);

  const actionType = payload.actionType;
  const productName = payload.productName;
  const dateStr = payload.dateStr || formatDateYmd_(new Date(), ss.getSpreadsheetTimeZone());
  const qty = Number(payload.qty) || 1;
  const cost = payload.cost ? Number(payload.cost) : '';
  const expDate = String(payload.expiryDate || '').trim();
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
    insertLogRow_(logSheet, dateStr, productName, '用完', 1, '', excludeAvg, note, '');
    insertLogRow_(logSheet, dateStr, nextProductName, '開封使用', 1, '', false, note ? `[接續] ${note}` : '', '');
  } else if (actionType === '新購入庫') {
    const actualQty = qty * inMultiplier;
    insertLogRow_(logSheet, dateStr, productName, '新購入庫', actualQty, cost, false, note, expDate);
  } else if (actionType === '報廢' || actionType === '送出') {
    insertLogRow_(logSheet, dateStr, productName, actionType, qty, '', true, note, '');
  } else {
    insertLogRow_(logSheet, dateStr, productName, actionType, qty, '', excludeAvg, note, '');
  }

  const bindBarcode = String(payload.bindBarcode || '').trim();
  if (bindBarcode) appendBarcodeToProduct_(skuSheet, productName, bindBarcode);

  recalculateConsumptionRates_();
  SpreadsheetApp.flush();

  return {
    success: true,
    data: getInitialData()
  };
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
  if (expiryDate) {
    logSheet.getRange(targetRow, 11).setValue(expiryDate);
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
