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

// Xác định phiên giao dịch hiện tại theo giờ Việt Nam (GMT+7)
function getTradingSessionVN() {
    const nowVN = new Date(new Date().toLocaleString('en-US', { timeZone: 'Asia/Ho_Chi_Minh' }));
    const hour = nowVN.getHours();
    const minute = nowVN.getMinutes();
    const timeVal = hour + minute / 60;

    if (timeVal >= 4 && timeVal < 6.5) {
        return { name: 'GIAO PHIÊN (04:00 - 06:30)', note: 'Cảnh báo: Spread sàn XM giãn rộng, hạn chế vào lệnh mới.' };
    } else if (timeVal >= 6.5 && timeVal < 14) {
        return { name: 'PHIÊN Á (06:30 - 14:00)', note: 'Biên độ hẹp, ưu tiên đánh hồi hỗ trợ/kháng cự, chốt nhanh TP1.' };
    } else if (timeVal >= 14 && timeVal < 19.5) {
        return { name: 'PHIÊN ÂU (14:00 - 19:30)', note: 'Thanh khoản tốt, xu hướng mượt, lý tưởng cho Scalping M15.' };
    } else if (timeVal >= 19.5 && timeVal <= 23.5) {
        return { name: 'PHIÊN MỸ (19:30 - 23:30)', note: 'Sóng cực mạnh, dễ quét râu nến, tuyệt đối tuân thủ SL.' };
    } else {
        return { name: 'CUỐI PHIÊN MỸ (23:30 - 04:00)', note: 'Thanh khoản giảm dần, ưu tiên chốt lời các lệnh đang chạy.' };
    }
}

// Lấy dữ liệu đa khung thời gian (M5, M15, H1, H4)
async function fetchCandles(symbol, timeframe, limit) {
    if (symbol === 'XAUUSD') {
        let interval = '15m';
        let range = '5d';
        if (timeframe === 'M5') { interval = '5m'; range = '2d'; }
        else if (timeframe === 'M15') { interval = '15m'; range = '5d'; }
        else if (timeframe === 'H1') { interval = '1h'; range = '1mo'; }
        else if (timeframe === 'H4') { interval = '1h'; range = '2mo'; }

        const yUrl = new URL('https://' + ['query1', 'finance', 'yahoo', 'com'].join('.'));
        yUrl.pathname = ['v8', 'finance', 'chart', 'GC=F'].join('/');
        yUrl.searchParams.set('interval', interval);
        yUrl.searchParams.set('range', range);
        yUrl.searchParams.set('_t', Date.now());

        const sUrl = new URL('https://' + ['forex-data-feed', 'swissquote', 'com'].join('.'));
        sUrl.pathname = ['public-quotes', 'bboquotes', 'instrument', 'XAU', 'USD'].join('/');
        sUrl.searchParams.set('_t', Date.now());

        const noCacheHeaders = {
            'User-Agent': 'Mozilla/5.0',
            'Cache-Control': 'no-cache, no-store, must-revalidate',
            'Pragma': 'no-cache'
        };

        const results = await Promise.all([
            axios.get(yUrl.toString(), { timeout: 6000, headers: noCacheHeaders }),
            axios.get(sUrl.toString(), { timeout: 5000, headers: noCacheHeaders }).catch(function() { return null; })
        ]);

        const resChart = results[0];
        const resSwiss = results[1];
        const result = resChart.data.chart.result[0];
        const quote = result.indicators.quote[0];
        const futuresPrice = result.meta.regularMarketPrice;

        let xmBidPrice = null;
        if (resSwiss && resSwiss.data && Array.isArray(resSwiss.data)) {
            for (let k = 0; k < resSwiss.data.length; k++) {
                const item = resSwiss.data[k];
                if (item && item.spreadProfilePrices && item.spreadProfilePrices.length > 0) {
                    xmBidPrice = parseFloat(item.spreadProfilePrices[0].bid);
                    break;
                }
            }
        }

        const offset = (xmBidPrice && futuresPrice) ? (xmBidPrice - futuresPrice) : 0;
        let candles = [];
        for (let i = 0; i < quote.close.length; i++) {
            if (quote.close[i] !== null && quote.high[i] !== null && quote.low[i] !== null) {
                candles.push({
                    high: quote.high[i] + offset,
                    low: quote.low[i] + offset,
                    close: quote.close[i] + offset
                });
            }
        }

        // Gộp 4 nến H1 thành 1 nến H4
        if (timeframe === 'H4') {
            const h4Candles = [];
            for (let j = 0; j < candles.length; j += 4) {
                const chunk = candles.slice(j, j + 4);
                if (chunk.length > 0) {
                    h4Candles.push({
                        high: Math.max.apply(null, chunk.map(function(c) { return c.high; })),
                        low: Math.min.apply(null, chunk.map(function(c) { return c.low; })),
                        close: chunk[chunk.length - 1].close
                    });
                }
            }
            candles = h4Candles;
        }

        if (candles.length > 0 && xmBidPrice) {
            candles[candles.length - 1].close = xmBidPrice;
        }
        return candles.slice(-limit);
    }

    let kucoinSymbol = symbol.replace('USDT', '-USDT');
    if (symbol === 'PAXGUSDT') kucoinSymbol = 'PAXG-USDT';
    let type = '15min';
    if (timeframe === 'M5') type = '5min';
    else if (timeframe === 'H1') type = '1hour';
    else if (timeframe === 'H4') type = '4hour';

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

// Tính chỉ báo ADX (14) đo sức mạnh xu hướng chống Sideway
function calculateADX(candles, period) {
    period = period || 14;
    if (candles.length < period * 2) return 25;
    let plusDMSum = 0, minusDMSum = 0, trSum = 0;
    for (let i = candles.length - period; i < candles.length; i++) {
        const upMove = candles[i].high - candles[i - 1].high;
        const downMove = candles[i - 1].low - candles[i].low;
        const plusDM = (upMove > downMove && upMove > 0) ? upMove : 0;
        const minusDM = (downMove > upMove && downMove > 0) ? downMove : 0;
        const tr = Math.max(
            candles[i].high - candles[i].low,
            Math.abs(candles[i].high - candles[i - 1].close),
            Math.abs(candles[i].low - candles[i - 1].close)
        );
        plusDMSum += plusDM;
        minusDMSum += minusDM;
        trSum += tr;
    }
    if (trSum === 0) return 20;
    const plusDI = (plusDMSum / trSum) * 100;
    const minusDI = (minusDMSum / trSum) * 100;
    const dx = (Math.abs(plusDI - minusDI) / (plusDI + minusDI || 1)) * 100;
    return Math.round(dx);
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
            return res.status(429).json({ error: 'Đã hết lượt AI Astro hôm nay!' });
        }
        quotaState.used++;
    }

    try {
        // Quét đồng thời 4 khung thời gian: M5, M15, H1 và la bàn H4
        const results = await Promise.all([
            fetchCandles(symbol, 'M5', 50),
            fetchCandles(symbol, 'M15', 80),
            fetchCandles(symbol, 'H1', 50),
            fetchCandles(symbol, 'H4', 40)
        ]);

        const m5Candles = results[0];
        const m15Candles = results[1];
        const h1Candles = results[2];
        const h4Candles = results[3];

        const m5Closes = m5Candles.map(function(c) { return c.close; });
        const m15Closes = m15Candles.map(function(c) { return c.close; });
        const h1Closes = h1Candles.map(function(c) { return c.close; });
        const h4Closes = h4Candles.map(function(c) { return c.close; });

        const currentPrice = m15Closes[m15Closes.length - 1];

        // Chỉ báo từng khung
        const m5Ema20 = calculateEMA(m5Closes, 20);
        const isM5Bullish = m5Closes[m5Closes.length - 1] > m5Ema20;

        const ema20 = calculateEMA(m15Closes.slice(-50), 20);
        const ema50 = calculateEMA(m15Closes, 50);
        const rsi = calculateRSI(m15Closes, 14);
        const atrM15 = calculateATR(m15Candles, 14);
        const atrM5 = calculateATR(m5Candles, 14);
        const adx = calculateADX(m15Candles, 14);

