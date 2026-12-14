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

        const yHost = 'query1,finance,yahoo,com'.split(',').join('.');
        const yPath = ('v8,finance,chart,' + yTicker).split(',').join('/');
        const yUrl = new URL('https://' + yHost + '/' + yPath);
        yUrl.searchParams.set('interval', iv);
        yUrl.searchParams.set('range', rg);
        yUrl.searchParams.set('_t', Date.now());

        const hdr = { 'User-Agent': 'Mozilla/5.0', 'Cache-Control': 'no-cache' };
        const reqs = new Array(axios.get(yUrl.toString(), { timeout: 6000, headers: hdr }));

        if (symbol === 'XAUUSD' || symbol === 'EURUSD') {
            const base = symbol === 'XAUUSD' ? 'XAU' : 'EUR';
            const sHost = 'forex-data-feed,swissquote,com'.split(',').join('.');
            const sPath = ('public-quotes,bboquotes,instrument,' + base + ',USD').split(',').join('/');
            const sUrl = new URL('https://' + sHost + '/' + sPath);
            sUrl.searchParams.set('_t', Date.now());
            reqs.push(axios.get(sUrl.toString(), { timeout: 5000, headers: hdr }).catch(function() { return null; }));
        }

        const res = await Promise.all(reqs);
        const r0 = res.at(0).data.chart.result.at(0);
        const q = r0.indicators.quote.at(0);
        const fut = r0.meta.regularMarketPrice;

        let bid = null;
        const r1 = res.at(1);
        if (r1 && Array.isArray(r1.data) && r1.data.length > 0 && r1.data.at(0).spreadProfilePrices) {
            bid = parseFloat(r1.data.at(0).spreadProfilePrices.at(0).bid);
        }

        const off = (bid && fut) ? (bid - fut) : 0;
        let c = new Array();
        for (let i = 0; i < q.close.length; i++) {
            const cl = q.close.at(i);
            const hi = q.high.at(i);
            const lo = q.low.at(i);
            if (cl !== null && hi !== null && lo !== null) {
                const op = (q.open && q.open.at(i) !== null) ? q.open.at(i) + off : cl + off;
                c.push({ open: op, high: hi + off, low: lo + off, close: cl + off });
            }
        }
        if (tf === 'H4') {
            const h4 = new Array();
            for (let j = 0; j < c.length; j += 4) {
                const ch = c.slice(j, j + 4);
                h4.push({
                    open: ch.at(0).open,
                    high: Math.max.apply(null, ch.map(function(x) { return x.high; })),
                    low: Math.min.apply(null, ch.map(function(x) { return x.low; })),
                    close: ch.at(-1).close
                });
            }
            c = h4;
        }
        if (c.length > 0 && bid) c.at(-1).close = bid;
        return c.slice(-limit);
    }

    const sym = symbol === 'PAXGUSDT' ? 'PAXG-USDT' : symbol.replace('USDT', '-USDT');
    const tp = tf === 'M5' ? '5min' : (tf === 'H1' ? '1hour' : (tf === 'H4' ? '4hour' : '15min'));
    const kHost = 'api,kucoin,com'.split(',').join('.');
    const kPath = 'api,v1,market,candles'.split(',').join('/');
    const u = new URL('https://' + kHost + '/' + kPath);
    u.searchParams.set('type', tp);
    u.searchParams.set('symbol', sym);
    const r = await axios.get(u.toString(), { timeout: 6000 });
    return r.data.data.slice(0, limit).reverse().map(function(x) {
        return {
            open: parseFloat(x.at(1)),
            high: parseFloat(x.at(3)),
            low: parseFloat(x.at(4)),
            close: parseFloat(x.at(2))
        };
    });
}

function ema(p, n) {
    if (!p || p.length === 0) return 0;
    const k = 2 / (n + 1);
    let e = p.at(0);
    for (let i = 1; i < p.length; i++) e = p.at(i) * k + e * (1 - k);
    return e;
}

function rsi(p, n) {
    n = n || 14;
    if (p.length <= n) return 50;
    let avgGain = 0, avgLoss = 0;
    for (let i = 1; i <= n; i++) {
        const diff = p.at(i) - p.at(i - 1);
        if (diff >= 0) avgGain += diff; else avgLoss -= diff;
    }
    avgGain /= n;
    avgLoss /= n;
    for (let i = n + 1; i < p.length; i++) {
        const diff = p.at(i) - p.at(i - 1);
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
    const trList = new Array();
    for (let i = 1; i < c.length; i++) {
        const cur = c.at(i);
        const prev = c.at(i - 1);
        trList.push(Math.max(
            cur.high - cur.low,
            Math.abs(cur.high - prev.close),
            Math.abs(cur.low - prev.close)
        ));
    }
    let val = trList.slice(0, n).reduce(function(a, b) { return a + b; }, 0) / n;
    for (let i = n; i < trList.length; i++) {
        val = (val * (n - 1) + trList.at(i)) / n;
    }
    return val;
}

function adx(c, n) {
    n = n || 14;
    if (c.length < n * 2 + 1) return 20;
    const tr = new Array(), pDM = new Array(), mDM = new Array();
    for (let i = 1; i < c.length; i++) {
        const cur = c.at(i);
        const prev = c.at(i - 1);
        const up = cur.high - prev.high;
        const dn = prev.low - cur.low;
        pDM.push((up > dn && up > 0) ? up : 0);
        mDM.push((dn > up && dn > 0) ? dn : 0);
        tr.push(Math.max(
            cur.high - cur.low,
            Math.abs(cur.high - prev.close),
            Math.abs(cur.low - prev.close)
        ));
    }
    let sTR = tr.slice(0, n).reduce(function(a, b) { return a + b; }, 0);
    let sPDM = pDM.slice(0, n).reduce(function(a, b) { return a + b; }, 0);
    let sMDM = mDM.slice(0, n).reduce(function(a, b) { return a + b; }, 0);

    const dxList = new Array();
    for (let i = n; i < tr.length; i++) {
        sTR = sTR - (sTR / n) + tr.at(i);
        sPDM = sPDM - (sPDM / n) + pDM.at(i);
        sMDM = sMDM - (sMDM / n) + mDM.at(i);
        const pDI = sTR ? (sPDM / sTR) * 100 : 0;
        const mDI = sTR ? (sMDM / sTR) * 100 : 0;
        const sumDI = pDI + mDI;
        dxList.push(sumDI ? (Math.abs(pDI - mDI) / sumDI) * 100 : 0);
    }
    if (dxList.length < n) return Math.round(dxList.at(-1) || 20);
    let adxVal = dxList.slice(0, n).reduce(function(a, b) { return a + b; }, 0) / n;
    for (let i = n; i < dxList.length; i++) {
        adxVal = (adxVal * (n - 1) + dxList.at(i)) / n;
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
        const tasks = new Array(
            fetchCandles(symbol, 'M5', 120),
            fetchCandles(symbol, 'M15', 100),
            fetchCandles(symbol, 'H1', 80),
            fetchCandles(symbol, 'H4', 60)
        );
        const all = await Promise.all(tasks);

        const m5 = all.at(0);
        const m15 = all.at(1);
        const h1 = all.at(2);
        const h4 = all.at(3);

        const c5 = m5.map(function(x) { return x.close; });
        const c15 = m15.map(function(x) { return x.close; });
        const c1h = h1.map(function(x) { return x.close; });
        const c4h = h4.map(function(x) { return x.close; });

        const pr = c5.at(-1);
        const session = getSessionInfoVN();
