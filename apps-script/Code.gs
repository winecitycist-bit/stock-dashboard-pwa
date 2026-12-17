/**
 * 股票財務儀表板 - Google Apps Script 後端 (Code.gs)
 * 對應工作表：
 *  1. 交易紀錄：時間戳記 | 日期 | 股票代號 | 股票名稱 | 交易型態 | 成交股數 | 成交單價 | 手續費及稅 | 實際收付總額 | 已實現損益 | 剩餘可賣股數
 *  2. 系統設定：Key-Value 儲存 CardOrder
 *  3. 期貨筆記：紀錄ID | 年 | 月份 | 盈虧金額 | 出入金 | 更新時間（自動建立並即時雲端同步）
 *
 * PWA API 說明（GitHub Pages 前端使用）：
 *  - doPost(e)：JSON API，body 為 { token, action, args }。
 *    token 必須與指令碼屬性（Script Properties）的 API_TOKEN 相符，
 *    未設定或不符一律回 { ok:false, error:'unauthorized' }（fail closed）。
 *    action 僅允許白名單函式（見 API_ACTIONS），回應為
 *    { ok:true, result } 或 { ok:false, error:訊息 }。
 *  - doGet(e)：無參數時原樣回傳 Index.html 介面；
 *    ?action=ping 時回 JSON 健康檢查 { ok:true, result:'pong' }。
 *  - 部署 Web App 時：執行身分＝我（部署者）、存取權＝任何人，
 *    並在「專案設定 → 指令碼屬性」設定 API_TOKEN 為長隨機字串。
 */

function doGet(e) {
  if (e && e.parameter && e.parameter.action === 'ping') {
    return jsonApiResponse_({ ok: true, result: 'pong' });
  }
  return HtmlService.createTemplateFromFile('Index')
    .evaluate()
    .setTitle('股票財務儀表板')
    .setXFrameOptionsMode(HtmlService.XFrameOptionsMode.ALLOWALL)
    .addMetaTag('viewport', 'width=device-width, initial-scale=1');
}

// =========================================================
// 即時股價查詢（單檔 + 平行批次 + 歷史月線收盤價）
// =========================================================

function getRealTimeStock(stockCode) {
  var pureCode = stockCode ? stockCode.toString().trim() : "";
  if (pureCode === "") return { success: false, msg: "請輸入正確的代號" };

  var stockInfo = getStockPriceAndChange(pureCode);
  if (stockInfo.price > 0) {
    return { success: true, price: stockInfo.price, code: pureCode, name: stockInfo.name };
  }
  return { success: false, msg: "查無此代號或網頁解析失敗" };
}

function parseYahooQuoteHtml(html, pureCode) {
  if (!html || html.indexOf(pureCode) === -1) return null;

  var titleMatch = html.match(/<title>([^<]+)<\/title>/);
  var name = titleMatch && titleMatch[1] ? titleMatch[1].split(' ')[0].split('(')[0].trim() : pureCode;

  var priceMatch = html.match(/"regularMarketPrice":\s*([\d.]+)/) || html.match(/"price":\s*([\d.]+)/);
  var price = priceMatch && priceMatch[1] ? parseFloat(priceMatch[1]) : 0;
  if (!(price > 0)) return null;

  var changeAmount = 0;
  var changePercent = 0;

  var changeAmtMatch = html.match(/"(?:regularMarketChange|change|netChange)"\s*:\s*([-\d.]+)/i);
  if (changeAmtMatch && changeAmtMatch[1]) {
    changeAmount = parseFloat(changeAmtMatch[1]);
  }

  var changePctMatch = html.match(/"(?:regularMarketChangePercent|changePercent|netChangePercent)"\s*:\s*([-\d.]+)/i);
  if (changePctMatch && changePctMatch[1]) {
    changePercent = parseFloat(changePctMatch[1]);
  } else {
    var prevCloseMatch = html.match(/"(?:regularMarketPreviousClose|previousClose)"\s*:\s*([-\d.]+)/i);
    var prevClose = prevCloseMatch && prevCloseMatch[1] ? parseFloat(prevCloseMatch[1]) : 0;
    if (price > 0 && prevClose > 0) {
      changeAmount = price - prevClose;
      changePercent = (changeAmount / prevClose) * 100;
    }
  }

  return { price: price, changeAmount: changeAmount, changePercent: changePercent, name: name };
}

function getStockPriceAndChange(stockCode) {
  var pureCode = stockCode ? stockCode.toString().trim() : "";
  if (pureCode === "") return { price: 0, changeAmount: 0, changePercent: 0, name: "", market: "TW" };

  var options = { muteHttpExceptions: true, headers: { "User-Agent": "Mozilla/5.0", "Accept": "text/html" } };
  try {
    var resTw = UrlFetchApp.fetch('https://tw.stock.yahoo.com/quote/' + pureCode + '.TW', options);
    var parsed = parseYahooQuoteHtml(resTw.getContentText(), pureCode);
    if (parsed) {
      parsed.market = "TW";
      return parsed;
    }

    var resTwo = UrlFetchApp.fetch('https://tw.stock.yahoo.com/quote/' + pureCode + '.TWO', options);
    var parsedTwo = parseYahooQuoteHtml(resTwo.getContentText(), pureCode);
    if (parsedTwo) {
      parsedTwo.market = "TWO";
      return parsedTwo;
    }
  } catch (e) {}

  return { price: 0, changeAmount: 0, changePercent: 0, name: pureCode, market: "TW" };
}

function getStockPriceInternal(stockCode) {
  return getStockPriceAndChange(stockCode).price;
}

/**
 * 使用 UrlFetchApp.fetchAll() 平行抓取多檔台股即時報價
 */
function getMultipleStockQuotes(codesList) {
  var results = {};
  if (!codesList || codesList.length === 0) return results;

  var headers = { "User-Agent": "Mozilla/5.0", "Accept": "text/html" };
  var twRequests = codesList.map(function(code) {
    return {
      url: 'https://tw.stock.yahoo.com/quote/' + code + '.TW',
      muteHttpExceptions: true,
      headers: headers
    };
  });

  var fallbackCodes = [];
  try {
    var twResponses = UrlFetchApp.fetchAll(twRequests);
    for (var i = 0; i < codesList.length; i++) {
      var code = codesList[i];
      var parsed = null;
      try {
        parsed = parseYahooQuoteHtml(twResponses[i].getContentText(), code);
      } catch (e) {}
      if (parsed) {
        parsed.market = "TW";
        results[code] = parsed;
      } else {
        fallbackCodes.push(code);
      }
    }
  } catch (e) {
    fallbackCodes = codesList.slice();
  }

  if (fallbackCodes.length > 0) {
    var twoRequests = fallbackCodes.map(function(code) {
      return {
        url: 'https://tw.stock.yahoo.com/quote/' + code + '.TWO',
        muteHttpExceptions: true,
        headers: headers
      };
    });
    try {
      var twoResponses = UrlFetchApp.fetchAll(twoRequests);
      for (var j = 0; j < fallbackCodes.length; j++) {
        var fCode = fallbackCodes[j];
        var parsedTwo = null;
        try {
          parsedTwo = parseYahooQuoteHtml(twoResponses[j].getContentText(), fCode);
        } catch (e) {}
        if (parsedTwo) {
          parsedTwo.market = "TWO";
          results[fCode] = parsedTwo;
        } else {
          results[fCode] = { price: 0, changeAmount: 0, changePercent: 0, name: fCode, market: "TW" };
        }
      }
    } catch (e) {
      for (var k = 0; k < fallbackCodes.length; k++) {
        var c = fallbackCodes[k];
        if (!results[c]) results[c] = { price: 0, changeAmount: 0, changePercent: 0, name: c, market: "TW" };
      }
    }
  }

  return results;
}

/**
 * 平行抓取各股近 5 年月底收盤價（供「累計」資產與損益折線圖使用）
 */
function fetchMonthlyCloseHistory(codesList, quotesMap) {
  var historyMap = {};
  if (!codesList || codesList.length === 0) return historyMap;

  var tz = Session.getScriptTimeZone();
  var requests = codesList.map(function(code) {
    var market = (quotesMap[code] && quotesMap[code].market) ? quotesMap[code].market : "TW";
    return {
      url: 'https://query1.finance.yahoo.com/v8/finance/chart/' + code + '.' + market + '?range=5y&interval=1mo',
      muteHttpExceptions: true,
      headers: { "User-Agent": "Mozilla/5.0" }
    };
  });

  try {
    var responses = UrlFetchApp.fetchAll(requests);
    for (var i = 0; i < codesList.length; i++) {
      var code = codesList[i];
      historyMap[code] = {};
      try {
        if (responses[i].getResponseCode() !== 200) continue;
        var json = JSON.parse(responses[i].getContentText());
        var res = json && json.chart && json.chart.result && json.chart.result[0];
        if (!res || !res.timestamp || !res.indicators || !res.indicators.quote || !res.indicators.quote[0]) continue;
        var ts = res.timestamp;
        var closes = res.indicators.quote[0].close || [];
        for (var t = 0; t < ts.length; t++) {
          if (closes[t] != null && !isNaN(closes[t]) && closes[t] > 0) {
            var ym = Utilities.formatDate(new Date(ts[t] * 1000), tz, "yyyy-MM");
            historyMap[code][ym] = Number(closes[t]);
          }
        }
      } catch (innerErr) {}
    }
  } catch (e) {}

  return historyMap;
}

// =========================================================
// FIFO 計算與股票交易 CRUD
// =========================================================

function recalculateAllFIFO(sheet) {
  var dataRange = sheet.getDataRange();
  var values = dataRange.getValues();
  if (values.length <= 1) return;

  for (var i = 1; i < values.length; i++) {
    values[i][9] = "";
    values[i][10] = "";
    if (values[i][4] === "買入") {
      values[i][10] = values[i][5];
    }
  }

  for (var i = 1; i < values.length; i++) {
    var row = values[i];
    if (row[4] === "賣出") {
      var stockCode = row[2].toString().trim();
      var sellQty = Number(row[5]);
      var sellPrice = Number(row[6]);
      var sellFee = Number(row[7]);
      var actualAmount = (sellQty * sellPrice) - sellFee;
      var remainingToSell = sellQty;
      var totalBuyCost = 0;

      for (var j = 1; j < i; j++) {
        if (remainingToSell <= 0) break;
        var olderRow = values[j];
        if (olderRow[2].toString().trim() == stockCode && olderRow[4] === "買入" && olderRow[10] > 0) {
          var availableQty = Number(olderRow[10]);
          var buyPrice = Number(olderRow[6]);
          if (availableQty >= remainingToSell) {
            totalBuyCost += remainingToSell * buyPrice;
            olderRow[10] = availableQty - remainingToSell;
            remainingToSell = 0;
          } else {
            totalBuyCost += availableQty * buyPrice;
            olderRow[10] = 0;
            remainingToSell -= availableQty;
          }
        }
      }
      row[9] = actualAmount - totalBuyCost;
    }
  }

  var jkValues = values.slice(1).map(function(r) { return [r[9], r[10]]; });
  sheet.getRange(2, 10, jkValues.length, 2).setValues(jkValues);
}

function processTransaction(data) {
  var sheet = SpreadsheetApp.getActiveSpreadsheet().getSheetByName("交易紀錄");
  if (!sheet) return { success: false, msg: "找不到『交易紀錄』工作表" };

  var timestamp = Utilities.formatDate(new Date(), Session.getScriptTimeZone(), "yyyyMMdd-HHmmss");
  var actualAmount = calculateActual(data);

  var rawCode = data.stockCode ? data.stockCode.toString().trim() : "";
  var codeStr = (rawCode && !rawCode.startsWith("'")) ? "'" + rawCode : rawCode;

  sheet.appendRow([
    timestamp, data.date, codeStr, data.stockName,
    data.tradeType, Number(data.qty) || 0, Number(data.price) || 0, Number(data.fee) || 0,
    actualAmount, "", "", ""
  ]);

  recalculateAllFIFO(sheet);
  SpreadsheetApp.flush();
  return { success: true };
}

function updateTransaction(id, data) {
  var sheet = SpreadsheetApp.getActiveSpreadsheet().getSheetByName("交易紀錄");
  if (!sheet) return { success: false, msg: "找不到『交易紀錄』工作表" };

  var values = sheet.getDataRange().getValues();
  var rawCode = data.stockCode ? data.stockCode.toString().trim() : "";
  var codeStr = (rawCode && !rawCode.startsWith("'")) ? "'" + rawCode : rawCode;

  for (var i = 1; i < values.length; i++) {
    if (values[i][0] == id) {
      var actualAmount = calculateActual(data);
      sheet.getRange(i + 1, 2, 1, 8).setValues([[
        data.date, codeStr, data.stockName, data.tradeType,
        Number(data.qty) || 0, Number(data.price) || 0, Number(data.fee) || 0, actualAmount
      ]]);
      recalculateAllFIFO(sheet);
      SpreadsheetApp.flush();
      return { success: true };
    }
  }
  return { success: false, msg: "找不到該筆紀錄" };
}

function deleteTransaction(id) {
  var sheet = SpreadsheetApp.getActiveSpreadsheet().getSheetByName("交易紀錄");
  if (!sheet) return { success: false, msg: "找不到『交易紀錄』工作表" };

  var values = sheet.getDataRange().getValues();
  for (var i = 1; i < values.length; i++) {
    if (values[i][0] == id) {
      sheet.deleteRow(i + 1);
      recalculateAllFIFO(sheet);
      SpreadsheetApp.flush();
      return { success: true };
    }
  }
  return { success: false, msg: "找不到該筆紀錄" };
}

function calculateActual(data) {
  var qty = Number(data.qty) || 0;
  var price = Number(data.price) || 0;
  var fee = Number(data.fee) || 0;
  if (data.tradeType === "買入") return -(qty * price + fee);
  if (data.tradeType === "賣出") return (qty * price) - fee;
  return fee; // 配息
}

function normalizeDateStr(val) {
  if (!val) return "";
  if (Object.prototype.toString.call(val) === "[object Date]" && !isNaN(val.getTime())) {
    return Utilities.formatDate(val, Session.getScriptTimeZone(), "yyyy-MM-dd");
  }
  var s = val.toString().trim().split('T')[0].replace(/\//g, '-');
  var parts = s.split('-');
  if (parts.length === 3) {
    var y = parts[0];
    var m = parts[1].length === 1 ? '0' + parts[1] : parts[1];
    var d = parts[2].length === 1 ? '0' + parts[2] : parts[2];
    return y + '-' + m + '-' + d;
  }
  return s;
}

function getHistoryData() {
  var sheet = SpreadsheetApp.getActiveSpreadsheet().getSheetByName("交易紀錄");
  if (!sheet) return [];
  var rawValues = sheet.getDataRange().getValues();
  var displayValues = sheet.getDataRange().getDisplayValues();
  var history = [];

  for (var i = rawValues.length - 1; i >= 1; i--) {
    var row = rawValues[i];
    var disp = displayValues[i];
    history.push({
      id: disp[0],
      date: normalizeDateStr(row[1] || disp[1]),
      code: disp[2].toString().trim(),
      name: disp[3],
      type: disp[4],
      qty: Number(row[5]) || 0,
      price: Number(row[6]) || 0,
      fee: Number(row[7]) || 0,
      actual: Number(row[8]) || 0,
      realized: (row[9] === "" || row[9] === null || row[9] === undefined) ? null : Number(row[9])
    });
  }
  return history;
}

// =========================================================
// 雲端設定資料庫（系統設定：儲存卡片排序）
// =========================================================

function getOrCreateSettingsSheet() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var sheet = ss.getSheetByName("系統設定");
  if (!sheet) {
    sheet = ss.insertSheet("系統設定");
  }
  return sheet;
}

function saveSettingToCloud(key, obj) {
  try {
    var sheet = getOrCreateSettingsSheet();
    var lastRow = sheet.getLastRow();
    var payload = JSON.stringify(obj);

    if (lastRow > 0) {
      var keys = sheet.getRange(1, 1, lastRow, 1).getValues();
      for (var i = 0; i < keys.length; i++) {
        if (keys[i][0] === key) {
          sheet.getRange(i + 1, 2).setValue(payload);
          SpreadsheetApp.flush();
          return { success: true };
        }
      }
    }
    sheet.getRange(lastRow + 1, 1, 1, 2).setValues([[key, payload]]);
    SpreadsheetApp.flush();
    return { success: true };
  } catch (e) {
    return { success: false, msg: e.toString() };
  }
}

function getSettingFromCloud(key, defaultValue) {
  try {
    var ss = SpreadsheetApp.getActiveSpreadsheet();
    var sheet = ss.getSheetByName("系統設定");
    if (!sheet) return defaultValue;
    var lastRow = sheet.getLastRow();
    if (lastRow === 0) return defaultValue;
    var rows = sheet.getRange(1, 1, lastRow, 2).getValues();
    for (var i = 0; i < rows.length; i++) {
      if (rows[i][0] === key && rows[i][1]) {
        return JSON.parse(rows[i][1]);
      }
    }
    return defaultValue;
  } catch (e) {
    return defaultValue;
  }
}

function saveCardOrderToCloud(orderArray) {
  return saveSettingToCloud("CardOrder", orderArray || []);
}

function getStockOrderFromCloud() {
  return getSettingFromCloud("CardOrder", []);
}

// =========================================================
// 期貨筆記雲端工作表（獨立『期貨筆記』工作表，每筆實體存雲端）
// 欄位：A 紀錄ID | B 年 | C 月份 | D 盈虧金額 | E 出入金 | F 更新時間
// =========================================================

function parseSafeAmount(val) {
  if (val === "" || val === null || val === undefined) return 0;
  if (Object.prototype.toString.call(val) === "[object Date]") return 0;
  var n = Number(val);
  if (isNaN(n) || Math.abs(n) >= 1e10) return 0;
  return n;
}

function getOrCreateFuturesSheet() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var sheet = ss.getSheetByName("期貨筆記");
  if (!sheet) {
    sheet = ss.insertSheet("期貨筆記");
    sheet.getRange(1, 1, 1, 6).setValues([["紀錄ID", "年", "月份", "盈虧金額", "出入金", "更新時間"]]);
    sheet.setFrozenRows(1);

    var legacy = getSettingFromCloud("FuturesMemo", null);
    if (legacy && Array.isArray(legacy) && legacy.length > 0) {
      var nowStr = Utilities.formatDate(new Date(), Session.getScriptTimeZone(), "yyyy-MM-dd HH:mm:ss");
      var migratedRows = legacy.map(function(item, idx) {
        return [
          "FM-" + Utilities.formatDate(new Date(), Session.getScriptTimeZone(), "yyyyMMddHHmmss") + "-" + idx,
          Number(item.year) || new Date().getFullYear(),
          Number(item.month) || 1,
          parseSafeAmount(item.amount),
          parseSafeAmount(item.transfer),
          nowStr
        ];
      });
      sheet.getRange(2, 1, migratedRows.length, 6).setValues(migratedRows);
      sheet.getRange(2, 4, migratedRows.length, 2).setNumberFormat("0");
    }
    SpreadsheetApp.flush();
  } else if (sheet.getLastRow() === 0) {
    sheet.getRange(1, 1, 1, 6).setValues([["紀錄ID", "年", "月份", "盈虧金額", "出入金", "更新時間"]]);
    sheet.setFrozenRows(1);
    SpreadsheetApp.flush();
  } else {
    var lastRow = sheet.getLastRow();
    var col5Header = sheet.getRange(1, 5).getValue().toString().trim();
    if (col5Header === "更新時間") {
      if (lastRow > 1) {
        var oldTimes = sheet.getRange(2, 5, lastRow - 1, 1).getValues();
        sheet.getRange(2, 6, lastRow - 1, 1).setValues(oldTimes);
        var zeros = oldTimes.map(function() { return [0]; });
        var col5Range = sheet.getRange(2, 5, lastRow - 1, 1);
        col5Range.setNumberFormat("0");
        col5Range.setValues(zeros);
      }
      sheet.getRange(1, 5, 1, 2).setValues([["出入金", "更新時間"]]);
      SpreadsheetApp.flush();
    } else if (lastRow > 1) {
      // 自動修復先前因日期格式殘留而被轉成 Date(1899/12/30) 的出入金儲存格
      var col5Range2 = sheet.getRange(2, 5, lastRow - 1, 1);
      var col5Vals = col5Range2.getValues();
      var needsRepair = false;
      for (var r = 0; r < col5Vals.length; r++) {
        var cellVal = col5Vals[r][0];
        if (Object.prototype.toString.call(cellVal) === "[object Date]" || (typeof cellVal === "number" && Math.abs(cellVal) >= 1e10)) {
          col5Vals[r][0] = 0;
          needsRepair = true;
        }
      }
      if (needsRepair) {
        col5Range2.setNumberFormat("0");
        col5Range2.setValues(col5Vals);
        SpreadsheetApp.flush();
      }
    }
  }
  return sheet;
}

function getFuturesMemoFromCloud() {
  try {
    var sheet = getOrCreateFuturesSheet();
    var lastRow = sheet.getLastRow();
    if (lastRow <= 1) return { success: true, rows: [] };

    var values = sheet.getRange(2, 1, lastRow - 1, 5).getValues();
    var rows = [];
    for (var i = 0; i < values.length; i++) {
      var id = values[i][0] ? values[i][0].toString().trim() : "";
      var year = Number(values[i][1]) || 0;
      var month = Number(values[i][2]) || 0;
      var amount = parseSafeAmount(values[i][3]);
      var transfer = parseSafeAmount(values[i][4]);
      if (!id && year === 0 && month === 0 && amount === 0 && transfer === 0) continue;
      rows.push({
        id: id || ("FM-ROW-" + (i + 2)),
        year: year || new Date().getFullYear(),
        month: month || 1,
        amount: amount,
        transfer: transfer
      });
    }
    return { success: true, rows: rows };
  } catch (e) {
    return { success: false, msg: e.toString(), rows: [] };
  }
}

function addFuturesMemoToCloud(item) {
  try {
    var sheet = getOrCreateFuturesSheet();
    var tz = Session.getScriptTimeZone();
    var now = new Date();
    var id = "FM-" + Utilities.formatDate(now, tz, "yyyyMMddHHmmss") + "-" + Math.floor(Math.random() * 1000);
    var nowStr = Utilities.formatDate(now, tz, "yyyy-MM-dd HH:mm:ss");

    sheet.appendRow([
      id,
      Number(item.year) || now.getFullYear(),
      Number(item.month) || (now.getMonth() + 1),
      parseSafeAmount(item.amount),
      parseSafeAmount(item.transfer),
      nowStr
    ]);
    var newRow = sheet.getLastRow();
    sheet.getRange(newRow, 4, 1, 2).setNumberFormat("0");
    SpreadsheetApp.flush();
    return getFuturesMemoFromCloud();
  } catch (e) {
    return { success: false, msg: e.toString(), rows: [] };
  }
}

function updateFuturesMemoInCloud(id, item) {
  try {
    var sheet = getOrCreateFuturesSheet();
    var lastRow = sheet.getLastRow();
    if (lastRow <= 1) return { success: false, msg: "找不到紀錄", rows: [] };

    var nowStr = Utilities.formatDate(new Date(), Session.getScriptTimeZone(), "yyyy-MM-dd HH:mm:ss");
    var ids = sheet.getRange(2, 1, lastRow - 1, 1).getValues();
    for (var i = 0; i < ids.length; i++) {
      if (ids[i][0].toString().trim() === id.toString().trim()) {
        var targetRange = sheet.getRange(i + 2, 2, 1, 5);
        sheet.getRange(i + 2, 4, 1, 2).setNumberFormat("0");
        targetRange.setValues([[
          Number(item.year) || new Date().getFullYear(),
          Number(item.month) || 1,
          parseSafeAmount(item.amount),
          parseSafeAmount(item.transfer),
          nowStr
        ]]);
        SpreadsheetApp.flush();
        return getFuturesMemoFromCloud();
      }
    }
    return { success: false, msg: "找不到該筆期貨紀錄", rows: [] };
  } catch (e) {
    return { success: false, msg: e.toString(), rows: [] };
  }
}

function deleteFuturesMemoFromCloud(id) {
  try {
    var sheet = getOrCreateFuturesSheet();
    var lastRow = sheet.getLastRow();
    if (lastRow <= 1) return { success: false, msg: "找不到紀錄", rows: [] };

    var ids = sheet.getRange(2, 1, lastRow - 1, 1).getValues();
    for (var i = 0; i < ids.length; i++) {
      if (ids[i][0].toString().trim() === id.toString().trim()) {
        sheet.deleteRow(i + 2);
        SpreadsheetApp.flush();
        return getFuturesMemoFromCloud();
      }
    }
    return { success: false, msg: "找不到該筆期貨紀錄", rows: [] };
  } catch (e) {
    return { success: false, msg: e.toString(), rows: [] };
  }
}

function saveFuturesMemoToCloud(memoArray) {
  try {
    var sheet = getOrCreateFuturesSheet();
    var lastRow = sheet.getLastRow();
    if (lastRow > 1) {
      sheet.getRange(2, 1, lastRow - 1, 6).clearContent();
    }
    if (memoArray && memoArray.length > 0) {
      var tz = Session.getScriptTimeZone();
      var now = new Date();
      var nowStr = Utilities.formatDate(now, tz, "yyyy-MM-dd HH:mm:ss");
      var rowsToWrite = memoArray.map(function(item, idx) {
        return [
          item.id || ("FM-" + Utilities.formatDate(now, tz, "yyyyMMddHHmmss") + "-" + idx),
          Number(item.year) || now.getFullYear(),
          Number(item.month) || 1,
          parseSafeAmount(item.amount),
          parseSafeAmount(item.transfer),
          nowStr
        ];
      });
      sheet.getRange(2, 4, rowsToWrite.length, 2).setNumberFormat("0");
      sheet.getRange(2, 1, rowsToWrite.length, 6).setValues(rowsToWrite);
    }
    SpreadsheetApp.flush();
    return getFuturesMemoFromCloud();
  } catch (e) {
    return { success: false, msg: e.toString(), rows: [] };
  }
}

// =========================================================
// 儀表板核心計算（全盤損益總覽 + 持股卡片 + 全期間累計資產與損益）
// =========================================================

function buildAllCumulativeMonths(txRows) {
  var tz = Session.getScriptTimeZone();
  var now = new Date();
  var endY = Number(Utilities.formatDate(now, tz, "yyyy"));
  var endM = Number(Utilities.formatDate(now, tz, "MM"));
  var endYm = Utilities.formatDate(now, tz, "yyyy-MM");

  var minYm = endYm;
  for (var i = 0; i < txRows.length; i++) {
    var ym = txRows[i].ym;
    if (ym && /^\d{4}-\d{2}$/.test(ym) && ym < minYm) {
      minYm = ym;
    }
  }

  var startParts = minYm.split('-');
  var startY = Number(startParts[0]);
  var startM = Number(startParts[1]);
  var crossYear = (startY !== endY);

  var months = [];
  var y = startY;
  var m = startM;
  var guard = 0;

  while ((y < endY || (y === endY && m <= endM)) && guard < 120) {
    var mmStr = m < 10 ? ('0' + m) : ('' + m);
    var ymStr = y + '-' + mmStr;
    var label = crossYear ? (String(y).slice(2) + '/' + mmStr) : (m + '月');
    months.push({ ym: ymStr, label: label });
    m++;
    if (m > 12) { m = 1; y++; }
    guard++;
  }

  return months;
}

function computeMonthlyCumulativeSeries(txRows, quotesMap, monthlyHistoryMap) {
  var months = buildAllCumulativeMonths(txRows);
  if (months.length === 0) return [];
  var latestYm = months[months.length - 1].ym;
  var series = [];

  for (var mIdx = 0; mIdx < months.length; mIdx++) {
    var m = months[mIdx];
    var sub = [];
    for (var i = 0; i < txRows.length; i++) {
      if (txRows[i].ym && txRows[i].ym <= m.ym) {
        sub.push({
          code: txRows[i].code,
          type: txRows[i].type,
          qty: txRows[i].qty,
          price: txRows[i].price,
          fee: txRows[i].fee,
          actual: txRows[i].actual,
          remain: txRows[i].type === "買入" ? txRows[i].qty : 0,
          realized: 0
        });
      }
    }

    for (var s = 0; s < sub.length; s++) {
      if (sub[s].type === "賣出") {
        var code = sub[s].code;
        var remSell = sub[s].qty;
        var buyCost = 0;
        for (var b = 0; b < s; b++) {
          if (remSell <= 0) break;
          if (sub[b].code === code && sub[b].type === "買入" && sub[b].remain > 0) {
            var avail = sub[b].remain;
            if (avail >= remSell) {
              buyCost += remSell * sub[b].price;
              sub[b].remain = avail - remSell;
              remSell = 0;
            } else {
              buyCost += avail * sub[b].price;
              sub[b].remain = 0;
              remSell -= avail;
            }
          }
        }
        sub[s].realized = ((sub[s].qty * sub[s].price) - sub[s].fee) - buyCost;
      }
    }

    var remainCost = 0;
    var marketValue = 0;
    var realized = 0;
    var dividends = 0;

    for (var k = 0; k < sub.length; k++) {
      var r = sub[k];
      if (r.type === "買入" && r.remain > 0) {
        remainCost += r.remain * r.price;
        var refPrice = r.price;
        if (m.ym === latestYm && quotesMap[r.code] && quotesMap[r.code].price > 0) {
          refPrice = quotesMap[r.code].price;
        } else if (monthlyHistoryMap[r.code] && monthlyHistoryMap[r.code][m.ym] > 0) {
          refPrice = monthlyHistoryMap[r.code][m.ym];
        } else if (quotesMap[r.code] && quotesMap[r.code].price > 0) {
          refPrice = quotesMap[r.code].price;
        }
        marketValue += r.remain * refPrice;
      } else if (r.type === "賣出") {
        realized += r.realized;
      } else if (r.type === "配息") {
        dividends += r.actual;
      }
    }

    var unrealized = marketValue - remainCost;
    var totalPnL = unrealized + realized + dividends;

    series.push({
      ym: m.ym,
      label: m.label,
      marketValue: Math.round(marketValue),
      remainCost: Math.round(remainCost),
      unrealized: Math.round(unrealized),
      realized: Math.round(realized),
      dividends: Math.round(dividends),
      cumulativeNetProfit: Math.round(realized + dividends),
      totalPnL: Math.round(totalPnL)
    });
  }

  return series;
}

function getDashboardData() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var sheet = ss.getSheetByName("交易紀錄");
  if (!sheet) return { success: false, msg: "找不到『交易紀錄』工作表" };

  var values = sheet.getDataRange().getValues();
  if (values.length <= 1) {
    return { success: true, empty: true };
  }

  var headers = values[0];
  var colDate = headers.indexOf("交易日期");
  if (colDate === -1) colDate = headers.indexOf("日期");
  if (colDate === -1) colDate = 1;

  var colCode = headers.indexOf("股票代號");
  var colName = headers.indexOf("股票名稱");
  var colType = headers.indexOf("交易型態");
  var colQty = headers.indexOf("成交股數");
  var colPrice = headers.indexOf("成交單價");
  var colFee = headers.indexOf("手續費及稅");
  var colActual = headers.indexOf("實際收付總額");
  var colRealized = headers.indexOf("已實現損益");
  var colRemain = headers.indexOf("剩餘可賣股數");

  var totalInvested = 0, realizedPnL = 0, totalDividends = 0;
  var holdings = {};
  var allCodesMap = {};
  var txRows = [];

  for (var i = 1; i < values.length; i++) {
    var row = values[i];
    var type = row[colType];
    var code = row[colCode] ? row[colCode].toString().trim() : "";
    if (!code && !type) continue;

    var qty = Number(row[colQty]) || 0;
    var price = Number(row[colPrice]) || 0;
    var fee = Number(row[colFee]) || 0;
    var actual = Number(row[colActual]) || 0;
    var dateStr = normalizeDateStr(row[colDate]);

    if (code) allCodesMap[code] = true;
    txRows.push({
      ym: dateStr ? dateStr.slice(0, 7) : "",
      code: code,
      type: type,
      qty: qty,
      price: price,
      fee: fee,
      actual: actual
    });

    if (type === "買入") {
      totalInvested += (qty * price + fee);
      var remain = Number(row[colRemain]) || 0;
      if (remain > 0) {
        if (!holdings[code]) holdings[code] = { qty: 0, cost: 0, name: row[colName] };
        holdings[code].qty += remain;
        holdings[code].cost += (remain * price);
        if (row[colName]) holdings[code].name = row[colName];
      }
    } else if (type === "賣出") {
      realizedPnL += (Number(row[colRealized]) || 0);
    } else if (type === "配息") {
      totalDividends += actual;
    }
  }

  var holdingCodes = Object.keys(holdings);
  var allCodes = Object.keys(allCodesMap);

  var quotesMap = getMultipleStockQuotes(allCodes);
  var monthlyHistoryMap = fetchMonthlyCloseHistory(allCodes, quotesMap);

  var cumulativeNetProfit = realizedPnL + totalDividends;
  var totalMarketValue = 0, totalBuyCostOfRemaining = 0;
  var holdingsList = [];

  for (var j = 0; j < holdingCodes.length; j++) {
    var hCode = holdingCodes[j];
    var h = holdings[hCode];
    if (h.qty > 0) {
      totalBuyCostOfRemaining += h.cost;
      var stockInfo = quotesMap[hCode] || { price: 0, changeAmount: 0, changePercent: 0, name: h.name };

      var currentMarketValue = h.qty * stockInfo.price;
      totalMarketValue += currentMarketValue;
      var avgCost = h.cost / h.qty;

      var indUnrealizedPnL = currentMarketValue - h.cost;
      var indUnrealizedRoi = h.cost > 0 ? (indUnrealizedPnL / h.cost) * 100 : 0;

      holdingsList.push({
        code: hCode,
        name: h.name || stockInfo.name,
        qty: h.qty,
        price: stockInfo.price,
        changeAmount: stockInfo.changeAmount,
        changePercent: stockInfo.changePercent,
        avgCost: avgCost,
        marketValue: currentMarketValue,
        unrealizedPnL: indUnrealizedPnL,
        unrealizedRoi: indUnrealizedRoi
      });
    }
  }

  var savedOrder = getStockOrderFromCloud();
  holdingsList.sort(function(a, b) {
    var indexA = savedOrder.indexOf(a.code);
    var indexB = savedOrder.indexOf(b.code);
    if (indexA === -1) indexA = 999;
    if (indexB === -1) indexB = 999;
    return indexA - indexB;
  });

  var unrealizedPnL = totalMarketValue - totalBuyCostOfRemaining;
  var unrealizedRoi = totalBuyCostOfRemaining > 0 ? (unrealizedPnL / totalBuyCostOfRemaining) * 100 : 0;
  var realizedCost = totalInvested - totalBuyCostOfRemaining;
  var realizedRoi = realizedCost > 0 ? (realizedPnL / realizedCost) * 100 : 0;
  var totalPnL = unrealizedPnL + cumulativeNetProfit;
  var totalRoi = totalInvested > 0 ? (totalPnL / totalInvested) * 100 : 0;

  var monthlySeries = computeMonthlyCumulativeSeries(txRows, quotesMap, monthlyHistoryMap);

  return {
    success: true,
    empty: false,
    totalMarketValue: Math.round(totalMarketValue),
    totalBuyCostOfRemaining: Math.round(totalBuyCostOfRemaining),
    totalInvested: Math.round(totalInvested),
    unrealizedPnL: Math.round(unrealizedPnL),
    unrealizedRoi: unrealizedRoi.toFixed(2),
    realizedPnL: Math.round(realizedPnL),
    realizedRoi: realizedRoi.toFixed(2),
    totalDividends: Math.round(totalDividends),
    cumulativeNetProfit: Math.round(cumulativeNetProfit),
    totalRoi: totalRoi.toFixed(2),
    holdingsList: holdingsList,
    monthlySeries: monthlySeries
  };
}

// =========================================================
// PWA JSON API（doPost + Token 驗證 + 白名單 dispatch）
// 前端（GitHub Pages PWA 的 api.js）以 POST 傳入
// { token, action, args }，args 為參數陣列，依序展開傳入函式。
// =========================================================

var API_ACTIONS = {
  // 讀取類
  getDashboardData: { fn: getDashboardData, write: false },
  getHistoryData: { fn: getHistoryData, write: false },
  getFuturesMemoFromCloud: { fn: getFuturesMemoFromCloud, write: false },
  getRealTimeStock: { fn: getRealTimeStock, write: false },
  // 寫入類（以 LockService 保護，避免併發寫入互相覆蓋）
  processTransaction: { fn: processTransaction, write: true },
  updateTransaction: { fn: updateTransaction, write: true },
  deleteTransaction: { fn: deleteTransaction, write: true },
  saveCardOrderToCloud: { fn: saveCardOrderToCloud, write: true },
  saveFuturesMemoToCloud: { fn: saveFuturesMemoToCloud, write: true },
  addFuturesMemoToCloud: { fn: addFuturesMemoToCloud, write: true },
  updateFuturesMemoInCloud: { fn: updateFuturesMemoInCloud, write: true },
  deleteFuturesMemoFromCloud: { fn: deleteFuturesMemoFromCloud, write: true }
};

function jsonApiResponse_(payload) {
  return ContentService
    .createTextOutput(JSON.stringify(payload))
    .setMimeType(ContentService.MimeType.JSON);
}

function doPost(e) {
  try {
    var body = {};
    if (e && e.postData && e.postData.contents) {
      body = JSON.parse(e.postData.contents) || {};
    }

    // Token 驗證：未設定 API_TOKEN 或不符，一律拒絕（fail closed）
    var expectedToken = PropertiesService.getScriptProperties().getProperty('API_TOKEN');
    if (!expectedToken || !body.token || body.token !== expectedToken) {
      return jsonApiResponse_({ ok: false, error: 'unauthorized' });
    }

    var entry = API_ACTIONS[body.action];
    if (!entry) {
      return jsonApiResponse_({ ok: false, error: 'unknown action' });
    }

    var args = Array.isArray(body.args) ? body.args : [];
    var result;

    if (entry.write) {
      var lock = LockService.getScriptLock();
      if (!lock.tryLock(30000)) {
        return jsonApiResponse_({ ok: false, error: '系統忙碌中，請稍後再試' });
      }
      try {
        result = entry.fn.apply(null, args);
      } finally {
        lock.releaseLock();
      }
    } else {
      result = entry.fn.apply(null, args);
    }

    return jsonApiResponse_({ ok: true, result: result === undefined ? null : result });
  } catch (err) {
    // 不外洩堆疊資訊，僅回傳錯誤訊息
    return jsonApiResponse_({ ok: false, error: err && err.message ? err.message : '伺服器發生未知錯誤' });
  }
}
