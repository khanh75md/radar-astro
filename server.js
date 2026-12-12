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
    if (quotaState.date !== today) { quotaState.date = today; quotaState.used = 0; }
}

function getSessionVN() {
    const d = new Date(new Date().toLocaleString('en-US', { timeZone: 'Asia/Ho_Chi_Minh' }));
    const t = d.getHours() + d.getMinutes() / 60;
    if (t >= 4 && t < 6.5) return 'GIAO PHIÊN (04:00-06:30): Spread XM giãn rộng, hạn chế vào lệnh.';
    if (t >= 6.5 && t < 14) return 'PHIÊN Á (06:30-14:00): Biên độ hẹp, ưu tiên chốt nhanh TP1.';
    if (t >= 14 && t < 19.5) return 'PHIÊN ÂU (14:00-19:30): Thanh khoản tốt (EUR/USD & Vàng chạy mượt).';
    if (t >= 19.5 && t <= 23.5) return 'PHIÊN MỸ (19:30-23:30): Sóng cực mạnh (Dầu USOIL & Vàng biến động lớn).';
    return 'CUỐI PHIÊN MỸ (23:30-04:00): Thanh khoản giảm, ưu tiên chốt lời.';
}

async function fetchCandles(symbol, tf, limit) {
    const isYahooAsset = (symbol === 'XAUUSD' || symbol === 'USOIL' || symbol === 'EURUSD');

    if (isYahooAsset) {
        const iv = tf === 'M5' ? '5m' : (tf === 'M15' ? '15m' : '1h');
        const rg = tf === 'M5' ? '2d' : (tf === 'M15' ? '5d' : (tf === 'H4' ? '2mo' : '1mo'));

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

        // Đồng bộ giá Bid liên ngân hàng Swissquote cho XAUUSD và EURUSD để khớp sàn XM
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
                c.push({ high: q.high[i] + off, low: q.low[i] + off, close: q.close[i] + off });
            }
        }
        if (tf === 'H4') {
            const h4 = [];
            for (let j = 0; j < c.length; j += 4) {
                const ch = c.slice(j, j + 4);
                h4.push({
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
        return { high: parseFloat(x[3]), low: parseFloat(x[4]), close: parseFloat(x[2]) };
    });
}

function ema(p, n) {
    const k = 2 / (n + 1);
    let e = p[0];
    for (let i = 1; i < p.length; i++) e = p[i] * k + e * (1 - k);
    return e;
}

function rsi(p, n) {
    n = n || 14;
    if (p.length < n + 1) return 50;
    let g = 0, l = 0;
    for (let i = p.length - n; i < p.length; i++) {
        const d = p[i] - p[i - 1];
        if (d >= 0) g += d; else l -= d;
    }
    return l === 0 ? 100 : Math.round(100 - (100 / (1 + (g / n) / (l / n))));
}

function atr(c, n) {
    n = n || 14;
    let s = 0;
    for (let i = c.length - n; i < c.length; i++) {
        s += Math.max(c[i].high - c[i].low, Math.abs(c[i].high - c[i - 1].close), Math.abs(c[i].low - c[i - 1].close));
    }
    return s / n;
}

function adx(c, n) {
    n = n || 14;
    if (c.length < n * 2) return 25;
    let pDM = 0, mDM = 0, tr = 0;
    for (let i = c.length - n; i < c.length; i++) {
        const up = c[i].high - c[i - 1].high, dn = c[i - 1].low - c[i].low;
        pDM += (up > dn && up > 0) ? up : 0;
        mDM += (dn > up && dn > 0) ? dn : 0;
        tr += Math.max(c[i].high - c[i].low, Math.abs(c[i].high - c[i - 1].close), Math.abs(c[i].low - c[i - 1].close));
    }
    if (tr === 0) return 20;
    const pDI = (pDM / tr) * 100, mDI = (mDM / tr) * 100;
    return Math.round((Math.abs(pDI - mDI) / (pDI + mDI || 1)) * 100);
}

app.get('/', function(req, res) { res.sendFile(path.join(__dirname, 'public', 'index.html')); });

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
            fetchCandles(symbol, 'M5', 80), fetchCandles(symbol, 'M15', 60),
            fetchCandles(symbol, 'H1', 50), fetchCandles(symbol, 'H4', 40)
        ]);
        const c5 = all[0].map(function(x) { return x.close; });
        const c15 = all[1].map(function(x) { return x.close; });
        const c1h = all[2].map(function(x) { return x.close; });
        const c4h = all[3].map(function(x) { return x.close; });

        const pr = c5[c5.length - 1];
        const up5 = ema(c5.slice(-50), 20) > ema(c5, 50);
        const up15 = ema(c15.slice(-50), 20) > ema(c15, 50);
        const up1h = c1h[c1h.length - 1] > ema(c1h, 20);
        const up4h = c4h[c4h.length - 1] > ema(c4h, 20);

        const rVal5 = rsi(c5, 14);
        const adxVal5 = adx(all[0], 14);
        const a5 = atr(all[0], 14) || pr * 0.001;
        const a15 = atr(all[1], 14) || pr * 0.002;

        const isBuy = up5 && rVal5 < 74;
        let conf = 60 + (up5 === up15 ? 10 : 0) + (up5 === up1h ? 8 : 0) + (up5 === up4h ? 6 : 0) + (adxVal5 >= 22 ? 6 : (adxVal5 < 18 ? -10 : 0));
        conf = Math.max(50, Math.min(conf, 94));

        // Chuẩn số thập phân: EUR/USD dùng 5 số (như sàn XM), Dầu và Vàng dùng 2 số
        let dec = 2;
        if (symbol === 'EURUSD') dec = 5;
        else if (pr < 10) dec = 4;

        const e1 = +(isBuy ? pr - a5 * 0.45 : pr - a5 * 0.15).toFixed(dec);
        const e2 = +(isBuy ? pr + a5 * 0.15 : pr + a5 * 0.45).toFixed(dec);
        const sl = +(isBuy ? e1 - a5 * 2.2 : e2 + a5 * 2.2).toFixed(dec);
        const t1 = +(isBuy ? e2 + a5 * 2.2 : e1 - a5 * 2.2).toFixed(dec);
        const t2 = +(isBuy ? e2 + a5 * 3.5 : e1 - a5 * 3.5).toFixed(dec);
        const t3 = +(isBuy ? e2 + a15 * 2.5 : e1 - a15 * 2.5).toFixed(dec);
        const rr = (Math.abs(t2 - (e1 + e2) / 2) / Math.abs((e1 + e2) / 2 - sl)).toFixed(1);

        const okH4 = (isBuy && up4h) || (!isBuy && !up4h);
        res.json({
            symbol: symbol, action: isBuy ? 'MUA' : 'BÁN',
            source: isInternal ? 'ƯU TIÊN KHUNG M5' : 'AI ASTRO M5',
            time: new Date().toLocaleTimeString('vi-VN', { timeZone: 'Asia/Ho_Chi_Minh' }),
            price: pr, decimals: dec, confidence: conf,
            levels: { entryLow: e1, entryHigh: e2, sl: sl, tp1: t1, tp2: t2, tp3: t3, rr: '1 : ' + rr },
            reasons: [
                getSessionVN(),
                adxVal5 < 20 ? 'Cảnh báo ADX M5 (' + adxVal5 + '): Sideway yếu, dễ quét 2 đầu.' : 'Lực sóng M5 ADX ' + adxVal5 + ': Xu hướng rõ nét, đủ điều kiện vào lệnh.',
                'Khung chính M5 ' + (up5 ? 'TĂNG' : 'GIẢM') + ' (RSI ' + rVal5 + ') | M15 ' + (up15 ? 'TĂNG' : 'GIẢM') + ' | H1 ' + (up1h ? 'TĂNG' : 'GIẢM') + '.',
                okH4 ? 'La bàn H4: THUẬN SÓNG LỚN (Có thể gồng tới TP2 - TP3).' : 'La bàn H4: NGƯỢC SÓNG H4 (Ăn hồi ngắn M5, chốt sớm TP1 & dời SL hòa vốn).'
            ],
            quota: quotaState
        });
    } catch (e) { res.status(500).json({ error: 'Lỗi API: ' + e.message }); }
});

if (require.main === module) app.listen(PORT);
module.exports = app;
