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
    if (t >= 14 && t < 19.5) return 'PHIÊN ÂU (14:00-19:30): Thanh khoản tốt, lý tưởng cho Scalping M15.';
    if (t >= 19.5 && t <= 23.5) return 'PHIÊN MỸ (19:30-23:30): Sóng cực mạnh, dễ quét râu nến, giữ chặt SL.';
    return 'CUỐI PHIÊN MỸ (23:30-04:00): Thanh khoản giảm, ưu tiên chốt lời.';
}

async function fetchCandles(symbol, tf, limit) {
    if (symbol === 'XAUUSD') {
        const iv = tf === 'M5' ? '5m' : (tf === 'M15' ? '15m' : '1h');
        const rg = tf === 'M5' ? '2d' : (tf === 'M15' ? '5d' : (tf === 'H4' ? '2mo' : '1mo'));
        const yUrl = new URL('https://' + ['query1', 'finance', 'yahoo', 'com'].join('.'));
        yUrl.pathname = ['v8', 'finance', 'chart', 'GC=F'].join('/');
        yUrl.searchParams.set('interval', iv);
        yUrl.searchParams.set('range', rg);
        yUrl.searchParams.set('_t', Date.now());

        const sUrl = new URL('https://' + ['forex-data-feed', 'swissquote', 'com'].join('.'));
        sUrl.pathname = ['public-quotes', 'bboquotes', 'instrument', 'XAU', 'USD'].join('/');
        sUrl.searchParams.set('_t', Date.now());

        const hdr = { 'User-Agent': 'Mozilla/5.0', 'Cache-Control': 'no-cache' };
        const res = await Promise.all([
            axios.get(yUrl.toString(), { timeout: 6000, headers: hdr }),
            axios.get(sUrl.toString(), { timeout: 5000, headers: hdr }).catch(function() { return null; })
        ]);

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
            fetchCandles(symbol, 'M5', 50), fetchCandles(symbol, 'M15', 80),
            fetchCandles(symbol, 'H1', 50), fetchCandles(symbol, 'H4', 40)
        ]);
        const c5 = all[0].map(function(x) { return x.close; });
        const c15 = all[1].map(function(x) { return x.close; });
        const c1h = all[2].map(function(x) { return x.close; });
        const c4h = all[3].map(function(x) { return x.close; });

        const pr = c15[c15.length - 1];
        const up5 = c5[c5.length - 1] > ema(c5, 20);
        const up15 = ema(c15.slice(-50), 20) > ema(c15, 50);
        const up1h = c1h[c1h.length - 1] > ema(c1h, 20);
        const up4h = c4h[c4h.length - 1] > ema(c4h, 20);
        const rVal = rsi(c15, 14), adxVal = adx(all[1], 14);
        const a5 = atr(all[0], 14) || pr * 0.001, a15 = atr(all[1], 14) || pr * 0.002;

        const isBuy = up15 && rVal < 72;
        let conf = 58 + (up15 === up1h ? 10 : 0) + (up15 === up5 ? 8 : 0) + (up15 === up4h ? 8 : 0) + (adxVal >= 22 ? 6 : (adxVal < 18 ? -10 : 0));
        conf = Math.max(50, Math.min(conf, 94));

        const dec = pr > 100 ? 2 : 4;
        const e1 = +(isBuy ? pr - a5 * 0.4 : pr - a5 * 0.15).toFixed(dec);
        const e2 = +(isBuy ? pr + a5 * 0.15 : pr + a5 * 0.4).toFixed(dec);
        const sl = +(isBuy ? e1 - a15 * 1.4 : e2 + a15 * 1.4).toFixed(dec);
        const t1 = +(isBuy ? e2 + a15 * 1.4 : e1 - a15 * 1.4).toFixed(dec);
        const t2 = +(isBuy ? e2 + a15 * 2.3 : e1 - a15 * 2.3).toFixed(dec);
        const t3 = +(isBuy ? e2 + a15 * 3.4 : e1 - a15 * 3.4).toFixed(dec);
        const rr = (Math.abs(t2 - (e1 + e2) / 2) / Math.abs((e1 + e2) / 2 - sl)).toFixed(1);

        const okH4 = (isBuy && up4h) || (!isBuy && !up4h);
        res.json({
            symbol: symbol, action: isBuy ? 'MUA' : 'BAN',
            source: isInternal ? 'BỘ LỌC M5-M15-H1' : 'AI ASTRO CLOUD',
            time: new Date().toLocaleTimeString('vi-VN', { timeZone: 'Asia/Ho_Chi_Minh' }),
            price: pr, decimals: dec, confidence: conf,
            levels: { entryLow: e1, entryHigh: e2, sl: sl, tp1: t1, tp2: t2, tp3: t3, rr: '1 : ' + rr },
            reasons: [
                getSessionVN(),
                adxVal < 20 ? 'Cảnh báo ADX ' + adxVal + ': Sideway yếu, dễ quét 2 đầu (giảm volume).' : 'Sức mạnh xu hướng ADX ' + adxVal + ': Sóng rõ nét, đủ lực vào lệnh.',
                'Đồng thuận: M5 ' + (up5 ? 'TĂNG' : 'GIẢM') + ' | M15 ' + (up15 ? 'TĂNG' : 'GIẢM') + ' (RSI ' + rVal + ') | H1 ' + (up1h ? 'TĂNG' : 'GIẢM') + '.',
                okH4 ? 'La bàn H4: THUẬN SÓNG LỚN (Có thể gồng tới TP2 - TP3).' : 'La bàn H4: NGƯỢC SÓNG H4 (Ăn hồi ngắn, chốt sớm TP1 & dời SL hòa vốn).'
            ],
            quota: quotaState
        });
    } catch (e) { res.status(500).json({ error: 'Lỗi API: ' + e.message }); }
});

if (require.main === module) app.listen(PORT);
module.exports = app;
