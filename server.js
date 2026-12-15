const express = require('express');
const axios = require('axios');
const cors = require('cors');
const path = require('path');

const app = express();
const PORT = process.env.PORT || 3000;

app.use(cors());
app.use(express.json());
app.use(express.static(path.join(process.cwd(), 'public')));

let quotaState = { date: new Date().toDateString(), used: 0, max: 100 };

function getSessionInfoVN(isR) {
    const d = new Date(new Date().toLocaleString('en-US', { timeZone: 'Asia/Ho_Chi_Minh' }));
    const t = d.getHours() + d.getMinutes() / 60;
    const p = isR ? '[R-PRO] ' : '';
    if (t >= 4 && t < 6.5) return { name: 'GIAO PHIÊN', atrMult: 1.25, tpMult: 0.85, note: p + 'GIAO PHIÊN (04:00-06:30): Spread XM giãn rộng, hạn chế vào lệnh.' };
    if (t >= 6.5 && t < 14) return { name: 'PHIÊN Á', atrMult: 0.85, tpMult: 0.85, note: p + 'PHIÊN Á (06:30-14:00): Biên độ hẹp, ưu tiên chốt nhanh TP1.' };
    if (t >= 14 && t < 19.5) return { name: 'PHIÊN ÂU', atrMult: 1.05, tpMult: 1.05, note: p + 'PHIÊN ÂU (14:00-19:30): Thanh khoản tốt (EUR/USD & Vàng chạy mượt).' };
    if (t >= 19.5 && t <= 23.5) return { name: 'PHIÊN MỸ', atrMult: 1.3, tpMult: 1.25, note: p + 'PHIÊN MỸ (19:30-23:30): Sóng cực mạnh (Vàng & Dầu biến động lớn, nới SL chống quét).' };
    return { name: 'CUỐI PHIÊN MỸ', atrMult: 0.9, tpMult: 0.9, note: p + 'CUỐI PHIÊN MỸ (23:30-04:00): Thanh khoản giảm dần, ưu tiên chốt lời.' };
}

async function fetchCandles(symbol, tf, limit) {
    if (symbol === 'XAUUSD' || symbol === 'USOIL' || symbol === 'EURUSD') {
        const iv = tf === 'M5' ? '5m' : (tf === 'M15' ? '15m' : '1h');
        const rg = tf === 'M5' ? '5d' : (tf === 'M15' ? '5d' : (tf === 'H4' ? '2mo' : '1mo'));
        const yTicker = symbol === 'USOIL' ? 'CL=F' : (symbol === 'EURUSD' ? 'EURUSD=X' : 'GC=F');
        const yUrl = new URL('https://' + 'query1,finance,yahoo,com'.split(',').join('.') + '/' + ('v8,finance,chart,' + yTicker).split(',').join('/'));
        yUrl.searchParams.set('interval', iv);
        yUrl.searchParams.set('range', rg);
        yUrl.searchParams.set('_t', Date.now());

        const hdr = { 'User-Agent': 'Mozilla/5.0', 'Cache-Control': 'no-cache' };
        const reqs = new Array(axios.get(yUrl.toString(), { timeout: 6000, headers: hdr }));
        if (symbol === 'XAUUSD' || symbol === 'EURUSD') {
            const base = symbol === 'XAUUSD' ? 'XAU' : 'EUR';
            const sUrl = new URL('https://' + 'forex-data-feed,swissquote,com'.split(',').join('.') + '/' + ('public-quotes,bboquotes,instrument,' + base + ',USD').split(',').join('/'));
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
            const cl = q.close.at(i), hi = q.high.at(i), lo = q.low.at(i);
            if (cl !== null && hi !== null && lo !== null) c.push({ high: hi + off, low: lo + off, close: cl + off });
        }
        if (tf === 'H4') {
            const h4 = new Array();
            for (let j = 0; j < c.length; j += 4) {
                const ch = c.slice(j, j + 4);
                h4.push({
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
    const u = new URL('https://' + 'api,kucoin,com'.split(',').join('.') + '/' + 'api,v1,market,candles'.split(',').join('/'));
    u.searchParams.set('type', tp);
    u.searchParams.set('symbol', sym);
    const r = await axios.get(u.toString(), { timeout: 6000 });
    return r.data.data.slice(0, limit).reverse().map(function(x) {
        return { high: parseFloat(x.at(3)), low: parseFloat(x.at(4)), close: parseFloat(x.at(2)) };
    });
}

function ema(p, n) {
    const k = 2 / (n + 1);
    let e = p.at(0);
    for (let i = 1; i < p.length; i++) e = p.at(i) * k + e * (1 - k);
    return e;
}

function rsi(p, n) {
    n = n || 14;
    if (p.length <= n) return 50;
    let g = 0, l = 0;
    for (let i = 1; i <= n; i++) {
        const d = p.at(i) - p.at(i - 1);
        if (d >= 0) g += d; else l -= d;
    }
    g /= n; l /= n;
    for (let i = n + 1; i < p.length; i++) {
        const d = p.at(i) - p.at(i - 1);
        g = (g * (n - 1) + (d > 0 ? d : 0)) / n;
        l = (l * (n - 1) + (d < 0 ? -d : 0)) / n;
    }
    return l === 0 ? 100 : Math.round(100 - (100 / (1 + g / l)));
}

function atr(c, n) {
    n = n || 14;
    let s = 0;
    for (let i = c.length - n; i < c.length; i++) {
        const cur = c.at(i), prev = c.at(i - 1);
        s += Math.max(cur.high - cur.low, Math.abs(cur.high - prev.close), Math.abs(cur.low - prev.close));
    }
    return s / n;
}

function adx(c, n) {
    n = n || 14;
    if (c.length < n * 2) return 22;
    let pDM = 0, mDM = 0, tr = 0;
    for (let i = c.length - n; i < c.length; i++) {
        const cur = c.at(i), prev = c.at(i - 1);
        const up = cur.high - prev.high, dn = prev.low - cur.low;
        pDM += (up > dn && up > 0) ? up : 0;
        mDM += (dn > up && dn > 0) ? dn : 0;
        tr += Math.max(cur.high - cur.low, Math.abs(cur.high - prev.close), Math.abs(cur.low - prev.close));
    }
    if (tr === 0) return 20;
    const pDI = (pDM / tr) * 100, mDI = (mDM / tr) * 100;
    return Math.round((Math.abs(pDI - mDI) / (pDI + mDI || 1)) * 100);
}

async function processAnalyze(req, res, forceR) {
    const symbol = (req.body && req.body.symbol) ? req.body.symbol : 'XAUUSD';
    const isR = forceR || (req.body && req.body.mode === 'R');
    try {
        const all = await Promise.all(new Array(
            fetchCandles(symbol, 'M5', 100), fetchCandles(symbol, 'M15', 80),
            fetchCandles(symbol, 'H1', 60), fetchCandles(symbol, 'H4', 50)
        ));
        const m5 = all.at(0), m15 = all.at(1), h1 = all.at(2), h4 = all.at(3);
        const c5 = m5.map(function(x) { return x.close; }), c15 = m15.map(function(x) { return x.close; });
        const c1h = h1.map(function(x) { return x.close; }), c4h = h4.map(function(x) { return x.close; });

        const pr = c5.at(-1), session = getSessionInfoVN(isR), isGold = (symbol === 'XAUUSD' || symbol === 'PAXGUSDT');
        const up5 = ema(c5, 20) > ema(c5, 50) && pr >= ema(c5, 50);
        const up15 = isR ? (ema(c15, 20) > ema(c15, 50) && pr >= ema(c15, 50)) : (ema(c15, 20) > ema(c15, 50));
        const up1h = ema(c1h, 20) > ema(c1h, 50), up4h = pr > ema(c4h, 20);

        const rVal5 = rsi(c5, 14), rVal15 = rsi(c15, 14), adxVal15 = adx(m15, 14);
        const a5 = atr(m5, 14) || pr * 0.001, a15 = atr(m15, 14) || pr * 0.002;

        const isBuy = isGold ? up15 : up5;
        const triggerReady = isR ? ((up5 === up15) && (up15 === up1h)) : (isGold ? (up5 === up15) : true);
        const isOver = isBuy ? (rVal5 >= 72 || rVal15 >= 75) : (rVal5 <= 28 || rVal15 <= 25);
        const isSideway = adxVal15 < 20;

        let conf = (isR ? 54 : 58) + (triggerReady ? 18 : -6) + (isBuy === up1h ? 10 : -5) + (isBuy === up4h ? 7 : 0) + (isSideway ? -12 : 6) + (isOver ? -8 : 0);
        conf = Math.max(42, Math.min(conf, 95));

        const dec = symbol === 'EURUSD' ? 5 : (pr < 10 ? 4 : 2);
        const baseAtr = isGold ? (a15 * 0.68 * session.atrMult) : (a5 * session.atrMult);
        const pull = (isOver || !triggerReady) ? 0.65 : 0.35;

        const e1 = +(isBuy ? pr - baseAtr * pull : pr - baseAtr * 0.12).toFixed(dec);
        const e2 = +(isBuy ? pr + baseAtr * 0.12 : pr + baseAtr * pull).toFixed(dec);
        const mid = (e1 + e2) / 2;

        const sl = +(isBuy ? e1 - baseAtr * 2.0 : e2 + baseAtr * 2.0).toFixed(dec);
        const risk = Math.abs(mid - sl);
        const t1 = +(isBuy ? mid + risk * 1.1 * session.tpMult : mid - risk * 1.1 * session.tpMult).toFixed(dec);
        const t2 = +(isBuy ? mid + risk * 1.8 * session.tpMult : mid - risk * 1.8 * session.tpMult).toFixed(dec);
        const t3 = +(isBuy ? mid + risk * 2.6 * session.tpMult : mid - risk * 2.6 * session.tpMult).toFixed(dec);
        const rr = risk > 0 ? (Math.abs(t2 - mid) / risk).toFixed(1) : '1.8';

        const okH4 = (isBuy && up4h) || (!isBuy && !up4h);
        const statusNote = isSideway
            ? 'CẢNH BÁO SIDEWAY (ADX M15: ' + adxVal15 + '): Biên độ hẹp, dễ quét 2 đầu — cân nhắc đứng ngoài.'
            : (!triggerReady ? 'CHỜ NHỊP ĐỒNG THUẬN: Khung nhỏ chưa khớp pha khung lớn — ưu tiên canh Limit ở vùng Entry.' : 'TÍN HIỆU XÁC NHẬN (ADX M15: ' + adxVal15 + '): Đủ điều kiện vào chiều ' + (isBuy ? 'MUA.' : 'BÁN.'));

        res.json({
            symbol: symbol, action: isBuy ? 'MUA' : 'BÁN',
            source: isR ? 'PHIÊN BẢN R • SNIPER PRO' : (isGold ? 'RADAR + SNIPER PRO' : 'RADAR ĐA KHUNG'),
            time: new Date().toLocaleTimeString('vi-VN', { timeZone: 'Asia/Ho_Chi_Minh' }),
            price: pr, decimals: dec, confidence: conf,
            levels: { entryLow: e1, entryHigh: e2, sl: sl, tp1: t1, tp2: t2, tp3: t3, rr: '1 : ' + rr },
            reasons: new Array(
