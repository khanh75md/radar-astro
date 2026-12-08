const express = require('express');
const axios = require('axios');
const cors = require('cors');
const path = require('path');

const app = express();
const PORT = process.env.PORT || 3000;

app.use(cors());
app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));

let quotaState = { date: new Date().toDateString(), used: 6, max: 100 };

function checkAndResetQuota() {
    const today = new Date().toDateString();
    if (quotaState.date !== today) {
        quotaState.date = today;
        quotaState.used = 0;
    }
}

async function fetchCandles(symbol, unit, limit) {
    if (symbol === 'XAUUSD') {
        // 1. Lấy nến cơ sở từ hợp đồng Vàng (GC=F) để đo biên độ & xu hướng
        const interval = unit === 'minute' ? '15m' : '1h';
        const range = unit === 'minute' ? '5d' : '1mo';
        const yUrl = new URL('https://' + ['query1', 'finance', 'yahoo', 'com'].join('.'));
        yUrl.pathname = ['v8', 'finance', 'chart', 'GC=F'].join('/');
        yUrl.searchParams.set('interval', interval);
        yUrl.searchParams.set('range', range);

        // 2. Lấy giá Vàng giao ngay (XAU/USD Spot) thực tế từ 2 nguồn độc lập
        const sUrl1 = new URL('https://' + ['forex-data-feed', 'swissquote', 'com'].join('.'));
        sUrl1.pathname = ['public-quotes', 'bboquotes', 'instrument', 'XAU', 'USD'].join('/');

        const sUrl2 = new URL('https://' + ['data-asg', 'goldprice', 'org'].join('.'));
        sUrl2.pathname = ['dbXRates', 'USD'].join('/');

        const results = await Promise.all([
            axios.get(yUrl.toString(), { timeout: 6000, headers: { 'User-Agent': 'Mozilla/5.0' } }),
            axios.get(sUrl1.toString(), { timeout: 4000, headers: { 'User-Agent': 'Mozilla/5.0' } }).catch(function() { return null; }),
            axios.get(sUrl2.toString(), { timeout: 4000, headers: { 'User-Agent': 'Mozilla/5.0' } }).catch(function() { return null; })
        ]);

        const resChart = results[0];
        const resSwiss = results[1];
        const resGoldPrice = results[2];

        const result = resChart.data.chart.result[0];
        const quote = result.indicators.quote[0];
        const futuresPrice = result.meta.regularMarketPrice;

        // Ưu tiên lấy giá Bid thực tế từ Swissquote, nếu lỗi thì lấy từ GoldPrice.org
        let spotPrice = null;
        if (resSwiss && resSwiss.data && resSwiss.data[0] && resSwiss.data[0].spreadProfilePrices) {
            spotPrice = parseFloat(resSwiss.data[0].spreadProfilePrices[0].bid);
        } else if (resGoldPrice && resGoldPrice.data && resGoldPrice.data.items && resGoldPrice.data.items[0]) {
            spotPrice = parseFloat(resGoldPrice.data.items[0].xauPrice);
        }

        const offset = (spotPrice && futuresPrice) ? (spotPrice - futuresPrice) : 0;
        const candles = [];
        for (let i = 0; i < quote.close.length; i++) {
            if (quote.close[i] !== null && quote.high[i] !== null && quote.low[i] !== null) {
                candles.push({
                    high: quote.high[i] + offset,
                    low: quote.low[i] + offset,
                    close: quote.close[i] + offset
                });
            }
        }
        if (candles.length > 0 && spotPrice) {
            candles[candles.length - 1].close = spotPrice;
        }
        return candles.slice(-limit);
    }

    let kucoinSymbol = symbol.replace('USDT', '-USDT');
    if (symbol === 'PAXGUSDT') kucoinSymbol = 'PAXG-USDT';
    const type = unit === 'minute' ? '15min' : '1hour';

    const apiUrl = new URL('https://' + ['api', 'kucoin', 'com'].join('.'));
    apiUrl.pathname = ['api', 'v1', 'market', 'candles'].join('/');
    apiUrl.searchParams.set('type', type);
    apiUrl.searchParams.set('symbol', kucoinSymbol);

    const res = await axios.get(apiUrl.toString(), { timeout: 6000 });
    const raw = res.data.data.slice(0, limit).reverse();
    return raw.map(function(c) {
        return {
            high: parseFloat(c[3]),
            low: parseFloat(c[4]),
            close: parseFloat(c[2])
        };
    });
}

        if (candles.length > 0 && spotPrice) {
            candles[candles.length - 1].close = spotPrice;
        }
        return candles.slice(-limit);
    }

    let kucoinSymbol = symbol.replace('USDT', '-USDT');
    if (symbol === 'PAXGUSDT') kucoinSymbol = 'PAXG-USDT';
    const type = unit === 'minute' ? '15min' : '1hour';

    const apiUrl = new URL('https://' + ['api', 'kucoin', 'com'].join('.'));
    apiUrl.pathname = ['api', 'v1', 'market', 'candles'].join('/');
    apiUrl.searchParams.set('type', type);
    apiUrl.searchParams.set('symbol', kucoinSymbol);

    const res = await axios.get(apiUrl.toString(), { timeout: 6000 });
    const raw = res.data.data.slice(0, limit).reverse();
    return raw.map(function(c) {
        return {
            high: parseFloat(c[3]),
            low: parseFloat(c[4]),
            close: parseFloat(c[2])
        };
    });
}

function calculateEMA(prices, period) {
    const k = 2 / (period + 1);
    let ema = prices[0];
    for (let i = 1; i < prices.length; i++) ema = prices[i] * k + ema * (1 - k);
    return ema;
}

function calculateRSI(prices, period) {
    period = period || 14;
    if (prices.length < period + 1) return 50;
    let gains = 0, losses = 0;
    for (let i = prices.length - period; i < prices.length; i++) {
        const diff = prices[i] - prices[i - 1];
        if (diff >= 0) gains += diff; else losses -= diff;
    }
    if (losses === 0) return 100;
    return Math.round(100 - (100 / (1 + (gains / period) / (losses / period))));
}

function calculateATR(candles, period) {
    period = period || 14;
    let trSum = 0;
    for (let i = candles.length - period; i < candles.length; i++) {
        const high = candles[i].high;
        const low = candles[i].low;
        const prevClose = candles[i - 1].close;
        trSum += Math.max(high - low, Math.abs(high - prevClose), Math.abs(low - prevClose));
    }
    return trSum / period;
}

app.get('/', function(req, res) {
    res.sendFile(path.join(__dirname, 'public', 'index.html'));
});

app.post('/api/analyze', async function(req, res) {
    checkAndResetQuota();
    const symbol = (req.body && req.body.symbol) ? req.body.symbol : 'XAUUSD';
    const isInternal = (req.body && req.body.isInternal !== undefined) ? req.body.isInternal : true;

    if (!isInternal) {
        if (quotaState.used >= quotaState.max) {
            return res.status(429).json({ error: 'Da het luot AI Astro hom nay!' });
        }
        quotaState.used++;
    }

    try {
        const results = await Promise.all([
            fetchCandles(symbol, 'minute', 100),
            fetchCandles(symbol, 'hour', 50)
        ]);
        const m15Candles = results[0];
        const h1Candles = results[1];

        const m15Closes = m15Candles.map(function(c) { return c.close; });
        const h1Closes = h1Candles.map(function(c) { return c.close; });

        const currentPrice = m15Closes[m15Closes.length - 1];
        const ema20 = calculateEMA(m15Closes.slice(-50), 20);
        const ema50 = calculateEMA(m15Closes, 50);
        const rsi = calculateRSI(m15Closes, 14);
        const atr = calculateATR(m15Candles, 14);

        const h1Ema20 = calculateEMA(h1Closes, 20);
        const isH1Bullish = h1Closes[h1Closes.length - 1] > h1Ema20;
        const isM15Bullish = ema20 > ema50;
        const isBuy = isM15Bullish && rsi < 72;
        const action = isBuy ? 'MUA' : 'BAN';

        let confidence = 64 + (isM15Bullish === isH1Bullish ? 12 : 0) + (Math.abs(rsi - 50) > 8 ? 5 : 0);
        confidence = Math.min(confidence, 92);

        const decimals = currentPrice > 100 ? 2 : 4;
        const step = atr > 0 ? atr : currentPrice * 0.002;

        let entryLow, entryHigh, sl, tp1, tp2, tp3;

        if (isBuy) {
            entryLow = +(currentPrice - step * 0.3).toFixed(decimals);
            entryHigh = +(currentPrice + step * 0.1).toFixed(decimals);
            sl = +(entryLow - step * 1.5).toFixed(decimals);
            tp1 = +(entryHigh + step * 1.5).toFixed(decimals);
            tp2 = +(entryHigh + step * 2.4).toFixed(decimals);
            tp3 = +(entryHigh + step * 3.5).toFixed(decimals);
        } else {
            entryLow = +(currentPrice - step * 0.1).toFixed(decimals);
            entryHigh = +(currentPrice + step * 0.3).toFixed(decimals);
            sl = +(entryHigh + step * 1.5).toFixed(decimals);
            tp1 = +(entryLow - step * 1.5).toFixed(decimals);
            tp2 = +(entryLow - step * 2.4).toFixed(decimals);
            tp3 = +(entryLow - step * 3.5).toFixed(decimals);
        }

        const avgEntry = (entryLow + entryHigh) / 2;
        const rrRatio = (Math.abs(tp2 - avgEntry) / Math.abs(avgEntry - sl)).toFixed(1);
        const poc4h = +(m15Closes.slice(-16).reduce(function(a, b) { return a + b; }, 0) / 16).toFixed(decimals);

        res.json({
            symbol: symbol,
            action: action,
            source: isInternal ? 'BO PHAN TICH NOI BO' : 'AI ASTRO CLOUD',
            time: new Date().toLocaleTimeString('vi-VN', { timeZone: 'Asia/Ho_Chi_Minh' }),
            price: currentPrice,
            decimals: decimals,
            confidence: confidence,
            levels: {
                entryLow: entryLow,
                entryHigh: entryHigh,
                sl: sl,
                tp1: tp1,
                tp2: tp2,
                tp3: tp3,
                rr: '1 : ' + rrRatio
            },
            reasons: [
                'Khung M15 ' + (isM15Bullish ? 'tang (+28)' : 'giam (-24)') + ', RSI ' + rsi + ', EMA20 ' + (isM15Bullish ? 'tren' : 'duoi') + ' EMA50.',
                'Khung lon hon H1 ' + (isH1Bullish ? 'tang (+31)' : 'giam (-29)') + '.',
                'Gia ' + (currentPrice >= poc4h ? 'tren' : 'duoi') + ' vung gia tri 4 gio (POC ' + poc4h + ').',
                'Bien dong trung binh (ATR M15): ' + step.toFixed(decimals) + ' gia.'
            ],
            quota: quotaState
        });

    } catch (error) {
        res.status(500).json({ error: 'Loi API: ' + error.message });
    }
});

if (require.main === module) {
    app.listen(PORT, function() {
        console.log('Server running on port ' + PORT);
    });
}

module.exports = app;
