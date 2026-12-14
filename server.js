const express = require('express');
const axios = require('axios');
const cors = require('cors');
const path = require('path');

const app = express();
const PORT = process.env.PORT || 3000;

app.use(cors());
app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));

let quotaState = { date: new Date().toDateString(), used: 0, max: 100 };

function checkAndResetQuota() {
    const today = new Date().toDateString();
    if (quotaState.date !== today) {
        quotaState.date = today;
        quotaState.used = 0;
    }
}

function getSessionInfoVN() {
    const d = new Date(new Date().toLocaleString('en-US', { timeZone: 'Asia/Ho_Chi_Minh' }));
    const t = d.getHours() + d.getMinutes() / 60;
    if (t >= 4 && t < 6.5) {
        return {
            name: 'GIAO PHIÊN',
            atrMult: 1.2,
            tpMult: 0.9,
            note: 'GIAO PHIÊN (04:00-06:30): Spread XM giãn rộng, hạn chế vào lệnh mới.'
        };
    }
    if (t >= 6.5 && t < 14) {
        return {
            name: 'PHIÊN Á',
            atrMult: 0.9,
            tpMult: 0.85,
            note: 'PHIÊN Á (06:30-14:00): Biên độ hẹp, ưu tiên chốt nhanh TP1.'
        };
    }
    if (t >= 14 && t < 19.5) {
        return {
            name: 'PHIÊN ÂU',
            atrMult: 1.0,
            tpMult: 1.0,
            note: 'PHIÊN ÂU (14:00-19:30): Thanh khoản tốt (EUR/USD & Vàng chạy mượt).'
        };
    }
    if (t >= 19.5 && t <= 23.5) {
        return {
            name: 'PHIÊN MỸ',
            atrMult: 1.25,
            tpMult: 1.2,
            note: 'PHIÊN MỸ (19:30-23:30): Sóng cực mạnh (Vàng & Dầu biến động lớn, nới rộng SL chống quét).'
        };
    }
    return {
        name: 'CUỐI PHIÊN MỸ',
        atrMult: 0.95,
        tpMult: 0.9,
        note: 'CUỐI PHIÊN MỸ (23:30-04:00): Thanh khoản giảm dần, ưu tiên chốt lời.'
    };
}

async function fetchCandles(symbol, tf, limit) {
    const isYahooAsset = (symbol === 'XAUUSD' || symbol === 'USOIL' || symbol === 'EURUSD');

    if (isYahooAsset) {
        const iv = tf === 'M5' ? '5m' : (tf === 'M15' ? '15m' : '1h');
        const rg = tf === 'M5' ? '5d' : (tf === 'M15' ? '5d' : (tf === 'H4' ? '2mo' : '1mo'));

        let yTicker = 'GC=F';
        if (symbol === 'USOIL') yTicker = 'CL=F';
        else if (symbol === 'EURUSD') yTicker = 'EURUSD=X';

        const yUrl = new URL('https://' + ['query1', 'finance', 'yahoo', 'com'].join('.'));
        yUrl.pathname = ['v8', 'finance', 'chart', yTicker].join('/');
        yUrl.searchParams.set('interval', iv);
        yUrl.searchParams.set('range', rg);
        yUrl.searchParams.set('_t', Date.now());

        const hdr = { 'User-Agent': 'Mozilla/5.0', 'Cache-Control': 'no-cache' };
        const reqs = [axios.get(yUrl.toString(), { timeout: 6000, headers: hdr })];

        if (symbol === 'XAUUSD' || symbol === 'EURUSD') {
            const base = symbol === 'XAUUSD' ? 'XAU' : 'EUR';
            const sUrl = new URL('https://' + ['forex-data-feed', 'swissquote', 'com'].join('.'));
            sUrl.pathname = ['public-quotes', 'bboquotes', 'instrument', base, 'USD'].join('/');
            sUrl.searchParams.set('_t', Date.now());
            reqs.push(axios.get(sUrl.toString(), { timeout: 5000, headers: hdr }).catch(function() { return null; }));
        }

        const res = await Promise.all(reqs);
        const q = res[0].data.chart.result[0].indicators.quote[0];
        const fut = res[0].data.chart.result[0].meta.regularMarketPrice;

        let bid = null;
        if (res[1] && Array.isArray(res[1].data) && res[1].data[0] && res[1].data[0].spreadProfilePrices) {
            bid = parseFloat(res[1].data[0].spreadProfilePrices[0].bid);
        }

        const off = (bid && fut) ? (bid - fut) : 0;
        let c = [];
        for (let i = 0; i < q.close.length; i++) {
            if (q.close[i] !== null && q.high[i] !== null && q.low[i] !== null) {
                c.push({
                    open: (q.open && q.open[i] !== null) ? q.open[i] + off : q.close[i] + off,
                    high: q.high[i] + off,
                    low: q.low[i] + off,
                    close: q.close[i] + off
                });
            }
        }
        if (tf === 'H4') {
            const h4 = [];
            for (let j = 0; j < c.length; j += 4) {
                const ch = c.slice(j, j + 4);
                h4.push({
                    open: ch[0].open,
                    high: Math.max.apply(null, ch.map(function(x) { return x.high; })),
                    low: Math.min.apply(null, ch.map(function(x) { return x.low; })),
                    close: ch[ch.length - 1].close
                });
            }
            c = h4;
        }
        if (c.length > 0 && bid) c[c.length - 1].close = bid;
        return c.slice(-limit);
    }

    const sym = symbol === 'PAXGUSDT' ? 'PAXG-USDT' : symbol.replace('USDT', '-USDT');
    const tp = tf === 'M5' ? '5min' : (tf === 'H1' ? '1hour' : (tf === 'H4' ? '4hour' : '15min'));
    const u = new URL('https://' + ['api', 'kucoin', 'com'].join('.'));
    u.pathname = ['api', 'v1', 'market', 'candles'].join('/');
    u.searchParams.set('type', tp);
    u.searchParams.set('symbol', sym);
    const r = await axios.get(u.toString(), { timeout: 6000 });
    return r.data.data.slice(0, limit).reverse().map(function(x) {
        return {
            open: parseFloat(x[1]),
            high: parseFloat(x[3]),
            low: parseFloat(x[4]),
            close: parseFloat(x[2])
        };
    });
}

function ema(p, n) {
    if (!p || p.length === 0) return 0;
    const k = 2 / (n + 1);
    let e = p[0];
    for (let i = 1; i < p.length; i++) e = p[i] * k + e * (1 - k);
    return e;
}

function rsi(p, n) {
    n = n || 14;
    if (p.length <= n) return 50;
    let avgGain = 0, avgLoss = 0;
    for (let i = 1; i <= n; i++) {
        const diff = p[i] - p[i - 1];
        if (diff >= 0) avgGain += diff; else avgLoss -= diff;
    }
    avgGain /= n;
    avgLoss /= n;
    for (let i = n + 1; i < p.length; i++) {
        const diff = p[i] - p[i - 1];
        const gain = diff > 0 ? diff : 0;
        const loss = diff < 0 ? -diff : 0;
        avgGain = (avgGain * (n - 1) + gain) / n;
        avgLoss = (avgLoss * (n - 1) + loss) / n;
    }
    if (avgLoss === 0) return 100;
    return Math.round(100 - (100 / (1 + avgGain / avgLoss)));
}

function atr(c, n) {
    n = n || 14;
    if (c.length <= n) return 0;
    let trList = [];
    for (let i = 1; i < c.length; i++) {
        trList.push(Math.max(
            c[i].high - c[i].low,
            Math.abs(c[i].high - c[i - 1].close),
            Math.abs(c[i].low - c[i - 1].close)
        ));
    }
    let val = trList.slice(0, n).reduce(function(a, b) { return a + b; }, 0) / n;
    for (let i = n; i < trList.length; i++) {
        val = (val * (n - 1) + trList[i]) / n;
    }
    return val;
}

function adx(c, n) {
    n = n || 14;
    if (c.length < n * 2 + 1) return 20;
    let tr = [], pDM = [], mDM = [];
    for (let i = 1; i < c.length; i++) {
        const up = c[i].high - c[i - 1].high;
        const dn = c[i - 1].low - c[i].low;
        pDM.push((up > dn && up > 0) ? up : 0);
        mDM.push((dn > up && dn > 0) ? dn : 0);
        tr.push(Math.max(
            c[i].high - c[i].low,
            Math.abs(c[i].high - c[i - 1].close),
            Math.abs(c[i].low - c[i - 1].close)
        ));
    }
    let sTR = tr.slice(0, n).reduce(function(a, b) { return a + b; }, 0);
    let sPDM = pDM.slice(0, n).reduce(function(a, b) { return a + b; }, 0);
    let sMDM = mDM.slice(0, n).reduce(function(a, b) { return a + b; }, 0);

    let dxList = [];
    for (let i = n; i < tr.length; i++) {
        sTR = sTR - (sTR / n) + tr[i];
        sPDM = sPDM - (sPDM / n) + pDM[i];
        sMDM = sMDM - (sMDM / n) + mDM[i];
        const pDI = sTR ? (sPDM / sTR) * 100 : 0;
        const mDI = sTR ? (sMDM / sTR) * 100 : 0;
        const sumDI = pDI + mDI;
        dxList.push(sumDI ? (Math.abs(pDI - mDI) / sumDI) * 100 : 0);
    }
    if (dxList.length < n) return Math.round(dxList[dxList.length - 1] || 20);
    let adxVal = dxList.slice(0, n).reduce(function(a, b) { return a + b; }, 0) / n;
    for (let i = n; i < dxList.length; i++) {
        adxVal = (adxVal * (n - 1) + dxList[i]) / n;
    }
    return Math.round(adxVal);
}

app.get('/', function(req, res) {
    res.sendFile(path.join(__dirname, 'public', 'index.html'));
});

app.post('/api/analyze', async function(req, res) {
    checkAndResetQuota();
    const symbol = (req.body && req.body.symbol) ? req.body.symbol : 'XAUUSD';
    const isInternal = (req.body && req.body.isInternal !== undefined) ? req.body.isInternal : true;

    if (!isInternal) {
        if (quotaState.used >= quotaState.max) return res.status(429).json({ error: 'Đã hết lượt hôm nay!' });
        quotaState.used++;
    }

    try {
        const all = await Promise.all([
            fetchCandles(symbol, 'M5', 120),
            fetchCandles(symbol, 'M15', 100),
            fetchCandles(symbol, 'H1', 80),
            fetchCandles(symbol, 'H4', 60)
        ]);

        const c5 = all[0].map(function(x) { return x.close; });
        const c15 = all[1].map(function(x) { return x.close; });
        const c1h = all[2].map(function(x) { return x.close; });
        const c4h = all[3].map(function(x) { return x.close; });

        const pr = c5[c5.length - 1];
        const session = getSessionInfoVN();
        const isGold = (symbol === 'XAUUSD' || symbol === 'PAXGUSDT');

        const ema20_5 = ema(c5, 20), ema50_5 = ema(c5, 50);
        const ema20_15 = ema(c15, 20), ema50_15 = ema(c15, 50);
        const ema20_1h = ema(c1h, 20), ema50_1h = ema(c1h, 50);
        const ema20_4h = ema(c4h, 20);

        const up5 = ema20_5 > ema50_5 && pr >= ema50_5;
        const up15 = ema20_15 > ema50_15;
        const up1h = ema20_1h > ema50_1h;
        const up4h = pr > ema20_4h;

        const rVal5 = rsi(c5, 14);
